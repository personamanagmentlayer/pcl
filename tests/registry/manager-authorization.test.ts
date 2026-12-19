/**
 * Object-level authorization in the registry itself (ADR-059).
 *
 * Every refusal here is decided by `RegistryManager`, not by a route: a host
 * that reaches the manager by any path — the HTTP API, the session's
 * `registry` commands, a library caller — meets the same check.
 *
 * BOLA: a principal names an artefact that is not its own. BFLA: a principal
 * calls a function its role does not grant (a viewer updating, an editor
 * purging or sharing).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { MemoryCache } from '../../src/registry/cache/memory-cache';
import type { Artifact, Principal } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const ADA: Principal = { id: 'user:ada' };
const BOB: Principal = { id: 'user:bob' };
const EVE: Principal = { id: 'user:eve' };
const ADMIN: Principal = { id: 'ops:root', admin: true };

function draft(name: string, overrides: Partial<Artifact> = {}) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
  };
}

describe('RegistryManager object authorization', () => {
  let backend: MemoryBackend;
  let asAda: RegistryManager;
  let asBob: RegistryManager;
  let asEve: RegistryManager;
  let secret: Artifact;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    asAda = new RegistryManager({
      backend,
      principal: ADA,
      cache: new MemoryCache({ maxSize: 100 }),
    });
    asBob = asAda.withPrincipal(BOB);
    asEve = asAda.withPrincipal(EVE);

    const created = await asAda.create(draft('Secret'));
    if (!created.ok) throw new Error(created.error.message);
    secret = created.value;
  });

  it('makes the creator the owner', () => {
    expect(secret.access).toEqual({ owner: ADA.id, editors: [], viewers: [] });
  });

  it('refuses to create an artefact owned by someone else', async () => {
    const forged = await asEve.create(
      draft('Forged', { access: { owner: ADA.id, editors: [], viewers: [] } })
    );
    expect(!forged.ok && forged.error.code).toBe('FORBIDDEN');
  });

  describe('BOLA — naming an artefact that is not yours', () => {
    it('reads another principal’s draft as absent', async () => {
      const read = await asEve.read(secret.id);
      expect(read.ok && read.value).toBeNull();
      const bySlug = await asEve.readBySlug('secret');
      expect(bySlug.ok && bySlug.value).toBeNull();
    });

    it('answers NOT_FOUND, not FORBIDDEN, to a write on an artefact it cannot see', async () => {
      for (const attempt of [
        asEve.update(secret.id, { source: 'persona Hijacked {}' }),
        asEve.restore(secret.id),
        asEve.setAccess(secret.id, { owner: EVE.id, editors: [], viewers: [] }),
      ]) {
        const result = await attempt;
        expect(!result.ok && result.error.code).toBe('NOT_FOUND');
      }
      const published = await asEve.publish(secret.id, '1.0.0');
      expect(!published.ok && published.error.code).toBe('NOT_FOUND');
    });

    it('treats a delete or purge of an invisible artefact as a no-op and leaves it', async () => {
      expect(await asEve.delete(secret.id)).toEqual({ ok: true, value: false });
      expect(await asEve.purge(secret.id)).toEqual({ ok: true, value: false });
      const still = await backend.read(secret.id);
      expect(still.ok && still.value?.deleted).toBe(false);
    });

    it('lists, counts and searches only what the principal may read', async () => {
      await asEve.create(draft('Mine'));
      const found = await asEve.find({ pagination: { offset: 0, limit: 50 } });
      expect(found.ok && found.value.map((a) => a.metadata.name)).toEqual([
        'Mine',
      ]);
      const counted = await asEve.count({});
      expect(counted.ok && counted.value).toBe(1);
      const searched = await asEve.search({ query: 'secret' });
      expect(searched.ok && searched.value).toEqual([]);
    });

    it('refuses to query what another principal can read', async () => {
      const probe = await asEve.find({ filter: { readableBy: ADA.id } });
      expect(!probe.ok && probe.error.code).toBe('FORBIDDEN');
    });

    it('does not let a cached page of one principal answer another', async () => {
      const page = { pagination: { offset: 0, limit: 10 } };
      const adas = await asAda.find(page);
      expect(adas.ok && adas.value).toHaveLength(1);
      const eves = await asEve.find(page);
      expect(eves.ok && eves.value).toEqual([]);
    });

    it('hides the versions of a deleted artefact from a stranger', async () => {
      expect((await asAda.publish(secret.id, '1.0.0')).ok).toBe(true);
      const visible = await asEve.listVersions(secret.id);
      expect(visible.ok && visible.value.map((v) => v.version)).toEqual([
        '1.0.0',
      ]);
      expect((await asAda.delete(secret.id)).ok).toBe(true);
      const hidden = await asEve.listVersions(secret.id);
      expect(hidden.ok && hidden.value).toEqual([]);
    });
  });

  describe('BFLA — a function the role does not grant', () => {
    beforeEach(async () => {
      const shared = await asAda.setAccess(secret.id, {
        owner: ADA.id,
        editors: [BOB.id],
        viewers: [EVE.id],
      });
      if (!shared.ok) throw new Error(shared.error.message);
    });

    it('lets a viewer read but not update, publish or delete', async () => {
      const read = await asEve.read(secret.id);
      expect(read.ok && read.value?.id).toBe(secret.id);
      for (const [name, attempt] of [
        ['update', asEve.update(secret.id, { metadata: { description: 'x' } })],
        ['publish', asEve.publish(secret.id, '1.0.0')],
        ['delete', asEve.delete(secret.id)],
      ] as const) {
        const result = await attempt;
        expect(!result.ok && result.error.code, name).toBe('FORBIDDEN');
      }
    });

    it('lets an editor update and publish but not delete, purge, restore or share', async () => {
      const updated = await asBob.update(secret.id, {
        metadata: { description: 'edited' },
      });
      expect(updated.ok).toBe(true);
      expect((await asBob.publish(secret.id, '1.0.0')).ok).toBe(true);

      for (const [name, attempt] of [
        ['delete', asBob.delete(secret.id)],
        ['purge', asBob.purge(secret.id)],
        ['restore', asBob.restore(secret.id)],
        [
          'share',
          asBob.setAccess(secret.id, {
            owner: BOB.id,
            editors: [],
            viewers: [],
          }),
        ],
      ] as const) {
        const result = await attempt;
        expect(!result.ok && result.error.code, name).toBe('FORBIDDEN');
      }
    });

    it('refuses an access change smuggled through update()', async () => {
      const smuggled = await asBob.update(secret.id, {
        access: { owner: BOB.id, editors: [], viewers: [] },
      });
      expect(!smuggled.ok && smuggled.error.code).toBe('VALIDATION_ERROR');
      const stored = await backend.read(secret.id);
      expect(stored.ok && stored.value?.access?.owner).toBe(ADA.id);
    });

    it('lets the owner hand ownership over, after which the old owner is a stranger', async () => {
      const handed = await asAda.setAccess(secret.id, {
        owner: BOB.id,
        editors: [],
        viewers: [],
      });
      expect(handed.ok).toBe(true);
      const read = await asAda.read(secret.id);
      expect(read.ok && read.value).toBeNull();
    });

    it('refuses an access list that cannot be enforced', async () => {
      const twoRoles = await asAda.setAccess(secret.id, {
        owner: ADA.id,
        editors: [BOB.id],
        viewers: [BOB.id],
      });
      expect(!twoRoles.ok && twoRoles.error.code).toBe('VALIDATION_ERROR');
      const noOwner = await asAda.setAccess(secret.id, {
        owner: ' ',
        editors: [],
        viewers: [],
      });
      expect(!noOwner.ok && noOwner.error.code).toBe('VALIDATION_ERROR');
    });
  });

  it('decides on the stored access list, not on a cached copy', async () => {
    const shared = await asAda.setAccess(secret.id, {
      owner: ADA.id,
      editors: [BOB.id],
      viewers: [],
    });
    if (!shared.ok) throw new Error(shared.error.message);
    expect((await asBob.read(secret.id)).ok).toBe(true);

    // Revoked behind the manager's back (another process sharing the store).
    await backend.update(secret.id, {
      access: { owner: ADA.id, editors: [], viewers: [] },
    });
    const refused = await asBob.update(secret.id, {
      metadata: { description: 'x' },
    });
    expect(!refused.ok && refused.error.code).toBe('NOT_FOUND');
  });

  it('gives an unowned (pre-ADR-059) artefact to administrators only', async () => {
    const legacy = await backend.create(draft('Legacy', { published: true }));
    if (!legacy.ok) throw new Error(legacy.error.message);
    const read = await asEve.read(legacy.value.id);
    expect(read.ok && read.value?.id).toBe(legacy.value.id);
    const write = await asEve.update(legacy.value.id, {
      metadata: { description: 'x' },
    });
    expect(!write.ok && write.error.code).toBe('FORBIDDEN');

    const asAdmin = asAda.withPrincipal(ADMIN);
    const adminWrite = await asAdmin.update(legacy.value.id, {
      metadata: { description: 'x' },
    });
    expect(adminWrite.ok).toBe(true);
  });

  it('shows unpublished version records to members only, even when the head is public', async () => {
    expect((await asAda.publish(secret.id, '1.0.0')).ok).toBe(true);
    // An unpublished record, as an import writes one.
    await backend.createVersion({
      artifactId: secret.id,
      version: '0.9.0',
      source: 'persona Secret { intent: "draft" }',
      published: false,
    });
    const stranger = await asEve.listVersions(secret.id);
    expect(stranger.ok && stranger.value.map((v) => v.version)).toEqual([
      '1.0.0',
    ]);
    const hidden = await asEve.getVersion(secret.id, '0.9.0');
    expect(hidden.ok && hidden.value).toBeNull();
    const owner = await asAda.listVersions(secret.id);
    expect(owner.ok && owner.value.map((v) => v.version)).toEqual([
      '1.0.0',
      '0.9.0',
    ]);
  });

  it('refuses a caller-chosen id, since identities belong to the registry', async () => {
    const chosen = await asEve.create({
      ...draft('Chosen'),
      id: secret.id,
    } as unknown as ReturnType<typeof draft>);
    expect(!chosen.ok && chosen.error.code).toBe('VALIDATION_ERROR');
    const still = await backend.read(secret.id);
    expect(still.ok && still.value?.metadata.name).toBe('Secret');
  });

  it('refuses a manager built without a principal', () => {
    expect(
      () =>
        new RegistryManager({
          backend,
          principal: { id: '' },
        })
    ).toThrow(/principal/);
  });

  it('restores a soft-deleted artefact for its owner, and refuses a taken slug', async () => {
    expect((await asAda.delete(secret.id)).ok).toBe(true);
    const twin = await asAda.create(draft('Secret'));
    if (!twin.ok) throw new Error(twin.error.message);

    const blocked = await asAda.restore(secret.id);
    expect(!blocked.ok && blocked.error.code).toBe('DUPLICATE');

    expect((await asAda.purge(twin.value.id)).ok).toBe(true);
    const restored = await asAda.restore(secret.id);
    expect(restored.ok && restored.value.deleted).toBe(false);
  });
});
