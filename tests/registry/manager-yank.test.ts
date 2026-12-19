/**
 * Version yank in the registry itself (ADR-065).
 *
 * A yank withdraws a published version from new installs without erasing it:
 * its source stays readable at its number, and only who may publish — owner
 * and editors — may yank or withdraw a yank. Decided by `RegistryManager`, so
 * the CLI and the HTTP API meet the same rule.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { MemoryCache } from '../../src/registry/cache/memory-cache';
import type { Artifact, Principal } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const ADA: Principal = { id: 'user:ada' };
const BOB: Principal = { id: 'user:bob' };
const VIC: Principal = { id: 'user:vic' };
const EVE: Principal = { id: 'user:eve' };

function persona(name: string, published: boolean) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published,
    deleted: false,
  };
}

describe('RegistryManager yank (ADR-065)', () => {
  let backend: MemoryBackend;
  let asAda: RegistryManager;
  let asBob: RegistryManager;
  let asVic: RegistryManager;
  let asEve: RegistryManager;
  let shared: Artifact;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    asAda = new RegistryManager({
      backend,
      principal: ADA,
      cache: new MemoryCache({ maxSize: 100 }),
    });
    asBob = asAda.withPrincipal(BOB);
    asVic = asAda.withPrincipal(VIC);
    asEve = asAda.withPrincipal(EVE);

    const created = await asAda.create(persona('Shared', true));
    if (!created.ok) throw new Error(created.error.message);
    const access = await asAda.setAccess(created.value.id, {
      owner: ADA.id,
      editors: [BOB.id],
      viewers: [VIC.id],
    });
    if (!access.ok) throw new Error(access.error.message);
    shared = access.value;
  });

  it('lets the owner yank with a reason, keeping the source readable', async () => {
    const yanked = await asAda.yank(shared.id, '1.0.0', 'leaks a credential');
    if (!yanked.ok) throw new Error(yanked.error.message);
    expect(yanked.value).toMatchObject({
      version: '1.0.0',
      source: 'persona Shared {}',
      published: true,
      yanked: true,
      yankReason: 'leaks a credential',
    });
    expect(yanked.value.yankedAt).toBeInstanceOf(Date);

    // Anyone who may read it still reads it at its exact number.
    const read = await asEve.getVersion(shared.id, '1.0.0');
    expect(read.ok && read.value?.source).toBe('persona Shared {}');
    expect(read.ok && read.value?.yanked).toBe(true);
  });

  it('lets an editor yank and withdraw a yank', async () => {
    const yanked = await asBob.yank(shared.id, '1.0.0');
    expect(yanked.ok && yanked.value.yanked).toBe(true);
    expect(yanked.ok && yanked.value.yankReason).toBeUndefined();
    const withdrawn = await asBob.unyank(shared.id, '1.0.0');
    expect(withdrawn.ok && withdrawn.value.yanked).toBe(false);
  });

  it('refuses a viewer and a stranger with FORBIDDEN on a published artefact (BFLA)', async () => {
    for (const attempt of [
      asVic.yank(shared.id, '1.0.0'),
      asEve.yank(shared.id, '1.0.0'),
      asVic.unyank(shared.id, '1.0.0'),
      asEve.unyank(shared.id, '1.0.0'),
    ]) {
      const result = await attempt;
      expect(!result.ok && result.error.code).toBe('FORBIDDEN');
    }
    const untouched = await backend.getVersion(shared.id, '1.0.0');
    expect(untouched.ok && untouched.value?.yanked).toBe(false);
  });

  it('answers NOT_FOUND to a stranger on an artefact it cannot read (BOLA)', async () => {
    const draft = await asAda.create(persona('Draft', false));
    if (!draft.ok) throw new Error(draft.error.message);
    const result = await asEve.yank(draft.value.id, '1.0.0');
    expect(!result.ok && result.error.code).toBe('NOT_FOUND');
  });

  it('answers NOT_FOUND for a version that is not recorded', async () => {
    const result = await asAda.yank(shared.id, '9.9.9');
    expect(!result.ok && result.error.code).toBe('NOT_FOUND');
  });

  it('refuses to yank an unpublished record', async () => {
    const recorded = await backend.createVersion({
      artifactId: shared.id,
      version: '0.9.0',
      source: 'persona Imported {}',
      published: false,
    });
    if (!recorded.ok) throw new Error(recorded.error.message);
    const result = await asAda.yank(shared.id, '0.9.0');
    expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a yank on a deleted artefact', async () => {
    await asAda.delete(shared.id);
    const result = await asAda.yank(shared.id, '1.0.0');
    expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a reason carrying a terminal escape, an empty one, or a long one', async () => {
    for (const reason of [
      '\u001b]8;;http://evil\u0007x',
      '   ',
      'x'.repeat(501),
    ]) {
      const result = await asAda.yank(shared.id, '1.0.0', reason);
      expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('keeps when a version was first yanked and replaces the reason', async () => {
    const first = await asAda.yank(shared.id, '1.0.0', 'first');
    if (!first.ok) throw new Error(first.error.message);
    const second = await asAda.yank(shared.id, '1.0.0', 'second');
    if (!second.ok) throw new Error(second.error.message);
    expect(second.value.yankReason).toBe('second');
    expect(second.value.yankedAt?.getTime()).toBe(
      first.value.yankedAt?.getTime()
    );
  });

  it('withdraws a yank as a no-op on a version that is not yanked', async () => {
    const result = await asAda.unyank(shared.id, '1.0.0');
    expect(result.ok && result.value.yanked).toBe(false);
  });

  it('drops cached pages filtered on yanked when a version is yanked', async () => {
    const query = {
      filter: { yanked: false, deleted: false },
      pagination: { offset: 0, limit: 10 },
    };
    const before = await asEve.find(query);
    expect(before.ok && before.value.map((a) => a.id)).toEqual([shared.id]);

    await asAda.yank(shared.id, '1.0.0');
    const after = await asEve.find(query);
    expect(after.ok && after.value).toEqual([]);

    await asAda.unyank(shared.id, '1.0.0');
    const restored = await asEve.find(query);
    expect(restored.ok && restored.value.map((a) => a.id)).toEqual([shared.id]);
  });

  it('does not unyank by publishing the same version again', async () => {
    await asAda.yank(shared.id, '1.0.0', 'bad');
    const republished = await asAda.publish(shared.id, '1.0.0');
    expect(republished.ok).toBe(true);
    const read = await backend.getVersion(shared.id, '1.0.0');
    expect(read.ok && read.value?.yanked).toBe(true);
  });
});
