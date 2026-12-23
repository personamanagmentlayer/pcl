/**
 * Account administration in the registry (ADR-065): listing and deleting an
 * account, for an administrator only, with the artefacts naming the deleted
 * account moved or cleared rather than left pointing at an id nobody holds.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Artifact } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const HASH = '$2b$12$abcdefghijklmnopqrstuuWjQ0hD1jGx7a7d2n6Ff5Pq4k3J2';

function persona(name: string, published = false) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published,
    deleted: false,
  };
}

describe('RegistryManager account administration (ADR-065)', () => {
  let backend: MemoryBackend;
  let admin: RegistryManager;
  let asAda: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    admin = new RegistryManager({
      backend,
      principal: { id: 'local:ops', admin: true },
    });
    asAda = admin.withPrincipal({ id: 'user_ada' });
    for (const [id, username] of [
      ['user_ada', 'ada'],
      ['user_bob', 'bob'],
      ['user_cid', 'cid'],
    ]) {
      const created = await backend.createAccount({
        id,
        username,
        email: `${username}@x.test`,
        passwordHash: HASH,
        roles: ['user'],
      });
      if (!created.ok) throw new Error(created.error.message);
    }
  });

  async function owned(name: string, overrides: Partial<Artifact> = {}) {
    const created = await asAda.create({ ...persona(name), ...overrides });
    if (!created.ok) throw new Error(created.error.message);
    return created.value;
  }

  it('lists accounts for an administrator, never with a password hash', async () => {
    const listed = await admin.listAccounts();
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value.map((a) => a.username).sort()).toEqual([
      'ada',
      'bob',
      'cid',
    ]);
    for (const account of listed.value) {
      expect('passwordHash' in account).toBe(false);
    }
  });

  it('refuses both operations to a principal that is not an administrator', async () => {
    const listed = await asAda.listAccounts();
    expect(!listed.ok && listed.error.code).toBe('FORBIDDEN');
    const deleted = await asAda.deleteAccount('user_bob');
    expect(!deleted.ok && deleted.error.code).toBe('FORBIDDEN');
    const still = await backend.readAccount('user_bob');
    expect(still.ok && still.value?.id).toBe('user_bob');
  });

  it('deletes an account that owns nothing, removing its grants elsewhere', async () => {
    const shared = await owned('Shared');
    await asAda.setAccess(shared.id, {
      owner: 'user_ada',
      editors: ['user_bob'],
      viewers: ['user_cid'],
    });
    const deleted = await admin.deleteAccount('user_bob');
    expect(deleted).toEqual({
      ok: true,
      value: { reassigned: 0, ungranted: 1, orphaned: 0 },
    });
    const gone = await backend.readAccount('user_bob');
    expect(gone.ok && gone.value).toBeNull();
    const after = await backend.read(shared.id);
    expect(after.ok && after.value?.access).toEqual({
      owner: 'user_ada',
      editors: [],
      viewers: ['user_cid'],
    });
  });

  it('refuses to delete an account that owns artifacts without a target, changing nothing', async () => {
    const draft = await owned('Draft');
    const refused = await admin.deleteAccount('user_ada');
    expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
    expect(!refused.ok && refused.error.message).toContain('owns 1 artifact');
    const still = await backend.readAccount('user_ada');
    expect(still.ok && still.value?.id).toBe('user_ada');
    const kept = await backend.read(draft.id);
    expect(kept.ok && kept.value?.access?.owner).toBe('user_ada');
  });

  it('moves every owned artifact, deleted ones included, to the target, without a second role for it', async () => {
    const live = await owned('Live');
    await asAda.setAccess(live.id, {
      owner: 'user_ada',
      editors: ['user_bob'],
      viewers: ['user_cid'],
    });
    const binned = await owned('Binned');
    await asAda.delete(binned.id);

    const deleted = await admin.deleteAccount('user_ada', {
      reassignTo: 'user_bob',
    });
    expect(deleted).toEqual({
      ok: true,
      value: { reassigned: 2, ungranted: 0, orphaned: 0 },
    });
    const moved = await backend.read(live.id);
    expect(moved.ok && moved.value?.access).toEqual({
      owner: 'user_bob',
      editors: [],
      viewers: ['user_cid'],
    });
    const movedBinned = await backend.read(binned.id);
    expect(movedBinned.ok && movedBinned.value?.access?.owner).toBe('user_bob');
    // The new owner acts on it at once.
    const asBob = admin.withPrincipal({ id: 'user_bob' });
    expect(
      (await asBob.update(live.id, { source: 'persona Live2 {}' })).ok
    ).toBe(true);
  });

  it('refuses a target that is the account itself or no account', async () => {
    await owned('Draft');
    const self = await admin.deleteAccount('user_ada', {
      reassignTo: 'user_ada',
    });
    expect(!self.ok && self.error.code).toBe('VALIDATION_ERROR');
    const nobody = await admin.deleteAccount('user_ada', {
      reassignTo: 'user_nobody',
    });
    expect(!nobody.ok && nobody.error.code).toBe('NOT_FOUND');
    const missing = await admin.deleteAccount('user_nobody');
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
  });

  it.each([
    [undefined, { reassigned: 0, ungranted: 0, orphaned: 1 }, 'user_cid'],
    ['user_bob', { reassigned: 1, ungranted: 0, orphaned: 0 }, 'user_bob'],
  ] as const)(
    'handles an artifact created while the account was being deleted (target %s)',
    async (reassignTo, counts, owner) => {
      // A server still serving the account adds one between scan and deletion.
      const original = backend.deleteAccount.bind(backend);
      let lateId = '';
      backend.deleteAccount = async (id: string) => {
        const late = await backend.create({
          ...persona('Late'),
          access: { owner: id, editors: [], viewers: [] },
        });
        if (late.ok) lateId = late.value.id;
        return original(id);
      };
      const deleted = await admin.deleteAccount(
        'user_cid',
        reassignTo === undefined ? {} : { reassignTo }
      );
      expect(deleted).toEqual({ ok: true, value: counts });
      const late = await backend.read(lateId);
      expect(late.ok && late.value?.access?.owner).toBe(owner);
    }
  );

  it('sweeps what still names an id whose account is already gone', async () => {
    const left = await owned('Left behind');
    // Erased by its holder: the account is gone, its artifact is not.
    expect((await backend.deleteAccount('user_ada')).ok).toBe(true);

    const refused = await admin.deleteAccount('user_ada');
    expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
    const swept = await admin.deleteAccount('user_ada', {
      reassignTo: 'user_bob',
    });
    expect(swept).toEqual({
      ok: true,
      value: { reassigned: 1, ungranted: 0, orphaned: 0 },
    });
    const moved = await backend.read(left.id);
    expect(moved.ok && moved.value?.access?.owner).toBe('user_bob');
    const again = await admin.deleteAccount('user_ada', {
      reassignTo: 'user_bob',
    });
    expect(!again.ok && again.error.code).toBe('NOT_FOUND');
  });

  it('removes the stars an already-erased id left, when swept', async () => {
    const draft = await owned('Starred', { published: true });
    // Stars of ids with no account any more: what an erasure left before the
    // backends removed stars with the account.
    await backend.setStar(draft.id, 'user_old', true);
    await backend.setStar(draft.id, 'user_cid', true);
    const swept = await admin.deleteAccount('user_old');
    expect(!swept.ok && swept.error.code).toBe('NOT_FOUND');
    const after = await backend.read(draft.id);
    expect(after.ok && after.value?.stats.stars).toBe(1);
    const deleted = await admin.deleteAccount('user_cid');
    expect(deleted.ok).toBe(true);
    const none = await backend.read(draft.id);
    expect(none.ok && none.value?.stats.stars).toBe(0);
  });

  it('deletes the sessions of the deleted account', async () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    await backend.saveSession(
      {
        digest,
        accountId: 'user_cid',
        expiresAt: new Date(Date.now() + 60_000),
      },
      { now: new Date(), keep: 5 }
    );
    expect((await admin.deleteAccount('user_cid')).ok).toBe(true);
    const taken = await backend.takeSession(digest, new Date());
    expect(taken.ok && taken.value).toBeNull();
  });
});
