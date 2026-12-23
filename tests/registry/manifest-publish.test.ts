/**
 * ADR-077 on the registry side: a manifest is validated when written, frozen
 * with the version that publishes it (C1), read by installs from that
 * snapshot only (C2), and a version is published only when everything it
 * names is published (D3, C3).
 */

import { MemoryBackend } from '../../src/registry/backends/memory';
import {
  ArtifactType,
  type Artifact,
  type PackageManifest,
} from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { registryVersionSource } from '../../src/cli/registry-version-source';

async function registry(): Promise<{
  manager: RegistryManager;
  backend: MemoryBackend;
}> {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    backend,
    principal: { id: 'local:ada', admin: true },
  });
  return { manager, backend };
}

function draft(
  name: string,
  version: string,
  manifest?: PackageManifest
): Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, slug: name, version, tags: [] },
    source: `persona P${name.replace(/[^a-z0-9]/gi, '')} {}`,
    ...(manifest !== undefined && { manifest }),
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

async function created(
  manager: RegistryManager,
  input: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
): Promise<Artifact> {
  const result = await manager.create(input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function published(
  manager: RegistryManager,
  name: string,
  version: string,
  manifest?: PackageManifest
): Promise<Artifact> {
  const artifact = await created(manager, draft(name, version, manifest));
  const done = await manager.publish(artifact.id, version);
  if (!done.ok) throw new Error(done.error.message);
  return artifact;
}

describe('the manifest is validated when written (D1)', () => {
  it('refuses a malformed manifest on create and on update', async () => {
    const { manager } = await registry();
    const refused = await manager.create(
      draft('app', '1.0.0', { dependencies: { lib: 'not a range' } })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain('Invalid manifest');
      expect(refused.error.message).toContain('not a range');
    }

    const app = await created(manager, draft('app', '1.0.0'));
    const self = await manager.update(app.id, {
      manifest: { dependencies: { APP: '^1.0.0' } },
    });
    expect(self.ok).toBe(false);
    if (!self.ok) {
      expect(self.error.message).toContain('names the artifact itself');
    }
  });

  it('stores a manifest that declares nothing as none, on the head', async () => {
    const { manager } = await registry();
    const app = await created(
      manager,
      draft('app', '1.0.0', { dependencies: {}, peerDependencies: {} })
    );
    expect('manifest' in app).toBe(false);
  });
});

describe('a version is published only when its requirements are (D3, C3)', () => {
  it('refuses a dependency that exists only as a draft', async () => {
    const { manager } = await registry();
    await created(manager, draft('lib', '1.0.0'));
    const app = await created(
      manager,
      draft('app', '1.0.0', { dependencies: { lib: '^1.0.0' } })
    );

    const refused = await manager.publish(app.id, '1.0.0');
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain(
        'the dependency "lib" ^1.0.0 is satisfied by no published version (none is published, or every one is yanked)'
      );
    }
    const versions = await manager.listVersions(app.id);
    expect(versions.ok && versions.value).toEqual([]);
  });

  it('refuses a dependency whose only published version is yanked', async () => {
    const { manager } = await registry();
    const lib = await published(manager, 'lib', '1.0.0');
    const yanked = await manager.yank(lib.id, '1.0.0', 'broken');
    expect(yanked.ok).toBe(true);
    const app = await created(
      manager,
      draft('app', '1.0.0', { peerDependencies: { lib: '1.0.0' } })
    );

    const refused = await manager.publish(app.id, '1.0.0');
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain(
        'the peer dependency "lib" 1.0.0 is satisfied by no published version'
      );
    }
  });

  it('refuses a dependency nothing publishes, and one no published version satisfies', async () => {
    const { manager } = await registry();
    await published(manager, 'lib', '1.2.0');
    const app = await created(
      manager,
      draft('app', '1.0.0', {
        dependencies: { missing: '*', lib: '^2.0.0' },
      })
    );

    const refused = await manager.publish(app.id, '1.0.0');
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain(
        'the dependency "missing" * is satisfied by no published version (no published artifact of that name)'
      );
      expect(refused.error.message).toContain(
        'the dependency "lib" ^2.0.0 is satisfied by no published version (published: 1.2.0)'
      );
    }
  });

  it('publishes when every requirement has a published version, by name or slug', async () => {
    const { manager } = await registry();
    await published(manager, 'lib', '1.2.0');
    const app = await created(
      manager,
      draft('app', '1.0.0', {
        dependencies: { LIB: '^1.0.0' },
      })
    );

    const done = await manager.publish(app.id, '1.0.0');
    expect(done.ok).toBe(true);
    const versions = await manager.listVersions(app.id);
    expect(versions.ok && versions.value[0]?.manifest).toEqual({
      dependencies: { LIB: '^1.0.0' },
    });
  });

  it('applies the same check to a create that publishes', async () => {
    const { manager } = await registry();
    const refused = await manager.create({
      ...draft('app', '1.0.0', { dependencies: { lib: '1.0.0' } }),
      published: true,
    });
    expect(refused.ok).toBe(false);
  });
});

describe('the manifest is frozen with its version (C1)', () => {
  it('records {} for a version that declares nothing — absent is only "before ADR-077"', async () => {
    const { manager } = await registry();
    const app = await published(manager, 'app', '1.0.0');
    const versions = await manager.listVersions(app.id);
    expect(versions.ok && versions.value[0]?.manifest).toEqual({});
  });

  it('refuses to change the manifest of a published version without a new number', async () => {
    const { manager } = await registry();
    await published(manager, 'lib', '1.0.0');
    const app = await published(manager, 'app', '1.0.0');

    const changed = await manager.update(app.id, {
      manifest: { dependencies: { lib: '1.0.0' } },
    });
    expect(changed.ok).toBe(false);
    if (!changed.ok) {
      expect(changed.error.message).toContain('is published and cannot change');
    }

    const next = await manager.update(app.id, {
      metadata: { version: '1.1.0' },
      manifest: { dependencies: { lib: '1.0.0' } },
    });
    expect(next.ok).toBe(true);
    const versions = await manager.listVersions(app.id);
    const byNumber = new Map(
      (versions.ok ? versions.value : []).map((v) => [v.version, v.manifest])
    );
    expect(byNumber.get('1.0.0')).toEqual({});
    expect(byNumber.get('1.1.0')).toEqual({ dependencies: { lib: '1.0.0' } });
  });
});

describe('installs read the snapshot, never the head (C2)', () => {
  it('manifestOf returns what the version was published with', async () => {
    const { manager } = await registry();
    await published(manager, 'a', '1.0.0');
    await published(manager, 'b', '1.0.0');
    const x = await published(manager, 'x', '1.0.0', {
      dependencies: { a: '^1.0.0' },
    });
    // The head moves on to a draft of 1.1.0 that names another dependency.
    const moved = await manager.update(x.id, {
      metadata: { version: '1.1.0' },
      manifest: { dependencies: { b: '^1.0.0' } },
      published: false,
    });
    expect(moved.ok).toBe(true);

    const source = registryVersionSource(manager);
    expect(await source.manifestOf!('x', '1.0.0')).toEqual({
      dependencies: { a: '^1.0.0' },
    });
    // A draft's manifest is never read, even when drafts are installable.
    const dev = registryVersionSource(manager, { includeUnpublished: true });
    expect(await dev.manifestOf!('x', '1.1.0')).toBeNull();
  });

  it('manifestOf is null for a version recorded before ADR-077, {} for one that declares nothing', async () => {
    const { manager, backend } = await registry();
    const legacy = await created(manager, draft('legacy', '1.0.0'));
    // As a backend held it before ADR-077: a version with no manifest.
    const recorded = await backend.createVersion({
      artifactId: legacy.id,
      version: '1.0.0',
      source: legacy.source,
      published: true,
    });
    expect(recorded.ok).toBe(true);
    await backend.update(legacy.id, { published: true });
    await published(manager, 'plain', '1.0.0');

    const source = registryVersionSource(manager);
    expect(await source.manifestOf!('legacy', '1.0.0')).toBeNull();
    expect(await source.manifestOf!('plain', '1.0.0')).toEqual({});
  });
});
