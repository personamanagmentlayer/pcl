/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What RegistryManager does around the backend
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `RegistryManager` is not a pass-through: it validates, generates slugs,
 * populates and invalidates a cache, maintains a search index and decides what
 * a failure means. Its existing suite covered slug generation, validation and
 * plain CRUD over a real memory backend — 59.6% of statements on 2026-10-10 —
 * and left every path that only runs when a cache or a search engine is
 * configured, plus `publish`, `readBySlug`, the search fallback and every
 * failure propagation.
 *
 * Those paths are where the two defects this file pins down lived:
 *
 * `publish(artifactId, version)` ignored its `version` argument. Publishing
 * `9.9.9` of an artefact stored at `1.0.0` returned `Ok(true)` and printed a
 * success line — the same shape of failure as an install that resolves nothing
 * and reports a green check. It also mapped a failed write to `Ok(false)`,
 * which no consumer in this repository distinguishes from success.
 *
 * The doubles below are plain recording objects rather than module mocks, so
 * what is asserted is the sequence of calls the manager actually made.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { RegistryManager } from '../../src/registry/manager';
import type {
  Artifact,
  ArtifactUpdate,
  CacheStats,
  ICache,
  ISearchEngine,
  Query,
  SearchCriteria,
  SearchResult,
} from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import type { Result } from '../../src/types';
import { Err, Ok } from '../../src/types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              DOUBLES
// ═══════════════════════════════════════════════════════════════════════════════

/** A cache that records every call, so cache *behaviour* can be asserted. */
class RecordingCache implements ICache {
  readonly entries = new Map<string, unknown>();
  readonly calls: string[] = [];

  async get<T>(key: string): Promise<Result<T | null>> {
    this.calls.push(`get:${key}`);
    return Ok((this.entries.get(key) as T) ?? null);
  }

  async set<T>(key: string, value: T): Promise<Result<void>> {
    this.calls.push(`set:${key}`);
    this.entries.set(key, value);
    return Ok(undefined);
  }

  async delete(key: string): Promise<Result<void>> {
    this.calls.push(`delete:${key}`);
    this.entries.delete(key);
    return Ok(undefined);
  }

  async invalidate(pattern: string): Promise<Result<number>> {
    this.calls.push(`invalidate:${pattern}`);
    const prefix = pattern.replace(/\*$/, '');
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return Ok(removed);
  }

  async clear(): Promise<Result<void>> {
    this.calls.push('clear');
    this.entries.clear();
    return Ok(undefined);
  }

  async stats(): Promise<Result<CacheStats>> {
    this.calls.push('stats');
    return Ok({
      hits: 4,
      misses: 1,
      sets: 2,
      deletes: 0,
      errors: 0,
      avgLatency: 1.5,
    });
  }
}

/** A search engine that records what it was asked to index and to search. */
class RecordingSearchEngine implements ISearchEngine {
  readonly indexed: string[] = [];
  readonly updated: string[] = [];
  readonly removed: string[] = [];
  readonly searched: SearchCriteria[] = [];
  results: SearchResult[] = [];

  async index(artifact: Artifact): Promise<Result<void>> {
    this.indexed.push(artifact.id);
    return Ok(undefined);
  }

  async indexBulk(artifacts: Artifact[]): Promise<Result<number>> {
    for (const artifact of artifacts) this.indexed.push(artifact.id);
    return Ok(artifacts.length);
  }

  async remove(id: string): Promise<Result<void>> {
    this.removed.push(id);
    return Ok(undefined);
  }

  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    this.searched.push(criteria);
    return Ok(this.results);
  }

  async update(artifact: Artifact): Promise<Result<void>> {
    this.updated.push(artifact.id);
    return Ok(undefined);
  }

  async clear(): Promise<Result<void>> {
    return Ok(undefined);
  }
}

/** A backend whose chosen operation fails, to check what the manager does. */
class FailingBackend extends MemoryBackend {
  constructor(private readonly failing: 'update' | 'count' | 'find' | 'read') {
    super();
  }

  private refuse<T>(): Result<T> {
    return Err({
      code: 'CONNECTION_ERROR',
      message: 'backend unavailable',
      span: {
        start: { line: 0, column: 0, offset: 0 },
        end: { line: 0, column: 0, offset: 0 },
      },
    });
  }

  override async update(
    id: string,
    updates: ArtifactUpdate
  ): Promise<Result<Artifact>> {
    if (this.failing === 'update') return this.refuse();
    return super.update(id, updates);
  }

  override async count(query: Query): Promise<Result<number>> {
    if (this.failing === 'count') return this.refuse();
    return super.count(query);
  }

  override async find(query: Query): Promise<Result<Artifact[]>> {
    if (this.failing === 'find') return this.refuse();
    return super.find(query);
  }

  override async read(id: string): Promise<Result<Artifact | null>> {
    if (this.failing === 'read') return this.refuse();
    return super.read(id);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              FIXTURE
// ═══════════════════════════════════════════════════════════════════════════════

function newArtifact(
  overrides: Partial<Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>> = {}
): Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name: 'Analyst',
      description: 'Reads data',
      version: '1.0.0',
      author: 'ada',
      tags: ['analysis'],
      skills: ['statistics'],
      ...overrides.metadata,
    },
    source: 'persona Analyst {}',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PUBLISH
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager.publish', () => {
  let backend: MemoryBackend;
  let manager: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    manager = new RegistryManager({ backend });
  });

  async function created() {
    const result = await manager.create(newArtifact());
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  it('publishes the version the artefact is actually stored at', async () => {
    const artifact = await created();

    const published = await manager.publish(artifact.id, '1.0.0');
    expect(published.ok).toBe(true);
    if (published.ok) expect(published.value).toBe(true);

    const read = await backend.read(artifact.id);
    if (!read.ok || !read.value) throw new Error('read returned nothing');
    expect(read.value.published).toBe(true);
  });

  it('refuses a version the artefact is not at, and names the one it is', async () => {
    const artifact = await created();

    const published = await manager.publish(artifact.id, '9.9.9');

    // The whole point: this used to be Ok(true).
    expect(published.ok).toBe(false);
    if (!published.ok) {
      expect(published.error.code).toBe('VALIDATION_ERROR');
      expect(published.error.message).toContain('9.9.9');
      expect(published.error.message).toContain('1.0.0');
    }

    // And it must not have published anything on the way to refusing.
    const read = await backend.read(artifact.id);
    if (!read.ok || !read.value) throw new Error('read returned nothing');
    expect(read.value.published).toBe(false);
  });

  it('refuses an artefact that does not exist', async () => {
    const published = await manager.publish('no-such-id', '1.0.0');

    expect(published.ok).toBe(false);
    if (!published.ok) {
      expect(published.error.code).toBe('NOT_FOUND');
      expect(published.error.message).toContain('no-such-id');
    }
  });

  it('reports a failed write as a failure, not as Ok(false)', async () => {
    const failing = new FailingBackend('update');
    await failing.connect();
    const strict = new RegistryManager({ backend: failing });

    const create = await strict.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    const published = await strict.publish(create.value.id, '1.0.0');

    expect(published.ok).toBe(false);
    if (!published.ok) {
      expect(published.error.code).toBe('CONNECTION_ERROR');
    }
  });

  it('propagates a read failure instead of reporting the artefact absent', async () => {
    // A backend that cannot be reached is not the same thing as an artefact
    // that does not exist, and a caller retries one but not the other.
    const failing = new FailingBackend('read');
    await failing.connect();
    const strict = new RegistryManager({ backend: failing });

    const published = await strict.publish('some-id', '1.0.0');
    expect(published.ok).toBe(false);
    if (!published.ok) expect(published.error.code).toBe('CONNECTION_ERROR');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              UPDATE
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager.update', () => {
  let backend: MemoryBackend;
  let manager: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    manager = new RegistryManager({ backend });
  });

  it('accepts a single metadata field and keeps the rest', async () => {
    // Expressible at all only because the parameter is `ArtifactUpdate`: with
    // `Partial<Artifact>` the `metadata` here had to be complete.
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    const updated = await manager.update(create.value.id, {
      metadata: { description: 'Reads data and says what it means' },
    });

    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.value.metadata.description).toBe(
      'Reads data and says what it means'
    );
    expect(updated.value.metadata.name).toBe('Analyst');
    expect(updated.value.metadata.version).toBe('1.0.0');
    expect(updated.value.metadata.tags).toEqual(['analysis']);
  });

  it('refuses invalid metadata before the backend is asked to write it', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    const updated = await manager.update(create.value.id, {
      metadata: { version: 'not-a-version' },
    });

    expect(updated.ok).toBe(false);
    if (!updated.ok) {
      expect(updated.error.code).toBe('VALIDATION_ERROR');
      expect(updated.error.message).toContain('not-a-version');
    }

    // Nothing was written: the stored version is untouched.
    const read = await backend.read(create.value.id);
    if (!read.ok || !read.value) throw new Error('read returned nothing');
    expect(read.value.metadata.version).toBe('1.0.0');
  });

  it('writes without validating when validation is switched off', async () => {
    const lax = new RegistryManager({ backend, validateArtifacts: false });
    const create = await lax.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    const updated = await lax.update(create.value.id, {
      metadata: { version: 'not-a-version' },
    });
    expect(updated.ok).toBe(true);
    if (updated.ok)
      expect(updated.value.metadata.version).toBe('not-a-version');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SLUG LOOKUP
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager.readBySlug', () => {
  let backend: MemoryBackend;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
  });

  it('finds an artefact by the slug it generated', async () => {
    const manager = new RegistryManager({ backend });
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    expect(create.value.metadata.slug).toBe('analyst');

    const found = await manager.readBySlug('analyst');
    if (!found.ok || !found.value) throw new Error('readBySlug found nothing');
    expect(found.value.id).toBe(create.value.id);
  });

  it('answers null for a slug nothing uses', async () => {
    const manager = new RegistryManager({ backend });
    await manager.create(newArtifact());

    const found = await manager.readBySlug('nobody');
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toBeNull();
  });

  it('does not return a soft-deleted artefact by its slug', async () => {
    const manager = new RegistryManager({ backend });
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    await manager.delete(create.value.id);

    const found = await manager.readBySlug('analyst');
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toBeNull();
  });

  it('propagates a backend failure rather than reporting no match', async () => {
    const failing = new FailingBackend('find');
    await failing.connect();
    const manager = new RegistryManager({ backend: failing });

    const found = await manager.readBySlug('analyst');
    expect(found.ok).toBe(false);
    if (!found.ok) expect(found.error.code).toBe('CONNECTION_ERROR');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CACHE
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager with a cache', () => {
  let backend: MemoryBackend;
  let cache: RecordingCache;
  let manager: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    cache = new RecordingCache();
    manager = new RegistryManager({ backend, cache });
  });

  it('caches a created artefact under its id and its slug', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    expect(cache.calls).toContain(`set:artifact:${create.value.id}`);
    expect(cache.calls).toContain('set:artifact:slug:analyst');
  });

  it('serves a second read from the cache without asking the backend', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    // Proven by removing the row from the backend: if the second read still
    // answers, it came from the cache.
    await backend.purge(create.value.id);

    const read = await manager.read(create.value.id);
    if (!read.ok || !read.value) throw new Error('read returned nothing');
    expect(read.value.id).toBe(create.value.id);
    expect(cache.calls).toContain(`get:artifact:${create.value.id}`);
  });

  it('populates the cache on a miss', async () => {
    const direct = await backend.create(newArtifact());
    if (!direct.ok) throw new Error(direct.error.message);

    const read = await manager.read(direct.value.id);
    expect(read.ok).toBe(true);
    expect(cache.entries.has(`artifact:${direct.value.id}`)).toBe(true);
  });

  it('drops the cached copies when the artefact is updated', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    cache.calls.length = 0;
    await manager.update(create.value.id, { metadata: { name: 'Senior' } });

    expect(cache.calls).toContain(`delete:artifact:${create.value.id}`);
    expect(cache.calls).toContain('delete:artifact:slug:analyst');
    expect(cache.calls).toContain('invalidate:artifacts:list:*');
    expect(cache.entries.has(`artifact:${create.value.id}`)).toBe(false);
  });

  it('drops the cached copies when the artefact is deleted', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    cache.calls.length = 0;
    await manager.delete(create.value.id);

    expect(cache.calls).toContain(`delete:artifact:${create.value.id}`);
    expect(cache.calls).toContain('invalidate:artifacts:*');
  });

  it('leaves the cache alone when there was nothing to delete', async () => {
    cache.calls.length = 0;
    const deleted = await manager.delete('no-such-id');

    expect(deleted.ok).toBe(true);
    if (deleted.ok) expect(deleted.value).toBe(false);
    expect(cache.calls).toEqual([]);
  });

  it('caches a filtered, paginated query under a key naming its terms', async () => {
    await manager.create(newArtifact());

    const query: Query = {
      filter: { type: ArtifactType.PERSONA, tags: ['analysis'], author: 'ada' },
      pagination: { offset: 0, limit: 10 },
    };

    const first = await manager.find(query);
    expect(first.ok).toBe(true);

    const key =
      'artifacts:list:type:persona:tags:analysis:author:ada:offset:0:limit:10';
    expect(cache.entries.has(key)).toBe(true);

    // Served from the cache the second time: emptying the backend does not
    // change the answer.
    await backend.clear();
    const second = await manager.find(query);
    if (!second.ok) throw new Error(second.error.message);
    expect(second.value).toHaveLength(1);
  });

  it('does not cache a query with no pagination', async () => {
    await manager.create(newArtifact());
    cache.calls.length = 0;

    await manager.find({ filter: { type: ArtifactType.PERSONA } });

    // Unbounded result sets are not cacheable, so the cache is not consulted
    // at all for them.
    expect(cache.calls).toEqual([]);
  });

  it('does not cache a query whose filter has more than three terms', async () => {
    await manager.create(newArtifact());
    cache.calls.length = 0;

    await manager.find({
      filter: {
        type: ArtifactType.PERSONA,
        tags: ['analysis'],
        author: 'ada',
        published: false,
      },
      pagination: { offset: 0, limit: 10 },
    });

    expect(cache.calls).toEqual([]);
  });

  it('reports cache statistics as part of registry statistics', async () => {
    await manager.create(newArtifact());

    const stats = await manager.stats();
    if (!stats.ok) throw new Error(stats.error.message);

    expect(stats.value.cache).toBeDefined();
    expect(stats.value.cache?.hits).toBe(4);
    expect(cache.calls).toContain('stats');
  });

  it('clears the cache on request', async () => {
    await manager.create(newArtifact());
    expect(cache.entries.size).toBeGreaterThan(0);

    const cleared = await manager.clearCache();
    expect(cleared.ok).toBe(true);
    expect(cache.entries.size).toBe(0);
  });

  it('clearing is a no-op, not a failure, with no cache configured', async () => {
    const plain = new RegistryManager({ backend });
    const cleared = await plain.clearCache();
    expect(cleared.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SEARCH
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager.search', () => {
  let backend: MemoryBackend;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
  });

  it('delegates to the search engine when one is configured', async () => {
    const engine = new RecordingSearchEngine();
    engine.results = [{ id: 'from-engine', score: 0.9 }];
    const manager = new RegistryManager({ backend, searchEngine: engine });

    const results = await manager.search({ query: 'analyst' });

    if (!results.ok) throw new Error(results.error.message);
    expect(results.value).toEqual([{ id: 'from-engine', score: 0.9 }]);
    expect(engine.searched).toHaveLength(1);
    expect(engine.searched[0].query).toBe('analyst');
  });

  it('keeps the search index in step with the artefacts', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({ backend, searchEngine: engine });

    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    expect(engine.indexed).toEqual([create.value.id]);

    await manager.update(create.value.id, { metadata: { name: 'Senior' } });
    expect(engine.updated).toEqual([create.value.id]);

    await manager.delete(create.value.id);
    expect(engine.removed).toEqual([create.value.id]);
  });

  it('does not remove anything from the index when nothing was deleted', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({ backend, searchEngine: engine });

    await manager.delete('no-such-id');
    expect(engine.removed).toEqual([]);
  });

  it('falls back to matching name, description, tags and skills', async () => {
    const manager = new RegistryManager({ backend });
    const byName = await manager.create(
      newArtifact({
        metadata: { name: 'Zebra', version: '1.0.0', tags: [], skills: [] },
      })
    );
    const byDescription = await manager.create(
      newArtifact({
        metadata: {
          name: 'Second',
          description: 'mentions zebra once',
          version: '1.0.0',
          tags: [],
          skills: [],
        },
      })
    );
    const byTag = await manager.create(
      newArtifact({
        metadata: {
          name: 'Third',
          version: '1.0.0',
          tags: ['zebra'],
          skills: [],
        },
      })
    );
    const bySkill = await manager.create(
      newArtifact({
        metadata: {
          name: 'Fourth',
          version: '1.0.0',
          tags: [],
          skills: ['zebra-handling'],
        },
      })
    );
    await manager.create(
      newArtifact({
        metadata: {
          name: 'Unrelated',
          version: '1.0.0',
          tags: ['horse'],
          skills: [],
        },
      })
    );
    if (!byName.ok || !byDescription.ok || !byTag.ok || !bySkill.ok) {
      throw new Error('fixture creation failed');
    }

    const results = await manager.search({ query: 'zebra' });
    if (!results.ok) throw new Error(results.error.message);

    // Real rows, with ids — a full-text search that returns nothing while rows
    // match is the failure this asserts against.
    expect(results.value).toHaveLength(4);
    expect(new Set(results.value.map((r) => r.artifact?.id))).toEqual(
      new Set([
        byName.value.id,
        byDescription.value.id,
        byTag.value.id,
        bySkill.value.id,
      ])
    );
    expect(results.value.every((r) => r.score === 1)).toBe(true);
  });

  it('matches regardless of case', async () => {
    const manager = new RegistryManager({ backend });
    await manager.create(
      newArtifact({ metadata: { name: 'Zebra', version: '1.0.0', tags: [] } })
    );

    const results = await manager.search({ query: 'ZEBRA' });
    if (!results.ok) throw new Error(results.error.message);
    expect(results.value).toHaveLength(1);
  });

  it('returns nothing — successfully — when nothing matches', async () => {
    const manager = new RegistryManager({ backend });
    await manager.create(newArtifact());

    const results = await manager.search({ query: 'nothing-like-this' });
    expect(results.ok).toBe(true);
    if (results.ok) expect(results.value).toEqual([]);
  });

  it('honours the filter it is given while falling back', async () => {
    const manager = new RegistryManager({ backend });
    await manager.create(
      newArtifact({
        type: ArtifactType.PERSONA,
        metadata: { name: 'Zebra One', version: '1.0.0', tags: [] },
      })
    );
    await manager.create(
      newArtifact({
        type: ArtifactType.TEAM,
        metadata: { name: 'Zebra Two', version: '1.0.0', tags: [] },
      })
    );

    const results = await manager.search({
      query: 'zebra',
      filter: { type: ArtifactType.TEAM },
    });
    if (!results.ok) throw new Error(results.error.message);
    expect(results.value).toHaveLength(1);
    expect(results.value[0].artifact?.metadata.name).toBe('Zebra Two');
  });

  it('propagates a backend failure instead of reporting no results', async () => {
    const failing = new FailingBackend('find');
    await failing.connect();
    const manager = new RegistryManager({ backend: failing });

    const results = await manager.search({ query: 'anything' });
    expect(results.ok).toBe(false);
    if (!results.ok) expect(results.error.code).toBe('CONNECTION_ERROR');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              STATISTICS
// ═══════════════════════════════════════════════════════════════════════════════

describe('RegistryManager.stats', () => {
  it('sums the downloads and stars it stores', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const manager = new RegistryManager({ backend });

    await manager.create(
      newArtifact({
        metadata: { name: 'One', version: '1.0.0', tags: [] },
        stats: { downloads: 10, stars: 1, views: 0 },
      })
    );
    await manager.create(
      newArtifact({
        type: ArtifactType.SKILL,
        metadata: { name: 'Two', version: '1.0.0', tags: [] },
        stats: { downloads: 5, stars: 2, views: 0 },
      })
    );

    const stats = await manager.stats();
    if (!stats.ok) throw new Error(stats.error.message);

    expect(stats.value.total).toBe(2);
    expect(stats.value.totalDownloads).toBe(15);
    expect(stats.value.totalStars).toBe(3);
    expect(stats.value.byType.persona).toBe(1);
    expect(stats.value.byType.skill).toBe(1);
    expect(stats.value.byType.team).toBe(0);
    expect(stats.value.byType.workflow).toBe(0);
    expect(stats.value.cache).toBeUndefined();
  });

  it('fails rather than reporting an empty registry when counting fails', async () => {
    const failing = new FailingBackend('count');
    await failing.connect();
    const manager = new RegistryManager({ backend: failing });

    const stats = await manager.stats();
    expect(stats.ok).toBe(false);
    if (!stats.ok) expect(stats.error.code).toBe('CONNECTION_ERROR');
  });

  it('fails rather than reporting zero totals when listing fails', async () => {
    const failing = new FailingBackend('find');
    await failing.connect();
    const manager = new RegistryManager({ backend: failing });

    const stats = await manager.stats();
    expect(stats.ok).toBe(false);
    if (!stats.ok) expect(stats.error.code).toBe('CONNECTION_ERROR');
  });
});
