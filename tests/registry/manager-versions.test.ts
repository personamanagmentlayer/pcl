/**
 * Versions recorded by `RegistryManager`.
 *
 * Nothing in `src/` called `createVersion`: every backend could store versions
 * and none was ever written, so `pcl registry info --artifact-version` and the
 * version history were unreachable. A version is now recorded, as an
 * immutable snapshot of its source, whenever it is published.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { JSONFileBackend } from '../../src/registry/backends/json-file';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Artifact, IBackend } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function draft(version = '1.0.0', source = 'persona Analyst {}') {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name: 'Analyst', version, tags: [] },
    source,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

const backends: Record<string, () => Promise<IBackend>> = {
  memory: async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    return backend;
  },
  'json-file': async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-versions-'));
    const backend = new JSONFileBackend({ filePath: join(dir, 'r.json') });
    await backend.connect();
    return backend;
  },
};

describe.each(Object.entries(backends))('versions over %s', (_name, open) => {
  let manager: RegistryManager;
  let artifact: Artifact;

  beforeEach(async () => {
    manager = new RegistryManager({
      backend: await open(),
      principal: { id: 'user:ada' },
    });
    const created = await manager.create(draft());
    if (!created.ok) throw new Error(created.error.message);
    artifact = created.value;
  });

  it('records nothing for a draft, and the published version on publish', async () => {
    const before = await manager.listVersions(artifact.id);
    expect(before.ok && before.value).toEqual([]);

    expect((await manager.publish(artifact.id, '1.0.0')).ok).toBe(true);
    const after = await manager.listVersions(artifact.id);
    if (!after.ok) throw new Error(after.error.message);
    expect(after.value.map((v) => [v.version, v.source, v.published])).toEqual([
      ['1.0.0', 'persona Analyst {}', true],
    ]);
  });

  it('records the version when an artefact is created published', async () => {
    const created = await manager.create({
      ...draft(),
      metadata: { name: 'Other', version: '2.0.0', tags: [] },
      published: true,
    });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.value.published).toBe(true);
    const version = await manager.getVersion(created.value.id, '2.0.0');
    expect(version.ok && version.value?.source).toBe('persona Analyst {}');
  });

  it('publishes and records each new version of a published artefact', async () => {
    await manager.publish(artifact.id, '1.0.0');
    const bumped = await manager.update(artifact.id, {
      source: 'persona Analyst { intent: "two" }',
      metadata: { version: '1.1.0' },
    });
    if (!bumped.ok) throw new Error(bumped.error.message);
    expect(bumped.value.published).toBe(true);

    const history = await manager.listVersions(artifact.id);
    if (!history.ok) throw new Error(history.error.message);
    expect(history.value.map((v) => v.version)).toEqual(['1.1.0', '1.0.0']);
    const old = await manager.getVersion(artifact.id, '1.0.0');
    expect(old.ok && old.value?.source).toBe('persona Analyst {}');
  });

  it('refuses to change the source of a published version', async () => {
    await manager.publish(artifact.id, '1.0.0');
    const rewritten = await manager.update(artifact.id, {
      source: 'persona Analyst { intent: "changed" }',
    });
    expect(!rewritten.ok && rewritten.error.code).toBe('VALIDATION_ERROR');
    const stored = await manager.read(artifact.id);
    expect(stored.ok && stored.value?.source).toBe('persona Analyst {}');
  });

  it('lets a draft change freely, and records only what is published', async () => {
    const edited = await manager.update(artifact.id, {
      source: 'persona Analyst { intent: "draft two" }',
    });
    expect(edited.ok).toBe(true);
    const bumped = await manager.update(artifact.id, {
      metadata: { version: '1.5.0' },
    });
    expect(bumped.ok && bumped.value.published).toBe(false);
    expect((await manager.listVersions(artifact.id)).ok).toBe(true);
    const none = await manager.listVersions(artifact.id);
    expect(none.ok && none.value).toEqual([]);
  });

  it('never reuses a version number with other source', async () => {
    await manager.publish(artifact.id, '1.0.0');
    await manager.update(artifact.id, {
      source: 'persona Analyst { intent: "two" }',
      metadata: { version: '1.1.0' },
    });
    // Yanked, then edited back to the first number with new content.
    await manager.update(artifact.id, { published: false });
    const reused = await manager.update(artifact.id, {
      source: 'persona Analyst { intent: "three" }',
      metadata: { version: '1.0.0' },
    });
    expect(!reused.ok && reused.error.code).toBe('DUPLICATE');
  });

  it('publishes again idempotently while the source is the one recorded', async () => {
    expect((await manager.publish(artifact.id, '1.0.0')).ok).toBe(true);
    expect((await manager.publish(artifact.id, '1.0.0')).ok).toBe(true);
    const history = await manager.listVersions(artifact.id);
    expect(history.ok && history.value).toHaveLength(1);
  });

  it('refuses to publish a version number the artefact is not at', async () => {
    const wrong = await manager.publish(artifact.id, '9.9.9');
    expect(!wrong.ok && wrong.error.code).toBe('VALIDATION_ERROR');
  });
});
