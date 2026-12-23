/**
 * The files of an artefact through `RegistryManager`, the install source and
 * export/import (ADR-067 D12): a file belongs to the version that carries
 * it — recorded with it, as immutable as its source, served with it and
 * never with another version — and a whole-registry export keeps it.
 */

import { publishedArtifact } from '../../src/cli/registry-version-source';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { ArtifactFile, NewArtifact } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { exportRegistry, importRegistry } from '../../src/registry/transfer';

const V1: ArtifactFile[] = [{ path: 'policies/r.json', text: '{"v":1}\n' }];
const V2: ArtifactFile[] = [{ path: 'policies/r.json', text: '{"v":2}\n' }];

function draft(overrides: Partial<NewArtifact> = {}): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name: 'Router', version: '1.0.0', tags: [] },
    source: 'persona Router { intent: "v1" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
  };
}

async function manager(
  principal = { id: 'alice' }
): Promise<{ registry: RegistryManager; backend: MemoryBackend }> {
  const backend = new MemoryBackend();
  await backend.connect();
  return { registry: new RegistryManager({ backend, principal }), backend };
}

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } }
): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('RegistryManager and Artifact.files', () => {
  it('records the files with the version a create publishes', async () => {
    const { registry } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    expect(created.files).toEqual(V1);
    const version = value(await registry.getVersion(created.id, '1.0.0'));
    expect(version?.files).toEqual(V1);
  });

  it('records the files publish() finds on the head', async () => {
    const { registry } = await manager();
    const created = value(await registry.create(draft({ files: V1 })));
    expect(value(await registry.listVersions(created.id))).toEqual([]);
    value(await registry.publish(created.id, '1.0.0'));
    const version = value(await registry.getVersion(created.id, '1.0.0'));
    expect(version?.files).toEqual(V1);
  });

  it('refuses to change the files of a published version, as it refuses its source', async () => {
    const { registry } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    const refused = await registry.update(created.id, { files: V2 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    const removed = await registry.update(created.id, { files: null });
    expect(removed.ok).toBe(false);
    expect(value(await registry.read(created.id))?.files).toEqual(V1);
  });

  it('refuses to reuse a version number with other files', async () => {
    const { registry } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    value(
      await registry.update(created.id, {
        metadata: { version: '2.0.0' },
        source: 'persona Router { intent: "v2" }',
        files: V2,
      })
    );
    // Back to 1.0.0 with its recorded source but other files: a number is
    // never reused with other content.
    const reused = await registry.update(created.id, {
      metadata: { version: '1.0.0' },
      source: 'persona Router { intent: "v1" }',
      files: V2,
    });
    expect(reused.ok).toBe(false);
    if (!reused.ok) expect(reused.error.code).toBe('DUPLICATE');
  });

  it('records a new version with its own files, leaving the old version’s', async () => {
    const { registry } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    value(
      await registry.update(created.id, {
        metadata: { version: '2.0.0' },
        source: 'persona Router { intent: "v2" }',
        files: V2,
      })
    );
    expect(
      value(await registry.getVersion(created.id, '1.0.0'))?.files
    ).toEqual(V1);
    expect(
      value(await registry.getVersion(created.id, '2.0.0'))?.files
    ).toEqual(V2);
  });

  it('refuses invalid files whatever validateArtifacts says', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({
      backend,
      principal: { id: 'alice' },
      validateArtifacts: false,
    });
    const refused = await registry.create(
      draft({ files: [{ path: '../x.json', text: '{}' }] })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    expect(backend.artifacts.size).toBe(0);
  });

  it('hides a draft’s files from a principal who may not read it', async () => {
    const { registry } = await manager();
    const created = value(await registry.create(draft({ files: V1 })));
    const stranger = registry.withPrincipal({ id: 'mallory' });
    expect(value(await stranger.read(created.id))).toBeNull();
    expect(value(await stranger.listVersions(created.id))).toEqual([]);
  });
});

describe('the install source serves each version with its own files', () => {
  it('never hands a version the head’s files', async () => {
    const { registry } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    value(
      await registry.update(created.id, {
        metadata: { version: '2.0.0' },
        source: 'persona Router { intent: "v2" }',
        files: V2,
      })
    );
    value(
      await registry.update(created.id, {
        metadata: { version: '3.0.0' },
        source: 'persona Router { intent: "v3" }',
        files: null,
      })
    );
    const one = await publishedArtifact(registry, 'Router', '1.0.0');
    const two = await publishedArtifact(registry, 'Router', '2.0.0');
    const three = await publishedArtifact(registry, 'Router', '3.0.0');
    expect(one?.files).toEqual(V1);
    expect(two?.files).toEqual(V2);
    expect(three?.files).toBeUndefined();
    expect(three && 'files' in three).toBe(false);
  });
});

describe('export and import keep the files', () => {
  it('round-trips the files of an artefact and of its versions', async () => {
    const { registry, backend } = await manager();
    const created = value(
      await registry.create(draft({ files: V1, published: true }))
    );
    const exported = value(
      await exportRegistry(backend, { includeVersions: true })
    );

    const target = new MemoryBackend();
    await target.connect();
    const report = value(await importRegistry(target, exported));
    expect(report.errors).toEqual([]);
    expect(value(await target.read(created.id))?.files).toEqual(V1);
    expect(value(await target.getVersion(created.id, '1.0.0'))?.files).toEqual(
      V1
    );
  });

  it('reports an imported artefact whose files the store refuses', async () => {
    const target = new MemoryBackend();
    await target.connect();
    const report = value(
      await importRegistry(
        target,
        JSON.stringify({
          artifacts: {
            a1: { ...draft(), files: [{ path: '/etc/x.json', text: '{}' }] },
          },
        })
      )
    );
    expect(report.imported).toBe(0);
    expect(report.errors[0]).toContain('Invalid files');
  });

  it('a merge overwrites: an exported artefact without files removes them', async () => {
    const { registry, backend } = await manager();
    const created = value(await registry.create(draft({ files: V1 })));
    const exported = JSON.parse(value(await exportRegistry(backend)));
    delete exported.artifacts[created.id].files;
    value(
      await importRegistry(backend, JSON.stringify(exported), { merge: true })
    );
    expect(value(await backend.read(created.id))?.files).toBeUndefined();
  });
});

describe('the guards behind the stores', () => {
  it('refuses to publish a head whose files differ from the version recorded at its number', async () => {
    const { registry, backend } = await manager();
    const created = value(await registry.create(draft({ files: V1 })));
    // Recorded behind the manager (an import does this): 1.0.0 with V2.
    value(
      await backend.createVersion({
        artifactId: created.id,
        version: '1.0.0',
        source: created.source,
        files: V2,
        published: true,
      })
    );
    const refused = await registry.publish(created.id, '1.0.0');
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(refused.error.message).toContain(
        'other source, files or manifest'
      );
    }
    expect(value(await registry.read(created.id))?.published).toBe(false);
  });

  it('refuses invalid files before the backend is asked to store them', async () => {
    const { registry, backend } = await manager();
    const create = vi.spyOn(backend, 'create');
    const refused = await registry.create(
      draft({ files: [{ path: '../x.json', text: '{}' }] })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.details).toEqual({ field: 'files' });
    expect(create).not.toHaveBeenCalled();

    const created = value(await registry.create(draft()));
    const update = vi.spyOn(backend, 'update');
    const notUpdated = await registry.update(created.id, { files: [] });
    expect(notUpdated.ok).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('serves a version without files as having none, whatever the head carries', async () => {
    const { registry } = await manager();
    const created = value(await registry.create(draft({ published: true })));
    value(
      await registry.update(created.id, {
        metadata: { version: '2.0.0' },
        source: 'persona Router { intent: "v2" }',
        files: V2,
      })
    );
    const one = await publishedArtifact(registry, 'Router', '1.0.0');
    expect(one?.source).toBe('persona Router { intent: "v1" }');
    expect(one?.files).toBeUndefined();
    expect(one && 'files' in one).toBe(false);
    expect(
      (await publishedArtifact(registry, 'Router', '2.0.0'))?.files
    ).toEqual(V2);
  });
});
