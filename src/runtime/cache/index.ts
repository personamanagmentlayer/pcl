/**
 * The exact response cache (ADR-020 D9). Similarity matching was removed by
 * decision D15 of 2026-10-18.
 */

export { ResponseCache } from './response-cache.js';
export type { CacheConfig, CacheEntry, CacheStats } from './types.js';
export { DEFAULT_CACHE_MAX_ENTRIES } from './types.js';
