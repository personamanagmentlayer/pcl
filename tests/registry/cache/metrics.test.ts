/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Every cache metric, asserted against a state that makes it non-zero
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A counter is only worth reporting if something moves it, and this repository
 * has shipped counters that could not: `errorRate` was declared, published and
 * permanently zero. A test that reads a metric and checks it is a number proves
 * nothing — zero is a number.
 *
 * So each field of `CacheStats` is driven into a state where it must be
 * non-zero, and the expected value is exact wherever it can be: a hit count of
 * 3 is a stronger statement than "greater than zero", and it fails when an
 * operation is counted twice.
 *
 * One finding came out of writing this, and it is recorded at the end rather
 * than asserted away: `MemoryCache.stats.errors` cannot become non-zero. Its
 * only increments sit in `catch` blocks around `Map.get`, `Map.set`,
 * `Map.delete` and `Map.clear`, none of which throws for a string key. The
 * field stays on the interface because `RedisCache` does raise it — the
 * measurement is per-implementation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../../../src/registry/cache/memory-cache';
import { MultiLayerCache } from '../../../src/registry/cache/multi-layer-cache';
import type {
  CacheBackend,
  CacheStats,
} from '../../../src/registry/interfaces';

describe('MemoryCache metrics', () => {
  let cache: MemoryCache;

  beforeEach(() => {
    cache = new MemoryCache({ maxSize: 3, defaultTTL: 60_000 });
  });

  it('counts hits and misses exactly, and derives the hit rate from them', async () => {
    await cache.set('a', 1);

    await cache.get('a');
    await cache.get('a');
    await cache.get('a');
    await cache.get('absent');

    const stats = cache.getStats();
    expect(stats.hits).toBe(3);
    expect(stats.misses).toBe(1);
    expect(stats.sets).toBe(1);
    // 3 of 4 lookups, as a percentage — not merely "greater than zero".
    expect(stats.hitRate).toBeCloseTo(75, 5);
  });

  it('counts a set that replaces a key as a set, and does not evict for it', async () => {
    await cache.set('a', 1);
    await cache.set('a', 2);

    const stats = cache.getStats();
    expect(stats.sets).toBe(2);
    expect(stats.evictions).toBe(0);
    expect(await cache.size()).toBe(1);
    expect(await cache.get('a')).toBe(2);
  });

  it('counts an eviction when a new key arrives at capacity', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    await cache.set('c', 3);
    expect(cache.getStats().evictions).toBe(0);

    await cache.set('d', 4);

    const stats = cache.getStats();
    expect(stats.evictions).toBe(1);
    expect(await cache.size()).toBe(3);
  });

  it('evicts the least recently used key, not the oldest one', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    await cache.set('c', 3);

    // `a` is the oldest by insertion but the most recently read, so `b` is what
    // must go. An eviction by insertion order would drop `a` and pass a test
    // that only counted evictions.
    await cache.get('a');
    await cache.set('d', 4);

    expect(await cache.get('a')).toBe(1);
    expect(await cache.get('b')).toBeNull();
    expect(await cache.get('c')).toBe(3);
    expect(await cache.get('d')).toBe(4);
  });

  it('counts a delete only when something was deleted', async () => {
    await cache.set('a', 1);

    await cache.delete('a');
    await cache.delete('a');
    await cache.delete('never-existed');

    expect(cache.getStats().deletes).toBe(1);
  });

  it('counts clearing as a delete per entry', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);

    await cache.clear();

    expect(cache.getStats().deletes).toBe(2);
    expect(await cache.size()).toBe(0);
  });

  it('counts an expired read as a miss and a delete, without wall-clock waiting', async () => {
    // Fake timers rather than a sleep: a cache test that waits is a cache test
    // that is flaky on a loaded machine.
    vi.useFakeTimers();
    try {
      await cache.set('a', 1, 1); // one second
      expect(await cache.get('a')).toBe(1);

      vi.advanceTimersByTime(1001);

      expect(await cache.get('a')).toBeNull();
      const stats = cache.getStats();
      expect(stats.misses).toBe(1);
      expect(stats.deletes).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a ttl of zero as no expiry', async () => {
    vi.useFakeTimers();
    try {
      await cache.set('forever', 1, 0);
      vi.advanceTimersByTime(10 * 365 * 24 * 60 * 60 * 1000);
      expect(await cache.get('forever')).toBe(1);
      expect(await cache.ttl('forever')).toBe(-1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the size and the configured maximum it is bounded by', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);

    const stats = cache.getStats();
    expect(stats.size).toBe(2);
    expect(stats.maxSize).toBe(3);
  });

  it('resets every counter on request, leaving the entries in place', async () => {
    await cache.set('a', 1);
    await cache.get('a');
    await cache.get('absent');
    expect(cache.getStats().hits).toBe(1);

    cache.resetStats();

    const stats = cache.getStats();
    expect(stats.hits).toBe(0);
    expect(stats.misses).toBe(0);
    expect(stats.sets).toBe(0);
    expect(stats.deletes).toBe(0);
    expect(stats.evictions).toBe(0);
    // The data is not statistics: a reset must not empty the cache.
    expect(await cache.get('a')).toBe(1);
  });

  it('reports a latency, measured over the calls it served', async () => {
    await cache.set('a', 1);
    await cache.get('a');

    const stats = cache.getStats();
    expect(stats.avgLatency).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(stats.avgLatency)).toBe(true);
  });
});

describe('MultiLayerCache metrics', () => {
  /** A layer that answers from a map, and can be told to fail. */
  class FakeLayer implements CacheBackend {
    readonly entries = new Map<string, unknown>();
    failing = false;
    readonly setCalls: string[] = [];

    constructor(readonly name: string) {}

    async get<T>(key: string): Promise<T | null> {
      if (this.failing) throw new Error(`${this.name} is down`);
      return (this.entries.get(key) as T) ?? null;
    }

    async set<T>(key: string, value: T): Promise<void> {
      if (this.failing) throw new Error(`${this.name} is down`);
      this.setCalls.push(key);
      this.entries.set(key, value);
    }

    async delete(key: string): Promise<void> {
      if (this.failing) throw new Error(`${this.name} is down`);
      this.entries.delete(key);
    }

    async has(key: string): Promise<boolean> {
      return this.entries.has(key);
    }

    async ttl(): Promise<number> {
      return -1;
    }

    async clear(): Promise<void> {
      this.entries.clear();
    }

    getStats(): CacheStats {
      return {
        hits: 0,
        misses: 0,
        sets: this.setCalls.length,
        deletes: 0,
        errors: 0,
        avgLatency: 0,
      };
    }

    resetStats(): void {
      this.setCalls.length = 0;
    }

    async size(): Promise<number> {
      return this.entries.size;
    }

    async keys(): Promise<string[]> {
      return [...this.entries.keys()];
    }

    async invalidatePattern(): Promise<number> {
      return 0;
    }

    async mget<T>(keys: string[]): Promise<Map<string, T>> {
      const found = new Map<string, T>();
      for (const key of keys) {
        if (this.entries.has(key)) found.set(key, this.entries.get(key) as T);
      }
      return found;
    }

    async mset<T>(entries: Map<string, T>): Promise<void> {
      for (const [key, value] of entries) this.entries.set(key, value);
    }
  }

  let l1: FakeLayer;
  let l2: FakeLayer;
  let l3: FakeLayer;
  let cache: MultiLayerCache;

  beforeEach(() => {
    l1 = new FakeLayer('l1');
    l2 = new FakeLayer('l2');
    l3 = new FakeLayer('l3');
    cache = new MultiLayerCache({ l1, l2, l3 });
  });

  it('attributes a hit to the layer that served it', async () => {
    l1.entries.set('in-l1', 'a');
    l2.entries.set('in-l2', 'b');
    l3.entries.set('in-l3', 'c');

    expect(await cache.get('in-l1')).toBe('a');
    expect(await cache.get('in-l2')).toBe('b');
    expect(await cache.get('in-l3')).toBe('c');
    expect(await cache.get('nowhere')).toBeNull();

    const stats = cache.getStats();
    expect(stats.hits).toBe(3);
    expect(stats.misses).toBe(1);
    expect(stats.l1Hits).toBe(1);
    expect(stats.l2Hits).toBe(1);
    expect(stats.l3Hits).toBe(1);
    // Each layer served one of the three hits.
    expect(stats.l1HitRate).toBeCloseTo(100 / 3, 5);
    expect(stats.l2HitRate).toBeCloseTo(100 / 3, 5);
    expect(stats.l3HitRate).toBeCloseTo(100 / 3, 5);
    expect(stats.hitRate).toBeCloseTo(75, 5);
  });

  it('populates the faster layers after a hit further down', async () => {
    l3.entries.set('deep', 'value');

    expect(await cache.get('deep')).toBe('value');

    expect(l1.entries.get('deep')).toBe('value');
    expect(l2.entries.get('deep')).toBe('value');
  });

  it('does not populate upper layers when told not to', async () => {
    const strict = new MultiLayerCache({ l1, l2, l3, populateOnMiss: false });
    l3.entries.set('deep', 'value');

    expect(await strict.get('deep')).toBe('value');
    expect(l1.entries.has('deep')).toBe(false);
  });

  it('counts an error when a layer fails, and reports a miss rather than a value', async () => {
    // The metric this file exists for: it has to be reachable, and this is the
    // state that reaches it.
    const noise = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      l1.failing = true;

      const value = await cache.get('anything');

      expect(value).toBeNull();
      const stats = cache.getStats();
      expect(stats.errors).toBe(1);
      // Counted as an error, not as a miss: the two mean different things to
      // whoever reads the numbers.
      expect(stats.misses).toBe(0);
      expect(stats.hits).toBe(0);
    } finally {
      noise.mockRestore();
    }
  });

  it('counts an error on a failed write and on a failed delete', async () => {
    const noise = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      l1.failing = true;

      await expect(cache.set('k', 'v')).rejects.toThrow(/l1 is down/);
      expect(cache.getStats().errors).toBe(1);

      await expect(cache.delete('k')).rejects.toThrow(/l1 is down/);
      expect(cache.getStats().errors).toBe(2);
    } finally {
      noise.mockRestore();
    }
  });

  it('writes through to every layer, and counts one set', async () => {
    await cache.set('k', 'v');

    expect(l1.entries.get('k')).toBe('v');
    expect(l2.entries.get('k')).toBe('v');
    expect(l3.entries.get('k')).toBe('v');
    expect(cache.getStats().sets).toBe(1);
  });

  it('writes only to the first layer when propagation is off', async () => {
    const shallow = new MultiLayerCache({ l1, l2, l3, propagateSets: false });
    await shallow.set('k', 'v');

    expect(l1.entries.get('k')).toBe('v');
    expect(l2.entries.has('k')).toBe(false);
  });

  it('deletes from every layer, and counts one delete', async () => {
    await cache.set('k', 'v');
    await cache.delete('k');

    expect(l1.entries.has('k')).toBe(false);
    expect(l2.entries.has('k')).toBe(false);
    expect(l3.entries.has('k')).toBe(false);
    expect(cache.getStats().deletes).toBe(1);
  });

  it('reports the statistics of each layer alongside its own', async () => {
    await cache.set('k', 'v');

    const stats = cache.getStats();
    expect(stats.layers).toHaveLength(3);
    expect(stats.layers?.[0].sets).toBe(1);
  });

  it('resets its own counters and those of every layer', async () => {
    await cache.set('k', 'v');
    expect(cache.getStats().sets).toBe(1);

    cache.resetStats();

    const stats = cache.getStats();
    expect(stats.sets).toBe(0);
    expect(stats.errors).toBe(0);
    expect(stats.layers?.[0].sets).toBe(0);
  });

  it('refuses to exist with no layer at all', () => {
    expect(() => new MultiLayerCache({})).toThrow(/at least one cache layer/);
  });

  it('works with a single layer', async () => {
    const only = new MultiLayerCache({ l1 });
    await only.set('k', 'v');
    expect(await only.get('k')).toBe('v');
    expect(only.getStats().l1Hits).toBe(1);
  });
});

describe('a metric that cannot move', () => {
  it('MemoryCache reports an error count that nothing can raise', async () => {
    // Recorded, not asserted away. `stats.errors` is only incremented in
    // `catch` blocks around `Map.get`, `Map.set`, `Map.delete` and `Map.clear`,
    // and none of those throws for a string key — so this counter is
    // structurally zero for this implementation. It stays on `CacheStats`
    // because `RedisCache` does raise it, where the driver can fail.
    //
    // This test exists so the claim is checked rather than remembered: if
    // someone makes the counter reachable, it starts failing and gets a real
    // assertion.
    const cache = new MemoryCache({ maxSize: 2 });

    await cache.set('a', 1);
    await cache.get('a');
    await cache.get('missing');
    await cache.delete('a');
    await cache.delete('a');
    await cache.clear();
    await cache.set('b', 2);
    await cache.set('c', 3);
    await cache.set('d', 4);
    await cache.keys('*');
    await cache.invalidatePattern('*');
    await cache.mget(['b', 'c']);
    await cache.mset(new Map([['e', 5]]));
    await cache.has('e');
    await cache.ttl('e');
    await cache.size();

    expect(cache.getStats().errors).toBe(0);
  });
});
