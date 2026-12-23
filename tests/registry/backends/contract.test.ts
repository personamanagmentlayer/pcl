/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One contract, every backend that claims to implement it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `IBackend` is the only thing `RegistryManager`, the CLI and the HTTP layer
 * know about storage, so a behaviour that differs per backend is a behaviour
 * nobody can rely on. Each backend had its own suite, each suite asserted what
 * its own backend happened to do, and they disagreed: `update` merged metadata
 * field by field on the memory backend and replaced it wholesale on the
 * JSON-file one; deleting an absent artefact answered `Ok(false)` on one and
 * `NOT_FOUND` on the other; `listVersions` ordered by `localeCompare` on one
 * (so `9.0.0` came before `10.0.0`) and by creation time on the other; a
 * `skills` filter was honoured by one and silently dropped by the other, which
 * returned every artefact as though all of them matched.
 *
 * So the contract is written once, here, and run against each backend. A
 * divergence fails in whichever backend has it rather than being enshrined in
 * that backend's own expectations.
 *
 * **Which backends are actually exercised.** Memory, JSON-file and SQLite run
 * every case below. SQLite runs on Node's built-in SQLite engine behind the
 * `better-sqlite3` API, because that driver is an optional peer dependency not
 * installed on this host (see `node-sqlite-driver.ts`: the SQL is real, the
 * binding is an adapter). PostgreSQL does not run here at all — see the end of
 * this file.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import type { Artifact, IBackend } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';

// `better-sqlite3` is not installed on this host: the SQLite backend is run on
// Node's own SQLite engine, behind the same API; the database opens empty and
// the backend's `connect()` applies the shipped migration to it. See
// `node-sqlite-driver.ts` for what that does and
// does not prove.
vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } = await import('./node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * A complete artefact, every optional field populated.
 *
 * Deliberately full: a round-trip asserted on a sparse fixture passes while a
 * backend drops the fields the fixture never set, which is how `organization`
 * and `keywords` went unchecked.
 */
function artifact(overrides: Partial<NewArtifact> = {}): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name: 'Analyst',
      slug: 'analyst',
      description: 'Reads data and reports what it says',
      version: '1.2.3',
      author: 'ada',
      authorEmail: 'ada@example.test',
      organization: 'acme',
      license: 'MIT',
      repository: 'https://example.test/repo',
      homepage: 'https://example.test',
      tags: ['analysis', 'data'],
      skills: ['statistics'],
      keywords: ['numbers'],
      custom: { tier: 'gold' },
    },
    source: 'persona Analyst {}',
    stats: { downloads: 7, stars: 3, views: 11 },
    published: false,
    deleted: false,
    ...overrides,
  };
}

/** A named backend the contract runs against, and how to build a fresh one. */
interface Candidate {
  readonly name: string;
  readonly open: () => Promise<{ backend: IBackend; cleanup: () => void }>;
  /**
   * Whether the backend stores signatures and approvals. The relational
   * backends refuse them instead (ADR-012 D6): their schema has no column for
   * them, and a dropped signature makes a signed artefact read as unsigned.
   */
  readonly keepsProvenance: boolean;
  /**
   * Whether two transactions may be open at once. One SQLite connection holds
   * at most one transaction, so a second `beginTransaction` is refused with
   * `TRANSACTION_ERROR` rather than nested or faked.
   */
  readonly concurrentTransactions: boolean;
}

const candidates: readonly Candidate[] = [
  {
    name: 'MemoryBackend',
    open: async () => {
      const backend = new MemoryBackend();
      const connected = await backend.connect();
      expect(connected.ok).toBe(true);
      return { backend, cleanup: () => undefined };
    },
    keepsProvenance: true,
    concurrentTransactions: true,
  },
  {
    name: 'SQLiteBackend',
    open: async () => {
      // A fresh in-memory database per case, migrated by `connect()`.
      const backend = new SQLiteBackend({ filename: ':memory:' });
      const connected = await backend.connect();
      if (!connected.ok) throw new Error(connected.error.message);
      return { backend, cleanup: () => undefined };
    },
    keepsProvenance: false,
    concurrentTransactions: false,
  },
  {
    name: 'JSONFileBackend',
    open: async () => {
      // A directory per backend instance: a shared fixture file would make the
      // order of the cases load-bearing.
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-contract-'));
      const backend = new JSONFileBackend({
        filePath: join(dir, 'registry.json'),
      });
      const connected = await backend.connect();
      expect(connected.ok).toBe(true);
      return {
        backend,
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
    keepsProvenance: true,
    // A transaction holds the file lock until it ends (ADR-057).
    concurrentTransactions: false,
  },
];

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE CONTRACT
// ═══════════════════════════════════════════════════════════════════════════════

describe.each(candidates)(
  'IBackend contract: $name',
  ({ open, keepsProvenance, concurrentTransactions }) => {
    let backend: IBackend;
    let cleanup: () => void;

    beforeEach(async () => {
      ({ backend, cleanup } = await open());
    });

    afterEach(async () => {
      await backend.disconnect();
      cleanup();
    });

    /** Creates the fixture and fails the test rather than returning a null id. */
    async function create(overrides: Partial<NewArtifact> = {}) {
      const result = await backend.create(artifact(overrides));
      if (!result.ok) {
        throw new Error(`create failed: ${result.error.message}`);
      }
      return result.value;
    }

    // ── Create and read ──────────────────────────────────────────────────────

    it('returns the artefact it stored, field for field', async () => {
      const created = await create();

      expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(created.createdAt).toBeInstanceOf(Date);
      expect(created.updatedAt).toBeInstanceOf(Date);

      const read = await backend.read(created.id);
      expect(read.ok).toBe(true);
      if (!read.ok || !read.value) throw new Error('read returned nothing');

      // Compared key by key rather than with a shape assertion: a dropped
      // metadata field is exactly what this has to catch.
      const source = artifact();
      expect(read.value.type).toBe(source.type);
      expect(read.value.source).toBe(source.source);
      expect(read.value.published).toBe(source.published);
      expect(read.value.deleted).toBe(source.deleted);
      for (const key of Object.keys(
        source.metadata
      ) as (keyof Artifact['metadata'])[]) {
        expect(read.value.metadata[key]).toEqual(source.metadata[key]);
      }
      expect(read.value.stats.downloads).toBe(7);
      expect(read.value.stats.stars).toBe(3);
      expect(read.value.stats.views).toBe(11);
    });

    it('keeps the statistics the caller supplied instead of zeroing them', async () => {
      // The JSON-file backend overwrote `stats` with zeros, so re-importing an
      // export silently reset every download and star count.
      const created = await create({
        stats: { downloads: 1234, stars: 56, views: 78 },
      });
      expect(created.stats).toEqual({ downloads: 1234, stars: 56, views: 78 });

      const read = await backend.read(created.id);
      if (!read.ok || !read.value) throw new Error('read returned nothing');
      expect(read.value.stats).toEqual({
        downloads: 1234,
        stars: 56,
        views: 78,
      });
    });

    it('answers null — not an error — for an artefact that does not exist', async () => {
      const read = await backend.read('00000000-0000-4000-8000-000000000000');
      expect(read.ok).toBe(true);
      if (read.ok) expect(read.value).toBeNull();
    });

    it('refuses a second artefact with the same slug', async () => {
      await create();
      const again = await backend.create(
        artifact({ source: 'persona Other {}' })
      );

      expect(again.ok).toBe(false);
      if (!again.ok) {
        expect(again.error.code).toBe('DUPLICATE');
        expect(again.error.message).toContain('analyst');
      }
    });

    // ── Update ───────────────────────────────────────────────────────────────

    it('merges metadata field by field, keeping the fields not named', async () => {
      const created = await create();

      const updated = await backend.update(created.id, {
        metadata: { name: 'Senior Analyst' },
      });

      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.value.metadata.name).toBe('Senior Analyst');
      // Everything the update did not mention survives. A whole-object spread
      // dropped all of these.
      expect(updated.value.metadata.description).toBe(
        'Reads data and reports what it says'
      );
      expect(updated.value.metadata.version).toBe('1.2.3');
      expect(updated.value.metadata.tags).toEqual(['analysis', 'data']);
      expect(updated.value.metadata.author).toBe('ada');
      expect(updated.value.metadata.slug).toBe('analyst');
    });

    it('merges statistics field by field', async () => {
      const created = await create();

      const updated = await backend.update(created.id, {
        stats: { downloads: 100 },
      });

      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.value.stats.downloads).toBe(100);
      expect(updated.value.stats.stars).toBe(3);
      expect(updated.value.stats.views).toBe(11);
    });

    it('keeps the identity and the creation time across an update', async () => {
      const created = await create();

      const updated = await backend.update(created.id, { published: true });
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;

      expect(updated.value.id).toBe(created.id);
      expect(updated.value.createdAt.getTime()).toBe(
        created.createdAt.getTime()
      );
      expect(updated.value.published).toBe(true);
    });

    it('refuses to update an artefact that does not exist', async () => {
      const updated = await backend.update(
        '00000000-0000-4000-8000-000000000000',
        {
          published: true,
        }
      );

      expect(updated.ok).toBe(false);
      if (!updated.ok) expect(updated.error.code).toBe('NOT_FOUND');
    });

    // ── Delete and purge ─────────────────────────────────────────────────────

    it('soft-deletes: the artefact stays readable and is marked deleted', async () => {
      const created = await create();

      const deleted = await backend.delete(created.id);
      expect(deleted.ok).toBe(true);
      if (deleted.ok) expect(deleted.value).toBe(true);

      const read = await backend.read(created.id);
      if (!read.ok || !read.value)
        throw new Error('soft delete removed the row');
      expect(read.value.deleted).toBe(true);
    });

    it('reports false — not an error — when deleting something absent', async () => {
      // The JSON-file backend raised `NOT_FOUND` here while memory and the SQL
      // backends reported a no-op, so the same call succeeded or failed depending
      // on which backend the host had configured.
      const deleted = await backend.delete(
        '00000000-0000-4000-8000-000000000000'
      );
      expect(deleted.ok).toBe(true);
      if (deleted.ok) expect(deleted.value).toBe(false);
    });

    it('purges for real, and reports false when there was nothing to purge', async () => {
      const created = await create();

      const purged = await backend.purge(created.id);
      expect(purged.ok).toBe(true);
      if (purged.ok) expect(purged.value).toBe(true);

      const read = await backend.read(created.id);
      expect(read.ok).toBe(true);
      if (read.ok) expect(read.value).toBeNull();

      const again = await backend.purge(created.id);
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.value).toBe(false);
    });

    // ── Filtering ────────────────────────────────────────────────────────────

    it('filters by a single type and by a list of types', async () => {
      const persona = await create({
        metadata: { ...artifact().metadata, slug: 'p' },
      });
      const team = await create({
        type: ArtifactType.TEAM,
        metadata: { ...artifact().metadata, slug: 't' },
      });
      await create({
        type: ArtifactType.WORKFLOW,
        metadata: { ...artifact().metadata, slug: 'w' },
      });

      const one = await backend.find({
        filter: { type: ArtifactType.PERSONA },
      });
      if (!one.ok) throw new Error(one.error.message);
      expect(one.value.map((a) => a.id)).toEqual([persona.id]);

      // `QueryFilter.type` accepts an array. The JSON-file backend compared the
      // whole value with `===`, so an array matched nothing and the caller got an
      // empty page instead of a union.
      const two = await backend.find({
        filter: { type: [ArtifactType.PERSONA, ArtifactType.TEAM] },
      });
      if (!two.ok) throw new Error(two.error.message);
      expect(new Set(two.value.map((a) => a.id))).toEqual(
        new Set([persona.id, team.id])
      );
    });

    it('filters by tags with OR logic', async () => {
      const data = await create({
        metadata: { ...artifact().metadata, slug: 'a', tags: ['data'] },
      });
      const prose = await create({
        metadata: { ...artifact().metadata, slug: 'b', tags: ['prose'] },
      });

      const found = await backend.find({
        filter: { tags: ['data', 'absent'] },
      });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.value.map((a) => a.id)).toEqual([data.id]);
      expect(found.value.map((a) => a.id)).not.toContain(prose.id);
    });

    it('filters by skills instead of dropping the filter', async () => {
      // A dropped filter is worse than an unsupported one: every artefact came
      // back, so the caller read "all of these match".
      const stats = await create({
        metadata: { ...artifact().metadata, slug: 'a', skills: ['statistics'] },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'b', skills: ['writing'] },
      });

      const found = await backend.find({ filter: { skills: ['statistics'] } });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.value.map((a) => a.id)).toEqual([stats.id]);
    });

    it('filters by author and by organization', async () => {
      const ada = await create({
        metadata: {
          ...artifact().metadata,
          slug: 'a',
          author: 'ada',
          organization: 'acme',
        },
      });
      await create({
        metadata: {
          ...artifact().metadata,
          slug: 'b',
          author: 'bob',
          organization: 'other',
        },
      });

      const byAuthor = await backend.find({ filter: { author: 'ada' } });
      if (!byAuthor.ok) throw new Error(byAuthor.error.message);
      expect(byAuthor.value.map((a) => a.id)).toEqual([ada.id]);

      const byOrg = await backend.find({ filter: { organization: 'acme' } });
      if (!byOrg.ok) throw new Error(byOrg.error.message);
      expect(byOrg.value.map((a) => a.id)).toEqual([ada.id]);
    });

    it('never returns an unpublished artefact to a published-only query', async () => {
      const draft = await create({
        metadata: { ...artifact().metadata, slug: 'draft' },
      });
      const live = await create({
        metadata: { ...artifact().metadata, slug: 'live' },
        published: true,
      });

      const published = await backend.find({ filter: { published: true } });
      if (!published.ok) throw new Error(published.error.message);
      expect(published.value.map((a) => a.id)).toEqual([live.id]);
      expect(published.value.map((a) => a.id)).not.toContain(draft.id);
    });

    it('excludes soft-deleted artefacts from a deleted:false query', async () => {
      const kept = await create({
        metadata: { ...artifact().metadata, slug: 'kept' },
      });
      const gone = await create({
        metadata: { ...artifact().metadata, slug: 'gone' },
      });
      await backend.delete(gone.id);

      const live = await backend.find({ filter: { deleted: false } });
      if (!live.ok) throw new Error(live.error.message);
      expect(live.value.map((a) => a.id)).toEqual([kept.id]);
    });

    it('counts exactly what find returns for the same filter', async () => {
      await create({
        metadata: { ...artifact().metadata, slug: 'a', tags: ['x'] },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'b', tags: ['x'] },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'c', tags: ['y'] },
      });

      const filter = { tags: ['x'] };
      const found = await backend.find({ filter });
      const counted = await backend.count({ filter });
      if (!found.ok || !counted.ok) throw new Error('query failed');

      expect(counted.value).toBe(2);
      expect(counted.value).toBe(found.value.length);
    });

    it('counts the whole store, ignoring any pagination on the query', async () => {
      await create({ metadata: { ...artifact().metadata, slug: 'a' } });
      await create({ metadata: { ...artifact().metadata, slug: 'b' } });
      await create({ metadata: { ...artifact().metadata, slug: 'c' } });

      const counted = await backend.count({
        pagination: { offset: 0, limit: 1 },
      });
      if (!counted.ok) throw new Error(counted.error.message);
      expect(counted.value).toBe(3);
    });

    // ── Ordering and pagination ──────────────────────────────────────────────

    it('orders by name, ascending and descending', async () => {
      await create({
        metadata: { ...artifact().metadata, slug: 'b', name: 'Beta' },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'a', name: 'Alpha' },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'c', name: 'Gamma' },
      });

      const asc = await backend.find({ sort: { field: 'name', order: 'asc' } });
      if (!asc.ok) throw new Error(asc.error.message);
      expect(asc.value.map((a) => a.metadata.name)).toEqual([
        'Alpha',
        'Beta',
        'Gamma',
      ]);

      const desc = await backend.find({
        sort: { field: 'name', order: 'desc' },
      });
      if (!desc.ok) throw new Error(desc.error.message);
      expect(desc.value.map((a) => a.metadata.name)).toEqual([
        'Gamma',
        'Beta',
        'Alpha',
      ]);
    });

    it.each(['downloads', 'stars', 'views'] as const)(
      'orders by %s',
      async (field) => {
        // `views` fell through to a `return 0` default on the JSON-file backend,
        // so sorting by it did nothing at all and the page came back in storage
        // order.
        const low = await create({
          metadata: { ...artifact().metadata, slug: 'low' },
          stats: { downloads: 1, stars: 1, views: 1 },
        });
        const high = await create({
          metadata: { ...artifact().metadata, slug: 'high' },
          stats: { downloads: 9, stars: 9, views: 9 },
        });

        const desc = await backend.find({ sort: { field, order: 'desc' } });
        if (!desc.ok) throw new Error(desc.error.message);
        expect(desc.value.map((a) => a.id)).toEqual([high.id, low.id]);

        const asc = await backend.find({ sort: { field, order: 'asc' } });
        if (!asc.ok) throw new Error(asc.error.message);
        expect(asc.value.map((a) => a.id)).toEqual([low.id, high.id]);
      }
    );

    it('breaks ties on declaration order, not on chance', async () => {
      const first = await create({
        metadata: { ...artifact().metadata, slug: 'first', name: 'Same' },
        stats: { downloads: 5, stars: 0, views: 0 },
      });
      const second = await create({
        metadata: { ...artifact().metadata, slug: 'second', name: 'Same' },
        stats: { downloads: 5, stars: 0, views: 0 },
      });
      const third = await create({
        metadata: { ...artifact().metadata, slug: 'third', name: 'Same' },
        stats: { downloads: 5, stars: 0, views: 0 },
      });

      const sorted = await backend.find({
        sort: { field: 'downloads', order: 'desc' },
      });
      if (!sorted.ok) throw new Error(sorted.error.message);
      expect(sorted.value.map((a) => a.id)).toEqual([
        first.id,
        second.id,
        third.id,
      ]);
    });

    it('returns the same order for two identical queries', async () => {
      for (const slug of ['a', 'b', 'c', 'd']) {
        await create({ metadata: { ...artifact().metadata, slug } });
      }

      const query = { sort: { field: 'name', order: 'asc' } } as const;
      const first = await backend.find(query);
      const second = await backend.find(query);
      if (!first.ok || !second.ok) throw new Error('query failed');

      expect(second.value.map((a) => a.id)).toEqual(
        first.value.map((a) => a.id)
      );
    });

    it('paginates at the edges: past the end, zero-length, and a partial page', async () => {
      for (const slug of ['a', 'b', 'c']) {
        await create({
          metadata: { ...artifact().metadata, slug, name: slug },
        });
      }
      const sort = { field: 'name', order: 'asc' } as const;

      const past = await backend.find({
        sort,
        pagination: { offset: 99, limit: 10 },
      });
      if (!past.ok) throw new Error(past.error.message);
      expect(past.value).toEqual([]);

      const none = await backend.find({
        sort,
        pagination: { offset: 0, limit: 0 },
      });
      if (!none.ok) throw new Error(none.error.message);
      expect(none.value).toEqual([]);

      const partial = await backend.find({
        sort,
        pagination: { offset: 2, limit: 10 },
      });
      if (!partial.ok) throw new Error(partial.error.message);
      expect(partial.value.map((a) => a.metadata.name)).toEqual(['c']);

      const middle = await backend.find({
        sort,
        pagination: { offset: 1, limit: 1 },
      });
      if (!middle.ok) throw new Error(middle.error.message);
      expect(middle.value.map((a) => a.metadata.name)).toEqual(['b']);
    });

    it('findOne returns the first row of the same ordering, or null', async () => {
      const empty = await backend.findOne({
        sort: { field: 'name', order: 'asc' },
      });
      if (!empty.ok) throw new Error(empty.error.message);
      expect(empty.value).toBeNull();

      await create({
        metadata: { ...artifact().metadata, slug: 'b', name: 'Beta' },
      });
      await create({
        metadata: { ...artifact().metadata, slug: 'a', name: 'Alpha' },
      });

      const one = await backend.findOne({
        sort: { field: 'name', order: 'asc' },
      });
      if (!one.ok || !one.value) throw new Error('findOne returned nothing');
      expect(one.value.metadata.name).toBe('Alpha');
    });

    // ── Versions ─────────────────────────────────────────────────────────────

    it('refuses a version for an artefact that does not exist', async () => {
      // Unchecked, this wrote an orphan row the artefact could never reach.
      const created = await backend.createVersion({
        artifactId: '00000000-0000-4000-8000-000000000000',
        version: '1.0.0',
        source: 'persona X {}',
        published: false,
      });

      expect(created.ok).toBe(false);
      if (!created.ok) expect(created.error.code).toBe('NOT_FOUND');
    });

    it('refuses a version that is already stored', async () => {
      const parent = await create();
      const row = {
        artifactId: parent.id,
        version: '1.0.0',
        source: 'persona X {}',
        published: false,
      };

      const first = await backend.createVersion(row);
      expect(first.ok).toBe(true);

      const second = await backend.createVersion(row);
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(second.error.code).toBe('DUPLICATE');
        expect(second.error.message).toContain('1.0.0');
      }
    });

    it('lists versions by descending semantic-version precedence', async () => {
      const parent = await create();
      // Written in an order that is neither the answer nor its reverse, so the
      // test cannot pass by accident. `localeCompare` put 9.0.0 ahead of 10.0.0;
      // ordering by creation time returned exactly this insertion order.
      for (const version of ['1.0.0', '9.0.0', '2.10.0', '10.0.0', '2.2.0']) {
        const written = await backend.createVersion({
          artifactId: parent.id,
          version,
          source: `persona X {} // ${version}`,
          published: false,
        });
        expect(written.ok).toBe(true);
      }

      const listed = await backend.listVersions(parent.id);
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value.map((v) => v.version)).toEqual([
        '10.0.0',
        '9.0.0',
        '2.10.0',
        '2.2.0',
        '1.0.0',
      ]);
    });

    it('places a prerelease below its release', async () => {
      const parent = await create();
      for (const version of ['1.0.0', '1.0.0-rc.1', '1.0.0-alpha']) {
        await backend.createVersion({
          artifactId: parent.id,
          version,
          source: 'persona X {}',
          published: false,
        });
      }

      const listed = await backend.listVersions(parent.id);
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value.map((v) => v.version)).toEqual([
        '1.0.0',
        '1.0.0-rc.1',
        '1.0.0-alpha',
      ]);
    });

    it('returns an empty list for an artefact with no versions', async () => {
      const parent = await create();
      const listed = await backend.listVersions(parent.id);
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(listed.value).toEqual([]);
    });

    it('reads one version back, and answers null for one that is absent', async () => {
      const parent = await create();
      await backend.createVersion({
        artifactId: parent.id,
        version: '1.0.0',
        source: 'persona X {} // 1.0.0',
        published: true,
      });

      const found = await backend.getVersion(parent.id, '1.0.0');
      if (!found.ok || !found.value)
        throw new Error('getVersion returned nothing');
      expect(found.value.version).toBe('1.0.0');
      expect(found.value.source).toBe('persona X {} // 1.0.0');
      expect(found.value.published).toBe(true);
      expect(found.value.createdAt).toBeInstanceOf(Date);

      const missing = await backend.getVersion(parent.id, '9.9.9');
      expect(missing.ok).toBe(true);
      if (missing.ok) expect(missing.value).toBeNull();
    });

    it('drops the versions of an artefact when the artefact is purged', async () => {
      const parent = await create();
      await backend.createVersion({
        artifactId: parent.id,
        version: '1.0.0',
        source: 'persona X {}',
        published: false,
      });

      await backend.purge(parent.id);

      const listed = await backend.listVersions(parent.id);
      expect(listed.ok).toBe(true);
      if (listed.ok) expect(listed.value).toEqual([]);
    });

    // ── Transactions ─────────────────────────────────────────────────────────

    it('restores both artefacts and versions on rollback', async () => {
      const kept = await create({
        metadata: { ...artifact().metadata, slug: 'kept' },
      });

      const begun = await backend.beginTransaction();
      if (!begun.ok) throw new Error(begun.error.message);
      const transaction = begun.value;

      const discarded = await create({
        metadata: { ...artifact().metadata, slug: 'discarded' },
      });
      const version = await backend.createVersion({
        artifactId: kept.id,
        version: '2.0.0',
        source: 'persona X {}',
        published: false,
      });
      expect(version.ok).toBe(true);

      const rolledBack = await transaction.rollback();
      expect(rolledBack.ok).toBe(true);

      const gone = await backend.read(discarded.id);
      expect(gone.ok).toBe(true);
      if (gone.ok) expect(gone.value).toBeNull();

      const still = await backend.read(kept.id);
      if (!still.ok || !still.value)
        throw new Error('rollback lost a committed row');

      // The memory backend restored only the artefacts, so this version — written
      // inside the transaction — survived a rollback that reported success.
      const versions = await backend.listVersions(kept.id);
      if (!versions.ok) throw new Error(versions.error.message);
      expect(versions.value).toEqual([]);
    });

    it('keeps what a committed transaction wrote', async () => {
      const begun = await backend.beginTransaction();
      if (!begun.ok) throw new Error(begun.error.message);

      const created = await create();
      const committed = await begun.value.commit();
      expect(committed.ok).toBe(true);

      const read = await backend.read(created.id);
      if (!read.ok || !read.value) throw new Error('commit lost the row');
      expect(read.value.id).toBe(created.id);
    });

    it('refuses to finish a transaction twice, whichever way it finished', async () => {
      const first = await backend.beginTransaction();
      if (!first.ok) throw new Error(first.error.message);
      expect((await first.value.commit()).ok).toBe(true);

      const recommitted = await first.value.commit();
      expect(recommitted.ok).toBe(false);
      if (!recommitted.ok) {
        expect(recommitted.error.code).toBe('TRANSACTION_ERROR');
        expect(recommitted.error.message).toContain('already committed');
      }

      const rolledBackAfterCommit = await first.value.rollback();
      expect(rolledBackAfterCommit.ok).toBe(false);
      if (!rolledBackAfterCommit.ok) {
        expect(rolledBackAfterCommit.error.code).toBe('TRANSACTION_ERROR');
      }

      const second = await backend.beginTransaction();
      if (!second.ok) throw new Error(second.error.message);
      expect((await second.value.rollback()).ok).toBe(true);

      const rerolled = await second.value.rollback();
      expect(rerolled.ok).toBe(false);
      if (!rerolled.ok) {
        expect(rerolled.error.code).toBe('TRANSACTION_ERROR');
        expect(rerolled.error.message).toContain('already rolled back');
      }
    });

    it.runIf(concurrentTransactions)(
      'gives each transaction its own identity',
      async () => {
        const first = await backend.beginTransaction();
        const second = await backend.beginTransaction();
        if (!first.ok || !second.ok) throw new Error('beginTransaction failed');
        expect(first.value.id).not.toBe(second.value.id);
      }
    );

    it.runIf(!concurrentTransactions)(
      'refuses a second open transaction, and keeps the first usable',
      async () => {
        const first = await backend.beginTransaction();
        if (!first.ok) throw new Error(first.error.message);

        const second = await backend.beginTransaction();
        expect(second.ok).toBe(false);
        if (!second.ok) expect(second.error.code).toBe('TRANSACTION_ERROR');

        expect((await first.value.commit()).ok).toBe(true);
      }
    );

    // ── Object access (ADR-059) ──────────────────────────────────────────────

    // ── Full-text search and registry state (ADR-074) ────────────────────────

    it('searches with every word, ranks, applies the filter before the page, and counts the same', async () => {
      const make = async (
        name: string,
        description: string,
        published: boolean
      ) => {
        const created = await backend.create(
          artifact({
            metadata: {
              ...artifact().metadata,
              name,
              slug: name.toLowerCase().replace(/ /g, '-'),
              description,
              tags: [],
              skills: [],
              keywords: [],
            },
            published,
          })
        );
        if (!created.ok) throw new Error(created.error.message);
        return created.value;
      };
      const best = await make('Zebra Keeper', 'keeps zebra herds', true);
      const second = await make('Keeper', 'mentions a zebra once', true);
      await make('Zebra Draft', 'zebra zebra zebra', false);
      await make('Unrelated', 'horses', true);

      const criteria = {
        query: 'zebra kee',
        filter: { published: true, deleted: false },
      };
      const found = await backend.search(criteria);
      if (!found.ok) throw new Error(found.error.message);
      expect(found.value.map((r) => r.id)).toEqual([best.id, second.id]);
      expect(found.value[0]!.score).toBeGreaterThan(found.value[1]!.score);
      expect(found.value[0]!.scoreKind).toBeDefined();
      expect(found.value[0]!.artifact?.metadata.name).toBe('Zebra Keeper');

      const page = await backend.search({
        ...criteria,
        pagination: { offset: 1, limit: 1 },
      });
      expect(page.ok && page.value.map((r) => r.id)).toEqual([second.id]);
      expect(await backend.searchCount(criteria)).toEqual({
        ok: true,
        value: 2,
      });
    });

    it('reads query syntax as words and refuses a query with none', async () => {
      for (const query of [
        'NEAR(a b)',
        'name:x',
        '"q" -n *s',
        'a OR b',
        '$where',
      ]) {
        const result = await backend.search({
          query,
          filter: { published: true, deleted: false },
        });
        expect(result.ok, query).toBe(true);
      }
      const empty = await backend.search({ query: '!!!' });
      expect(!empty.ok && empty.error.code).toBe('VALIDATION_ERROR');
    });

    it('stores registry state by compare-and-set', async () => {
      const key = 'search_index_stale' as const;
      expect(await backend.readRegistryState(key)).toEqual({
        ok: true,
        value: null,
      });

      const first = await backend.writeRegistryState(key, '{"a":1}', null);
      if (!first.ok || first.value === null) throw new Error('write failed');
      expect(first.value.version).toBeGreaterThan(0);

      const lost = await backend.writeRegistryState(key, '{"a":2}', null);
      expect(!lost.ok && lost.error.code).toBe('STATE_CONFLICT');
      const stale = await backend.writeRegistryState(
        key,
        '{"a":2}',
        first.value.version + 7
      );
      expect(!stale.ok && stale.error.code).toBe('STATE_CONFLICT');

      const second = await backend.writeRegistryState(
        key,
        '{"a":2}',
        first.value.version
      );
      if (!second.ok || second.value === null) throw new Error('write failed');
      expect(second.value.version).toBeGreaterThan(first.value.version);
      const read = await backend.readRegistryState(key);
      expect(read.ok && read.value?.value).toBe('{"a":2}');

      const cleared = await backend.writeRegistryState(
        key,
        null,
        second.value.version
      );
      expect(cleared).toEqual({ ok: true, value: null });
      expect(await backend.readRegistryState(key)).toEqual({
        ok: true,
        value: null,
      });
    });

    it('keeps an id an import names, and refuses one already stored', async () => {
      const kept = await backend.create({ ...artifact(), id: 'imported-1' });
      if (!kept.ok) throw new Error(kept.error.message);
      expect(kept.value.id).toBe('imported-1');
      const read = await backend.read('imported-1');
      expect(read.ok && read.value?.metadata.name).toBe('Analyst');

      const twice = await backend.create({
        ...artifact({
          metadata: { ...artifact().metadata, slug: 'another-slug' },
        }),
        id: 'imported-1',
      });
      expect(twice.ok).toBe(false);
      if (!twice.ok) {
        expect(twice.error.code).toBe('DUPLICATE');
        expect(twice.error.message).toContain('ID "imported-1"');
      }
      const one = await backend.count({});
      expect(one.ok && one.value).toBe(1);
    });

    it('stores an access list and reads it back, and none when none was given', async () => {
      const owned = await create({
        metadata: { ...artifact().metadata, slug: 'owned' },
        access: { owner: 'alice', editors: ['bob', 'carol'], viewers: ['dan'] },
      });
      const unowned = await create({
        metadata: { ...artifact().metadata, slug: 'unowned' },
      });

      const read = await backend.read(owned.id);
      if (!read.ok || !read.value) throw new Error('read returned nothing');
      expect(read.value.access).toEqual({
        owner: 'alice',
        editors: ['bob', 'carol'],
        viewers: ['dan'],
      });

      const bare = await backend.read(unowned.id);
      if (!bare.ok || !bare.value) throw new Error('read returned nothing');
      expect(bare.value.access).toBeUndefined();
    });

    it('replaces an access list on update, keeping every other field', async () => {
      const created = await create({
        access: { owner: 'alice', editors: ['bob'], viewers: [] },
      });

      const updated = await backend.update(created.id, {
        access: { owner: 'bob', editors: [], viewers: ['alice'] },
      });
      if (!updated.ok) throw new Error(updated.error.message);

      const read = await backend.read(created.id);
      if (!read.ok || !read.value) throw new Error('read returned nothing');
      expect(read.value.access).toEqual({
        owner: 'bob',
        editors: [],
        viewers: ['alice'],
      });
      expect(read.value.metadata.tags).toEqual(['analysis', 'data']);
      expect(read.value.source).toBe('persona Analyst {}');
    });

    /**
     * Seven artefacts, one per case `isReadableBy` (src/registry/access.ts)
     * distinguishes, named so a name sort lists them in creation order.
     */
    async function readableFixture() {
      const make = (
        name: string,
        overrides: Partial<NewArtifact>
      ): Promise<Artifact> =>
        create({
          metadata: { ...artifact().metadata, name, slug: name },
          ...overrides,
        });
      const own = (owner: string, viewers: string[] = []) => ({
        access: { owner, editors: [], viewers },
      });
      const ids = {
        aliceDraft: (await make('a-alice-draft', own('alice'))).id,
        sharedDraft: (await make('b-shared-draft', own('bob', ['alice']))).id,
        bobDraft: (await make('c-bob-draft', own('bob'))).id,
        published: (
          await make('d-published', { ...own('bob'), published: true })
        ).id,
        publishedGone: (
          await make('e-published-gone', { ...own('bob'), published: true })
        ).id,
        unownedDraft: (await make('f-unowned-draft', {})).id,
        aliceGone: (await make('g-alice-gone', own('alice'))).id,
      };
      for (const id of [ids.publishedGone, ids.aliceGone]) {
        const deleted = await backend.delete(id);
        if (!deleted.ok || !deleted.value) throw new Error('delete failed');
      }
      return ids;
    }

    it('readableBy returns what the principal may read, and nothing else', async () => {
      const ids = await readableFixture();

      const found = await backend.find({
        filter: { readableBy: 'alice' },
        sort: { field: 'name', order: 'asc' },
      });
      if (!found.ok) throw new Error(found.error.message);
      // Own draft, a draft shared with alice, a live published artefact, and
      // her own soft-deleted draft (an owner still sees it, to restore it).
      // Not: another's draft, a published one that is deleted, an unowned draft.
      expect(found.value.map((a) => a.id)).toEqual([
        ids.aliceDraft,
        ids.sharedDraft,
        ids.published,
        ids.aliceGone,
      ]);

      const stranger = await backend.find({
        filter: { readableBy: 'mallory' },
      });
      if (!stranger.ok) throw new Error(stranger.error.message);
      expect(stranger.value.map((a) => a.id)).toEqual([ids.published]);
    });

    it('readableBy combines with the other filters by AND', async () => {
      const ids = await readableFixture();
      const found = await backend.find({
        filter: { readableBy: 'alice', published: false, deleted: false },
        sort: { field: 'name', order: 'asc' },
      });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.value.map((a) => a.id)).toEqual([
        ids.aliceDraft,
        ids.sharedDraft,
      ]);
    });

    it('paginates after readableBy, never before it', async () => {
      const ids = await readableFixture();
      const page = await backend.find({
        filter: { readableBy: 'alice' },
        sort: { field: 'name', order: 'asc' },
        pagination: { offset: 1, limit: 2 },
      });
      if (!page.ok) throw new Error(page.error.message);
      // Filtering after the page would have cut `c-bob-draft` into it and
      // returned a short page.
      expect(page.value.map((a) => a.id)).toEqual([
        ids.sharedDraft,
        ids.published,
      ]);
    });

    it('counts exactly what readableBy finds', async () => {
      await readableFixture();
      for (const readableBy of ['alice', 'bob', 'mallory']) {
        const filter = { readableBy };
        const found = await backend.find({ filter });
        const counted = await backend.count({ filter });
        if (!found.ok || !counted.ok) throw new Error('query failed');
        expect(counted.value).toBe(found.value.length);
      }
      const counted = await backend.count({ filter: { readableBy: 'bob' } });
      // Every artefact but alice's two and the unowned draft.
      expect(counted.ok && counted.value).toBe(4);
    });

    it('restores a soft-deleted artefact through update({ deleted: false })', async () => {
      const created = await create();
      const deleted = await backend.delete(created.id);
      expect(deleted.ok && deleted.value).toBe(true);

      const restored = await backend.update(created.id, { deleted: false });
      if (!restored.ok) throw new Error(restored.error.message);
      expect(restored.value.deleted).toBe(false);

      const live = await backend.find({ filter: { deleted: false } });
      if (!live.ok) throw new Error(live.error.message);
      expect(live.value.map((a) => a.id)).toEqual([created.id]);
    });

    // ── Counters and stars (ADR-056) ─────────────────────────────────────────

    it('counts a view and a download without moving updatedAt', async () => {
      const created = await create();
      const before = await backend.read(created.id);
      if (!before.ok || !before.value) throw new Error('read returned nothing');
      await new Promise((resolve) => setTimeout(resolve, 1100));

      const viewed = await backend.recordAccess(created.id, 'view');
      const downloaded = await backend.recordAccess(created.id, 'download');
      if (!viewed.ok || !downloaded.ok) throw new Error('recordAccess failed');

      expect(viewed.value).toMatchObject({ views: 12, downloads: 7, stars: 3 });
      expect(downloaded.value).toMatchObject({ views: 12, downloads: 8 });
      const after = await backend.read(created.id);
      if (!after.ok || !after.value) throw new Error('read returned nothing');
      expect(after.value.stats).toMatchObject({ views: 12, downloads: 8 });
      expect(after.value.updatedAt.getTime()).toBe(
        before.value.updatedAt.getTime()
      );
    });

    it('counts every one of concurrent accesses', async () => {
      const created = await create();
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          backend.recordAccess(created.id, 'view')
        )
      );
      expect(results.every((result) => result.ok)).toBe(true);
      const read = await backend.read(created.id);
      expect(read.ok && read.value?.stats.views).toBe(21);
    });

    it('records one star per principal, and stats.stars is their number', async () => {
      const created = await create({
        stats: { downloads: 0, stars: 0, views: 0 },
      });

      const first = await backend.setStar(created.id, 'alice', true);
      const twice = await backend.setStar(created.id, 'alice', true);
      const other = await backend.setStar(created.id, 'bob', true);
      expect(first.ok && first.value).toEqual({ starred: true, total: 1 });
      expect(twice.ok && twice.value).toEqual({ starred: true, total: 1 });
      expect(other.ok && other.value).toEqual({ starred: true, total: 2 });

      const withdrawn = await backend.setStar(created.id, 'alice', false);
      const never = await backend.setStar(created.id, 'carol', false);
      expect(withdrawn.ok && withdrawn.value).toEqual({
        starred: false,
        total: 1,
      });
      expect(never.ok && never.value).toEqual({ starred: false, total: 1 });

      const read = await backend.read(created.id);
      expect(read.ok && read.value?.stats.stars).toBe(1);
      // Who starred is never part of the artefact a reader receives.
      expect(JSON.stringify(read.ok && read.value)).not.toContain('bob');
    });

    it('drops the stars of an artefact when it is purged', async () => {
      const created = await create({
        stats: { downloads: 0, stars: 0, views: 0 },
      });
      await backend.setStar(created.id, 'alice', true);
      const purged = await backend.purge(created.id);
      expect(purged.ok && purged.value).toBe(true);

      const recreated = await create({
        stats: { downloads: 0, stars: 0, views: 0 },
      });
      const starred = await backend.setStar(recreated.id, 'bob', true);
      expect(starred.ok && starred.value).toEqual({ starred: true, total: 1 });
    });

    it('answers NOT_FOUND for a counter or a star on no artefact', async () => {
      for (const result of [
        await backend.recordAccess(
          '00000000-0000-4000-8000-000000000000',
          'view'
        ),
        await backend.setStar(
          '00000000-0000-4000-8000-000000000000',
          'a',
          true
        ),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
      }
    });

    // ── Version yank (ADR-065) ───────────────────────────────────────────────

    it('records a new version as not yanked, and carries an imported yank', async () => {
      const created = await create();
      const plain = await backend.createVersion({
        artifactId: created.id,
        version: '1.0.0',
        source: 'persona A {}',
        published: true,
      });
      if (!plain.ok) throw new Error(plain.error.message);
      expect(plain.value.yanked).toBe(false);
      expect(plain.value.yankedAt).toBeUndefined();
      expect(plain.value.yankReason).toBeUndefined();

      const at = new Date('2026-12-01T10:00:00.000Z');
      const imported = await backend.createVersion({
        artifactId: created.id,
        version: '1.1.0',
        source: 'persona A { intent: "b" }',
        published: true,
        yanked: true,
        yankedAt: at,
        yankReason: 'leaks a key',
      });
      if (!imported.ok) throw new Error(imported.error.message);
      const read = await backend.getVersion(created.id, '1.1.0');
      if (!read.ok || !read.value) throw new Error('version not read back');
      expect(read.value.yanked).toBe(true);
      expect(read.value.yankReason).toBe('leaks a key');
      expect(read.value.yankedAt?.toISOString()).toBe(at.toISOString());
    });

    it('refuses an inconsistent yank on a new version', async () => {
      const created = await create();
      for (const version of [
        { yanked: true },
        { yanked: false, yankReason: 'x' },
        { yankedAt: new Date() },
      ]) {
        const refused = await backend.createVersion({
          artifactId: created.id,
          version: '1.0.0',
          source: 'persona A {}',
          published: true,
          ...version,
        });
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('yanks a version and withdraws the yank, changing nothing else', async () => {
      const created = await create();
      await backend.createVersion({
        artifactId: created.id,
        version: '1.0.0',
        source: 'persona A {}',
        published: true,
        changelog: 'first',
      });
      const at = new Date('2026-12-02T08:30:00.000Z');
      const yanked = await backend.setVersionYank(created.id, '1.0.0', {
        at,
        reason: 'broken gate',
      });
      if (!yanked.ok) throw new Error(yanked.error.message);
      expect(yanked.value).toMatchObject({
        version: '1.0.0',
        source: 'persona A {}',
        changelog: 'first',
        published: true,
        yanked: true,
        yankReason: 'broken gate',
      });
      const listed = await backend.listVersions(created.id);
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value[0].yanked).toBe(true);
      expect(listed.value[0].yankedAt?.toISOString()).toBe(at.toISOString());

      const withdrawn = await backend.setVersionYank(created.id, '1.0.0', null);
      if (!withdrawn.ok) throw new Error(withdrawn.error.message);
      expect(withdrawn.value.yanked).toBe(false);
      expect(withdrawn.value.yankReason).toBeUndefined();
      expect(withdrawn.value.yankedAt).toBeUndefined();
      const reread = await backend.getVersion(created.id, '1.0.0');
      if (!reread.ok || !reread.value) throw new Error('version not read back');
      expect(reread.value.yanked).toBe(false);
      expect(reread.value.source).toBe('persona A {}');
    });

    it('answers NOT_FOUND when yanking a version that is not recorded', async () => {
      const created = await create();
      const refused = await backend.setVersionYank(created.id, '9.9.9', {
        at: new Date(),
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('NOT_FOUND');
    });

    it('refuses a reason carrying a terminal escape', async () => {
      const created = await create();
      await backend.createVersion({
        artifactId: created.id,
        version: '1.0.0',
        source: 'persona A {}',
        published: true,
      });
      const refused = await backend.setVersionYank(created.id, '1.0.0', {
        at: new Date(),
        reason: 'ok\u001b[2Jcleared',
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    });

    it('filters on a yanked head before pagination', async () => {
      const yankedHead = await create({
        metadata: {
          ...artifact().metadata,
          slug: 'yanked-head',
          version: '2.0.0',
        },
      });
      const olderYanked = await create({
        metadata: {
          ...artifact().metadata,
          slug: 'older-yanked',
          version: '2.0.0',
        },
      });
      const plain = await create({
        metadata: { ...artifact().metadata, slug: 'plain', version: '1.0.0' },
      });
      for (const [id, version] of [
        [yankedHead.id, '2.0.0'],
        [olderYanked.id, '1.0.0'],
        [olderYanked.id, '2.0.0'],
        [plain.id, '1.0.0'],
      ] as const) {
        const recorded = await backend.createVersion({
          artifactId: id,
          version,
          source: `persona V${version.replaceAll('.', '')} {}`,
          published: true,
        });
        if (!recorded.ok) throw new Error(recorded.error.message);
      }
      await backend.setVersionYank(yankedHead.id, '2.0.0', { at: new Date() });
      // Only an older version is yanked: the head is not.
      await backend.setVersionYank(olderYanked.id, '1.0.0', { at: new Date() });

      const live = await backend.find({ filter: { yanked: false } });
      if (!live.ok) throw new Error(live.error.message);
      expect(live.value.map((a) => a.id).sort()).toEqual(
        [olderYanked.id, plain.id].sort()
      );
      const only = await backend.find({ filter: { yanked: true } });
      if (!only.ok) throw new Error(only.error.message);
      expect(only.value.map((a) => a.id)).toEqual([yankedHead.id]);

      const page = await backend.find({
        filter: { yanked: false },
        sort: { field: 'createdAt', order: 'asc' },
        pagination: { offset: 0, limit: 2 },
      });
      if (!page.ok) throw new Error(page.error.message);
      expect(page.value).toHaveLength(2);
      const counted = await backend.count({ filter: { yanked: false } });
      expect(counted.ok && counted.value).toBe(2);
    });

    // ── Accounts and sessions (ADR-065) ──────────────────────────────────────

    const account = (
      overrides: Partial<Parameters<IBackend['createAccount']>[0]> = {}
    ) => ({
      id: 'user_1_aaaa',
      username: 'Ada',
      email: 'Ada@Example.test',
      passwordHash: '$2b$12$abcdefghijklmnopqrstuuWjQ0hD1jGx7a7d2n6Ff5Pq4k3J2',
      fullName: 'Ada Lovelace',
      roles: ['user'],
      ...overrides,
    });
    const digest = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;

    it('stores an account and finds it by id, username and email without case', async () => {
      const created = await backend.createAccount(account());
      if (!created.ok) throw new Error(created.error.message);
      expect(created.value.createdAt).toBeInstanceOf(Date);

      const byId = await backend.readAccount('user_1_aaaa');
      expect(byId.ok && byId.value).toMatchObject({
        id: 'user_1_aaaa',
        username: 'Ada',
        email: 'Ada@Example.test',
        fullName: 'Ada Lovelace',
        roles: ['user'],
      });
      const byName = await backend.findAccount({ username: 'aDA' });
      expect(byName.ok && byName.value?.id).toBe('user_1_aaaa');
      const byEmail = await backend.findAccount({ email: 'ada@example.TEST' });
      expect(byEmail.ok && byEmail.value?.id).toBe('user_1_aaaa');
      const none = await backend.findAccount({ username: 'nobody' });
      expect(none.ok && none.value).toBeNull();
      expect((await backend.readAccount('absent')).ok).toBe(true);
    });

    it('removes the stars of a deleted account, keeping every count equal to the starrers left', async () => {
      await backend.createAccount(account());
      const one = await create();
      const two = await create({
        metadata: { ...artifact().metadata, slug: 'second' },
      });
      for (const [id, principal] of [
        [one.id, 'user_1_aaaa'],
        [one.id, 'user_other'],
        [two.id, 'user_1_aaaa'],
      ] as const) {
        const starred = await backend.setStar(id, principal, true);
        if (!starred.ok) throw new Error(starred.error.message);
      }

      const erased = await backend.deleteAccount('user_1_aaaa');
      expect(erased.ok && erased.value).toBe(true);
      const first = await backend.read(one.id);
      expect(first.ok && first.value?.stats.stars).toBe(1);
      const second = await backend.read(two.id);
      expect(second.ok && second.value?.stats.stars).toBe(0);
      // The reference is gone, not only the count: starring again counts one.
      const again = await backend.setStar(two.id, 'user_1_aaaa', true);
      expect(again.ok && again.value.total).toBe(1);
      const unstar = await backend.setStar(two.id, 'user_1_aaaa', false);
      expect(unstar.ok && unstar.value.total).toBe(0);

      // And for an id that has no account any more.
      await backend.setStar(one.id, 'user_gone', true);
      const orphan = await backend.deleteAccount('user_gone');
      expect(orphan.ok && orphan.value).toBe(false);
      const after = await backend.read(one.id);
      expect(after.ok && after.value?.stats.stars).toBe(1);
    });

    it('lists every account, oldest first, ties by id', async () => {
      expect(await backend.listAccounts()).toEqual({ ok: true, value: [] });
      for (const [id, name] of [
        ['user_b', 'bob'],
        ['user_a', 'ann'],
        ['user_c', 'cid'],
      ] as const) {
        const created = await backend.createAccount(
          account({ id, username: name, email: `${name}@x.test` })
        );
        if (!created.ok) throw new Error(created.error.message);
      }
      const listed = await backend.listAccounts();
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value).toHaveLength(3);
      const ordered = [...listed.value].sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
      expect(listed.value.map((a) => a.id)).toEqual(ordered.map((a) => a.id));
      expect(listed.value[0]).toMatchObject({ roles: ['user'] });
    });

    it('refuses a second account with a taken id, username or email, naming which', async () => {
      await backend.createAccount(account());
      for (const [overrides, field] of [
        [{ username: 'other', email: 'other@x.test' }, 'id'],
        [{ id: 'user_2', username: 'ADA', email: 'other@x.test' }, 'username'],
        [
          { id: 'user_3', username: 'other', email: 'ADA@EXAMPLE.TEST' },
          'email',
        ],
      ] as const) {
        const refused = await backend.createAccount(account(overrides));
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(refused.error.code).toBe('DUPLICATE');
          expect(refused.error.details).toMatchObject({ field });
        }
      }
    });

    it('lets one of two concurrent registrations of a name win', async () => {
      const results = await Promise.all([
        backend.createAccount(account({ id: 'a1', email: 'a1@x.test' })),
        backend.createAccount(account({ id: 'a2', email: 'a2@x.test' })),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
    });

    it('updates a password hash, and nothing else', async () => {
      await backend.createAccount(account());
      const updated = await backend.updateAccount('user_1_aaaa', {
        passwordHash: 'new-hash',
      });
      if (!updated.ok) throw new Error(updated.error.message);
      const read = await backend.readAccount('user_1_aaaa');
      expect(read.ok && read.value).toMatchObject({
        username: 'Ada',
        passwordHash: 'new-hash',
        roles: ['user'],
      });
      const missing = await backend.updateAccount('absent', {
        passwordHash: 'x',
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
    });

    it('spends a session once, and never an expired one', async () => {
      await backend.createAccount(account());
      const now = new Date('2026-12-18T12:00:00.000Z');
      const later = new Date('2026-12-19T12:00:00.000Z');
      const saved = await backend.saveSession(
        { digest: digest(1), accountId: 'user_1_aaaa', expiresAt: later },
        { now, keep: 10 }
      );
      if (!saved.ok) throw new Error(saved.error.message);

      const [first, second] = await Promise.all([
        backend.takeSession(digest(1), now),
        backend.takeSession(digest(1), now),
      ]);
      const taken = [first, second].filter((r) => r.ok && r.value !== null);
      expect(taken).toHaveLength(1);
      if (taken[0].ok) {
        expect(taken[0].value).toMatchObject({ accountId: 'user_1_aaaa' });
        expect(taken[0].value?.expiresAt.toISOString()).toBe(
          later.toISOString()
        );
      }

      await backend.saveSession(
        { digest: digest(2), accountId: 'user_1_aaaa', expiresAt: later },
        { now, keep: 10 }
      );
      const expired = await backend.takeSession(digest(2), later);
      expect(expired.ok && expired.value).toBeNull();
      // Removed, not kept for later.
      const again = await backend.takeSession(digest(2), now);
      expect(again.ok && again.value).toBeNull();
    });

    it('bounds the sessions of an account and removes expired ones', async () => {
      await backend.createAccount(account());
      const now = new Date('2026-12-18T12:00:00.000Z');
      const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
      await backend.saveSession(
        { digest: digest(1), accountId: 'user_1_aaaa', expiresAt: at(-1) },
        { now: at(-2), keep: 10 }
      );
      for (const n of [2, 3, 4]) {
        await backend.saveSession(
          { digest: digest(n), accountId: 'user_1_aaaa', expiresAt: at(n) },
          { now, keep: 2 }
        );
      }
      // Kept: the two expiring last (3 and 4). Dropped: expired 1, soonest 2.
      for (const [n, kept] of [
        [1, false],
        [2, false],
        [3, true],
        [4, true],
      ] as const) {
        const taken = await backend.takeSession(digest(n), at(-3));
        expect(taken.ok && taken.value !== null).toBe(kept);
      }
    });

    it('refuses a session for no account, a malformed digest, or a taken digest', async () => {
      const later = new Date(Date.now() + 60_000);
      const orphan = await backend.saveSession(
        { digest: digest(1), accountId: 'absent', expiresAt: later },
        { now: new Date(), keep: 5 }
      );
      expect(orphan.ok).toBe(false);
      if (!orphan.ok) expect(orphan.error.code).toBe('NOT_FOUND');

      await backend.createAccount(account());
      const malformed = await backend.saveSession(
        { digest: 'plain-token', accountId: 'user_1_aaaa', expiresAt: later },
        { now: new Date(), keep: 5 }
      );
      expect(malformed.ok).toBe(false);
      if (!malformed.ok) expect(malformed.error.code).toBe('VALIDATION_ERROR');

      await backend.saveSession(
        { digest: digest(1), accountId: 'user_1_aaaa', expiresAt: later },
        { now: new Date(), keep: 5 }
      );
      const twice = await backend.saveSession(
        { digest: digest(1), accountId: 'user_1_aaaa', expiresAt: later },
        { now: new Date(), keep: 5 }
      );
      expect(twice.ok).toBe(false);
      if (!twice.ok) expect(twice.error.code).toBe('DUPLICATE');
    });

    it('deletes the sessions of one account, then the account with its sessions', async () => {
      await backend.createAccount(account());
      await backend.createAccount(
        account({ id: 'user_2', username: 'bob', email: 'bob@x.test' })
      );
      const later = new Date(Date.now() + 60_000);
      const bounds = { now: new Date(), keep: 5 };
      await backend.saveSession(
        { digest: digest(1), accountId: 'user_1_aaaa', expiresAt: later },
        bounds
      );
      await backend.saveSession(
        { digest: digest(2), accountId: 'user_1_aaaa', expiresAt: later },
        bounds
      );
      await backend.saveSession(
        { digest: digest(3), accountId: 'user_2', expiresAt: later },
        bounds
      );
      const removed = await backend.deleteSessions('user_1_aaaa');
      expect(removed.ok && removed.value).toBe(2);
      const others = await backend.takeSession(digest(3), new Date());
      expect(others.ok && others.value?.accountId).toBe('user_2');

      await backend.saveSession(
        { digest: digest(4), accountId: 'user_1_aaaa', expiresAt: later },
        bounds
      );
      const erased = await backend.deleteAccount('user_1_aaaa');
      expect(erased.ok && erased.value).toBe(true);
      expect((await backend.readAccount('user_1_aaaa')).ok).toBe(true);
      const gone = await backend.readAccount('user_1_aaaa');
      expect(gone.ok && gone.value).toBeNull();
      const orphan = await backend.takeSession(digest(4), new Date());
      expect(orphan.ok && orphan.value).toBeNull();
      const twice = await backend.deleteAccount('user_1_aaaa');
      expect(twice.ok && twice.value).toBe(false);
      // The name is free again.
      const reused = await backend.createAccount(account({ id: 'user_9' }));
      expect(reused.ok).toBe(true);
    });

    // ── Organisations (ADR-079) ──────────────────────────────────────────────

    it('claims an organisation once: a second claim answers it unchanged', async () => {
      const first = await backend.claimOrg('acme', 'user_ada');
      if (!first.ok) throw new Error(first.error.message);
      expect(first.value.claimed).toBe(true);
      expect(first.value.org).toMatchObject({
        name: 'acme',
        members: ['user_ada'],
      });
      expect(first.value.org.createdAt).toBeInstanceOf(Date);

      const second = await backend.claimOrg('acme', 'user_eve');
      if (!second.ok) throw new Error(second.error.message);
      expect(second.value.claimed).toBe(false);
      expect(second.value.org.members).toEqual(['user_ada']);

      const read = await backend.readOrg('acme');
      expect(read.ok && read.value?.members).toEqual(['user_ada']);
      const none = await backend.readOrg('nobody');
      expect(none.ok && none.value).toBeNull();
    });

    it('lets exactly one of two concurrent claims of a name win', async () => {
      const results = await Promise.all([
        backend.claimOrg('race', 'user_a'),
        backend.claimOrg('race', 'user_b'),
      ]);
      const claimed = results.filter((r) => r.ok && r.value.claimed);
      expect(claimed).toHaveLength(1);
      const read = await backend.readOrg('race');
      expect(read.ok && read.value?.members).toHaveLength(1);
    });

    it('replaces the members, and refuses an empty list, a repeat and an unknown organisation', async () => {
      await backend.claimOrg('acme', 'user_ada');
      const set = await backend.setOrgMembers('acme', ['user_ada', 'user_bob']);
      if (!set.ok) throw new Error(set.error.message);
      const read = await backend.readOrg('acme');
      expect(read.ok && read.value?.members).toEqual(['user_ada', 'user_bob']);

      for (const members of [[], ['user_ada', 'user_ada'], ['']]) {
        const refused = await backend.setOrgMembers('acme', members);
        expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
      }
      const missing = await backend.setOrgMembers('nobody', ['user_ada']);
      expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
    });

    it('refuses an organisation name that is not lowercase letters, digits and hyphens', async () => {
      for (const name of ['Acme', '-acme', 'ac/me', '', 'a'.repeat(65)]) {
        const refused = await backend.claimOrg(name, 'user_ada');
        expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
      }
    });

    // ── Provenance (ADR-012) ─────────────────────────────────────────────────

    it.runIf(!keepsProvenance)(
      'refuses a signature rather than dropping it (ADR-012 D6)',
      async () => {
        const refused = await backend.create(
          artifact({
            signature: {
              algorithm: 'ed25519',
              keyId: 'key-1',
              signature: 'c2lnbmF0dXJl',
            } as never,
          })
        );
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error.code).toBe('NOT_IMPLEMENTED');

        // And on update: a signature named by an update is not discarded either.
        const created = await create();
        const updated = await backend.update(created.id, {
          signature: { algorithm: 'ed25519' } as never,
        });
        expect(updated.ok).toBe(false);
        if (!updated.ok) expect(updated.error.code).toBe('NOT_IMPLEMENTED');
      }
    );

    it.runIf(keepsProvenance)(
      'carries a signature and an approval through the round trip',
      async () => {
        const created = await create({
          signature: {
            algorithm: 'ed25519',
            keyId: 'key-1',
            signature: 'c2lnbmF0dXJl',
            signedAt: new Date('2026-01-01T00:00:00.000Z'),
            manifestDigest: 'sha256:abc',
          } as never,
          approvals: [
            {
              approver: 'auditor',
              approvedAt: new Date('2026-01-02T00:00:00.000Z'),
              manifestDigest: 'sha256:abc',
              note: 'reviewed',
            },
          ],
        });

        const read = await backend.read(created.id);
        if (!read.ok || !read.value) throw new Error('read returned nothing');

        expect(read.value.signature).toBeDefined();
        expect(read.value.approvals).toHaveLength(1);
        // Pinned to the digest, never to a name: an approval that named only the
        // artefact would survive every later edit of it.
        expect(read.value.approvals?.[0].manifestDigest).toBe('sha256:abc');
        expect(read.value.approvals?.[0].approver).toBe('auditor');
      }
    );
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
//                   THE BACKEND THIS HOST CANNOT EXERCISE
// ═══════════════════════════════════════════════════════════════════════════════

// PostgreSQL is not a candidate above: `pg` is not installed here, there is no
// network route to install it and no server to reach, and no PostgreSQL
// engine is available in-process the way `node:sqlite` is for SQLite. Its
// query and version layer is exercised in `postgresql.test.ts` against a mock
// pool — which checks the SQL it builds and how it reads rows back, not that
// PostgreSQL accepts that SQL. Nothing in this repository has run it against
// a PostgreSQL server.
