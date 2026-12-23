/**
 * Scoped names and organisation ownership in the registry (ADR-079) — the
 * dependency-confusion fix.
 *
 * A name `@org/package/name` is created only by a member of `@org`; the first
 * creation under an organisation nobody holds claims it. Decided by
 * `RegistryManager`, for every principal — the CLI's administrator included
 * — so no path (CLI, HTTP, a host) publishes under an organisation it does
 * not control.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type { Artifact, Principal } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';

const ADA: Principal = { id: 'user_ada' };
const EVE: Principal = { id: 'user_eve' };
const BOB: Principal = { id: 'user_bob' };
const ROOT: Principal = { id: 'local:root', admin: true };

function skill(name: string, overrides: Partial<Artifact> = {}) {
  return {
    type: ArtifactType.SKILL,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `---\nname: x\n---\n${name}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
    ...overrides,
  };
}

describe('scoped names and organisations (ADR-079)', () => {
  let backend: MemoryBackend;
  let as: Record<'ada' | 'eve' | 'bob' | 'root', RegistryManager>;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    const base = new RegistryManager({ backend, principal: ROOT });
    as = {
      ada: base.withPrincipal(ADA),
      eve: base.withPrincipal(EVE),
      bob: base.withPrincipal(BOB),
      root: base,
    };
    // @acme belongs to ada.
    const acme = await as.ada.create(skill('@acme/tools/lint'));
    if (!acme.ok) throw new Error(acme.error.message);
  });

  describe('the dependency-confusion scenario', () => {
    it('refuses an account that does not own @acme, naming the organisation check', async () => {
      const refused = await as.eve.create(skill('@acme/tools/some-skill'));
      expect(!refused.ok && refused.error.code).toBe('FORBIDDEN');
      expect(!refused.ok && refused.error.message).toContain(
        'is not a member of organisation @acme'
      );
      const listed = await backend.find({});
      expect(
        listed.ok && listed.value.map((a) => a.metadata.name).sort()
      ).toEqual(['@acme/tools/lint']);
    });

    it('lets that account claim its own organisation, publish again under it, and refuses a third account', async () => {
      const first = await as.eve.create(skill('@eve/kit/some-skill'));
      expect(first.ok).toBe(true);
      const org = await backend.readOrg('eve');
      expect(org.ok && org.value?.members).toEqual([EVE.id]);

      const second = await as.eve.create(skill('@eve/kit/other-skill'));
      expect(second.ok).toBe(true);

      const third = await as.bob.create(skill('@eve/kit/squatted'));
      expect(!third.ok && third.error.code).toBe('FORBIDDEN');
      expect(!third.ok && third.error.message).toContain('@eve');
    });
  });

  it('gives a concurrently claimed organisation to exactly one claimant', async () => {
    const [eve, bob] = await Promise.all([
      as.eve.create(skill('@race/a/one')),
      as.bob.create(skill('@race/b/two')),
    ]);
    expect([eve.ok, bob.ok].filter(Boolean)).toHaveLength(1);
    const org = await backend.readOrg('race');
    expect(org.ok && org.value?.members).toHaveLength(1);
  });

  it('exempts no administrator: the CLI publishes only where it is a member', async () => {
    const refused = await as.root.create(skill('@acme/tools/root-made'));
    expect(!refused.ok && refused.error.code).toBe('FORBIDDEN');
  });

  it('keeps a scoped name unique: it is its slug', async () => {
    const all = await backend.find({});
    expect(all.ok && all.value[0]?.metadata.slug).toBe('@acme/tools/lint');
    const again = await as.ada.create(skill('@acme/tools/lint'));
    expect(!again.ok && again.error.code).toBe('DUPLICATE');
  });

  it('refuses a malformed scoped name, a foreign slug, and a slug posing as a scope', async () => {
    for (const name of [
      '@Acme/tools/x',
      '@acme/tools',
      '@acme/tools/x/y',
      '@acme//x',
      '@-acme/tools/x',
    ]) {
      const refused = await as.ada.create(skill(name));
      expect(!refused.ok && refused.error.code, name).toBe('VALIDATION_ERROR');
    }
    const foreignSlug = await as.ada.create(
      skill('@acme/tools/x', {
        metadata: {
          name: '@acme/tools/x',
          slug: 'acme-tools-x',
          version: '1.0.0',
          tags: [],
        },
      })
    );
    expect(!foreignSlug.ok && foreignSlug.error.code).toBe('VALIDATION_ERROR');
    const posing = await as.eve.create(
      skill('plain', {
        metadata: {
          name: 'plain',
          slug: '@acme/tools/x',
          version: '1.0.0',
          tags: [],
        },
      })
    );
    expect(!posing.ok && posing.error.code).toBe('VALIDATION_ERROR');
  });

  it('never renames into, out of, or within a scope', async () => {
    const plain = await as.eve.create(skill('plain'));
    if (!plain.ok) throw new Error(plain.error.message);
    const into = await as.eve.update(plain.value.id, {
      metadata: { name: '@acme/tools/stolen' },
    });
    expect(!into.ok && into.error.code).toBe('VALIDATION_ERROR');

    const lint = await as.ada.readBySlug('@acme/tools/lint');
    if (!lint.ok || !lint.value) throw new Error('lint not found');
    const out = await as.ada.update(lint.value.id, {
      metadata: { name: 'lint' },
    });
    expect(!out.ok && out.error.code).toBe('VALIDATION_ERROR');
  });

  describe('publishing a new version is a publish in the organisation', () => {
    let lintId: string;
    beforeEach(async () => {
      const lint = await as.ada.readBySlug('@acme/tools/lint');
      if (!lint.ok || !lint.value) throw new Error('lint not found');
      lintId = lint.value.id;
    });

    it('lets a member publish a new version', async () => {
      const bumped = await as.ada.update(lintId, {
        metadata: { version: '1.1.0' },
        source: 'new source',
      });
      expect(bumped.ok).toBe(true);
    });

    it('refuses an administrator who is not a member, even though the access list would let it', async () => {
      const bumped = await as.root.update(lintId, {
        metadata: { version: '1.1.0' },
        source: 'hijacked',
      });
      expect(!bumped.ok && bumped.error.code).toBe('FORBIDDEN');
      const kept = await backend.read(lintId);
      expect(kept.ok && kept.value?.metadata.version).toBe('1.0.0');
    });

    it('refuses an editor of the artifact who is not a member of the organisation', async () => {
      await as.ada.setAccess(lintId, {
        owner: ADA.id,
        editors: [BOB.id],
        viewers: [],
      });
      const bumped = await as.bob.update(lintId, {
        metadata: { version: '1.1.0' },
        source: 'by an editor',
      });
      expect(!bumped.ok && bumped.error.code).toBe('FORBIDDEN');
      // A member it becomes, a publisher it is.
      await as.ada.setOrgMembers('acme', [ADA.id, BOB.id]);
      const again = await as.bob.update(lintId, {
        metadata: { version: '1.1.0' },
        source: 'by an editor',
      });
      expect(again.ok).toBe(true);
    });

    it('lets a non-member change what is not a publish', async () => {
      await as.ada.setAccess(lintId, {
        owner: ADA.id,
        editors: [BOB.id],
        viewers: [],
      });
      const described = await as.bob.update(lintId, {
        metadata: { description: 'Lints things' },
      });
      expect(described.ok).toBe(true);
    });
  });

  describe('an organisation nobody claimed, with names already under it', () => {
    beforeEach(async () => {
      // Written by a store older than ADR-079, or imported: no organisation.
      const legacy = await backend.create({
        ...skill('@legacy/old/tool'),
        metadata: {
          name: '@legacy/old/tool',
          slug: '@legacy/old/tool',
          version: '1.0.0',
          tags: [],
        },
        access: { owner: BOB.id, editors: [], viewers: [] },
      });
      if (!legacy.ok) throw new Error(legacy.error.message);
    });

    it('cannot be claimed by publishing into it', async () => {
      const refused = await as.ada.create(skill('@legacy/new/tool'));
      expect(!refused.ok && refused.error.code).toBe('FORBIDDEN');
      expect(!refused.ok && refused.error.message).toContain(
        'artifacts under it belong to others'
      );
      const org = await backend.readOrg('legacy');
      expect(org.ok && org.value).toBeNull();
    });

    it('admits no new version of its names until an administrator gives it members', async () => {
      const found = await as.bob.readBySlug('@legacy/old/tool');
      if (!found.ok || !found.value) throw new Error('legacy not found');
      const bumped = await as.bob.update(found.value.id, {
        metadata: { version: '1.1.0' },
        source: 'next',
      });
      expect(!bumped.ok && bumped.error.code).toBe('FORBIDDEN');

      const given = await as.root.setOrgMembers('legacy', [BOB.id]);
      expect(given.ok).toBe(true);
      const after = await as.bob.update(found.value.id, {
        metadata: { version: '1.1.0' },
        source: 'next',
      });
      expect(after.ok).toBe(true);
    });
  });

  describe('managing an organisation', () => {
    it('shows it to a member and an administrator, and refuses anyone else alike for a claimed or missing one', async () => {
      expect((await as.ada.readOrg('acme')).ok).toBe(true);
      expect((await as.root.readOrg('acme')).ok).toBe(true);
      const claimed = await as.eve.readOrg('acme');
      const missing = await as.eve.readOrg('nobody');
      expect(!claimed.ok && claimed.error.code).toBe('FORBIDDEN');
      expect(!missing.ok && missing.error.code).toBe('FORBIDDEN');
      expect(!claimed.ok && !missing.ok && claimed.error.message).toBe(
        (missing as { error: { message: string } }).error.message.replaceAll(
          '@nobody',
          '@acme'
        )
      );
    });

    it('lets a member change members, refuses a stranger and an empty list', async () => {
      expect((await as.ada.setOrgMembers('acme', [ADA.id, EVE.id])).ok).toBe(
        true
      );
      const stranger = await as.bob.setOrgMembers('acme', [BOB.id]);
      expect(!stranger.ok && stranger.error.code).toBe('FORBIDDEN');
      const empty = await as.ada.setOrgMembers('acme', []);
      expect(!empty.ok && empty.error.code).toBe('VALIDATION_ERROR');
    });

    it('records the claim and the refusal in the audit trail', async () => {
      await as.eve.create(skill('@acme/tools/denied'));
      await as.eve.create(skill('@eve/kit/claimed'));
      const trail = await as.root.queryAudit({ offset: 0, limit: 100 });
      if (!trail.ok) throw new Error(trail.error.message);
      const claim = trail.value.find(
        (e) => e.action === 'org.claim' && e.outcome === 'completed'
      );
      expect(claim?.details).toMatchObject({ org: 'eve' });
      expect(claim?.principal).toBe(EVE.id);
      const denied = trail.value.find(
        (e) => e.action === 'artifact.create' && e.outcome === 'denied'
      );
      expect(denied?.details).toMatchObject({
        org: 'acme',
        error: 'FORBIDDEN',
      });
    });
  });
});
