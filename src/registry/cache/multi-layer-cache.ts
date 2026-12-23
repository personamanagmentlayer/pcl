/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Multi-Layer Cache Implementation
 * Cascading L1 → L2 → L3 cache implementing `ICache` over `ICache` layers
 * (ADR-047)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type { PCLError, Result } from '../../types';
import { Err, Ok } from '../../types';
import type { CacheStats, ICache } from '../interfaces';

export interface MultiLayerCacheConfig {
  /** L1 cache (fastest, smallest) */
  l1?: ICache;
  /** L2 cache (medium speed, medium size) */
  l2?: ICache;
  /** L3 cache (slowest, largest) */
  l3?: ICache;
  /** Whether a hit in a lower layer is copied into the layers above it */
  populateOnMiss?: boolean;
  /** Whether `set` writes every layer, or L1 only */
  propagateSets?: boolean;
}

function emptyStats(): CacheStats {
  return {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    errors: 0,
    avgLatency: 0,
    l1Hits: 0,
    l2Hits: 0,
    l3Hits: 0,
  };
}

/**
 * Multi-layer cache with cascading lookups.
 *
 * - Reads try L1 → L2 → L3. A layer that fails is passed over; if a lower
 *   layer then answers, its value is returned, but if none does the read is
 *   an `Err`, not a miss — a failed layer may have held the key.
 * - `delete`, `invalidate` and `clear` always reach every layer, and are an
 *   `Err` if any layer failed: dropping from L1 only would let the next L1
 *   miss serve the copy still held below.
 * - Copying a lower hit upwards is best effort: a failure there costs a
 *   later miss, never a wrong value, and is counted in `errors`.
 */
export class MultiLayerCache implements ICache {
  private readonly layers: ICache[];
  private readonly populateOnMiss: boolean;
  private readonly propagateSets: boolean;
  private counters: CacheStats = emptyStats();
  private reads = 0;

  constructor(config: MultiLayerCacheConfig) {
    this.layers = [config.l1, config.l2, config.l3].filter(
      (layer): layer is ICache => layer !== undefined && layer !== null
    );
    if (this.layers.length === 0) {
      throw new Error('MultiLayerCache requires at least one cache layer');
    }
    this.populateOnMiss = config.populateOnMiss ?? true;
    this.propagateSets = config.propagateSets ?? true;
  }

  async get<T>(key: string): Promise<Result<T | null>> {
    const start = Date.now();
    let failure: PCLError | undefined;

    for (let i = 0; i < this.layers.length; i++) {
      const read = await this.layers[i].get<T>(key);
      if (!read.ok) {
        failure ??= read.error;
        continue;
      }
      if (read.value !== null) {
        this.counters.hits++;
        this.recordLayerHit(i);
        this.updateLatency(Date.now() - start);
        if (this.populateOnMiss && i > 0) {
          await this.populateUpperLayers(key, read.value, i);
        }
        return Ok(read.value);
      }
    }

    this.updateLatency(Date.now() - start);
    if (failure) {
      this.counters.errors++;
      return Err(failure);
    }
    this.counters.misses++;
    return Ok(null);
  }

  async set<T>(key: string, value: T, ttl?: number): Promise<Result<void>> {
    const targets = this.propagateSets ? this.layers : [this.layers[0]];
    const failed = await this.everyLayer(targets, (layer) =>
      layer.set(key, value, ttl)
    );
    if (failed) return Err(failed);
    this.counters.sets++;
    return Ok(undefined);
  }

  async delete(key: string): Promise<Result<void>> {
    const failed = await this.everyLayer(this.layers, (layer) =>
      layer.delete(key)
    );
    if (failed) return Err(failed);
    this.counters.deletes++;
    return Ok(undefined);
  }

  /** Answers the largest count a layer dropped. */
  async invalidate(pattern: string): Promise<Result<number>> {
    let dropped = 0;
    const failed = await this.everyLayer(this.layers, async (layer) => {
      const result = await layer.invalidate(pattern);
      if (result.ok) dropped = Math.max(dropped, result.value);
      return result;
    });
    if (failed) return Err(failed);
    this.counters.deletes += dropped;
    return Ok(dropped);
  }

  async clear(): Promise<Result<void>> {
    const failed = await this.everyLayer(this.layers, (layer) => layer.clear());
    return failed ? Err(failed) : Ok(undefined);
  }

  async stats(): Promise<Result<CacheStats>> {
    const layers: CacheStats[] = [];
    for (const layer of this.layers) {
      const stats = await layer.stats();
      if (!stats.ok) return stats;
      layers.push(stats.value);
    }
    const total = this.counters.hits + this.counters.misses;
    const hits = this.counters.hits || 1;
    return Ok({
      ...this.counters,
      hitRate: total === 0 ? 0 : (this.counters.hits / total) * 100,
      layers,
      l1HitRate: ((this.counters.l1Hits ?? 0) / hits) * 100,
      l2HitRate: ((this.counters.l2Hits ?? 0) / hits) * 100,
      l3HitRate: ((this.counters.l3Hits ?? 0) / hits) * 100,
    });
  }

  /**
   * Runs `operation` on every target, all of them even when one fails, and
   * answers the first failure. Counted once per failed call.
   */
  private async everyLayer(
    targets: ICache[],
    operation: (layer: ICache) => Promise<Result<unknown>>
  ): Promise<PCLError | undefined> {
    const results = await Promise.all(targets.map(operation));
    const failure = results.find((result) => !result.ok);
    if (failure && !failure.ok) {
      this.counters.errors++;
      return failure.error;
    }
    return undefined;
  }

  private async populateUpperLayers<T>(
    key: string,
    value: T,
    foundAt: number
  ): Promise<void> {
    const writes = await Promise.all(
      this.layers.slice(0, foundAt).map((layer) => layer.set(key, value))
    );
    this.counters.errors += writes.filter((write) => !write.ok).length;
  }

  private recordLayerHit(layerIndex: number): void {
    if (layerIndex === 0)
      this.counters.l1Hits = (this.counters.l1Hits ?? 0) + 1;
    else if (layerIndex === 1)
      this.counters.l2Hits = (this.counters.l2Hits ?? 0) + 1;
    else if (layerIndex === 2)
      this.counters.l3Hits = (this.counters.l3Hits ?? 0) + 1;
  }

  /** Running mean over every `get`, whatever it answered. */
  private updateLatency(latency: number): void {
    this.reads++;
    this.counters.avgLatency +=
      (latency - this.counters.avgLatency) / this.reads;
  }
}
