/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — long-term memory: a persona's judgements, kept only when declared
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D8. What a persona remembers (`remember`, `setContext`) outlives the
 * process only under `memory { store: disk(retain: 30d) }`. This class is the
 * index and the retention rule; where the bytes go is a `MemoryPersistence`
 * (`DiskMemoryPersistence` — confined, `0600`, AES-256-GCM).
 *
 * Changed from the module it replaces, each for a stated reason:
 *
 *   - **No default persistence.** It wrote `./.pcl/memory` unless told not to
 *     — "never on by default" (2026-10-11). Without a persistence, nothing
 *     leaves the process.
 *   - **Retention applied on read, and purged.** An expired entry is never
 *     returned, even before a purge ran; `purgeExpired` deletes it from disk.
 *   - **No decay timer.** A `setInterval` nobody cleared (a leak per
 *     instance) rescaled importance on the wall clock — what a persona recalls
 *     changed with the time of day. Retention is the bound; nothing else ages.
 *   - **No swallowed errors.** A save or load that failed was logged and
 *     ignored, so a persona ran with an empty memory and overwrote its file
 *     on the next save. Every failure now throws.
 *   - **No gzip.** Compression before encryption adds nothing a reader needs
 *     and a format to keep.
 *
 * @module @pcl/runtime/memory/memory-storage
 */

import { randomUUID } from 'node:crypto';
import type { MemoryPersistence } from './disk-persistence.js';
import type {
  MemoryEntry,
  MemoryQuery,
  MemoryStorageConfig,
  MemoryStats,
} from './types.js';
import { DEFAULT_MEMORY_STORAGE_CONFIG } from './types.js';

export class MemoryStorage {
  private readonly config: MemoryStorageConfig;
  private readonly memories = new Map<string, Map<string, MemoryEntry>>();
  private readonly loaded = new Set<string>();

  constructor(
    config: Partial<MemoryStorageConfig> = {},
    private readonly persistence: MemoryPersistence | null = null,
    /** The clock retention is measured against; injectable for tests. */
    private readonly now: () => number = Date.now
  ) {
    this.config = { ...DEFAULT_MEMORY_STORAGE_CONFIG, ...config };
  }

  store(
    entry: Omit<
      MemoryEntry,
      'id' | 'timestamp' | 'accessCount' | 'lastAccessed'
    >
  ): MemoryEntry {
    if (!this.config.enabled) {
      throw new Error('Memory storage is disabled');
    }
    const at = this.now();
    const memoryEntry: MemoryEntry = {
      ...entry,
      id: randomUUID(),
      timestamp: at,
      accessCount: 0,
      lastAccessed: at,
    };
    this.commit(entry.personaId, (memories) => {
      memories.set(memoryEntry.id, memoryEntry);
      if (memories.size > this.config.maxEntries) {
        this.evictLeastImportant(memories);
      }
    });
    return memoryEntry;
  }

  retrieve(query: MemoryQuery): MemoryEntry[] {
    if (!this.config.enabled) return [];

    const personas = query.personaId
      ? [query.personaId]
      : Array.from(this.memories.keys());
    let results: MemoryEntry[] = [];
    for (const persona of personas) {
      for (const entry of this.personaMemories(persona).values()) {
        // Retention applies on read: an expired entry is gone for every
        // reader, whether or not a purge has run yet.
        if (this.expired(entry)) continue;
        if (query.type) {
          const types = Array.isArray(query.type) ? query.type : [query.type];
          if (!types.includes(entry.type)) continue;
        }
        if (
          query.tags &&
          query.tags.length > 0 &&
          !query.tags.some((t) => entry.tags.includes(t))
        ) {
          continue;
        }
        if (
          query.minImportance !== undefined &&
          entry.importance < query.minImportance
        ) {
          continue;
        }
        if (
          query.timeRange &&
          (entry.timestamp < query.timeRange.start ||
            entry.timestamp > query.timeRange.end)
        ) {
          continue;
        }
        results.push(entry);
      }
    }

    const sortBy = query.sortBy ?? 'timestamp';
    const order = query.sortOrder === 'asc' ? 1 : -1;
    results.sort((a, b) => (a[sortBy] - b[sortBy]) * order);
    if (query.limit) results = results.slice(0, query.limit);

    const at = this.now();
    for (const entry of results) {
      entry.accessCount++;
      entry.lastAccessed = at;
    }
    return results;
  }

  update(
    memoryId: string,
    personaId: string,
    updates: Partial<MemoryEntry>
  ): boolean {
    const entry = this.personaMemories(personaId).get(memoryId);
    if (!entry || this.expired(entry)) return false;
    this.commit(personaId, () => {
      Object.assign(entry, updates, {
        id: entry.id,
        personaId: entry.personaId,
      });
    });
    return true;
  }

  delete(memoryId: string, personaId: string): boolean {
    if (!this.personaMemories(personaId).has(memoryId)) return false;
    this.commit(personaId, (memories) => memories.delete(memoryId));
    return true;
  }

  /**
   * Erases one persona: file, then memory (GDPR art. 17). The file goes
   * first: an erasure that fails leaves both, never a memory that looks
   * erased while the next process reloads it.
   */
  clearPersona(personaId: string): void {
    this.persistence?.remove(personaId);
    this.memories.delete(personaId);
    this.loaded.add(personaId);
  }

  /** Erases every persona this storage holds or has loaded. */
  clearAll(): void {
    for (const persona of new Set([...this.memories.keys(), ...this.loaded])) {
      this.clearPersona(persona);
    }
  }

  /**
   * Deletes what retention says is gone, in memory and on disk. Returns how
   * many entries went.
   */
  purgeExpired(personaId?: string): number {
    const personas = personaId ? [personaId] : Array.from(this.memories.keys());
    let removed = 0;
    for (const persona of personas) {
      const expired = Array.from(this.personaMemories(persona).values())
        .filter((entry) => this.expired(entry))
        .map((entry) => entry.id);
      if (expired.length === 0) continue;
      this.commit(persona, (memories) => {
        for (const id of expired) memories.delete(id);
      });
      removed += expired.length;
    }
    return removed;
  }

  getStats(personaId: string): MemoryStats | null {
    const entries = Array.from(this.personaMemories(personaId).values()).filter(
      (entry) => !this.expired(entry)
    );
    if (entries.length === 0) return null;
    const entriesByType: Record<MemoryEntry['type'], number> = {
      fact: 0,
      preference: 0,
      skill: 0,
      conversation: 0,
      feedback: 0,
    };
    let importance = 0;
    let accesses = 0;
    for (const entry of entries) {
      entriesByType[entry.type]++;
      importance += entry.importance;
      accesses += entry.accessCount;
    }
    return {
      totalEntries: entries.length,
      entriesByType,
      totalSize: JSON.stringify(entries).length,
      oldestEntry: Math.min(...entries.map((e) => e.timestamp)),
      newestEntry: Math.max(...entries.map((e) => e.timestamp)),
      avgImportance: importance / entries.length,
      avgAccessCount: accesses / entries.length,
    };
  }

  private expired(entry: MemoryEntry): boolean {
    return (
      this.config.ttl > 0 && entry.timestamp < this.now() - this.config.ttl
    );
  }

  /** A persona's entries, loaded from persistence the first time. */
  private personaMemories(persona: string): Map<string, MemoryEntry> {
    let memories = this.memories.get(persona);
    if (memories) return memories;
    memories = new Map();
    if (this.persistence && !this.loaded.has(persona)) {
      for (const entry of this.persistence.load(persona)) {
        memories.set(entry.id, entry);
      }
    }
    this.loaded.add(persona);
    this.memories.set(persona, memories);
    return memories;
  }

  /**
   * Applies one change to a persona's entries and persists it, or neither: a
   * save that throws restores the entries as they were, so this process never
   * recalls what the disk does not hold.
   */
  private commit(
    persona: string,
    change: (memories: Map<string, MemoryEntry>) => void
  ): void {
    const memories = this.personaMemories(persona);
    if (!this.persistence) {
      change(memories);
      return;
    }
    const before = Array.from(memories.values(), (entry) => ({
      ...entry,
      metadata: { ...entry.metadata },
      tags: [...entry.tags],
    }));
    change(memories);
    try {
      this.persistence.save(
        persona,
        Array.from(memories.values()).filter((entry) => !this.expired(entry))
      );
    } catch (error) {
      memories.clear();
      for (const entry of before) memories.set(entry.id, entry);
      throw error;
    }
  }

  private evictLeastImportant(memories: Map<string, MemoryEntry>): void {
    const entries = Array.from(memories.values()).sort(
      (a, b) => a.importance - b.importance || a.timestamp - b.timestamp
    );
    const toRemove = Math.ceil(entries.length * 0.1);
    for (let i = 0; i < toRemove; i++) memories.delete(entries[i]!.id);
  }
}
