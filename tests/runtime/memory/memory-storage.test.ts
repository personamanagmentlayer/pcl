/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — long-term memory: the index and the retention rule
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D8. `MemoryStorage` holds a persona's judgements and decides what is
 * still retained; where the bytes go is a `MemoryPersistence` it is handed, and
 * there is none unless a persona declares `memory { store: disk(…) }`. The
 * module it replaced wrote `./.pcl/memory` by default, gzipped, rescaled
 * importance on a `setInterval` nobody cleared, and swallowed every load and
 * save error. This file pins what replaced each of those:
 *
 *   - no persistence given, nothing leaves the process;
 *   - retention applies on **read** — an expired entry is never returned, even
 *     before a purge — and `purgeExpired` deletes it, saving only the personas
 *     it changed;
 *   - no timer, no decay: nothing ages but retention;
 *   - every persistence failure throws, and a write whose save fails is undone,
 *     so the process never recalls what the disk does not hold;
 *   - erasure removes the file before the copy in memory.
 *
 * The clock is injected: retention is asserted against a fixed instant, not
 * the speed of the machine. `DiskMemoryPersistence` itself — encryption,
 * confinement, file names — is in `disk-persistence.test.ts` and
 * `memory-storage-paths.test.ts`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { MemoryStorage } from '../../../src/runtime/memory/memory-storage';
import type { MemoryPersistence } from '../../../src/runtime/memory/disk-persistence';
import {
  DEFAULT_MEMORY_STORAGE_CONFIG,
  type MemoryEntry,
} from '../../../src/runtime/memory/types';

const T0 = Date.UTC(2026, 9, 18, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

type Draft = Omit<
  MemoryEntry,
  'id' | 'timestamp' | 'accessCount' | 'lastAccessed'
>;

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    personaId: 'Analyst',
    type: 'fact',
    content: 'the sky is blue',
    metadata: {},
    importance: 0.5,
    tags: [],
    ...overrides,
  };
}

/** A persistence that records every call and can be told to fail. */
class RecordingPersistence implements MemoryPersistence {
  readonly files = new Map<string, MemoryEntry[]>();
  readonly calls: string[] = [];
  failSave: Error | null = null;
  failLoad: Error | null = null;
  failRemove: Error | null = null;

  load(persona: string): MemoryEntry[] {
    this.calls.push(`load:${persona}`);
    if (this.failLoad) throw this.failLoad;
    return (this.files.get(persona) ?? []).map((e) => ({ ...e }));
  }
  save(persona: string, entries: readonly MemoryEntry[]): void {
    this.calls.push(`save:${persona}`);
    if (this.failSave) throw this.failSave;
    this.files.set(
      persona,
      entries.map((e) => ({ ...e }))
    );
  }
  remove(persona: string): boolean {
    this.calls.push(`remove:${persona}`);
    if (this.failRemove) throw this.failRemove;
    return this.files.delete(persona);
  }
}

function clocked(start = T0) {
  const clock = { at: start };
  return { clock, now: () => clock.at };
}

describe('configuration', () => {
  it('keeps judgements until erased by default, with no persistence', () => {
    expect(DEFAULT_MEMORY_STORAGE_CONFIG).toEqual({
      enabled: true,
      maxEntries: 10000,
      ttl: 0,
    });
  });

  it('opens no timer: nothing ages on the wall clock', () => {
    vi.useFakeTimers();
    try {
      const storage = new MemoryStorage(
        { ttl: DAY },
        new RecordingPersistence()
      );
      storage.store(draft());
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to store when disabled, and retrieves nothing', () => {
    const storage = new MemoryStorage({ enabled: false });

    expect(() => storage.store(draft())).toThrow('Memory storage is disabled');
    expect(storage.retrieve({})).toEqual([]);
  });
});

describe('store', () => {
  it('stamps id, time and access counters from the injected clock', () => {
    const { now } = clocked();
    const storage = new MemoryStorage({}, null, now);

    const stored = storage.store(draft({ tags: ['sky'] }));

    expect(stored).toEqual({
      ...draft({ tags: ['sky'] }),
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      timestamp: T0,
      accessCount: 0,
      lastAccessed: T0,
    });
  });

  it('gives every entry its own id', () => {
    const storage = new MemoryStorage();
    const ids = new Set(
      Array.from({ length: 20 }, () => storage.store(draft()).id)
    );

    expect(ids.size).toBe(20);
  });

  it('evicts a tenth of the entries, least important then oldest, past maxEntries', () => {
    const { clock, now } = clocked();
    const storage = new MemoryStorage({ maxEntries: 10 }, null, now);
    const stored: MemoryEntry[] = [];
    for (let i = 0; i < 10; i++) {
      clock.at = T0 + i;
      stored.push(
        storage.store(
          draft({ content: `e${i}`, importance: i === 3 ? 0.1 : 0.5 })
        )
      );
    }
    clock.at = T0 + 10;

    storage.store(draft({ content: 'e10' }));

    // Eleven entries, a tenth rounded up is two: the least important (e3),
    // then the oldest of equal importance (e0).
    const kept = storage.retrieve({ personaId: 'Analyst', sortOrder: 'asc' });
    expect(kept.map((e) => e.content)).toEqual([
      'e1',
      'e2',
      'e4',
      'e5',
      'e6',
      'e7',
      'e8',
      'e9',
      'e10',
    ]);
  });

  it('bounds each persona separately', () => {
    const storage = new MemoryStorage({ maxEntries: 2 });
    for (let i = 0; i < 2; i++) storage.store(draft({ personaId: 'A' }));
    for (let i = 0; i < 2; i++) storage.store(draft({ personaId: 'B' }));

    expect(storage.retrieve({ personaId: 'A' })).toHaveLength(2);
    expect(storage.retrieve({ personaId: 'B' })).toHaveLength(2);
  });
});

describe('retrieve', () => {
  function populated() {
    const { clock, now } = clocked();
    const storage = new MemoryStorage({}, null, now);
    const at = (offset: number, d: Partial<Draft>) => {
      clock.at = T0 + offset;
      return storage.store(draft(d));
    };
    const fact = at(0, {
      content: 'fact',
      type: 'fact',
      importance: 0.2,
      tags: ['a'],
    });
    const pref = at(1_000, {
      content: 'pref',
      type: 'preference',
      importance: 0.9,
      tags: ['b'],
    });
    const skill = at(2_000, {
      content: 'skill',
      type: 'skill',
      importance: 0.5,
      tags: ['a', 'c'],
    });
    const other = at(3_000, {
      personaId: 'Critic',
      content: 'other',
      importance: 0.7,
    });
    clock.at = T0 + 10_000;
    return { storage, clock, fact, pref, skill, other };
  }

  const contents = (entries: MemoryEntry[]) => entries.map((e) => e.content);

  it('returns one persona’s entries, newest first by default', () => {
    const { storage } = populated();

    expect(contents(storage.retrieve({ personaId: 'Analyst' }))).toEqual([
      'skill',
      'pref',
      'fact',
    ]);
  });

  it('returns every loaded persona’s entries when none is named', () => {
    const { storage } = populated();

    expect(contents(storage.retrieve({})).sort()).toEqual([
      'fact',
      'other',
      'pref',
      'skill',
    ]);
  });

  it('filters by one type or several', () => {
    const { storage } = populated();

    expect(
      contents(storage.retrieve({ personaId: 'Analyst', type: 'skill' }))
    ).toEqual(['skill']);
    expect(
      contents(
        storage.retrieve({ personaId: 'Analyst', type: ['fact', 'preference'] })
      )
    ).toEqual(['pref', 'fact']);
  });

  it('filters by any matching tag, and ignores an empty tag list', () => {
    const { storage } = populated();

    expect(
      contents(storage.retrieve({ personaId: 'Analyst', tags: ['a'] }))
    ).toEqual(['skill', 'fact']);
    expect(storage.retrieve({ personaId: 'Analyst', tags: [] })).toHaveLength(
      3
    );
  });

  it('filters by minimum importance, inclusive', () => {
    const { storage } = populated();

    expect(
      contents(storage.retrieve({ personaId: 'Analyst', minImportance: 0.5 }))
    ).toEqual(['skill', 'pref']);
  });

  it('filters by time range, both ends inclusive', () => {
    const { storage } = populated();

    expect(
      contents(
        storage.retrieve({
          personaId: 'Analyst',
          timeRange: { start: T0 + 1_000, end: T0 + 2_000 },
        })
      )
    ).toEqual(['skill', 'pref']);
  });

  it.each([
    ['importance', 'asc', ['fact', 'skill', 'pref']],
    ['importance', 'desc', ['pref', 'skill', 'fact']],
    ['timestamp', 'asc', ['fact', 'pref', 'skill']],
  ] as const)('sorts by %s %s', (sortBy, sortOrder, expected) => {
    const { storage } = populated();

    expect(
      contents(storage.retrieve({ personaId: 'Analyst', sortBy, sortOrder }))
    ).toEqual(expected);
  });

  it('applies the limit after sorting', () => {
    const { storage } = populated();

    expect(
      contents(
        storage.retrieve({
          personaId: 'Analyst',
          sortBy: 'importance',
          limit: 1,
        })
      )
    ).toEqual(['pref']);
  });

  it('counts an access and stamps it on every entry returned, and only those', () => {
    const { storage, fact, pref } = populated();

    storage.retrieve({ personaId: 'Analyst', type: 'fact' });

    expect(fact.accessCount).toBe(1);
    expect(fact.lastAccessed).toBe(T0 + 10_000);
    expect(pref.accessCount).toBe(0);
  });
});

describe('retention', () => {
  function retained() {
    const { clock, now } = clocked();
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({ ttl: DAY }, persistence, now);
    const old = storage.store(draft({ content: 'old' }));
    clock.at = T0 + 1_000;
    const fresh = storage.store(draft({ content: 'fresh' }));
    return { storage, persistence, clock, old, fresh };
  }

  it('hides an expired entry on read before any purge, keeping the boundary', () => {
    const { storage, clock } = retained();

    clock.at = T0 + DAY;
    expect(
      storage.retrieve({ personaId: 'Analyst' }).map((e) => e.content)
    ).toEqual(['fresh', 'old']);

    clock.at = T0 + DAY + 1;
    expect(
      storage.retrieve({ personaId: 'Analyst' }).map((e) => e.content)
    ).toEqual(['fresh']);
  });

  it('refuses to update an expired entry', () => {
    const { storage, clock, old } = retained();
    clock.at = T0 + DAY + 1;

    expect(storage.update(old.id, 'Analyst', { content: 'revived' })).toBe(
      false
    );
  });

  it('leaves expired entries out of the statistics', () => {
    const { storage, clock } = retained();
    clock.at = T0 + DAY + 1;

    expect(storage.getStats('Analyst')?.totalEntries).toBe(1);
    clock.at = T0 + DAY + 1_001;
    expect(storage.getStats('Analyst')).toBeNull();
  });

  it('never writes an expired entry back to disk', () => {
    const { storage, persistence, clock } = retained();
    clock.at = T0 + DAY + 1;

    storage.store(draft({ content: 'newer' }));

    expect(
      persistence.files
        .get('Analyst')!
        .map((e) => e.content)
        .sort()
    ).toEqual(['fresh', 'newer']);
  });

  it('keeps everything when ttl is 0', () => {
    const { clock, now } = clocked();
    const storage = new MemoryStorage({ ttl: 0 }, null, now);
    storage.store(draft());
    clock.at = T0 + 3650 * DAY;

    expect(storage.retrieve({ personaId: 'Analyst' })).toHaveLength(1);
    expect(storage.purgeExpired()).toBe(0);
  });
});

describe('purgeExpired', () => {
  it('deletes what retention says is gone and returns how many went', () => {
    const { clock, now } = clocked();
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({ ttl: DAY }, persistence, now);
    storage.store(draft({ personaId: 'A', content: 'a-old' }));
    storage.store(draft({ personaId: 'B', content: 'b-old' }));
    clock.at = T0 + DAY;
    storage.store(draft({ personaId: 'A', content: 'a-fresh' }));
    clock.at = T0 + DAY + 1;

    expect(storage.purgeExpired()).toBe(2);
    expect(persistence.files.get('A')!.map((e) => e.content)).toEqual([
      'a-fresh',
    ]);
    expect(persistence.files.get('B')).toEqual([]);
  });

  it('saves only the personas it changed', () => {
    const { clock, now } = clocked();
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({ ttl: DAY }, persistence, now);
    storage.store(draft({ personaId: 'A' }));
    clock.at = T0 + DAY;
    storage.store(draft({ personaId: 'B' }));
    clock.at = T0 + DAY + 1;
    persistence.calls.length = 0;

    expect(storage.purgeExpired()).toBe(1);

    // B had nothing expired: its file is not rewritten.
    expect(persistence.calls).toEqual(['save:A']);
  });

  it('purges one persona when named', () => {
    const { clock, now } = clocked();
    const storage = new MemoryStorage({ ttl: DAY }, null, now);
    storage.store(draft({ personaId: 'A' }));
    storage.store(draft({ personaId: 'B' }));
    clock.at = T0 + DAY + 1;

    expect(storage.purgeExpired('A')).toBe(1);
    expect(storage.purgeExpired()).toBe(1);
  });
});

describe('update and delete', () => {
  it('updates fields but never the id or the persona', () => {
    const storage = new MemoryStorage();
    const stored = storage.store(draft());

    expect(
      storage.update(stored.id, 'Analyst', {
        content: 'changed',
        id: 'forged',
        personaId: 'Critic',
      })
    ).toBe(true);

    const [entry] = storage.retrieve({ personaId: 'Analyst' });
    expect(entry).toMatchObject({
      id: stored.id,
      personaId: 'Analyst',
      content: 'changed',
    });
    expect(storage.retrieve({ personaId: 'Critic' })).toEqual([]);
  });

  it('answers false for an unknown entry or persona', () => {
    const storage = new MemoryStorage();
    const stored = storage.store(draft());

    expect(storage.update('missing', 'Analyst', { content: 'x' })).toBe(false);
    expect(storage.update(stored.id, 'Critic', { content: 'x' })).toBe(false);
    expect(storage.delete('missing', 'Analyst')).toBe(false);
    expect(storage.delete(stored.id, 'Critic')).toBe(false);
  });

  it('deletes an entry', () => {
    const storage = new MemoryStorage();
    const stored = storage.store(draft());

    expect(storage.delete(stored.id, 'Analyst')).toBe(true);
    expect(storage.retrieve({ personaId: 'Analyst' })).toEqual([]);
  });
});

describe('statistics', () => {
  it('is null for a persona with no live entry', () => {
    expect(new MemoryStorage().getStats('Nobody')).toBeNull();
  });

  it('summarises a persona’s live entries', () => {
    const { clock, now } = clocked();
    const storage = new MemoryStorage({}, null, now);
    storage.store(draft({ type: 'fact', importance: 0.2 }));
    clock.at = T0 + 5_000;
    storage.store(draft({ type: 'skill', importance: 0.8 }));
    storage.retrieve({ personaId: 'Analyst', limit: 1 });

    const stats = storage.getStats('Analyst')!;

    expect(stats).toMatchObject({
      totalEntries: 2,
      entriesByType: {
        fact: 1,
        preference: 0,
        skill: 1,
        conversation: 0,
        feedback: 0,
      },
      oldestEntry: T0,
      newestEntry: T0 + 5_000,
      avgAccessCount: 0.5,
    });
    expect(stats.avgImportance).toBeCloseTo(0.5);
    expect(stats.totalSize).toBeGreaterThan(0);
  });
});

describe('persistence', () => {
  it('loads a persona once, on first use, and saves its live entries on each write', () => {
    const persistence = new RecordingPersistence();
    persistence.files.set('Analyst', [
      {
        ...draft({ content: 'from disk' }),
        id: 'd1',
        timestamp: T0,
        accessCount: 0,
        lastAccessed: T0,
      },
    ]);
    const { now } = clocked();
    const storage = new MemoryStorage({}, persistence, now);

    expect(persistence.calls).toEqual([]);
    storage.store(draft({ content: 'new' }));
    storage.retrieve({ personaId: 'Analyst' });

    expect(persistence.calls).toEqual(['load:Analyst', 'save:Analyst']);
    expect(persistence.files.get('Analyst')!.map((e) => e.content)).toEqual([
      'from disk',
      'new',
    ]);
  });

  it('propagates a load failure instead of starting from an empty memory', () => {
    const persistence = new RecordingPersistence();
    persistence.failLoad = new Error('does not decrypt');
    const storage = new MemoryStorage({}, persistence);

    // An empty memory would overwrite the unreadable file on the next save.
    expect(() => storage.store(draft())).toThrow('does not decrypt');
    expect(() => storage.retrieve({ personaId: 'Analyst' })).toThrow(
      'does not decrypt'
    );
    expect(persistence.calls.filter((c) => c.startsWith('save'))).toEqual([]);
  });

  it('undoes a store whose save fails', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({}, persistence);
    storage.store(draft({ content: 'kept' }));
    persistence.failSave = new Error('disk full');

    expect(() => storage.store(draft({ content: 'lost' }))).toThrow(
      'disk full'
    );

    persistence.failSave = null;
    expect(
      storage.retrieve({ personaId: 'Analyst' }).map((e) => e.content)
    ).toEqual(['kept']);
  });

  it('undoes an eviction whose save fails', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({ maxEntries: 1 }, persistence);
    storage.store(draft({ content: 'first' }));
    persistence.failSave = new Error('disk full');

    expect(() => storage.store(draft({ content: 'second' }))).toThrow(
      'disk full'
    );

    persistence.failSave = null;
    expect(
      storage.retrieve({ personaId: 'Analyst' }).map((e) => e.content)
    ).toEqual(['first']);
  });

  it('undoes an update whose save fails', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({}, persistence);
    const stored = storage.store(draft({ content: 'before', tags: ['x'] }));
    persistence.failSave = new Error('disk full');

    expect(() =>
      storage.update(stored.id, 'Analyst', { content: 'after', tags: ['y'] })
    ).toThrow('disk full');

    persistence.failSave = null;
    const [entry] = storage.retrieve({ personaId: 'Analyst' });
    expect(entry).toMatchObject({ content: 'before', tags: ['x'] });
  });

  it('undoes a delete whose save fails', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({}, persistence);
    const stored = storage.store(draft());
    persistence.failSave = new Error('disk full');

    expect(() => storage.delete(stored.id, 'Analyst')).toThrow('disk full');

    persistence.failSave = null;
    expect(storage.retrieve({ personaId: 'Analyst' })).toHaveLength(1);
  });

  it('undoes a purge whose save fails', () => {
    const { clock, now } = clocked();
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({ ttl: DAY }, persistence, now);
    storage.store(draft());
    clock.at = T0 + DAY + 1;
    persistence.failSave = new Error('disk full');

    expect(() => storage.purgeExpired()).toThrow('disk full');

    persistence.failSave = null;
    expect(storage.purgeExpired()).toBe(1);
  });
});

describe('erasure (GDPR art. 17)', () => {
  it('removes the file, then the entries', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({}, persistence);
    storage.store(draft());

    storage.clearPersona('Analyst');

    expect(persistence.calls.at(-1)).toBe('remove:Analyst');
    expect(persistence.files.has('Analyst')).toBe(false);
    expect(storage.retrieve({ personaId: 'Analyst' })).toEqual([]);
  });

  it('does not reload a cleared persona from disk', () => {
    const persistence = new RecordingPersistence();
    persistence.files.set('Analyst', [
      { ...draft(), id: 'd1', timestamp: T0, accessCount: 0, lastAccessed: T0 },
    ]);
    const storage = new MemoryStorage({}, persistence);

    storage.clearPersona('Analyst');
    persistence.files.set('Analyst', [
      { ...draft(), id: 'd2', timestamp: T0, accessCount: 0, lastAccessed: T0 },
    ]);

    expect(storage.retrieve({ personaId: 'Analyst' })).toEqual([]);
  });

  it('keeps the entries when the file cannot be removed', () => {
    const persistence = new RecordingPersistence();
    const storage = new MemoryStorage({}, persistence);
    storage.store(draft());
    persistence.failRemove = new Error('permission denied');

    expect(() => storage.clearPersona('Analyst')).toThrow('permission denied');

    // Nothing looks erased while the next process would reload it.
    expect(storage.retrieve({ personaId: 'Analyst' })).toHaveLength(1);
  });

  it('clears every persona held or loaded, files included', () => {
    const persistence = new RecordingPersistence();
    persistence.files.set('Loaded', []);
    const storage = new MemoryStorage({}, persistence);
    storage.store(draft({ personaId: 'A' }));
    storage.store(draft({ personaId: 'B' }));
    storage.retrieve({ personaId: 'Loaded' });

    storage.clearAll();

    expect(
      persistence.calls.filter((c) => c.startsWith('remove')).sort()
    ).toEqual(['remove:A', 'remove:B', 'remove:Loaded']);
    expect(storage.retrieve({})).toEqual([]);
  });

  it('works without persistence', () => {
    const storage = new MemoryStorage();
    storage.store(draft());

    storage.clearAll();

    expect(storage.retrieve({})).toEqual([]);
  });
});
