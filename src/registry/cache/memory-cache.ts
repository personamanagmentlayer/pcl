/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Memory Cache Implementation
 * In-process LRU cache implementing `ICache` (ADR-047)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type { Result } from '../../types';
import { Ok } from '../../types';
import type { CacheStats, ICache } from '../interfaces';
import { checkTtl, globToRegExp } from './contract';

export interface MemoryCacheConfig {
  maxSize?: number;
  /**
   * Milliseconds, unlike the `ttl` argument of `set`, which is in seconds as
   * `ICache` defines it.
   */
  defaultTTL?: number;
  /** Milliseconds between sweeps of expired entries. */
  cleanupInterval?: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  /**
   * Position in the access order, from a counter that only ever increases.
   *
   * Not a timestamp. It was `Date.now()`, which has millisecond resolution, so
   * entries written and read inside the same millisecond all carried the same
   * value and `evictLRU` — which keeps the first strict minimum — fell back to
   * insertion order. Under the load a cache is for, that evicted the hottest
   * key. A counter orders every access exactly, whatever the clock does.
   */
  recency: number;
}

function emptyStats(): CacheStats {
  return {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    errors: 0,
    avgLatency: 0,
    evictions: 0,
  };
}

/**
 * In-memory LRU cache with TTL support, for one process. Nothing it does can
 * fail except a `ttl` it refuses, so its `errors` count stays at zero.
 */
export class MemoryCache implements ICache {
  private readonly cache: Map<string, CacheEntry<unknown>>;
  private readonly config: Required<MemoryCacheConfig>;
  private counters: CacheStats = emptyStats();
  private cleanupTimer?: NodeJS.Timeout;
  /** Monotonic access counter; see `CacheEntry.recency`. */
  private accessCounter = 0;

  constructor(config: MemoryCacheConfig = {}) {
    this.config = {
      maxSize: config.maxSize || 1000,
      defaultTTL: config.defaultTTL || 3600000,
      cleanupInterval: config.cleanupInterval || 60000,
    };
    this.cache = new Map();

    this.cleanupTimer = setInterval(() => {
      this.removeExpired();
    }, this.config.cleanupInterval);
    // Don't prevent Node.js from exiting
    this.cleanupTimer.unref?.();
  }

  async get<T>(key: string): Promise<Result<T | null>> {
    const start = Date.now();
    const entry = this.cache.get(key) as CacheEntry<T> | undefined;

    if (!entry || this.isExpired(entry)) {
      if (entry) {
        this.cache.delete(key);
        this.counters.deletes++;
      }
      this.counters.misses++;
      this.updateLatency(Date.now() - start);
      return Ok(null);
    }

    entry.recency = ++this.accessCounter;
    this.counters.hits++;
    this.updateLatency(Date.now() - start);
    return Ok(entry.value);
  }

  async set<T>(key: string, value: T, ttl?: number): Promise<Result<void>> {
    const valid = checkTtl(ttl);
    if (!valid.ok) {
      this.counters.errors++;
      return valid;
    }
    const start = Date.now();

    if (this.cache.size >= this.config.maxSize && !this.cache.has(key)) {
      this.evictLRU();
    }

    const ttlMs = ttl === undefined ? this.config.defaultTTL : ttl * 1000;
    this.cache.set(key, {
      value,
      expiresAt: ttlMs > 0 ? start + ttlMs : 0,
      recency: ++this.accessCounter,
    });

    this.counters.sets++;
    this.updateLatency(Date.now() - start);
    return Ok(undefined);
  }

  async delete(key: string): Promise<Result<void>> {
    if (this.cache.delete(key)) {
      this.counters.deletes++;
    }
    return Ok(undefined);
  }

  async invalidate(pattern: string): Promise<Result<number>> {
    const regex = globToRegExp(pattern);
    let count = 0;
    for (const key of [...this.cache.keys()]) {
      if (regex.test(key)) {
        this.cache.delete(key);
        count++;
      }
    }
    this.counters.deletes += count;
    return Ok(count);
  }

  async clear(): Promise<Result<void>> {
    this.counters.deletes += this.cache.size;
    this.cache.clear();
    return Ok(undefined);
  }

  async stats(): Promise<Result<CacheStats>> {
    const total = this.counters.hits + this.counters.misses;
    return Ok({
      ...this.counters,
      hitRate: total === 0 ? 0 : (this.counters.hits / total) * 100,
      size: this.cache.size,
      maxSize: this.config.maxSize,
      memoryUsage: this.memoryUsage(),
    });
  }

  /** Stops the expiry sweep and drops every entry and count. */
  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
    this.cache.clear();
    this.counters = emptyStats();
  }

  private isExpired(entry: CacheEntry<unknown>): boolean {
    return entry.expiresAt > 0 && entry.expiresAt <= Date.now();
  }

  private removeExpired(): void {
    for (const [key, entry] of this.cache.entries()) {
      if (this.isExpired(entry)) {
        this.cache.delete(key);
        this.counters.deletes++;
      }
    }
  }

  private evictLRU(): void {
    let oldestKey: string | null = null;
    let oldest = Infinity;

    for (const [key, entry] of this.cache.entries()) {
      if (entry.recency < oldest) {
        oldest = entry.recency;
        oldestKey = key;
      }
    }

    if (oldestKey !== null) {
      this.cache.delete(oldestKey);
      this.counters.evictions = (this.counters.evictions ?? 0) + 1;
    }
  }

  private updateLatency(latency: number): void {
    const total =
      this.counters.hits + this.counters.misses + this.counters.sets;
    this.counters.avgLatency =
      total <= 1
        ? latency
        : (this.counters.avgLatency * (total - 1) + latency) / total;
  }

  /**
   * An estimate in bytes: UTF-16 keys and JSON values, plus entry overhead.
   * `undefined` when a value has no JSON form (a BigInt, a cycle): an unknown
   * size is reported as unknown, not as a smaller number.
   */
  private memoryUsage(): number | undefined {
    let bytes = 0;
    try {
      for (const [key, entry] of this.cache.entries()) {
        bytes += key.length * 2;
        bytes += (JSON.stringify(entry.value)?.length ?? 0) * 2;
        bytes += 24;
      }
    } catch {
      return undefined;
    }
    return bytes;
  }
}
