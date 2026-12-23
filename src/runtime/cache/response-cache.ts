/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `cache: exact(ttl: …)`: replay a response only for the same request
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D9; decision D3 of 2026-10-16 (keep and repair, give it a consumer)
 * and D15 of 2026-10-18 (exact only). The consumer is the one invocation path,
 * `PersonaInstance.generateResponse`, for a persona that declares `cache:`.
 *
 * Repaired, each for a measured reason:
 *
 *   - **Exact only.** The key is the SHA-256 of the whole request in canonical
 *     JSON — system prompt, history, prompt, model, sampling parameters,
 *     tools. Similarity matching is **gone**: it scored "deploy staging to
 *     production" and its inverse 1.0000 and would have replayed one as the
 *     other.
 *   - **A real hash.** The key was a 32-bit string hash, where two different
 *     requests collide in about 77 000 entries.
 *   - **Off by default.** It was `enabled: true` with no declaration.
 *   - **A hit is announced**, never counted as a model call: the persona
 *     emits `persona:cache-hit`, and no tokens are recorded.
 *
 * What is cached: a completed generation with no tool call. A response that
 * asked for a capability is not replayed — replaying it would replay a side
 * effect's request, and capability results are events, not answers
 * (ADR-017 D4).
 *
 * @module @pcl/runtime/cache/response-cache
 */

import type { CacheConfig, CacheEntry, CacheStats } from './types.js';

export class ResponseCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private stats: CacheStats = { hits: 0, misses: 0, totalEntries: 0 };
  /** Ordinal of the next entry stored: what a hit is reported by. */
  private nextOrdinal = 1;

  constructor(
    private readonly config: CacheConfig,
    private readonly now: () => number = Date.now
  ) {
    if (!(config.ttl > 0) || !(config.maxEntries > 0)) {
      throw new Error('A response cache needs a positive ttl and maxEntries');
    }
  }

  /**
   * The cached value for this exact key, its age and its ordinal, or null.
   * Expired entries are deleted.
   */
  get(key: string): {
    readonly value: T;
    readonly ageMs: number;
    readonly ordinal: number;
  } | null {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.stats.misses++;
      return null;
    }
    const age = this.now() - entry.storedAt;
    if (age >= this.config.ttl) {
      this.entries.delete(key);
      this.stats.totalEntries = this.entries.size;
      this.stats.misses++;
      return null;
    }
    // Least recently used goes first: re-inserting moves the key to the end
    // of the Map's insertion order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.stats.hits++;
    return { value: entry.value, ageMs: age, ordinal: entry.ordinal };
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, {
      key,
      value,
      storedAt: this.now(),
      ordinal: this.nextOrdinal++,
    });
    while (this.entries.size > this.config.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    this.stats.totalEntries = this.entries.size;
  }

  /** Erases every entry (GDPR art. 17: a cached answer is a stored answer). */
  clear(): number {
    const count = this.entries.size;
    this.entries.clear();
    this.stats.totalEntries = 0;
    return count;
  }

  getStats(): CacheStats {
    return { ...this.stats };
  }
}
