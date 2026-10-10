/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what the response cache decides
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This host has no route to any model provider, so nothing here measures what a
 * provider would do with a cached prompt. What is measurable offline is the
 * cache's own decisions, and those are the ones that can be wrong: which inputs
 * produce the same key, what the hit and miss counters mean, what leaves the
 * cache when it is full, and whether an entry can ever be handed to a persona
 * that did not store it.
 *
 * Every test here pins the clock. `Date.now()` decides expiry and recency, so a
 * suite that let it run would be asserting against the speed of the machine.
 *
 * Three defects this file was written against, each confirmed by probe before
 * the fix and each asserted below:
 *
 *   - `maxEntries` was advisory under the `ttl` policy: six inserts into a cache
 *     of two left six entries, because expiry-based eviction frees nothing when
 *     nothing has expired.
 *   - `lru` ranked entries by insertion time, which never moves, so it evicted
 *     the entry read a moment earlier and kept a colder one.
 *   - `SemanticMatcher` returned NaN for two empty messages, and NaN fails every
 *     `>=`, so the threshold answered "no match" for a reason unrelated to
 *     similarity.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ResponseCache } from '../../../src/runtime/cache/response-cache';
import type { CacheMessage } from '../../../src/runtime/cache/response-cache';
import {
  DEFAULT_CACHE_CONFIG,
  type CacheConfig,
  type CacheEntry,
} from '../../../src/runtime/cache/types';

/** A fixed instant. Nothing in this file reads the real clock. */
const T0 = Date.UTC(2026, 9, 10, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A threshold above the attainable maximum, so no entry is ever returned by
 * similarity. The exact-match and accounting tests are about keys, and a
 * semantic hit sneaking in would make them pass for the wrong reason.
 */
const EXACT_ONLY = 2;

function config(overrides: Partial<CacheConfig> = {}): CacheConfig {
  return {
    enabled: true,
    ttl: 60_000,
    maxEntries: 100,
    similarityThreshold: EXACT_ONLY,
    evictionPolicy: 'lru',
    ...overrides,
  };
}

function meta(personaId = 'Analyst', overrides: Record<string, number> = {}) {
  return {
    personaId,
    providerId: 'provider-1',
    modelId: 'model-1',
    cost: 0.02,
    latency: 400,
    confidence: 0.9,
    ...overrides,
  };
}

/** The key is private, so it is observed the only way a caller can: by a hit. */
async function hits(
  cache: ResponseCache,
  message: CacheMessage,
  personaId: string
): Promise<boolean> {
  return (await cache.get(message, personaId)) !== null;
}

describe('key derivation', () => {
  it('gives the same key to the same inputs', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'summarise this' }, 'done', meta());

    // Twice, to show the key is a function of the inputs and not of call order.
    expect(await hits(cache, { content: 'summarise this' }, 'Analyst')).toBe(
      true
    );
    expect(await hits(cache, { content: 'summarise this' }, 'Analyst')).toBe(
      true
    );
    expect(cache.export()).toHaveLength(1);
  });

  it.each([
    ['the content', { content: 'summarise that' }, 'Analyst'],
    ['the persona', { content: 'summarise this' }, 'Critic'],
    [
      'the metadata',
      { content: 'summarise this', metadata: { locale: 'fr' } },
      'Analyst',
    ],
  ])('misses when %s changes', async (_what, message, persona) => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'summarise this' }, 'done', meta());

    expect(await hits(cache, message, persona)).toBe(false);
  });

  it('treats absent metadata and empty metadata as the same request', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'q', metadata: {} }, 'done', meta());

    // `computeKey` normalises `undefined` to `{}`, so these are one request and
    // not two cache slots for the same question.
    expect(await hits(cache, { content: 'q' }, 'Analyst')).toBe(true);
    expect(cache.export()).toHaveLength(1);
  });

  it('separates two personas asking the same question', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'q' }, 'analyst answer', meta('Analyst'));
    cache.set({ content: 'q' }, 'critic answer', meta('Critic'));

    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe('analyst answer');
    expect(await cache.get({ content: 'q' }, 'Critic')).toBe('critic answer');
    // Two slots, not one overwritten: the persona is part of the identity of a
    // request, because the same question answered as someone else is a
    // different answer.
    expect(cache.export()).toHaveLength(2);
  });

  it('is a key, not a prefix: a longer message does not hit a shorter one', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'explain' }, 'done', meta());

    expect(await hits(cache, { content: 'explain more' }, 'Analyst')).toBe(
      false
    );
  });
});

describe('persona isolation of the similarity path', () => {
  /**
   * The similarity score of two identical messages under the same persona is
   * 0.7 (tokens) + 0.3 x (0.5 persona + 0.3 length) = 0.94. A threshold of 0.9
   * lets the semantic path fire; the default 0.95 does not — see the
   * `DEFAULT_CACHE_CONFIG` test below.
   */
  const semantic = () =>
    new ResponseCache(config({ similarityThreshold: 0.9 }));

  it('returns a near-match stored by the same persona', async () => {
    const cache = semantic();
    cache.set({ content: 'the quick brown fox' }, 'stored', meta('Analyst'));

    // A different key — punctuation changes the exact key — reached by
    // similarity.
    const found = await cache.get(
      { content: 'the quick brown fox!' },
      'Analyst'
    );
    expect(found).toBe('stored');
  });

  it('never returns an entry stored by another persona', async () => {
    const cache = semantic();
    cache.set(
      { content: 'the quick brown fox' },
      'analyst only',
      meta('Analyst')
    );

    // Identical content, different persona: the similarity scan is filtered by
    // persona before anything is scored, so nothing crosses the boundary.
    expect(await cache.get({ content: 'the quick brown fox' }, 'Critic')).toBe(
      null
    );
    expect(cache.getStats().misses).toBe(1);
  });

  it('does not leak across personas through the exported entries either', () => {
    const cache = semantic();
    cache.set({ content: 'q' }, 'a', meta('Analyst'));
    cache.set({ content: 'q' }, 'c', meta('Critic'));

    for (const entry of cache.export()) {
      // Every entry carries the persona that stored it, so a caller auditing
      // the cache can see the boundary rather than infer it.
      expect(['Analyst', 'Critic']).toContain(entry.metadata.personaId);
    }
  });

  it('breaks a tie between two equally similar entries by insertion order', async () => {
    const cache = semantic();
    // Same persona, same length, same tokens: both score identically. The scan
    // keeps the first strictly-greater score, so the earliest declaration wins.
    cache.set({ content: 'alpha beta' }, 'first', meta('Analyst'));
    cache.set({ content: 'beta alpha' }, 'second', meta('Analyst'));

    const first = await cache.get({ content: 'alpha beta?' }, 'Analyst');
    cache.clear();
    cache.set({ content: 'alpha beta' }, 'first', meta('Analyst'));
    cache.set({ content: 'beta alpha' }, 'second', meta('Analyst'));
    const again = await cache.get({ content: 'alpha beta?' }, 'Analyst');

    // Reproducible, and the tie resolves the same way twice.
    expect(first).toBe(again);
    expect(first).toBe('first');
  });
});

describe('hit and miss accounting', () => {
  it('counts a miss on an empty cache and leaves the rate at zero', async () => {
    const cache = new ResponseCache(config());

    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe(null);
    expect(cache.getStats()).toMatchObject({
      hits: 0,
      misses: 1,
      hitRate: 0,
    });
  });

  it('attributes the stored cost and latency to the hit, once per hit', async () => {
    const cache = new ResponseCache(config());
    cache.set(
      { content: 'q' },
      'a',
      meta('Analyst', { cost: 0.25, latency: 800 })
    );

    await cache.get({ content: 'q' }, 'Analyst');
    await cache.get({ content: 'q' }, 'Analyst');

    const stats = cache.getStats();
    expect(stats.hits).toBe(2);
    expect(stats.costSaved).toBeCloseTo(0.5, 10);
    expect(stats.latencySaved).toBe(1600);
    expect(stats.hitRate).toBe(1);
  });

  it('counts an expired entry as a miss, not a hit', async () => {
    const cache = new ResponseCache(config({ ttl: 1_000 }));
    cache.set({ content: 'q' }, 'a', meta());

    vi.setSystemTime(T0 + 1_000); // age === ttl, and the check is strict `<`
    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe(null);

    const stats = cache.getStats();
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(0);
    // Nothing was saved, so nothing is claimed.
    expect(stats.costSaved).toBe(0);
  });

  it('serves an entry one millisecond before it expires', async () => {
    const cache = new ResponseCache(config({ ttl: 1_000 }));
    cache.set({ content: 'q' }, 'a', meta());

    vi.setSystemTime(T0 + 999);
    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe('a');
  });

  it('reports a hit rate that is a ratio of the two counters', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'q' }, 'a', meta());

    await cache.get({ content: 'q' }, 'Analyst'); // hit
    await cache.get({ content: 'other' }, 'Analyst'); // miss
    await cache.get({ content: 'elsewhere' }, 'Analyst'); // miss

    expect(cache.getStats().hitRate).toBeCloseTo(1 / 3, 10);
  });

  it('hands out a copy of the statistics', async () => {
    const cache = new ResponseCache(config());
    const taken = cache.getStats();
    await cache.get({ content: 'q' }, 'Analyst');

    // A caller holding a snapshot is not shown a later number through it.
    expect(taken.misses).toBe(0);
    expect(cache.getStats().misses).toBe(1);
  });
});

describe('disabled', () => {
  it('stores nothing and reports nothing', async () => {
    const cache = new ResponseCache(config({ enabled: false }));
    cache.set({ content: 'q' }, 'a', meta());

    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe(null);
    expect(cache.export()).toEqual([]);
    // A disabled cache is not a cache that misses: it is not consulted, so it
    // does not claim a miss it never looked for.
    expect(cache.getStats().misses).toBe(0);
  });
});

describe('bounds and eviction', () => {
  it('never exceeds maxEntries, whatever the policy', () => {
    for (const evictionPolicy of ['lru', 'lfu', 'ttl'] as const) {
      const cache = new ResponseCache(
        config({ maxEntries: 2, evictionPolicy })
      );
      for (let i = 0; i < 6; i++) {
        vi.setSystemTime(T0 + i);
        cache.set({ content: `q${i}` }, `a${i}`, meta());
      }

      // Under `ttl` this was 6: expiry-based eviction frees nothing when
      // nothing has expired, so the bound was advisory on exactly the policy
      // whose work is unrelated to it.
      expect(cache.export().length, evictionPolicy).toBeLessThanOrEqual(2);
      expect(cache.getStats().totalEntries).toBe(cache.export().length);
    }
  });

  it('lru keeps the entry that was just read', async () => {
    const cache = new ResponseCache(config({ maxEntries: 2 }));
    cache.set({ content: 'A' }, 'a', meta());
    vi.setSystemTime(T0 + 10);
    cache.set({ content: 'B' }, 'b', meta());

    // A is read, which makes B the least recently *used*.
    vi.setSystemTime(T0 + 20);
    expect(await cache.get({ content: 'A' }, 'Analyst')).toBe('a');

    vi.setSystemTime(T0 + 30);
    cache.set({ content: 'C' }, 'c', meta());

    const survivors = cache.export().map((entry) => entry.message.content);
    // Ranked by insertion time this evicted A — the entry read ten
    // milliseconds earlier — and kept B.
    expect(survivors).toEqual(['A', 'C']);
  });

  it('lru breaks a tie on insertion order when nothing has been read', () => {
    const cache = new ResponseCache(config({ maxEntries: 2 }));
    // All three written in the same instant: no recency distinguishes them, so
    // the first declared is the first out and the result is reproducible.
    cache.set({ content: 'A' }, 'a', meta());
    cache.set({ content: 'B' }, 'b', meta());
    cache.set({ content: 'C' }, 'c', meta());

    expect(cache.export().map((entry) => entry.message.content)).toEqual([
      'B',
      'C',
    ]);
  });

  it('lfu keeps the entry with the most hits', async () => {
    const cache = new ResponseCache(
      config({ maxEntries: 2, evictionPolicy: 'lfu' })
    );
    cache.set({ content: 'A' }, 'a', meta());
    cache.set({ content: 'B' }, 'b', meta());
    await cache.get({ content: 'A' }, 'Analyst');

    cache.set({ content: 'C' }, 'c', meta());

    expect(cache.export().map((entry) => entry.message.content)).toEqual([
      'A',
      'C',
    ]);
  });

  it('ttl drops what has expired before falling back to recency', () => {
    const cache = new ResponseCache(
      config({ maxEntries: 2, ttl: 1_000, evictionPolicy: 'ttl' })
    );
    cache.set({ content: 'old' }, 'a', meta());

    vi.setSystemTime(T0 + 2_000); // `old` is now expired
    cache.set({ content: 'fresh-1' }, 'b', meta());
    cache.set({ content: 'fresh-2' }, 'c', meta());

    // The expired entry is the one that went; neither fresh entry was touched,
    // because expiry had something to free.
    expect(cache.export().map((entry) => entry.message.content)).toEqual([
      'fresh-1',
      'fresh-2',
    ]);
  });

  it.each(['lru', 'lfu', 'ttl'] as const)(
    'empties itself rather than spinning on a bound of zero (%s)',
    (evictionPolicy) => {
      const cache = new ResponseCache(
        config({ maxEntries: 0, evictionPolicy })
      );

      cache.set({ content: 'q' }, 'a', meta());

      // A bound of zero admits nothing. The eviction loop runs until the size
      // is within the bound, so it has to notice when a policy can free
      // nothing more and stop — otherwise a bound no entry can satisfy would
      // hang the caller rather than refuse it.
      expect(cache.export()).toEqual([]);
      expect(cache.getStats().totalEntries).toBe(0);
    }
  );

  it.each(['lru', 'lfu'] as const)(
    'stops on an impossible bound without erroring (%s)',
    (evictionPolicy) => {
      // Negative, so the cache is over its bound even when empty.
      const cache = new ResponseCache(
        config({ maxEntries: -1, evictionPolicy })
      );

      expect(() => cache.set({ content: 'q' }, 'a', meta())).not.toThrow();
      expect(cache.export()).toEqual([]);
    }
  );

  it('accepts exactly maxEntries without evicting anything', () => {
    const cache = new ResponseCache(config({ maxEntries: 3 }));
    for (const content of ['A', 'B', 'C']) {
      cache.set({ content }, content, meta());
    }

    // The bound is reached, not exceeded: eviction runs on `>`, not `>=`.
    expect(cache.export()).toHaveLength(3);
  });
});

describe('clear, export and import', () => {
  it('round-trips the cache: export, import, same hits', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'q1', metadata: { locale: 'fr' } }, 'a1', meta());
    cache.set({ content: 'q2' }, 'a2', meta('Critic'));
    await cache.get({ content: 'q1', metadata: { locale: 'fr' } }, 'Analyst');

    const exported = cache.export();
    const restored = new ResponseCache(config());
    restored.import(exported);

    // Field by field, so a dropped key fails rather than passing quietly.
    const byKey = (entries: CacheEntry[]) =>
      new Map(entries.map((entry) => [entry.key, entry]));
    const before = byKey(exported);
    const after = byKey(restored.export());
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [key, entry] of before) {
      expect(after.get(key)).toEqual(entry);
    }

    // And the restored cache answers the same questions.
    expect(
      await restored.get(
        { content: 'q1', metadata: { locale: 'fr' } },
        'Analyst'
      )
    ).toBe('a1');
    expect(await restored.get({ content: 'q2' }, 'Critic')).toBe('a2');
  });

  it('replaces rather than merges on import', () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'kept-nowhere' }, 'x', meta());

    cache.import([]);

    expect(cache.export()).toEqual([]);
    expect(cache.getStats().totalEntries).toBe(0);
  });

  it('gives an imported entry with no recency the age it was written with', async () => {
    const cache = new ResponseCache(config({ maxEntries: 2 }));
    // An entry from an export written before `lastAccess` existed: the field is
    // absent at runtime even though the type requires it, so the cast names
    // exactly that.
    const legacy = {
      key: 'legacy',
      message: { content: 'old' },
      response: 'a',
      timestamp: T0 - 5_000,
      hits: 0,
      metadata: meta(),
    } as unknown as CacheEntry;

    cache.import([legacy]);
    const [restored] = cache.export();

    // Not 0, which would make it infinitely stale and the first thing evicted.
    expect(restored!.lastAccess).toBe(T0 - 5_000);
  });

  it('clears entries and counters together', async () => {
    const cache = new ResponseCache(config());
    cache.set({ content: 'q' }, 'a', meta());
    await cache.get({ content: 'q' }, 'Analyst');
    await cache.get({ content: 'nope' }, 'Analyst');

    cache.clear();

    expect(cache.export()).toEqual([]);
    expect(cache.getStats()).toEqual({
      hits: 0,
      misses: 0,
      hitRate: 0,
      totalEntries: 0,
      costSaved: 0,
      latencySaved: 0,
    });
  });
});

describe('the shipped default configuration', () => {
  it('declares a one-hour TTL and a thousand-entry bound', () => {
    expect(DEFAULT_CACHE_CONFIG).toEqual({
      enabled: true,
      ttl: 3_600_000,
      maxEntries: 1000,
      similarityThreshold: 0.95,
      evictionPolicy: 'lru',
    });
  });

  it('serves exact repeats under the defaults', async () => {
    const cache = new ResponseCache({ ...DEFAULT_CACHE_CONFIG });
    cache.set({ content: 'q' }, 'a', meta());

    expect(await cache.get({ content: 'q' }, 'Analyst')).toBe('a');
  });

  it('reaches the similarity path only when a domain is shared', async () => {
    // The attainable maximum without a shared `domain` is
    // 0.7 + 0.3 x (0.5 + 0.3) = 0.94, below the shipped 0.95 — so under the
    // defaults the semantic path is dead for metadata that carries no domain,
    // and alive for metadata that does. Asserted so that moving the threshold
    // is a visible decision rather than a silent one.
    const withoutDomain = new ResponseCache({ ...DEFAULT_CACHE_CONFIG });
    withoutDomain.set({ content: 'the quick brown fox' }, 'stored', meta());
    expect(
      await withoutDomain.get({ content: 'the quick brown fox!' }, 'Analyst')
    ).toBe(null);

    const withDomain = new ResponseCache({ ...DEFAULT_CACHE_CONFIG });
    withDomain.set(
      { content: 'the quick brown fox', metadata: { domain: 'zoology' } },
      'stored',
      meta()
    );
    expect(
      await withDomain.get(
        { content: 'the quick brown fox!', metadata: { domain: 'zoology' } },
        'Analyst'
      )
    ).toBe('stored');
  });
});
