/**
 * Version service over the registry (ADR-056).
 *
 * A version is the registry's immutable snapshot of an artifact, recorded when
 * the artifact is published at that version (ADR-059). The service publishes
 * new versions and reads recorded ones; it keeps nothing of its own and can
 * change or remove nothing that was recorded.
 */

import { APIException } from '../../../src/http/middleware/error-handler';
import type { CreateArtifactInput } from '../../../src/http/schemas/artifact.schema';
import type { CreateVersionInput } from '../../../src/http/schemas/version.schema';
import { createArtifactService } from '../../../src/http/services/artifact.service';
import {
  compareVersionDetails,
  createVersionService,
} from '../../../src/http/services/version.service';
import { memoryStore, type MemoryStore } from '../helpers/registry';

const OWNER = 'user_owner';
const STRANGER = 'user_stranger';
const VIEWER = 'user_viewer';
const EDITOR = 'user_editor';

let store: MemoryStore;
let artifacts: ReturnType<typeof createArtifactService>;
let versions: ReturnType<typeof createVersionService>;
let counter = 0;

function artifactInput(published: boolean): CreateArtifactInput {
  counter += 1;
  return {
    type: 'persona',
    metadata: {
      name: `Versioned ${counter}`,
      slug: `versioned-${counter}`,
      description: 'An artifact whose versions are under test',
      version: '1.0.0',
      tags: [],
    },
    source: `persona Versioned${counter} { name: "v1" }`,
    published,
  };
}

function versionInput(version: string, source?: string): CreateVersionInput {
  return {
    version,
    source: source ?? `persona Release { name: "${version}" }`,
    published: true,
  };
}

async function owned(published: boolean): Promise<string> {
  return (
    await artifacts.createArtifact(artifactInput(published), OWNER, 'owner')
  ).id;
}

async function shared(id: string): Promise<void> {
  const set = await store.admin.setAccess(id, {
    owner: OWNER,
    editors: [EDITOR],
    viewers: [VIEWER],
  });
  if (!set.ok) throw new Error(set.error.message);
}

beforeEach(async () => {
  store = await memoryStore();
  artifacts = createArtifactService(store.registry);
  versions = createVersionService(artifacts);
});

describe('createVersion: publishing a new version', () => {
  it('records the snapshot, publishes the head at that version, and answers it', async () => {
    const id = await owned(true);

    const created = await versions.createVersion(
      id,
      versionInput('1.1.0', 'persona Next { name: "1.1" }'),
      OWNER
    );

    expect(created).toMatchObject({
      id: '1.1.0',
      artifactId: id,
      version: '1.1.0',
      source: 'persona Next { name: "1.1" }',
      published: true,
    });
    const head = await store.admin.read(id);
    expect(head.ok && head.value?.metadata.version).toBe('1.1.0');
    expect(head.ok && head.value?.source).toBe('persona Next { name: "1.1" }');
  });

  it('publishes a draft: adding a version is publishing it', async () => {
    const id = await owned(false);

    await versions.createVersion(id, versionInput('1.0.0'), OWNER);

    const head = await store.admin.read(id);
    expect(head.ok && head.value?.published).toBe(true);
    expect((await versions.listArtifactVersions(id)).total).toBe(1);
  });

  it('refuses a version already recorded with 409 VERSION_EXISTS, keeping the first', async () => {
    const id = await owned(true);

    await expect(
      versions.createVersion(
        id,
        versionInput('1.0.0', 'persona Overwrite { name: "x" }'),
        OWNER
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_EXISTS' });

    const kept = await versions.getArtifactVersion(id, '1.0.0', OWNER);
    expect(kept.source).not.toContain('Overwrite');
  });

  it.each([['1.0.0'], ['0.9.9']])(
    'refuses %s after 1.0.0 is not newer than the latest',
    async (older) => {
      const id = await owned(true);
      await versions.createVersion(id, versionInput('1.1.0'), OWNER);

      await expect(
        versions.createVersion(id, versionInput(older), OWNER)
      ).rejects.toBeInstanceOf(APIException);
    }
  );

  it('orders by semantic version, not as text: 10.0.0 is newer than 9.0.0', async () => {
    const id = await owned(true);
    await versions.createVersion(id, versionInput('9.0.0'), OWNER);
    await versions.createVersion(id, versionInput('10.0.0'), OWNER);

    const listed = await versions.listArtifactVersions(id);
    expect(listed.versions.map((v) => v.version)).toEqual([
      '10.0.0',
      '9.0.0',
      '1.0.0',
    ]);
    expect((await versions.getLatestVersion(id)).version).toBe('10.0.0');
  });

  it('lets an editor publish a version', async () => {
    const id = await owned(true);
    await shared(id);

    const created = await versions.createVersion(
      id,
      versionInput('1.1.0'),
      EDITOR
    );

    expect(created.version).toBe('1.1.0');
  });

  it.each([
    ['a viewer', VIEWER],
    ['a stranger', STRANGER],
  ])(
    'refuses %s on a readable artifact with 403, recording nothing',
    async (_who, principal) => {
      const id = await owned(true);
      await shared(id);

      await expect(
        versions.createVersion(id, versionInput('2.0.0'), principal)
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      expect(
        (await versions.listArtifactVersions(id)).versions.map((v) => v.version)
      ).toEqual(['1.0.0']);
    }
  );

  it('answers 404 ARTIFACT_NOT_FOUND to a stranger on a draft, as for a missing artifact', async () => {
    const id = await owned(false);

    for (const target of [id, '00000000-0000-4000-8000-000000000000']) {
      await expect(
        versions.createVersion(target, versionInput('2.0.0'), STRANGER)
      ).rejects.toMatchObject({ statusCode: 404, code: 'ARTIFACT_NOT_FOUND' });
    }
  });
});

describe('reading versions', () => {
  it('serves a version by its number and as latest', async () => {
    const id = await owned(true);
    await versions.createVersion(id, versionInput('1.2.0'), OWNER);

    expect((await versions.getArtifactVersion(id, '1.0.0')).version).toBe(
      '1.0.0'
    );
    expect((await versions.getArtifactVersion(id, 'latest')).version).toBe(
      '1.2.0'
    );
  });

  it('answers 404 VERSION_NOT_FOUND for a number never published', async () => {
    const id = await owned(true);

    await expect(
      versions.getArtifactVersion(id, '9.9.9')
    ).rejects.toMatchObject({ statusCode: 404, code: 'VERSION_NOT_FOUND' });
  });

  it('answers 404 ARTIFACT_NOT_FOUND for a missing artifact', async () => {
    await expect(
      versions.getArtifactVersion(
        '00000000-0000-4000-8000-000000000000',
        '1.0.0'
      )
    ).rejects.toMatchObject({ statusCode: 404, code: 'ARTIFACT_NOT_FOUND' });
  });

  it('lists nothing of a draft to its owner, and is 404 to a stranger', async () => {
    const id = await owned(false);

    expect(await versions.listArtifactVersions(id, OWNER)).toEqual({
      versions: [],
      total: 0,
    });
    await expect(
      versions.listArtifactVersions(id, STRANGER)
    ).rejects.toMatchObject({ statusCode: 404, code: 'ARTIFACT_NOT_FOUND' });
  });

  it('keeps a published version public when the artifact goes back to draft', async () => {
    const id = await owned(true);
    await artifacts.updateArtifact(id, { published: false }, OWNER);

    expect(
      (await versions.getArtifactVersion(id, '1.0.0', STRANGER)).version
    ).toBe('1.0.0');
    await expect(artifacts.getArtifactById(id, STRANGER)).rejects.toMatchObject(
      { statusCode: 404 }
    );
  });

  it('shows an unpublished record (written by an import) to a reader of the artifact only', async () => {
    const id = await owned(true);
    await shared(id);
    const imported = await store.backend.createVersion({
      artifactId: id,
      version: '0.5.0',
      source: 'persona Imported { name: "0.5" }',
      published: false,
      changelog: 'Imported from an export',
    });
    if (!imported.ok) throw new Error(imported.error.message);

    const forViewer = await versions.listArtifactVersions(id, VIEWER);
    expect(forViewer.versions.map((v) => v.version)).toEqual([
      '1.0.0',
      '0.5.0',
    ]);
    expect(
      forViewer.versions.find((v) => v.version === '0.5.0')?.changelog
    ).toBe('Imported from an export');

    // The latest published by default; widened for a reader who asks.
    expect((await versions.getLatestVersion(id, true, VIEWER)).version).toBe(
      '1.0.0'
    );
    expect((await versions.getLatestVersion(id, false, VIEWER)).version).toBe(
      '1.0.0'
    );

    // The registry's rule (ADR-059): an unpublished record is shown only to a
    // principal holding a role on the artefact, even when the head is public.
    const forStranger = await versions.listArtifactVersions(id, STRANGER);
    expect(forStranger.versions.map((v) => v.version)).toEqual(['1.0.0']);
    await expect(
      versions.getArtifactVersion(id, '0.5.0', STRANGER)
    ).rejects.toMatchObject({ statusCode: 404, code: 'VERSION_NOT_FOUND' });
  });

  it('hides an unpublished record of a draft from a stranger', async () => {
    const id = await owned(false);
    await shared(id);
    const imported = await store.backend.createVersion({
      artifactId: id,
      version: '0.5.0',
      source: 'persona Imported { name: "0.5" }',
      published: false,
    });
    if (!imported.ok) throw new Error(imported.error.message);

    expect(
      (await versions.listArtifactVersions(id, VIEWER)).versions.map(
        (v) => v.version
      )
    ).toEqual(['0.5.0']);
    await expect(
      versions.listArtifactVersions(id, STRANGER)
    ).rejects.toMatchObject({ statusCode: 404, code: 'ARTIFACT_NOT_FOUND' });
    await expect(
      versions.getArtifactVersion(id, '0.5.0', STRANGER)
    ).rejects.toMatchObject({ statusCode: 404, code: 'ARTIFACT_NOT_FOUND' });
  });

  it('answers 404 for latest when nothing is published', async () => {
    const id = await owned(false);

    await expect(
      versions.getLatestVersion(id, true, OWNER)
    ).rejects.toMatchObject({ statusCode: 404, code: 'VERSION_NOT_FOUND' });
  });
});

describe('a recorded version never changes', () => {
  it('refuses new source under a published number, through the artifact', async () => {
    const id = await owned(true);

    await expect(
      artifacts.updateArtifact(
        id,
        { source: 'persona Rewritten { name: "x" }' },
        OWNER
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

    const recorded = await versions.getArtifactVersion(id, '1.0.0');
    expect(recorded.source).not.toContain('Rewritten');
  });

  it('exposes no operation to change, remove or count one', () => {
    // A yank changes a version's status, never its source (ADR-065).
    expect(Object.keys(versions).sort()).toEqual([
      'createVersion',
      'getArtifactVersion',
      'getLatestVersion',
      'listArtifactVersions',
      'unyankVersion',
      'yankVersion',
    ]);
  });
});

describe('compareVersionDetails', () => {
  it('should identify major version bump', () => {
    const result = compareVersionDetails('2.0.0', '1.0.0');

    expect(result.isNewer).toBe(true);
    expect(result.isMajor).toBe(true);
    expect(result.isMinor).toBe(false);
    expect(result.isPatch).toBe(false);
    expect(result.diff).toEqual({ major: 1, minor: 0, patch: 0 });
  });

  it('should identify minor version bump', () => {
    const result = compareVersionDetails('1.2.0', '1.1.0');

    expect(result.isNewer).toBe(true);
    expect(result.isMajor).toBe(false);
    expect(result.isMinor).toBe(true);
    expect(result.isPatch).toBe(false);
    expect(result.diff).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it('should identify patch version bump', () => {
    const result = compareVersionDetails('1.0.3', '1.0.2');

    expect(result.isNewer).toBe(true);
    expect(result.isPatch).toBe(true);
    expect(result.diff).toEqual({ major: 0, minor: 0, patch: 1 });
  });

  it('should identify equal versions', () => {
    const result = compareVersionDetails('1.0.0', '1.0.0');

    expect(result.isNewer).toBe(false);
    expect(result.diff).toEqual({ major: 0, minor: 0, patch: 0 });
  });

  it('should identify older version', () => {
    const result = compareVersionDetails('1.0.0', '2.0.0');

    expect(result.isNewer).toBe(false);
    expect(result.isMajor).toBe(false);
    expect(result.diff.major).toBe(-1);
  });

  it('should handle multi-digit version numbers', () => {
    const result = compareVersionDetails('10.15.23', '10.15.22');

    expect(result.isNewer).toBe(true);
    expect(result.isPatch).toBe(true);
  });

  it('should handle complex version jumps', () => {
    const result = compareVersionDetails('3.5.7', '1.2.3');

    expect(result.isNewer).toBe(true);
    expect(result.isMajor).toBe(true);
    expect(result.diff).toEqual({ major: 2, minor: 3, patch: 4 });
  });
});
