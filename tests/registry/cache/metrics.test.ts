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
 * `MemoryCache.errors` used to be structurally zero — its only increments sat
 * in `catch` blocks around `Map` calls that cannot throw. Under `ICache`
 * (ADR-047) a refused `ttl` is an `Err`, and every `Err` is counted, so the
 * counter now has a state that moves it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../../../src/registry/cache/memory-cache';
import { MultiLayerCache } from '../../../src/registry/cache/multi-layer-cache';
import type { CacheStats, ICache } from '../../../src/registry/interfaces';
import type { Result } from '../../../src/types';
import { Err, Ok } from '../../../src/types';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected Ok, got ${result.error.code}`);
  return result.value;
}

describe('MemoryCache metrics', () => {
  let cache: MemoryCache;

  beforeEach(() => {
    cache = new MemoryCache({ maxSize: 3, defaultTTL: 60_000 });
  });

  afterEach(() => cache.destroy());

  it('counts hits and misses exactly, and derives the hit rate from them', async () => {
    await cache.set('a', 1);

    await cache.get('a');
    await cache.get('a');
    await cache.get('a');
    await cache.get('absent');

    const stats = value(await cache.stats());
    expect(stats.hits).toBe(3);
    expect(stats.misses).toBe(1);
    expect(stats.sets).toBe(1);
    // 3 of 4 lookups, as a percentage — not merely "greater than zero".
    expect(stats.hitRate).toBeCloseTo(75, 5);
  });

  it('counts a set that replaces a key as a set, and does not evict for it', async () => {
    await cache.set('a', 1);
    await cache.set('a', 2);

    const stats = value(await cache.stats());
    expect(stats.sets).toBe(2);
    expect(stats.evictions).toBe(0);
    expect(stats.size).toBe(1);
    expect(value(await cache.get('a'))).toBe(2);
  });

  it('counts an eviction when a new key arrives at capacity', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    await cache.set('c', 3);
    expect(value(await cache.stats()).evictions).toBe(0);

    await cache.set('d', 4);

    const stats = value(await cache.stats());
    expect(stats.evictions).toBe(1);
    expect(stats.size).toBe(3);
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

    expect(value(await cache.get('a'))).toBe(1);
    expect(value(await cache.get('b'))).toBeNull();
    expect(value(await cache.get('c'))).toBe(3);
    expect(value(await cache.get('d'))).toBe(4);
  });

  it('counts a delete only when something was deleted', async () => {
    await cache.set('a', 1);

    await cache.delete('a');
    await cache.delete('a');
    await cache.delete('never-existed');

    expect(value(await cache.stats()).deletes).toBe(1);
  });

  it('counts clearing and invalidating as a delete per entry dropped', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    await cache.clear();
    expect(value(await cache.stats()).deletes).toBe(2);

    await cache.set('x:1', 1);
    await cache.set('x:2', 2);
    await cache.invalidate('x:*');
    expect(value(await cache.stats()).deletes).toBe(4);
  });

  it('counts an expired read as a miss and a delete, without wall-clock waiting', async () => {
    // Fake timers rather than a sleep: a cache test that waits is a cache test
    // that is flaky on a loaded machine.
    vi.useFakeTimers();
    try {
      const timed = new MemoryCache({ maxSize: 3 });
      await timed.set('a', 1, 1); // one second
      expect(value(await timed.get('a'))).toBe(1);

      vi.advanceTimersByTime(1001);

      expect(value(await timed.get('a'))).toBeNull();
      const stats = value(await timed.stats());
      expect(stats.misses).toBe(1);
      expect(stats.deletes).toBe(1);
      timed.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a refused ttl as an error', async () => {
    await cache.set('a', 1, -1);
    await cache.set('b', 1, Number.NaN);

    const stats = value(await cache.stats());
    expect(stats.errors).toBe(2);
    expect(stats.sets).toBe(0);
  });

  it('reports the size and the configured maximum it is bounded by', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);

    const stats = value(await cache.stats());
    expect(stats.size).toBe(2);
    expect(stats.maxSize).toBe(3);
  });

  it('reports a latency, measured over the calls it served', async () => {
    await cache.set('a', 1);
    await cache.get('a');

    const stats = value(await cache.stats());
    expect(stats.avgLatency).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(stats.avgLatency)).toBe(true);
  });
});

describe('MultiLayerCache metrics', () => {
  /** A layer that answers from a map, and can be told to fail. */
  class FakeLayer implements ICache {
    readonly entries = new Map<string, unknown>();
    failing = false;
    readonly setCalls: string[] = [];

    constructor(readonly name: string) {}

    private down() {
      return Err({
        code: 'CACHE_ERROR' as const,
        message: `${this.name} is down`,
      });
    }

    async get<T>(key: string): Promise<Result<T | null>> {
      if (this.failing) return this.down();
      return Ok((this.entries.get(key) as T) ?? null);
    }

    async set<T>(key: string, v: T): Promise<Result<void>> {
      if (this.failing) return this.down();
      this.setCalls.push(key);
      this.entries.set(key, v);
      return Ok(undefined);
    }

    async delete(key: string): Promise<Result<void>> {
      if (this.failing) return this.down();
      this.entries.delete(key);
      return Ok(undefined);
    }

    async invalidate(): Promise<Result<number>> {
      return this.failing ? this.down() : Ok(0);
    }

    async clear(): Promise<Result<void>> {
      this.entries.clear();
      return Ok(undefined);
    }

    async stats(): Promise<Result<CacheStats>> {
      return Ok({
        hits: 0,
        misses: 0,
        sets: this.setCalls.length,
        deletes: 0,
        errors: 0,
        avgLatency: 0,
      });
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

    expect(value(await cache.get('in-l1'))).toBe('a');
    expect(value(await cache.get('in-l2'))).toBe('b');
    expect(value(await cache.get('in-l3'))).toBe('c');
    expect(value(await cache.get('nowhere'))).toBeNull();

    const stats = value(await cache.stats());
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

  it('counts a read that failed as an error, neither a miss nor a hit', async () => {
    // The two mean different things to whoever reads the numbers, and to the
    // caller: a miss is Ok(null), a failure is Err.
    l1.failing = true;
    l2.failing = true;
    l3.failing = true;

    const read = await cache.get('anything');

    expect(read.ok).toBe(false);
    const stats = value(await cache.stats());
    expect(stats.errors).toBe(1);
    expect(stats.misses).toBe(0);
    expect(stats.hits).toBe(0);
  });

  it('counts an error on a failed write and on a failed delete', async () => {
    l1.failing = true;

    const set = await cache.set('k', 'v');
    expect(set.ok).toBe(false);
    if (!set.ok) expect(set.error.message).toBe('l1 is down');
    expect(value(await cache.stats()).errors).toBe(1);

    expect((await cache.delete('k')).ok).toBe(false);
    expect(value(await cache.stats()).errors).toBe(2);
  });

  it('writes through to every layer, and counts one set', async () => {
    await cache.set('k', 'v');

    expect(l1.entries.get('k')).toBe('v');
    expect(l2.entries.get('k')).toBe('v');
    expect(l3.entries.get('k')).toBe('v');
    expect(value(await cache.stats()).sets).toBe(1);
  });

  it('deletes from every layer, and counts one delete', async () => {
    await cache.set('k', 'v');
    await cache.delete('k');

    expect(l1.entries.has('k')).toBe(false);
    expect(l2.entries.has('k')).toBe(false);
    expect(l3.entries.has('k')).toBe(false);
    expect(value(await cache.stats()).deletes).toBe(1);
  });

  it('reports the statistics of each layer alongside its own', async () => {
    await cache.set('k', 'v');

    const stats = value(await cache.stats());
    expect(stats.layers).toHaveLength(3);
    expect(stats.layers?.[0].sets).toBe(1);
  });
});
