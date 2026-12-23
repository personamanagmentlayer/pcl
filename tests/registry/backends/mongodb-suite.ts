/**
 * The behaviour every MongoDB deployment must show to `MongoDBBackend`, run
 * against the in-memory driver (`mongodb.test.ts`) and, when one is
 * configured, a real server (`mongodb-server.test.ts`).
 */

import type { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';
import { isReadableBy } from '../../../src/registry/access';

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

export function draft(
  name: string,
  overrides: Omit<Partial<NewArtifact>, 'metadata'> & {
    metadata?: Partial<NewArtifact['metadata']>;
  } = {}
): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    source: `persona ${name} { intent: "x" }`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
    metadata: {
      name,
      slug: name.toLowerCase(),
      version: '1.0.0',
      tags: [],
      ...overrides.metadata,
    },
  };
}

function ok<T>(
  result: { ok: true; value: T } | { ok: false; error: unknown }
): T {
  if (!result.ok) {
    throw new Error(`expected Ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

export function mongoContract(
  label: string,
  open: () => Promise<MongoDBBackend>,
  options: { transactions: boolean }
): void {
  describe(`MongoDBBackend contract (${label})`, () => {
    let backend: MongoDBBackend;

    beforeEach(async () => {
      backend = await open();
    });

    afterEach(async () => {
      await backend.disconnect();
    });

    it('round-trips an artefact with access and provenance', async () => {
      const created = ok(
        await backend.create(
          draft('Auditor', {
            access: { owner: 'alice', editors: ['bob'], viewers: [] },
            approvals: [
              {
                approver: 'carol',
                approvedAt: new Date('2026-01-01T00:00:00Z'),
                manifestDigest: 'abc',
              },
            ],
          })
        )
      );
      const read = ok(await backend.read(created.id));
      expect(read).not.toBeNull();
      expect(read!.access).toEqual({
        owner: 'alice',
        editors: ['bob'],
        viewers: [],
      });
      expect(read!.createdAt).toBeInstanceOf(Date);
      expect(read!.approvals?.[0]?.approvedAt).toBeInstanceOf(Date);
      expect(read!.metadata.name).toBe('Auditor');
      expect(ok(await backend.read('absent'))).toBeNull();
    });

    it('refuses a second live artefact with the same slug, not a deleted one', async () => {
      const first = ok(await backend.create(draft('Auditor')));
      const dup = await backend.create(draft('Auditor'));
      expect(dup.ok).toBe(false);
      if (!dup.ok) {
        expect(dup.error.code).toBe('DUPLICATE');
        expect(dup.error.cause).toBeInstanceOf(Error);
      }

      expect(ok(await backend.delete(first.id))).toBe(true);
      const second = ok(await backend.create(draft('Auditor')));

      const restore = await backend.update(first.id, { deleted: false });
      expect(restore.ok).toBe(false);
      if (!restore.ok) expect(restore.error.code).toBe('DUPLICATE');

      ok(await backend.purge(second.id));
      const restored = ok(await backend.update(first.id, { deleted: false }));
      expect(restored.deleted).toBe(false);
    });

    it('keeps an id an import names, and refuses one already stored', async () => {
      const kept = ok(
        await backend.create({ ...draft('Kept'), id: 'imported-1' })
      );
      expect(kept.id).toBe('imported-1');
      const twice = await backend.create({
        ...draft('Other'),
        id: 'imported-1',
      });
      expect(twice.ok).toBe(false);
      if (!twice.ok) {
        expect(twice.error.code).toBe('DUPLICATE');
        expect(twice.error.message).toContain('ID "imported-1"');
      }
    });

    it('allows any number of artefacts without a slug', async () => {
      ok(await backend.create(draft('A', { metadata: { slug: undefined } })));
      ok(await backend.create(draft('B', { metadata: { slug: undefined } })));
      expect(ok(await backend.count({}))).toBe(2);
    });

    it('merges metadata and stats member by member', async () => {
      const created = ok(
        await backend.create(
          draft('Auditor', {
            metadata: { description: 'reads', author: 'alice' },
          })
        )
      );
      const updated = ok(
        await backend.update(created.id, {
          metadata: { version: '1.1.0', description: undefined },
          stats: { downloads: 3 },
          access: { owner: 'alice', editors: [], viewers: ['dan'] },
          published: true,
        })
      );
      expect(updated.metadata.version).toBe('1.1.0');
      expect(updated.metadata.author).toBe('alice');
      expect(updated.metadata.name).toBe('Auditor');
      expect(updated.metadata.description).toBeUndefined();
      expect(updated.stats).toEqual({ downloads: 3, stars: 0, views: 0 });
      expect(updated.access?.viewers).toEqual(['dan']);
      expect(updated.published).toBe(true);
      expect(updated.createdAt.getTime()).toBe(created.createdAt.getTime());
      expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(
        created.updatedAt.getTime()
      );
    });

    it('refuses a metadata field name that would write elsewhere', async () => {
      const created = ok(await backend.create(draft('Auditor')));
      const result = await backend.update(created.id, {
        metadata: { ['a.b']: 'x' } as never,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
    });

    it('answers NOT_FOUND for an update of an absent artefact', async () => {
      const result = await backend.update('absent', { published: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
    });

    it('soft-deletes and purges, versions included', async () => {
      const created = ok(await backend.create(draft('Auditor')));
      ok(
        await backend.createVersion({
          artifactId: created.id,
          version: '1.0.0',
          source: 'x',
          published: true,
        })
      );
      expect(ok(await backend.delete(created.id))).toBe(true);
      expect(ok(await backend.read(created.id))!.deleted).toBe(true);
      expect(ok(await backend.delete('absent'))).toBe(false);

      expect(ok(await backend.purge(created.id))).toBe(true);
      expect(ok(await backend.read(created.id))).toBeNull();
      expect(ok(await backend.listVersions(created.id))).toEqual([]);
      expect(ok(await backend.purge(created.id))).toBe(false);
    });

    it('counts views and downloads without moving updatedAt (ADR-056)', async () => {
      const created = ok(await backend.create(draft('Counted')));

      const viewed = ok(await backend.recordAccess(created.id, 'view'));
      const downloaded = ok(await backend.recordAccess(created.id, 'download'));

      expect(viewed).toMatchObject({ views: 1, downloads: 0 });
      expect(downloaded).toMatchObject({ views: 1, downloads: 1 });
      const read = ok(await backend.read(created.id))!;
      expect(read.updatedAt.getTime()).toBe(created.updatedAt.getTime());
      const absent = await backend.recordAccess('absent', 'view');
      expect(absent.ok).toBe(false);
      if (!absent.ok) expect(absent.error.code).toBe('NOT_FOUND');
    });

    it('removes the stars of a deleted account, even one already gone (ADR-065)', async () => {
      ok(await backend.createAccount(account({ id: 'star_user' })));
      const one = ok(await backend.create(draft('StarOne')));
      const two = ok(await backend.create(draft('StarTwo')));
      ok(await backend.setStar(one.id, 'star_user', true));
      ok(await backend.setStar(one.id, 'keeper', true));
      ok(await backend.setStar(two.id, 'star_user', true));
      ok(await backend.setStar(two.id, 'gone_user', true));

      expect(ok(await backend.deleteAccount('star_user'))).toBe(true);
      expect(ok(await backend.read(one.id))?.stats.stars).toBe(1);
      expect(ok(await backend.read(two.id))?.stats.stars).toBe(1);
      expect(ok(await backend.setStar(one.id, 'star_user', true)).total).toBe(
        2
      );
      ok(await backend.setStar(one.id, 'star_user', false));

      expect(ok(await backend.deleteAccount('gone_user'))).toBe(false);
      expect(ok(await backend.read(two.id))?.stats.stars).toBe(0);
    });

    it('records one star per principal, never exposing who starred (ADR-056)', async () => {
      const created = ok(await backend.create(draft('Starred')));

      expect(ok(await backend.setStar(created.id, 'alice', true))).toEqual({
        starred: true,
        total: 1,
      });
      expect(ok(await backend.setStar(created.id, 'alice', true))).toEqual({
        starred: true,
        total: 1,
      });
      expect(ok(await backend.setStar(created.id, 'bob', true))).toEqual({
        starred: true,
        total: 2,
      });
      expect(ok(await backend.setStar(created.id, 'alice', false))).toEqual({
        starred: false,
        total: 1,
      });

      const read = ok(await backend.read(created.id))!;
      expect(read.stats.stars).toBe(1);
      expect(JSON.stringify(read)).not.toContain('bob');
      const absent = await backend.setStar('absent', 'alice', true);
      expect(absent.ok).toBe(false);
      if (!absent.ok) expect(absent.error.code).toBe('NOT_FOUND');
    });

    it('applies every filter', async () => {
      ok(
        await backend.create(
          draft('A', {
            type: ArtifactType.TEAM,
            metadata: {
              tags: ['x'],
              skills: ['s1'],
              author: 'alice',
              organization: 'acme',
            },
            published: true,
          })
        )
      );
      const b = ok(
        await backend.create(
          draft('B', { metadata: { tags: ['y'], skills: ['s2'] } })
        )
      );
      ok(await backend.create(draft('C', { type: ArtifactType.SKILL })));
      ok(await backend.delete(b.id));

      const names = async (filter: object) =>
        ok(
          await backend.find({ filter, sort: { field: 'name', order: 'asc' } })
        ).map((a) => a.metadata.name);

      expect(await names({ type: ArtifactType.TEAM })).toEqual(['A']);
      expect(
        await names({ type: [ArtifactType.TEAM, ArtifactType.SKILL] })
      ).toEqual(['A', 'C']);
      expect(await names({ tags: ['x', 'y'] })).toEqual(['A', 'B']);
      expect(await names({ skills: ['s2'] })).toEqual(['B']);
      expect(await names({ author: 'alice' })).toEqual(['A']);
      expect(await names({ organization: 'acme' })).toEqual(['A']);
      expect(await names({ published: true })).toEqual(['A']);
      expect(await names({ deleted: true })).toEqual(['B']);
      expect(
        await names({ deleted: false, type: ArtifactType.PERSONA })
      ).toEqual([]);
      expect(ok(await backend.count({ filter: { deleted: false } }))).toBe(2);
      expect(ok(await backend.findOne({ filter: { tags: ['y'] } }))?.id).toBe(
        b.id
      );
    });

    it('applies readableBy exactly as isReadableBy, before the page', async () => {
      const artifacts = [
        draft('Public', { published: true }),
        draft('Gone', { published: true }),
        draft('Mine', { access: { owner: 'alice', editors: [], viewers: [] } }),
        draft('Edited', {
          access: { owner: 'bob', editors: ['alice'], viewers: [] },
        }),
        draft('Viewed', {
          access: { owner: 'bob', editors: [], viewers: ['alice'] },
        }),
        draft('Theirs', { access: { owner: 'bob', editors: [], viewers: [] } }),
        draft('Orphan'),
      ];
      const created: Artifact[] = [];
      for (const artifact of artifacts) {
        created.push(ok(await backend.create(artifact)));
      }
      ok(await backend.delete(created[1].id));

      const expected = created
        .map((a) => (a.metadata.name === 'Gone' ? { ...a, deleted: true } : a))
        .filter((a) => isReadableBy(a, 'alice'))
        .map((a) => a.metadata.name)
        .sort();
      expect(expected).toEqual(['Edited', 'Mine', 'Public', 'Viewed']);

      const all = ok(
        await backend.find({
          filter: { readableBy: 'alice' },
          sort: { field: 'name', order: 'asc' },
        })
      );
      expect(all.map((a) => a.metadata.name)).toEqual(expected);
      expect(ok(await backend.count({ filter: { readableBy: 'alice' } }))).toBe(
        4
      );

      const page = ok(
        await backend.find({
          filter: { readableBy: 'alice' },
          sort: { field: 'name', order: 'asc' },
          pagination: { offset: 1, limit: 2 },
        })
      );
      expect(page.map((a) => a.metadata.name)).toEqual(['Mine', 'Public']);

      const combined = ok(
        await backend.find({
          filter: { readableBy: 'alice', published: false },
        })
      );
      expect(combined.map((a) => a.metadata.name).sort()).toEqual([
        'Edited',
        'Mine',
        'Viewed',
      ]);
    });

    it('sorts on each contract field and pages', async () => {
      const stats = [
        ['B', 5, 1, 9],
        ['A', 1, 7, 3],
        ['C', 3, 4, 6],
      ] as const;
      for (const [name, downloads, stars, views] of stats) {
        ok(
          await backend.create(
            draft(name, { stats: { downloads, stars, views } })
          )
        );
      }
      const order = async (
        field:
          | 'name'
          | 'downloads'
          | 'stars'
          | 'views'
          | 'createdAt'
          | 'updatedAt',
        dir: 'asc' | 'desc'
      ) =>
        ok(await backend.find({ sort: { field, order: dir } })).map(
          (a) => a.metadata.name
        );
      expect(await order('name', 'asc')).toEqual(['A', 'B', 'C']);
      expect(await order('downloads', 'desc')).toEqual(['B', 'C', 'A']);
      expect(await order('stars', 'asc')).toEqual(['B', 'C', 'A']);
      expect(await order('views', 'desc')).toEqual(['B', 'C', 'A']);
      expect(await order('createdAt', 'asc')).toHaveLength(3);
      expect(await order('updatedAt', 'desc')).toHaveLength(3);

      const page = ok(
        await backend.find({
          sort: { field: 'name', order: 'asc' },
          pagination: { offset: 2, limit: 5 },
        })
      );
      expect(page.map((a) => a.metadata.name)).toEqual(['C']);
      expect(
        ok(await backend.find({ pagination: { offset: 0, limit: 0 } }))
      ).toEqual([]);
    });

    it('refuses what it cannot answer faithfully', async () => {
      for (const query of [
        { filter: { custom: { team: 'x' } } },
        { sort: { field: 'size', order: 'asc' } },
        { sort: { field: 'name', order: 'up' } },
        { pagination: { offset: -1, limit: 5 } },
        { pagination: { offset: 0, limit: 1.5 } },
      ]) {
        const result = await backend.find(query as never);
        expect(result.ok).toBe(false);
      }
      const custom = await backend.count({ filter: { custom: { a: 1 } } });
      expect(custom.ok).toBe(false);
      if (!custom.ok) expect(custom.error.code).toBe('NOT_IMPLEMENTED');
    });

    it('records versions: one per number, newest first', async () => {
      const created = ok(await backend.create(draft('Auditor')));
      for (const version of ['1.0.0', '10.0.0', '9.1.0']) {
        ok(
          await backend.createVersion({
            artifactId: created.id,
            version,
            source: `v${version}`,
            published: true,
          })
        );
      }
      const dup = await backend.createVersion({
        artifactId: created.id,
        version: '9.1.0',
        source: 'other',
        published: true,
      });
      expect(dup.ok).toBe(false);
      if (!dup.ok) expect(dup.error.code).toBe('DUPLICATE');

      const orphan = await backend.createVersion({
        artifactId: 'absent',
        version: '1.0.0',
        source: 'x',
        published: true,
      });
      expect(orphan.ok).toBe(false);
      if (!orphan.ok) expect(orphan.error.code).toBe('NOT_FOUND');

      const versions = ok(await backend.listVersions(created.id));
      expect(versions.map((v) => v.version)).toEqual([
        '10.0.0',
        '9.1.0',
        '1.0.0',
      ]);
      expect(versions[0].createdAt).toBeInstanceOf(Date);
      expect(ok(await backend.getVersion(created.id, '9.1.0'))?.source).toBe(
        'v9.1.0'
      );
      expect(ok(await backend.getVersion(created.id, '2.0.0'))).toBeNull();
    });

    // ── Version yank (ADR-065) ─────────────────────────────────────────────

    it('records versions not yanked, carries an imported yank, refuses an inconsistent one', async () => {
      const created = ok(await backend.create(draft('Auditor')));
      const plain = ok(
        await backend.createVersion({
          artifactId: created.id,
          version: '1.0.0',
          source: 'v1',
          published: true,
        })
      );
      expect(plain.yanked).toBe(false);
      expect(plain).not.toHaveProperty('yankedAt');

      const at = new Date('2026-12-01T10:00:00.000Z');
      ok(
        await backend.createVersion({
          artifactId: created.id,
          version: '1.1.0',
          source: 'v1.1',
          published: true,
          yanked: true,
          yankedAt: at,
          yankReason: 'leaks a key',
        })
      );
      const read = ok(await backend.getVersion(created.id, '1.1.0'));
      expect(read).toMatchObject({ yanked: true, yankReason: 'leaks a key' });
      expect(read!.yankedAt?.toISOString()).toBe(at.toISOString());

      const refused = await backend.createVersion({
        artifactId: created.id,
        version: '2.0.0',
        source: 'v2',
        published: true,
        yanked: true,
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    });

    it('yanks and withdraws a yank, removing a former reason, changing nothing else', async () => {
      const created = ok(await backend.create(draft('Auditor')));
      ok(
        await backend.createVersion({
          artifactId: created.id,
          version: '1.0.0',
          source: 'v1',
          published: true,
          changelog: 'first',
        })
      );
      const at = new Date('2026-12-02T08:30:00.000Z');
      const yanked = ok(
        await backend.setVersionYank(created.id, '1.0.0', {
          at,
          reason: 'broken gate',
        })
      );
      expect(yanked).toMatchObject({
        source: 'v1',
        changelog: 'first',
        published: true,
        yanked: true,
        yankReason: 'broken gate',
      });
      // A second yank without a reason leaves no stale reason behind.
      const again = ok(
        await backend.setVersionYank(created.id, '1.0.0', { at })
      );
      expect(again.yanked).toBe(true);
      expect(again).not.toHaveProperty('yankReason');

      const withdrawn = ok(
        await backend.setVersionYank(created.id, '1.0.0', null)
      );
      expect(withdrawn.yanked).toBe(false);
      expect(withdrawn).not.toHaveProperty('yankedAt');
      expect(withdrawn).not.toHaveProperty('yankReason');
      expect(ok(await backend.listVersions(created.id))[0]).toMatchObject({
        yanked: false,
        source: 'v1',
      });

      const missing = await backend.setVersionYank(created.id, '9.9.9', {
        at,
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
      const escape = await backend.setVersionYank(created.id, '1.0.0', {
        at,
        reason: 'x\u001b[2J',
      });
      expect(escape.ok).toBe(false);
      if (!escape.ok) expect(escape.error.code).toBe('VALIDATION_ERROR');
    });

    it('applies the yanked filter on the head, before the page, in find and count', async () => {
      const yankedHead = ok(
        await backend.create(draft('Head', { metadata: { version: '2.0.0' } }))
      );
      const olderYanked = ok(
        await backend.create(draft('Older', { metadata: { version: '2.0.0' } }))
      );
      const plain = ok(await backend.create(draft('Plain')));
      for (const [id, version] of [
        [yankedHead.id, '2.0.0'],
        [olderYanked.id, '1.0.0'],
        [olderYanked.id, '2.0.0'],
        [plain.id, '1.0.0'],
      ] as const) {
        ok(
          await backend.createVersion({
            artifactId: id,
            version,
            source: `${id}@${version}`,
            published: true,
          })
        );
      }
      // Nothing yanked yet: both filters answer without a clause to build.
      expect(ok(await backend.count({ filter: { yanked: true } }))).toBe(0);
      expect(ok(await backend.count({ filter: { yanked: false } }))).toBe(3);

      ok(
        await backend.setVersionYank(yankedHead.id, '2.0.0', {
          at: new Date(),
        })
      );
      ok(
        await backend.setVersionYank(olderYanked.id, '1.0.0', {
          at: new Date(),
        })
      );

      const live = ok(await backend.find({ filter: { yanked: false } }));
      expect(live.map((a) => a.id).sort()).toEqual(
        [olderYanked.id, plain.id].sort()
      );
      expect(
        ok(await backend.find({ filter: { yanked: true } })).map((a) => a.id)
      ).toEqual([yankedHead.id]);

      const page = ok(
        await backend.find({
          filter: { yanked: false },
          sort: { field: 'createdAt', order: 'asc' },
          pagination: { offset: 0, limit: 2 },
        })
      );
      expect(page).toHaveLength(2);
      expect(ok(await backend.count({ filter: { yanked: false } }))).toBe(2);
      // Combined with another filter by AND.
      expect(
        ok(
          await backend.count({
            filter: { yanked: false, published: true },
          })
        )
      ).toBe(0);
    });

    // ── Accounts and sessions (ADR-065) ─────────────────────────────────────

    const account = (
      overrides: Partial<Parameters<MongoDBBackend['createAccount']>[0]> = {}
    ) => ({
      id: 'user_1',
      username: 'Ada',
      email: 'Ada@Example.test',
      passwordHash: 'hash-1',
      roles: ['user'],
      ...overrides,
    });
    const digest = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;

    it('stores an account, looks it up without case, never exposing its keys', async () => {
      const created = ok(
        await backend.createAccount(account({ fullName: 'Ada L.' }))
      );
      expect(created).not.toHaveProperty('usernameKey');
      expect(created).not.toHaveProperty('emailKey');
      expect(ok(await backend.readAccount('user_1'))).toMatchObject({
        id: 'user_1',
        username: 'Ada',
        email: 'Ada@Example.test',
        fullName: 'Ada L.',
        roles: ['user'],
      });
      expect(ok(await backend.findAccount({ username: 'ADA' }))?.id).toBe(
        'user_1'
      );
      expect(
        ok(await backend.findAccount({ email: 'ada@example.TEST' }))?.id
      ).toBe('user_1');
      expect(ok(await backend.findAccount({ username: 'x' }))).toBeNull();
      const plain = ok(
        await backend.createAccount(
          account({ id: 'user_2', username: 'bob', email: 'b@x.test' })
        )
      );
      expect(plain).not.toHaveProperty('fullName');
    });

    it('lists every account oldest first, ties by id, never exposing its keys', async () => {
      expect(ok(await backend.listAccounts())).toEqual([]);
      for (const [id, name] of [
        ['user_c', 'cid'],
        ['user_a', 'ann'],
        ['user_b', 'bob'],
      ] as const) {
        ok(
          await backend.createAccount(
            account({ id, username: name, email: `${name}@x.test` })
          )
        );
      }
      const listed = ok(await backend.listAccounts());
      const expected = [...listed].sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
      expect(listed.map((a) => a.id)).toEqual(expected.map((a) => a.id));
      expect(listed.map((a) => a.id).sort()).toEqual([
        'user_a',
        'user_b',
        'user_c',
      ]);
      for (const entry of listed) {
        expect(entry).not.toHaveProperty('usernameKey');
        expect(entry).not.toHaveProperty('emailKey');
        expect(entry.passwordHash).toBe('hash-1');
      }
    });

    it('maps a duplicate key to the field it names', async () => {
      ok(await backend.createAccount(account()));
      for (const [overrides, field] of [
        [{ username: 'o', email: 'o@x.test' }, 'id'],
        [{ id: 'u2', username: 'aDa', email: 'o@x.test' }, 'username'],
        [{ id: 'u3', username: 'o', email: 'ADA@example.test' }, 'email'],
      ] as const) {
        const refused = await backend.createAccount(account(overrides));
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(refused.error.code).toBe('DUPLICATE');
          expect(refused.error.details).toEqual({ field });
        }
      }
    });

    it('updates the hash only; NOT_FOUND for none', async () => {
      ok(await backend.createAccount(account()));
      const updated = ok(
        await backend.updateAccount('user_1', { passwordHash: 'hash-2' })
      );
      expect(updated).toMatchObject({
        username: 'Ada',
        passwordHash: 'hash-2',
        roles: ['user'],
      });
      const missing = await backend.updateAccount('absent', {
        passwordHash: 'x',
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
    });

    it('spends a session once, prunes the expired and the surplus, and erases with the account', async () => {
      ok(await backend.createAccount(account()));
      const now = new Date('2026-12-18T12:00:00.000Z');
      const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

      ok(
        await backend.saveSession(
          { digest: digest(1), accountId: 'user_1', expiresAt: at(1) },
          { now, keep: 5 }
        )
      );
      const [a, b] = await Promise.all([
        backend.takeSession(digest(1), now),
        backend.takeSession(digest(1), now),
      ]);
      expect([ok(a), ok(b)].filter((s) => s !== null)).toHaveLength(1);

      ok(
        await backend.saveSession(
          { digest: digest(2), accountId: 'user_1', expiresAt: at(-1) },
          { now: at(-2), keep: 5 }
        )
      );
      for (const n of [3, 4, 5]) {
        ok(
          await backend.saveSession(
            { digest: digest(n), accountId: 'user_1', expiresAt: at(n) },
            { now, keep: 2 }
          )
        );
      }
      const kept = [];
      for (const n of [2, 3, 4, 5]) {
        if (ok(await backend.takeSession(digest(n), at(-3))) !== null) {
          kept.push(n);
        }
      }
      expect(kept).toEqual([4, 5]);

      ok(
        await backend.saveSession(
          { digest: digest(6), accountId: 'user_1', expiresAt: at(1) },
          { now, keep: 5 }
        )
      );
      const expired = ok(await backend.takeSession(digest(6), at(2)));
      expect(expired).toBeNull();

      for (const n of [7, 8]) {
        ok(
          await backend.saveSession(
            { digest: digest(n), accountId: 'user_1', expiresAt: at(1) },
            { now, keep: 5 }
          )
        );
      }
      const twice = await backend.saveSession(
        { digest: digest(7), accountId: 'user_1', expiresAt: at(1) },
        { now, keep: 5 }
      );
      expect(twice.ok).toBe(false);
      if (!twice.ok) expect(twice.error.code).toBe('DUPLICATE');
      const orphan = await backend.saveSession(
        { digest: digest(9), accountId: 'absent', expiresAt: at(1) },
        { now, keep: 5 }
      );
      expect(orphan.ok).toBe(false);
      if (!orphan.ok) expect(orphan.error.code).toBe('NOT_FOUND');

      expect(ok(await backend.deleteSessions('user_1'))).toBe(2);
      ok(
        await backend.saveSession(
          { digest: digest(10), accountId: 'user_1', expiresAt: at(1) },
          { now, keep: 5 }
        )
      );
      expect(ok(await backend.deleteAccount('user_1'))).toBe(true);
      expect(ok(await backend.readAccount('user_1'))).toBeNull();
      expect(ok(await backend.takeSession(digest(10), now))).toBeNull();
      expect(ok(await backend.deleteAccount('user_1'))).toBe(false);
      ok(await backend.createAccount(account({ id: 'user_9' })));
    });

    if (options.transactions) {
      it('rolls back an account written inside a transaction', async () => {
        const tx = ok(await backend.beginTransaction());
        ok(await backend.createAccount(account()));
        ok(await tx.rollback());
        expect(ok(await backend.readAccount('user_1'))).toBeNull();
      });

      it('rolls a transaction back, and finishes it once', async () => {
        const kept = ok(await backend.create(draft('Kept')));
        const tx = ok(await backend.beginTransaction());
        const second = await backend.beginTransaction();
        expect(second.ok).toBe(false);

        ok(await backend.create(draft('Dropped')));
        ok(await backend.update(kept.id, { published: true }));
        ok(await tx.rollback());

        expect(ok(await backend.count({}))).toBe(1);
        expect(ok(await backend.read(kept.id))!.published).toBe(false);
        const again = await tx.commit();
        expect(again.ok).toBe(false);
        if (!again.ok) expect(again.error.code).toBe('TRANSACTION_ERROR');
      });

      it('keeps what a committed transaction wrote', async () => {
        const tx = ok(await backend.beginTransaction());
        ok(await backend.create(draft('Kept')));
        ok(await tx.commit());
        expect(ok(await backend.count({}))).toBe(1);
        const after = await tx.rollback();
        expect(after.ok).toBe(false);
        ok(await ok(await backend.beginTransaction()).commit());
      });
    }

    it('refuses every operation once disconnected', async () => {
      await backend.disconnect();
      expect(backend.isConnected()).toBe(false);
      for (const call of [
        () => backend.read('x'),
        () => backend.find({}),
        () => backend.create(draft('A')),
        () => backend.listVersions('x'),
        () => backend.setVersionYank('x', '1.0.0', null),
        () => backend.readAccount('x'),
        () => backend.takeSession(`sha256:${'0'.repeat(64)}`, new Date()),
        () => backend.beginTransaction(),
      ]) {
        const result = await call();
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });
    describe('organisations (ADR-079)', () => {
      it('claims once, answers a second claim unchanged, and reads it back', async () => {
        const first = await backend.claimOrg('acme', 'user_ada');
        if (!first.ok) throw new Error(first.error.message);
        expect(first.value.claimed).toBe(true);
        expect(first.value.org.members).toEqual(['user_ada']);
        const second = await backend.claimOrg('acme', 'user_eve');
        expect(second.ok && second.value.claimed).toBe(false);
        expect(second.ok && second.value.org.members).toEqual(['user_ada']);
        const read = await backend.readOrg('acme');
        expect(read.ok && read.value?.members).toEqual(['user_ada']);
        const none = await backend.readOrg('nobody');
        expect(none.ok && none.value).toBeNull();
      });

      it('lets exactly one of two concurrent claims win', async () => {
        const results = await Promise.all([
          backend.claimOrg('race', 'user_a'),
          backend.claimOrg('race', 'user_b'),
        ]);
        expect(results.filter((r) => r.ok && r.value.claimed)).toHaveLength(1);
      });

      it('replaces the members, refusing an empty list and an unknown organisation', async () => {
        await backend.claimOrg('acme', 'user_ada');
        const set = await backend.setOrgMembers('acme', [
          'user_ada',
          'user_bob',
        ]);
        expect(set.ok && set.value.members).toEqual(['user_ada', 'user_bob']);
        const empty = await backend.setOrgMembers('acme', []);
        expect(!empty.ok && empty.error.code).toBe('VALIDATION_ERROR');
        const missing = await backend.setOrgMembers('nobody', ['user_ada']);
        expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
        const bad = await backend.claimOrg('Acme', 'user_ada');
        expect(!bad.ok && bad.error.code).toBe('VALIDATION_ERROR');
      });
    });

    describe('full-text search (ADR-074)', () => {
      const corpus = { published: true, deleted: false } as const;
      const names = (
        result: Awaited<ReturnType<MongoDBBackend['search']>>
      ): string[] => ok(result).map((hit) => hit.artifact!.metadata.name);

      beforeEach(async () => {
        ok(
          await backend.create(
            draft('Data Analyst', {
              published: true,
              metadata: { description: 'reads tables and reports' },
            })
          )
        );
        ok(
          await backend.create(
            draft('Report Writer', {
              published: true,
              metadata: { description: 'writes the analyst report' },
            })
          )
        );
        ok(
          await backend.create(
            draft('Security Auditor', {
              published: true,
              metadata: { tags: ['security'], keywords: ['compliance'] },
            })
          )
        );
        ok(
          await backend.create(
            draft('Secret Draft', {
              metadata: { description: 'analyst quasar' },
            })
          )
        );
      });

      it('ranks a name match above a description match, by textScore', async () => {
        const found = await backend.search({
          query: 'analyst',
          filter: corpus,
        });
        expect(names(found)).toEqual(['Data Analyst', 'Report Writer']);
        const [first, second] = ok(found);
        expect(first!.scoreKind).toBe('textScore');
        expect(first!.score).toBeGreaterThan(second!.score);
      });

      it('requires every word', async () => {
        expect(
          names(
            await backend.search({ query: 'analyst tables', filter: corpus })
          )
        ).toEqual(['Data Analyst']);
        expect(
          names(
            await backend.search({ query: 'analyst security', filter: corpus })
          )
        ).toEqual([]);
      });

      it('matches the last word whole, not as a prefix (stated divergence)', async () => {
        expect(
          names(await backend.search({ query: 'analy', filter: corpus }))
        ).toEqual([]);
      });

      it('restricts the match to the fields asked for, keywords included', async () => {
        expect(
          names(
            await backend.search({
              query: 'analyst',
              fields: ['name'],
              filter: corpus,
            })
          )
        ).toEqual(['Data Analyst']);
        expect(
          names(await backend.search({ query: 'compliance', filter: corpus }))
        ).toEqual(['Security Auditor']);
        expect(
          names(
            await backend.search({
              query: 'compliance',
              fields: ['name', 'tags'],
              filter: corpus,
            })
          )
        ).toEqual([]);
      });

      it('never finds a draft, even with the filter left open', async () => {
        expect(names(await backend.search({ query: 'quasar' }))).toEqual([]);
      });

      it('indexes an artefact when published and drops it when unpublished or deleted', async () => {
        const target = ok(
          await backend.find({ filter: { published: false } })
        )[0]!;
        ok(await backend.update(target.id, { published: true }));
        expect(names(await backend.search({ query: 'quasar' }))).toEqual([
          'Secret Draft',
        ]);
        ok(await backend.update(target.id, { published: false }));
        expect(names(await backend.search({ query: 'quasar' }))).toEqual([]);
        ok(await backend.update(target.id, { published: true }));
        ok(await backend.delete(target.id));
        expect(names(await backend.search({ query: 'quasar' }))).toEqual([]);
      });

      it('follows an edit of a published artefact in the same update', async () => {
        const target = ok(
          await backend.find({ filter: { published: true } })
        ).find((a) => a.metadata.name === 'Report Writer')!;
        ok(
          await backend.update(target.id, {
            metadata: { description: 'writes summaries' },
          })
        );
        expect(
          names(await backend.search({ query: 'report', filter: corpus }))
        ).toEqual(['Report Writer']);
        expect(
          names(await backend.search({ query: 'summaries', filter: corpus }))
        ).toEqual(['Report Writer']);
        expect(
          names(await backend.search({ query: 'analyst', filter: corpus }))
        ).toEqual(['Data Analyst']);
      });

      it('stores a caller value starting with $ as text, never as an expression', async () => {
        const target = ok(
          await backend.find({ filter: { published: true } })
        ).find((a) => a.metadata.name === 'Report Writer')!;
        const updated = ok(
          await backend.update(target.id, {
            metadata: { description: '$metadata.name' },
          })
        );
        expect(updated.metadata.description).toBe('$metadata.name');
      });

      it('reads query-language syntax as plain words', async () => {
        for (const query of [
          'NEAR(analyst',
          'name:analyst',
          '"analyst',
          'analyst*',
          '-analyst',
          'analyst OR',
          '$where analyst',
        ]) {
          const found = await backend.search({ query, filter: corpus });
          expect(found.ok, query).toBe(true);
        }
        expect(
          names(await backend.search({ query: '"analyst"', filter: corpus }))
        ).toEqual(['Data Analyst', 'Report Writer']);
        expect(
          names(await backend.search({ query: 'name:analyst', filter: corpus }))
        ).toEqual([]);
      });

      it('refuses fuzzy, an empty query and a custom filter', async () => {
        const fuzzy = await backend.search({ query: 'analyst', fuzzy: true });
        expect(!fuzzy.ok && fuzzy.error.code).toBe('VALIDATION_ERROR');
        if (!fuzzy.ok) expect(fuzzy.error.message).toContain('typo');
        const empty = await backend.search({ query: '  !! ' });
        expect(!empty.ok && empty.error.code).toBe('VALIDATION_ERROR');
        const custom = await backend.search({
          query: 'analyst',
          filter: { custom: { tier: 'x' } },
        });
        expect(custom.ok).toBe(false);
      });

      it('applies the filter and the page in the query, and counts the same set', async () => {
        const page = await backend.search({
          query: 'analyst',
          filter: corpus,
          pagination: { offset: 1, limit: 1 },
        });
        expect(names(page)).toEqual(['Report Writer']);
        const counted = await backend.searchCount({
          query: 'analyst',
          filter: corpus,
          pagination: { offset: 1, limit: 1 },
        });
        expect(ok(counted)).toBe(2);
        const typed = await backend.searchCount({
          query: 'analyst',
          filter: { ...corpus, type: ArtifactType.SKILL },
        });
        expect(ok(typed)).toBe(0);
      });

      it('orders by sort first, the score breaking ties', async () => {
        const target = ok(
          await backend.find({ filter: { published: true } })
        ).find((a) => a.metadata.name === 'Report Writer')!;
        ok(await backend.recordAccess(target.id, 'download'));
        const sorted = await backend.search({
          query: 'analyst',
          filter: corpus,
          sort: { field: 'downloads', order: 'desc' },
        });
        expect(names(sorted)).toEqual(['Report Writer', 'Data Analyst']);
      });
    });

    describe('registry state (ADR-074)', () => {
      it('inserts, updates and deletes by compare-and-set on the version', async () => {
        expect(
          ok(await backend.readRegistryState('search_index_stale'))
        ).toBeNull();
        const first = ok(
          await backend.writeRegistryState(
            'search_index_stale',
            '{"a":1}',
            null
          )
        );
        expect(first).toMatchObject({
          key: 'search_index_stale',
          value: '{"a":1}',
          version: 1,
        });
        const again = await backend.writeRegistryState(
          'search_index_stale',
          '{"a":2}',
          null
        );
        expect(!again.ok && again.error.code).toBe('STATE_CONFLICT');
        const second = ok(
          await backend.writeRegistryState('search_index_stale', '{"a":2}', 1)
        );
        expect(second?.version).toBe(2);
        const behind = await backend.writeRegistryState(
          'search_index_stale',
          '{"a":3}',
          1
        );
        expect(!behind.ok && behind.error.code).toBe('STATE_CONFLICT');
        const lost = await backend.writeRegistryState(
          'search_index_stale',
          null,
          1
        );
        expect(!lost.ok && lost.error.code).toBe('STATE_CONFLICT');
        expect(
          ok(await backend.readRegistryState('search_index_stale'))?.value
        ).toBe('{"a":2}');
        expect(
          ok(await backend.writeRegistryState('search_index_stale', null, 2))
        ).toBeNull();
        expect(
          ok(await backend.readRegistryState('search_index_stale'))
        ).toBeNull();
        expect(
          ok(
            await backend.writeRegistryState('search_index_missing', null, null)
          )
        ).toBeNull();
      });

      it('keeps the two keys apart, and refuses any other key', async () => {
        ok(
          await backend.writeRegistryState('search_index_missing', '{}', null)
        );
        expect(
          ok(await backend.readRegistryState('search_index_stale'))
        ).toBeNull();
        const other = await backend.writeRegistryState(
          'anything' as never,
          '{}',
          null
        );
        expect(!other.ok && other.error.code).toBe('VALIDATION_ERROR');
        const read = await backend.readRegistryState('anything' as never);
        expect(!read.ok && read.error.code).toBe('VALIDATION_ERROR');
      });
    });
  });
}
