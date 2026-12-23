/**
 * Types of the exact response cache (ADR-020 D9).
 *
 * @module @pcl/runtime/cache/types
 */

export interface CacheEntry<T> {
  /** SHA-256 of the canonical request. */
  readonly key: string;
  readonly value: T;
  readonly storedAt: number;
  /** 1 for the first entry stored, then 2, … — never reused. */
  readonly ordinal: number;
}

export interface CacheStats {
  hits: number;
  misses: number;
  totalEntries: number;
}

export interface CacheConfig {
  /** Declared `cache: exact(ttl: …)`, in milliseconds. */
  readonly ttl: number;
  /** Bound on entries per persona; least recently used goes first. */
  readonly maxEntries: number;
}

/** Entries a persona's cache holds at most. */
export const DEFAULT_CACHE_MAX_ENTRIES = 256;
