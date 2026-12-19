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
import { MemoryCache } from '../../src/registry/cache/memory-cache';
import { MultiLayerCache } from '../../src/registry/cache/multi-layer-cache';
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
    manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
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
    const strict = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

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
    const strict = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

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
    manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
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
    const lax = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      validateArtifacts: false,
    });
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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    expect(create.value.metadata.slug).toBe('analyst');

    const found = await manager.readBySlug('analyst');
    if (!found.ok || !found.value) throw new Error('readBySlug found nothing');
    expect(found.value.id).toBe(create.value.id);
  });

  it('answers null for a slug nothing uses', async () => {
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    await manager.create(newArtifact());

    const found = await manager.readBySlug('nobody');
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toBeNull();
  });

  it('does not return a soft-deleted artefact by its slug', async () => {
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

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
    manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      cache,
    });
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
    // Every slug key: the previous slug is unknown once the backend wrote.
    expect(cache.calls).toContain('invalidate:artifact:slug:*');
    expect(cache.calls).toContain('invalidate:artifacts:list:*');
    expect(cache.entries.has(`artifact:${create.value.id}`)).toBe(false);
    expect(cache.entries.has('artifact:slug:analyst')).toBe(false);
  });

  it('drops the cached copies when the artefact is deleted, its slug included', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    cache.calls.length = 0;
    await manager.delete(create.value.id);

    expect(cache.calls).toContain(`delete:artifact:${create.value.id}`);
    expect(cache.calls).toContain('invalidate:artifact:slug:*');
    expect(cache.calls).toContain('invalidate:artifacts:list:*');
    expect(cache.entries.has('artifact:slug:analyst')).toBe(false);
  });

  it('drops cached list pages when an artefact is created', async () => {
    cache.calls.length = 0;
    await manager.create(newArtifact());
    expect(cache.calls[0]).toBe('invalidate:artifacts:list:*');
  });

  it('leaves the cache alone when there was nothing to delete', async () => {
    cache.calls.length = 0;
    const deleted = await manager.delete('no-such-id');

    expect(deleted.ok).toBe(true);
    if (deleted.ok) expect(deleted.value).toBe(false);
    expect(cache.calls).toEqual([]);
  });

  it('caches a filtered, paginated query as a list page', async () => {
    await manager.create(newArtifact());

    const query: Query = {
      filter: { type: ArtifactType.PERSONA, tags: ['analysis'], author: 'ada' },
      pagination: { offset: 0, limit: 10 },
    };

    const first = await manager.find(query);
    expect(first.ok).toBe(true);
    expect(
      [...cache.entries.keys()].filter((k) => k.startsWith('artifacts:list:'))
    ).toHaveLength(1);

    // Served from the cache the second time: emptying the backend does not
    // change the answer.
    await backend.clear();
    const second = await manager.find(query);
    if (!second.ok) throw new Error(second.error.message);
    expect(second.value).toHaveLength(1);
  });

  it('keys a page by every term: published, deleted, skills, organization and sort', async () => {
    // The key used to keep type, tags and author only: the page of
    // `published: true` answered `published: false`, and a live page a
    // `deleted: true` query.
    const draft = await manager.create(newArtifact());
    if (!draft.ok) throw new Error(draft.error.message);
    const page = { offset: 0, limit: 10 };

    const published = await manager.find({
      filter: { published: true },
      pagination: page,
    });
    expect(published.ok && published.value).toEqual([]);
    const drafts = await manager.find({
      filter: { published: false },
      pagination: page,
    });
    expect(drafts.ok && drafts.value.map((a) => a.id)).toEqual([
      draft.value.id,
    ]);

    const live = await manager.find({
      filter: { deleted: false },
      pagination: page,
    });
    expect(live.ok && live.value).toHaveLength(1);
    const deleted = await manager.find({
      filter: { deleted: true },
      pagination: page,
    });
    expect(deleted.ok && deleted.value).toEqual([]);

    for (const filter of [
      { skills: ['nothing-has-this'] },
      { organization: 'nobody' },
    ]) {
      const narrowed = await manager.find({ filter, pagination: page });
      expect(narrowed.ok && narrowed.value).toEqual([]);
    }

    const keys = new Set(
      [...cache.entries.keys()].filter((k) => k.startsWith('artifacts:list:'))
    );
    expect(keys.size).toBe(6);

    await manager.find({
      sort: { field: 'name', order: 'asc' },
      pagination: page,
    });
    await manager.find({
      sort: { field: 'name', order: 'desc' },
      pagination: page,
    });
    expect(
      [...cache.entries.keys()].filter((k) => k.startsWith('artifacts:list:'))
    ).toHaveLength(8);
  });

  it('gives one query one key, whatever the order of its fields', async () => {
    await manager.find({
      filter: { published: false, type: ArtifactType.PERSONA },
      pagination: { offset: 0, limit: 5 },
    });
    await manager.find({
      pagination: { limit: 5, offset: 0 },
      filter: { type: ArtifactType.PERSONA, published: false },
    });
    expect(
      [...cache.entries.keys()].filter((k) => k.startsWith('artifacts:list:'))
    ).toHaveLength(1);
  });

  it('does not cache a query with no pagination', async () => {
    await manager.create(newArtifact());
    cache.calls.length = 0;

    await manager.find({ filter: { type: ArtifactType.PERSONA } });

    // Unbounded result sets are not cacheable, so the cache is not consulted
    // at all for them.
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
    const plain = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    const cleared = await plain.clearCache();
    expect(cleared.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT A CACHE FAILURE MEANS (ADR-047)
// ═══════════════════════════════════════════════════════════════════════════════

/** A shipped MemoryCache whose chosen operations answer `Err`, or reject. */
class BrokenCache extends MemoryCache {
  failing = new Set<'get' | 'set' | 'invalidate' | 'delete' | 'clear'>();
  rejecting = false;

  private broken<T>(): Promise<Result<T>> {
    if (this.rejecting) return Promise.reject(new Error('host cache threw'));
    return Promise.resolve(
      Err({ code: 'CACHE_ERROR' as const, message: 'cache unreachable' })
    );
  }

  override get<T>(key: string): Promise<Result<T | null>> {
    return this.failing.has('get') ? this.broken() : super.get<T>(key);
  }
  override set<T>(key: string, v: T, ttl?: number): Promise<Result<void>> {
    return this.failing.has('set') ? this.broken() : super.set(key, v, ttl);
  }
  override delete(key: string): Promise<Result<void>> {
    return this.failing.has('delete') ? this.broken() : super.delete(key);
  }
  override invalidate(pattern: string): Promise<Result<number>> {
    return this.failing.has('invalidate')
      ? this.broken()
      : super.invalidate(pattern);
  }
  override clear(): Promise<Result<void>> {
    return this.failing.has('clear') ? this.broken() : super.clear();
  }
}

describe('RegistryManager over a shipped cache', () => {
  let backend: MemoryBackend;
  let cache: BrokenCache;
  let manager: RegistryManager;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    cache = new BrokenCache();
    manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      cache,
    });
  });

  afterEach(() => cache.destroy());

  it('takes MemoryCache and MultiLayerCache as they ship, with no adapter', async () => {
    // The defect ADR-047 closes: the package's own caches implemented another
    // interface and could not be passed here at all.
    const layered = new MultiLayerCache({ l1: new MemoryCache(), l2: cache });
    const viaLayers = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      cache: layered,
    });

    const create = await viaLayers.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    await backend.purge(create.value.id);

    const read = await viaLayers.read(create.value.id);
    expect(read.ok && read.value?.id).toBe(create.value.id);
  });

  it('reads through to the backend when the cache fails to answer', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    cache.failing.add('get');

    const read = await manager.read(create.value.id);

    expect(read.ok && read.value?.metadata.name).toBe('Analyst');
  });

  it('commits a write whose cache populate failed, and reports it as done', async () => {
    cache.failing.add('set');

    const create = await manager.create(newArtifact());

    expect(create.ok).toBe(true);
    // Absent, not wrong: the next read goes to the backend.
    expect(await cache.get('artifact:slug:analyst')).toEqual({
      ok: true,
      value: null,
    });
  });

  it('reports a failed invalidation as CACHE_ERROR, saying the write was committed', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    cache.failing.add('invalidate');

    const updated = await manager.update(create.value.id, {
      metadata: { description: 'Revised' },
    });

    expect(updated.ok).toBe(false);
    if (updated.ok) return;
    expect(updated.error.code).toBe('CACHE_ERROR');
    expect(updated.error.details).toEqual({
      committed: true,
      artifactId: create.value.id,
    });
    expect(updated.error.message).toContain('clearCache()');
    // Committed, as the error says.
    const stored = await backend.read(create.value.id);
    expect(stored.ok && stored.value?.metadata.description).toBe('Revised');
  });

  it('never serves the copy it could not drop, until clearCache() succeeds', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    // The slug entry is cached; its invalidation will fail.
    await manager.readBySlug('analyst');
    cache.failing.add('invalidate');

    const deleted = await manager.delete(create.value.id);
    expect(deleted.ok).toBe(false);

    // The cache still holds the deleted artefact under its slug…
    const held = await cache.get('artifact:slug:analyst');
    expect(held.ok && held.value).toBeTruthy();
    // …and the manager does not serve it.
    const bySlug = await manager.readBySlug('analyst');
    expect(bySlug.ok && bySlug.value).toBeNull();

    // A clear that fails leaves the cache distrusted.
    cache.failing.add('clear');
    expect((await manager.clearCache()).ok).toBe(false);
    expect((await manager.readBySlug('analyst')).ok).toBe(true);

    // A clear that succeeds restores reading through it.
    cache.failing.clear();
    expect((await manager.clearCache()).ok).toBe(true);
    const again = await manager.create(newArtifact());
    if (!again.ok) throw new Error(again.error.message);
    await backend.purge(again.value.id);
    const served = await manager.read(again.value.id);
    expect(served.ok && served.value?.id).toBe(again.value.id);
  });

  it('attempts every drop even after one fails', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    cache.failing.add('delete');

    await manager.update(create.value.id, { metadata: { name: 'Senior' } });

    // The id key's delete failed; the slug invalidation still ran.
    expect(await cache.get('artifact:slug:analyst')).toEqual({
      ok: true,
      value: null,
    });
  });

  it('keeps its Result contract when a host cache rejects instead of answering', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    cache.rejecting = true;
    cache.failing.add('get');
    cache.failing.add('invalidate');

    await expect(manager.read(create.value.id)).resolves.toMatchObject({
      ok: true,
    });
    const updated = await manager.update(create.value.id, {
      metadata: { name: 'Senior' },
    });
    expect(updated.ok).toBe(false);
    if (!updated.ok) {
      expect(updated.error.code).toBe('CACHE_ERROR');
      expect((updated.error.cause as { message: string }).message).toContain(
        'host cache threw'
      );
    }
  });

  it('serves a new artefact on a cached page once it is created', async () => {
    const query: Query = {
      filter: { type: ArtifactType.PERSONA },
      pagination: { offset: 0, limit: 10 },
    };
    await manager.create(newArtifact());
    const first = await manager.find(query);
    expect(first.ok && first.value).toHaveLength(1);

    await manager.create(
      newArtifact({
        metadata: { name: 'Second', version: '1.0.0', tags: [], skills: [] },
      })
    );

    const second = await manager.find(query);
    expect(second.ok && second.value).toHaveLength(2);
  });

  it('does not serve a renamed artefact under its old slug', async () => {
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    await manager.readBySlug('analyst');

    const renamed = await manager.update(create.value.id, {
      metadata: { slug: 'senior-analyst' },
    });
    expect(renamed.ok).toBe(true);

    const old = await manager.readBySlug('analyst');
    expect(old.ok && old.value).toBeNull();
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

  it('delegates to the search engine, and answers with the stored artefact', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      searchEngine: engine,
    });
    const created = await manager.create(newArtifact());
    if (!created.ok) throw new Error(created.error.message);
    engine.results = [{ id: created.value.id, score: 0.9 }];

    const results = await manager.search({ query: 'analyst' });

    if (!results.ok) throw new Error(results.error.message);
    expect(results.value).toEqual([
      { id: created.value.id, score: 0.9, artifact: created.value },
    ]);
    expect(engine.searched).toHaveLength(1);
    expect(engine.searched[0].query).toBe('analyst');
  });

  it('drops a hit the index kept after the backend lost or deleted it', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      searchEngine: engine,
    });
    const created = await manager.create(newArtifact());
    if (!created.ok) throw new Error(created.error.message);
    await backend.delete(created.value.id);
    engine.results = [
      { id: 'never-stored', score: 1 },
      { id: created.value.id, score: 0.5 },
    ];

    const results = await manager.search({ query: 'analyst' });
    expect(results.ok && results.value).toEqual([]);
  });

  it('keeps the search index in step with the artefacts', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      searchEngine: engine,
    });

    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);
    expect(engine.indexed).toEqual([create.value.id]);

    await manager.update(create.value.id, { metadata: { name: 'Senior' } });
    expect(engine.updated).toEqual([create.value.id]);

    await manager.delete(create.value.id);
    expect(engine.removed).toEqual([create.value.id]);
  });

  it('reports an index that could not follow a committed write, rather than ignoring it', async () => {
    // An index that missed a delete keeps answering with the deleted artefact.
    const engine = new RecordingSearchEngine();
    engine.remove = async () =>
      Err({ code: 'CONNECTION_ERROR', message: 'index unreachable' });
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      searchEngine: engine,
    });
    const create = await manager.create(newArtifact());
    if (!create.ok) throw new Error(create.error.message);

    const deleted = await manager.delete(create.value.id);

    expect(deleted.ok).toBe(false);
    if (deleted.ok) return;
    expect(deleted.error.code).toBe('REGISTRY_ERROR');
    expect(deleted.error.details).toEqual({
      committed: true,
      artifactId: create.value.id,
    });
    expect((await backend.read(create.value.id)).ok).toBe(true);
  });

  it('does not remove anything from the index when nothing was deleted', async () => {
    const engine = new RecordingSearchEngine();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
      searchEngine: engine,
    });

    await manager.delete('no-such-id');
    expect(engine.removed).toEqual([]);
  });

  it('falls back to matching name, description, tags and skills', async () => {
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    await manager.create(
      newArtifact({ metadata: { name: 'Zebra', version: '1.0.0', tags: [] } })
    );

    const results = await manager.search({ query: 'ZEBRA' });
    if (!results.ok) throw new Error(results.error.message);
    expect(results.value).toHaveLength(1);
  });

  it('returns nothing — successfully — when nothing matches', async () => {
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    await manager.create(newArtifact());

    const results = await manager.search({ query: 'nothing-like-this' });
    expect(results.ok).toBe(true);
    if (results.ok) expect(results.value).toEqual([]);
  });

  it('honours the filter it is given while falling back', async () => {
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });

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
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

    const stats = await manager.stats();
    expect(stats.ok).toBe(false);
    if (!stats.ok) expect(stats.error.code).toBe('CONNECTION_ERROR');
  });

  it('fails rather than reporting zero totals when listing fails', async () => {
    const failing = new FailingBackend('find');
    await failing.connect();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend: failing,
    });

    const stats = await manager.stats();
    expect(stats.ok).toBe(false);
    if (!stats.ok) expect(stats.error.code).toBe('CONNECTION_ERROR');
  });
});
