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
 * **Which backends are actually exercised.** Memory and JSON-file: both run
 * every case below. SQLite and PostgreSQL cannot: their drivers
 * (`better-sqlite3`, `pg`) are optional peer dependencies, neither is installed
 * on this host and there is no network route to install them. They are not
 * silently skipped either — the last block asserts the one part of the contract
 * they do honour, which is that their unbuilt query and version layer refuses
 * instead of answering "none".
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import type { Artifact, IBackend } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';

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
  },
];

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE CONTRACT
// ═══════════════════════════════════════════════════════════════════════════════

describe.each(candidates)('IBackend contract: $name', ({ open }) => {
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
    expect(read.value.stats).toEqual({ downloads: 1234, stars: 56, views: 78 });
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
    expect(updated.value.createdAt.getTime()).toBe(created.createdAt.getTime());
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
    if (!read.ok || !read.value) throw new Error('soft delete removed the row');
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

    const one = await backend.find({ filter: { type: ArtifactType.PERSONA } });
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

    const found = await backend.find({ filter: { tags: ['data', 'absent'] } });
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

    const desc = await backend.find({ sort: { field: 'name', order: 'desc' } });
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

    expect(second.value.map((a) => a.id)).toEqual(first.value.map((a) => a.id));
  });

  it('paginates at the edges: past the end, zero-length, and a partial page', async () => {
    for (const slug of ['a', 'b', 'c']) {
      await create({ metadata: { ...artifact().metadata, slug, name: slug } });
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

  it('gives each transaction its own identity', async () => {
    const first = await backend.beginTransaction();
    const second = await backend.beginTransaction();
    if (!first.ok || !second.ok) throw new Error('beginTransaction failed');
    expect(first.value.id).not.toBe(second.value.id);
  });

  // ── Provenance (ADR-012) ─────────────────────────────────────────────────

  it('carries a signature and an approval through the round trip', async () => {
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
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   THE BACKENDS THIS HOST CANNOT EXERCISE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * `better-sqlite3` and `pg` are optional peer dependencies and neither is
 * installed here, with no network route to install them, so the contract above
 * cannot be run against the SQL backends — and no test in this repository has
 * ever run their SQL: both suites drive a mock driver.
 *
 * What is asserted here is the part of the contract they do honour. Their query
 * and version layer is unbuilt, and an unbuilt operation must refuse: it used to
 * answer `Ok([])`, `Ok(0)` and `Ok(null)`, which a caller cannot distinguish
 * from an empty registry. These calls return before touching a driver, so the
 * refusal is observable without one.
 */
describe('SQL backends: an unbuilt operation refuses rather than answering "none"', () => {
  const sqlite = new SQLiteBackend({ filename: ':memory:' });
  const postgres = new PostgreSQLBackend({
    host: 'localhost',
    port: 5432,
    database: 'unused',
    user: 'unused',
    password: 'unused',
  });

  const backends = [
    { name: 'SQLite', backend: sqlite as IBackend },
    { name: 'PostgreSQL', backend: postgres as IBackend },
  ];

  describe.each(backends)('$name', ({ name, backend }) => {
    it('refuses find()', async () => {
      const result = await backend.find({});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_IMPLEMENTED');
        expect(result.error.message).toContain(name);
        expect(result.error.message).toContain('find()');
      }
    });

    it('refuses count() instead of answering zero', async () => {
      const result = await backend.count({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
    });

    it('refuses findOne() instead of answering null', async () => {
      const result = await backend.findOne({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
    });

    it('refuses listVersions() instead of answering an empty history', async () => {
      const result = await backend.listVersions('any');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
    });

    it('refuses getVersion() instead of answering null', async () => {
      const result = await backend.getVersion('any', '1.0.0');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
    });

    it('refuses createVersion()', async () => {
      const result = await backend.createVersion({
        artifactId: 'any',
        version: '1.0.0',
        source: 'persona X {}',
        published: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
    });
  });
});
