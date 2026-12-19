/**
 * MemoryCache against the `ICache` contract (ADR-047): every operation
 * answers a `Result`, `Ok(null)` is a miss, a refused `ttl` is an `Err`
 * counted in `errors`. Expiry is driven by fake timers, not by sleeping.
 */

import { MemoryCache } from '../../../src/registry/cache/memory-cache';
import type { CacheStats } from '../../../src/registry/interfaces';
import type { Result } from '../../../src/types';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected Ok, got ${result.error.code}`);
  return result.value;
}

async function statsOf(cache: MemoryCache): Promise<CacheStats> {
  return value(await cache.stats());
}

describe('MemoryCache', () => {
  let cache: MemoryCache;

  beforeEach(() => {
    vi.useFakeTimers();
    cache = new MemoryCache({
      maxSize: 100,
      defaultTTL: 60_000,
      cleanupInterval: 1_000,
    });
  });

  afterEach(() => {
    cache.destroy();
    vi.useRealTimers();
  });

  describe('reads and writes', () => {
    it('answers what was set', async () => {
      expect(value(await cache.set('key1', 'value1'))).toBeUndefined();
      expect(value(await cache.get<string>('key1'))).toBe('value1');
    });

    it('answers Ok(null) for a miss', async () => {
      const miss = await cache.get('absent');
      expect(miss).toEqual({ ok: true, value: null });
    });

    it('keeps structured values, falsy values included', async () => {
      const obj = { nested: { data: [1, 2, 3] }, flag: true };
      await cache.set('obj', obj);
      await cache.set('zero', 0);
      await cache.set('false', false);
      await cache.set('empty', '');

      expect(value(await cache.get('obj'))).toEqual(obj);
      expect(value(await cache.get('zero'))).toBe(0);
      expect(value(await cache.get('false'))).toBe(false);
      expect(value(await cache.get('empty'))).toBe('');
    });

    it('overwrites an existing key', async () => {
      await cache.set('key', 'value1');
      await cache.set('key', 'value2');
      expect(value(await cache.get('key'))).toBe('value2');
    });

    it('deletes one key', async () => {
      await cache.set('key1', 'value1');
      await cache.set('key2', 'value2');
      value(await cache.delete('key1'));

      expect(value(await cache.get('key1'))).toBeNull();
      expect(value(await cache.get('key2'))).toBe('value2');
    });

    it('does not count the delete of an absent key', async () => {
      value(await cache.delete('absent'));
      expect((await statsOf(cache)).deletes).toBe(0);
    });

    it('clears every key', async () => {
      await cache.set('key1', 'value1');
      await cache.set('key2', 'value2');
      value(await cache.clear());

      expect(value(await cache.get('key1'))).toBeNull();
      expect(value(await cache.get('key2'))).toBeNull();
      expect((await statsOf(cache)).size).toBe(0);
    });
  });

  describe('ttl', () => {
    it('expires an entry after its ttl in seconds', async () => {
      await cache.set('key', 'value', 10);

      vi.advanceTimersByTime(9_999);
      expect(value(await cache.get('key'))).toBe('value');

      vi.advanceTimersByTime(1);
      expect(value(await cache.get('key'))).toBeNull();
    });

    it('reads ttl 0 as no expiry', async () => {
      await cache.set('key', 'value', 0);
      // Moves the clock without firing the sweep once per second of a year.
      vi.setSystemTime(Date.now() + 365 * 24 * 3_600_000);
      vi.advanceTimersByTime(1_000);
      expect(value(await cache.get('key'))).toBe('value');
    });

    it('takes the configured default, in milliseconds, when ttl is omitted', async () => {
      await cache.set('key', 'value');

      vi.advanceTimersByTime(59_999);
      expect(value(await cache.get('key'))).toBe('value');
      vi.advanceTimersByTime(1);
      expect(value(await cache.get('key'))).toBeNull();
    });

    it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
      'refuses ttl %s with VALIDATION_ERROR, counted, and stores nothing',
      async (ttl) => {
        const refused = await cache.set('key', 'value', ttl);

        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
        expect(value(await cache.get('key'))).toBeNull();
        expect((await statsOf(cache)).errors).toBe(1);
      }
    );

    it('counts the delete of an entry found expired', async () => {
      await cache.set('key', 'value', 1);
      vi.advanceTimersByTime(1_000);

      expect(value(await cache.get('key'))).toBeNull();
      expect((await statsOf(cache)).deletes).toBe(1);
    });

    it('sweeps expired entries on its cleanup interval', async () => {
      await cache.set('a', 1, 0.5);
      await cache.set('b', 2, 0.5);
      await cache.set('kept', 3, 0);

      vi.advanceTimersByTime(1_000);

      const stats = await statsOf(cache);
      expect(stats.size).toBe(1);
      expect(stats.deletes).toBe(2);
    });
  });

  describe('LRU eviction', () => {
    it('spares a key that was read, by moving it to the most recent position', async () => {
      // A test that slept 10ms and asserted only that `get` returned the value
      // passed while recency was a millisecond timestamp and three entries
      // written in one millisecond were indistinguishable.
      const lru = new MemoryCache({ maxSize: 2 });

      await lru.set('read-later', 'a');
      await lru.set('untouched', 'b');
      expect(value(await lru.get('read-later'))).toBe('a');

      await lru.set('newcomer', 'c');

      expect(value(await lru.get('read-later'))).toBe('a');
      expect(value(await lru.get('untouched'))).toBeNull();
      expect(value(await lru.get('newcomer'))).toBe('c');
      lru.destroy();
    });

    it('counts evictions, and does not evict to overwrite an existing key', async () => {
      const small = new MemoryCache({ maxSize: 2 });

      await small.set('key1', 'value1');
      await small.set('key2', 'value2');
      await small.set('key1', 'updated');
      expect(value(await small.stats()).evictions).toBe(0);

      await small.set('key3', 'value3');
      expect(value(await small.stats()).evictions).toBe(1);
      small.destroy();
    });

    it('holds one entry at maxSize 1', async () => {
      const tiny = new MemoryCache({ maxSize: 1 });

      await tiny.set('key1', 'value1');
      await tiny.set('key2', 'value2');

      expect(value(await tiny.get('key1'))).toBeNull();
      expect(value(await tiny.get('key2'))).toBe('value2');
      tiny.destroy();
    });
  });

  describe('invalidate', () => {
    beforeEach(async () => {
      await cache.set('user:1', 'Alice');
      await cache.set('user:2', 'Bob');
      await cache.set('post:1', 'Hello');
    });

    it('drops the keys a glob matches and answers how many', async () => {
      expect(value(await cache.invalidate('user:*'))).toBe(2);

      expect(value(await cache.get('user:1'))).toBeNull();
      expect(value(await cache.get('user:2'))).toBeNull();
      expect(value(await cache.get('post:1'))).toBe('Hello');
      expect((await statsOf(cache)).deletes).toBe(2);
    });

    it('matches one character with ?', async () => {
      expect(value(await cache.invalidate('user:?'))).toBe(2);
    });

    it('matches a pattern without wildcards exactly', async () => {
      await cache.set('user:10', 'Carol');
      expect(value(await cache.invalidate('user:1'))).toBe(1);
      expect(value(await cache.get('user:10'))).toBe('Carol');
    });

    it('reads regex metacharacters literally', async () => {
      await cache.set('test.key', 'dot');
      await cache.set('testXkey', 'x');

      expect(value(await cache.invalidate('test.key'))).toBe(1);
      expect(value(await cache.get('testXkey'))).toBe('x');
    });

    it('answers 0 when nothing matches', async () => {
      expect(value(await cache.invalidate('nomatch:*'))).toBe(0);
    });
  });

  describe('stats', () => {
    it('counts hits, misses and the hit rate', async () => {
      await cache.set('key1', 'value1');
      await cache.get('key1');
      await cache.get('key2');
      await cache.get('key1');

      const stats = await statsOf(cache);
      expect(stats.hits).toBe(2);
      expect(stats.misses).toBe(1);
      expect(stats.hitRate).toBeCloseTo(66.67, 1);
      expect(stats.avgLatency).toBeGreaterThanOrEqual(0);
    });

    it('reports a 0 hit rate before any read', async () => {
      expect((await statsOf(cache)).hitRate).toBe(0);
    });

    it('reports size, maxSize and an estimate of memory', async () => {
      const empty = await statsOf(cache);
      expect(empty.size).toBe(0);
      expect(empty.maxSize).toBe(100);
      expect(empty.memoryUsage).toBe(0);

      await cache.set('key1', 'a'.repeat(1000));
      const filled = await statsOf(cache);
      expect(filled.size).toBe(1);
      expect(filled.memoryUsage).toBeGreaterThan(2000);
    });

    it('reports memory as unknown, not smaller, when a value has no JSON form', async () => {
      await cache.set('big', 10n);
      expect((await statsOf(cache)).memoryUsage).toBeUndefined();
    });
  });

  describe('destroy', () => {
    it('drops every entry and count and stops the sweep', async () => {
      await cache.set('key', 'value', 1);
      await cache.get('key');

      cache.destroy();

      const stats = await statsOf(cache);
      expect(stats.size).toBe(0);
      expect(stats.hits).toBe(0);
      expect(stats.sets).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('uses its defaults without a configuration', async () => {
    const defaults = new MemoryCache();
    expect(value(await defaults.stats()).maxSize).toBe(1000);
    defaults.destroy();
  });
});
