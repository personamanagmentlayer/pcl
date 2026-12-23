/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `cache: exact(ttl: …)`: the cache's own decisions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D9, decision D15 of 2026-10-18: exact replay only. Similarity
 * matching is gone — it scored "deploy staging to production" and its inverse
 * 1.0000 and would have replayed one as the other — and with it the
 * per-persona metadata, the confidence floor, the eviction-policy menu and the
 * export/import of cached answers. What is left is a map from a SHA-256 key to
 * a value, bounded in time and in size; this file pins what it decides:
 *
 *   - a configuration with no bound is refused;
 *   - a miss and a hit are counted as what they are, an expired entry counts
 *     as a miss and leaves;
 *   - a hit returns the value and its age, nothing else;
 *   - `clear` erases everything and says how much (GDPR art. 17).
 *
 * The clock is injected: expiry is asserted against fixed instants.
 * Eviction order and key derivation are in `response-cache-bounds.test.ts`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ResponseCache } from '../../../src/runtime/cache/response-cache';
import {
  DEFAULT_CACHE_MAX_ENTRIES,
  type CacheConfig,
} from '../../../src/runtime/cache/types';

const T0 = Date.UTC(2026, 9, 18, 12, 0, 0);
const MINUTE = 60_000;

function cache<T = string>(config: Partial<CacheConfig> = {}) {
  const clock = { at: T0 };
  const instance = new ResponseCache<T>(
    { ttl: 10 * MINUTE, maxEntries: 100, ...config },
    () => clock.at
  );
  return { cache: instance, clock };
}

describe('configuration', () => {
  it.each([
    ['a zero ttl', { ttl: 0, maxEntries: 1 }],
    ['a negative ttl', { ttl: -1, maxEntries: 1 }],
    ['a NaN ttl', { ttl: Number.NaN, maxEntries: 1 }],
    ['zero entries', { ttl: 1, maxEntries: 0 }],
    ['negative entries', { ttl: 1, maxEntries: -5 }],
    ['NaN entries', { ttl: 1, maxEntries: Number.NaN }],
  ])('refuses %s: a cache with no bound is not a cache', (_, config) => {
    expect(() => new ResponseCache(config)).toThrow(
      'A response cache needs a positive ttl and maxEntries'
    );
  });

  it('bounds a persona’s cache at 256 entries by default', () => {
    expect(DEFAULT_CACHE_MAX_ENTRIES).toBe(256);
  });

  it('starts empty', () => {
    const { cache: c } = cache();

    expect(c.getStats()).toEqual({ hits: 0, misses: 0, totalEntries: 0 });
  });
});

describe('get and set', () => {
  it('misses an unknown key and counts the miss', () => {
    const { cache: c } = cache();

    expect(c.get('k')).toBeNull();
    expect(c.getStats()).toEqual({ hits: 0, misses: 1, totalEntries: 0 });
  });

  it('returns the stored value and its age on a hit, and counts the hit', () => {
    const { cache: c, clock } = cache();
    c.set('k', 'answer');
    clock.at = T0 + 1_500;

    expect(c.get('k')).toEqual({ value: 'answer', ageMs: 1_500, ordinal: 1 });
    expect(c.getStats()).toEqual({ hits: 1, misses: 0, totalEntries: 1 });
  });

  it('matches keys exactly: a different key is a miss, however close', () => {
    const { cache: c } = cache();
    c.set('abc', 'answer');

    expect(c.get('abd')).toBeNull();
    expect(c.get('ABC')).toBeNull();
    expect(c.get('abc ')).toBeNull();
  });

  it('stores any value type and returns the same reference', () => {
    const value = { content: 'four', usage: { totalTokens: 3 } };
    const { cache: c } = cache<typeof value>();
    c.set('k', value);

    expect(c.get('k')!.value).toBe(value);
  });

  it('replaces the value stored under the same key, restarting its age', () => {
    const { cache: c, clock } = cache();
    c.set('k', 'first');
    clock.at = T0 + 5 * MINUTE;
    c.set('k', 'second');
    clock.at = T0 + 12 * MINUTE;

    // Older than the ttl since the first set, younger since the second.
    expect(c.get('k')).toEqual({
      value: 'second',
      ageMs: 7 * MINUTE,
      ordinal: 2,
    });
    expect(c.getStats().totalEntries).toBe(1);
  });

  it('keeps separate keys separate', () => {
    const { cache: c } = cache();
    c.set('a', 'A');
    c.set('b', 'B');

    expect(c.get('a')!.value).toBe('A');
    expect(c.get('b')!.value).toBe('B');
    expect(c.getStats()).toEqual({ hits: 2, misses: 0, totalEntries: 2 });
  });
});

describe('expiry', () => {
  it('hits just before the ttl and misses at it', () => {
    const { cache: c, clock } = cache({ ttl: MINUTE });
    c.set('k', 'answer');

    clock.at = T0 + MINUTE - 1;
    expect(c.get('k')).toEqual({
      value: 'answer',
      ageMs: MINUTE - 1,
      ordinal: 1,
    });

    clock.at = T0 + MINUTE;
    expect(c.get('k')).toBeNull();
  });

  it('deletes an expired entry when it meets it, and counts a miss', () => {
    const { cache: c, clock } = cache({ ttl: MINUTE });
    c.set('k', 'answer');
    clock.at = T0 + MINUTE;

    c.get('k');

    expect(c.getStats()).toEqual({ hits: 0, misses: 1, totalEntries: 0 });
    // Gone, not hidden: going back in time does not bring it back.
    clock.at = T0;
    expect(c.get('k')).toBeNull();
  });

  it('measures age from the store, not from the last read', () => {
    const { cache: c, clock } = cache({ ttl: MINUTE });
    c.set('k', 'answer');
    clock.at = T0 + 40_000;
    expect(c.get('k')).not.toBeNull();

    clock.at = T0 + MINUTE;
    // A read refreshes recency for eviction, never the expiry.
    expect(c.get('k')).toBeNull();
  });
});

describe('clear and statistics', () => {
  it('erases every entry and returns how many went', () => {
    const { cache: c } = cache();
    c.set('a', 'A');
    c.set('b', 'B');

    expect(c.clear()).toBe(2);
    expect(c.get('a')).toBeNull();
    expect(c.getStats().totalEntries).toBe(0);
    expect(c.clear()).toBe(0);
  });

  it('keeps the hit and miss counters across a clear', () => {
    const { cache: c } = cache();
    c.set('a', 'A');
    c.get('a');
    c.get('missing');

    c.clear();

    expect(c.getStats()).toEqual({ hits: 1, misses: 1, totalEntries: 0 });
  });

  it('hands out a copy of the statistics', () => {
    const { cache: c } = cache();
    const stats = c.getStats();
    stats.hits = 99;

    expect(c.getStats().hits).toBe(0);
  });
});
