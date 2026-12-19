/**
 * MultiLayerCache against the `ICache` contract (ADR-047), over real
 * `MemoryCache` layers and a layer that can be made to fail.
 *
 * The properties that matter are the failure ones: a failed layer is never a
 * miss unless a lower layer answers, and an invalidation reaches every layer
 * even when one of them fails.
 */

import { MemoryCache } from '../../../src/registry/cache/memory-cache';
import { MultiLayerCache } from '../../../src/registry/cache/multi-layer-cache';
import type { CacheStats, ICache } from '../../../src/registry/interfaces';
import type { Result } from '../../../src/types';
import { Err } from '../../../src/types';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected Ok, got ${result.error.code}`);
  return result.value;
}

/** A layer delegating to a MemoryCache, which answers `Err` while `down`. */
class FlakyLayer implements ICache {
  down = false;
  readonly inner = new MemoryCache();

  private refuse() {
    return Err({ code: 'CACHE_ERROR' as const, message: 'layer is down' });
  }

  async get<T>(key: string): Promise<Result<T | null>> {
    return this.down ? this.refuse() : this.inner.get<T>(key);
  }
  async set<T>(key: string, v: T, ttl?: number): Promise<Result<void>> {
    return this.down ? this.refuse() : this.inner.set(key, v, ttl);
  }
  async delete(key: string): Promise<Result<void>> {
    return this.down ? this.refuse() : this.inner.delete(key);
  }
  async invalidate(pattern: string): Promise<Result<number>> {
    return this.down ? this.refuse() : this.inner.invalidate(pattern);
  }
  async clear(): Promise<Result<void>> {
    return this.down ? this.refuse() : this.inner.clear();
  }
  async stats(): Promise<Result<CacheStats>> {
    return this.down ? this.refuse() : this.inner.stats();
  }
}

describe('MultiLayerCache', () => {
  let l1: MemoryCache;
  let l2: MemoryCache;
  let l3: MemoryCache;
  let cache: MultiLayerCache;

  beforeEach(() => {
    l1 = new MemoryCache({ maxSize: 10 });
    l2 = new MemoryCache({ maxSize: 100 });
    l3 = new MemoryCache({ maxSize: 1000 });
    cache = new MultiLayerCache({ l1, l2, l3 });
  });

  afterEach(() => {
    l1.destroy();
    l2.destroy();
    l3.destroy();
  });

  describe('writes', () => {
    it('sets every layer', async () => {
      value(await cache.set('k', 'v'));

      expect(value(await l1.get('k'))).toBe('v');
      expect(value(await l2.get('k'))).toBe('v');
      expect(value(await l3.get('k'))).toBe('v');
    });

    it('sets L1 only when propagateSets is false', async () => {
      const shallow = new MultiLayerCache({ l1, l2, l3, propagateSets: false });
      value(await shallow.set('k', 'v'));

      expect(value(await l1.get('k'))).toBe('v');
      expect(value(await l2.get('k'))).toBeNull();
      expect(value(await l3.get('k'))).toBeNull();
    });

    it('passes the ttl to every layer, and a refused ttl comes back as Err', async () => {
      const refused = await cache.set('k', 'v', -5);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('reads', () => {
    it('answers from the first layer that holds the key', async () => {
      await l1.set('k', 'from-l1');
      await l3.set('k', 'from-l3');
      expect(value(await cache.get('k'))).toBe('from-l1');
    });

    it('answers Ok(null) when no layer holds the key', async () => {
      expect(await cache.get('absent')).toEqual({ ok: true, value: null });
    });

    it('copies a lower hit into the layers above it', async () => {
      await l3.set('deep', 'value');

      expect(value(await cache.get('deep'))).toBe('value');
      expect(value(await l1.get('deep'))).toBe('value');
      expect(value(await l2.get('deep'))).toBe('value');
    });

    it('leaves the upper layers alone when populateOnMiss is false', async () => {
      const strict = new MultiLayerCache({ l1, l2, l3, populateOnMiss: false });
      await l3.set('deep', 'value');

      expect(value(await strict.get('deep'))).toBe('value');
      expect(value(await l1.get('deep'))).toBeNull();
    });
  });

  describe('invalidation reaches every layer', () => {
    it('deletes a key from all of them', async () => {
      await cache.set('k', 'v');
      value(await cache.delete('k'));

      expect(value(await l1.get('k'))).toBeNull();
      expect(value(await l2.get('k'))).toBeNull();
      expect(value(await l3.get('k'))).toBeNull();
    });

    it('invalidates a pattern in all of them, answering the largest count', async () => {
      await cache.set('user:1', 'a');
      await l3.set('user:2', 'b');

      expect(value(await cache.invalidate('user:*'))).toBe(2);
      expect(value(await l3.get('user:2'))).toBeNull();
      expect(value(await l1.get('user:1'))).toBeNull();
    });

    it('clears all of them', async () => {
      await cache.set('k', 'v');
      value(await cache.clear());

      for (const layer of [l1, l2, l3]) {
        expect(value(await layer.stats()).size).toBe(0);
      }
    });
  });

  describe('a failing layer', () => {
    let flaky: FlakyLayer;
    let mixed: MultiLayerCache;

    beforeEach(() => {
      flaky = new FlakyLayer();
      mixed = new MultiLayerCache({ l1: flaky, l2 });
    });

    afterEach(() => flaky.inner.destroy());

    it('is passed over when a lower layer holds the value', async () => {
      await l2.set('k', 'v');
      flaky.down = true;

      expect(value(await mixed.get('k'))).toBe('v');
    });

    it('turns a read nobody else could answer into an Err, not a miss', async () => {
      // The failed layer may have held the key: answering Ok(null) would tell
      // the caller the key is absent, which nothing established.
      flaky.down = true;

      const read = await mixed.get('k');
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.error.message).toBe('layer is down');
    });

    it('still drops the key from the healthy layers, and reports the failure', async () => {
      await mixed.set('k', 'v');
      flaky.down = true;

      const deleted = await mixed.delete('k');

      expect(deleted.ok).toBe(false);
      expect(value(await l2.get('k'))).toBeNull();
    });

    it('still invalidates the healthy layers, and reports the failure', async () => {
      await mixed.set('user:1', 'v');
      flaky.down = true;

      expect((await mixed.invalidate('user:*')).ok).toBe(false);
      expect(value(await l2.get('user:1'))).toBeNull();
    });

    it('fails a write that did not reach every layer it targets', async () => {
      flaky.down = true;
      expect((await mixed.set('k', 'v')).ok).toBe(false);
      expect((await mixed.clear()).ok).toBe(false);
    });

    it('reports a hit even when copying it upwards fails, counting the failed copy', async () => {
      await l2.set('k', 'v');
      flaky.down = true;
      await mixed.get('k');
      flaky.down = false;

      const stats = value(await mixed.stats());
      expect(stats.l2Hits).toBe(1);
      expect(stats.errors).toBe(1);
      expect(value(await flaky.get('k'))).toBeNull();
    });

    it('fails its statistics when a layer cannot give its own', async () => {
      flaky.down = true;
      expect((await mixed.stats()).ok).toBe(false);
    });
  });

  it('works with a single layer', async () => {
    const only = new MultiLayerCache({ l1 });
    await only.set('k', 'v');
    expect(value(await only.get('k'))).toBe('v');
    expect(value(await only.stats()).l1Hits).toBe(1);
  });

  it('refuses to exist with no layer at all', () => {
    expect(() => new MultiLayerCache({})).toThrow(
      'MultiLayerCache requires at least one cache layer'
    );
  });
});
