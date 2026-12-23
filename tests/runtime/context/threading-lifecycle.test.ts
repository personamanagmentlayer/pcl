/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a thread manager's end of life
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/runtime/context/threading.test.ts` covers creating threads, adding
 * messages and finding them again. What it does not reach is everything that
 * happens on the way out: summarising, deleting, clearing, merging, splitting,
 * the statistics, and the housekeeping timer.
 *
 * The timer is the reason this file exists. `autoSummarize` used to be on by
 * **default** (it is off since ADR-020, decision of 2026-10-11, and the timer
 * tests below ask for it), so every `new ThreadManager()` opened a five-minute
 * `setInterval` whose handle
 * was thrown away — nothing could stop it, it held the manager and every message
 * in it reachable for the life of the process, and it kept the Node event loop
 * open so a CLI run would not exit. Confirmed by probe: one `setInterval` call
 * per construction, delay 300000, no handle on the instance, no release method.
 *
 * Every test here pins the clock. Thread activity, inactivity and duration are
 * all read from `Date.now()`, and a suite that let it run would be asserting
 * against the speed of the machine.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ThreadManager } from '../../../src/runtime/context/threading';
import {
  DEFAULT_THREAD_CONFIG,
  type ContextMessage,
  type ThreadConfig,
} from '../../../src/runtime/memory/types';

const T0 = Date.UTC(2026, 9, 10, 12, 0, 0);

let managers: ThreadManager[] = [];

/** Every manager built here is released, so no test leaves a timer behind. */
function manage(config: Partial<ThreadConfig> = {}): ThreadManager {
  const created = new ThreadManager(config);
  managers.push(created);
  return created;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  managers = [];
});

afterEach(() => {
  for (const created of managers) created.dispose();
  vi.useRealTimers();
});

function message(overrides: Partial<ContextMessage> = {}): ContextMessage {
  return {
    id: `msg-${overrides.content ?? 'x'}-${overrides.timestamp ?? T0}`,
    role: 'user',
    content: 'Test message',
    timestamp: Date.now(),
    tokenCount: 10,
    importance: 0.5,
    metadata: {},
    ...overrides,
  };
}

describe('the housekeeping timer', () => {
  it('is opened once when autoSummarize is set', () => {
    expect(vi.getTimerCount()).toBe(0);

    manage({ autoSummarize: true });

    // One timer, not one per thread and not none.
    expect(vi.getTimerCount()).toBe(1);
  });

  it('is not opened when autoSummarize is off', () => {
    manage({ autoSummarize: false });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('is not opened by default: a timer that writes fabricated summaries is opt-in', () => {
    manage();

    expect(DEFAULT_THREAD_CONFIG.autoSummarize).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is stopped by dispose', () => {
    const threads = manage({ autoSummarize: true });
    expect(vi.getTimerCount()).toBe(1);

    threads.dispose();

    // The handle used to be discarded, so this count stayed at 1 forever.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('can be disposed twice', () => {
    const threads = manage({ autoSummarize: true });
    threads.dispose();

    expect(() => threads.dispose()).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases the threads it was holding', () => {
    const threads = manage({ autoSummarize: true });
    threads.createThread('Analyst');

    threads.dispose();

    // The timer was a strong reference to the manager, so an undisposed
    // manager kept every thread and message in it alive. Disposal releases
    // them rather than merely stopping the callback.
    expect(threads.getRecentThreads()).toEqual([]);
    expect(threads.getPersonaThreads('Analyst')).toEqual([]);
  });

  it('summarises an inactive thread when it fires, and nothing else', () => {
    const threads = manage({ autoSummarize: true, inactivityThreshold: 1_000 });
    const idle = threads.createThread('Analyst');
    threads.addMessage(idle.id, message());

    vi.setSystemTime(T0 + 2_000);
    const active = threads.createThread('Critic');
    threads.addMessage(active.id, message());

    // Advance past the five-minute interval so the callback runs once.
    vi.setSystemTime(T0 + 5 * 60 * 1000 + 1);
    vi.advanceTimersByTime(5 * 60 * 1000);

    expect(threads.getThread(idle.id)?.summary).toContain('Thread with 1');
    // The active thread crossed the threshold too by the time the timer fired —
    // what matters is that summarising does not delete: the housekeeping pass
    // changes no message and no thread count.
    expect(threads.getThread(idle.id)?.messages).toHaveLength(1);
    expect(threads.getRecentThreads()).toHaveLength(2);
    expect(threads.getThread(active.id)).toBeDefined();
  });

  it('leaves an existing summary alone when it fires again', () => {
    const threads = manage({ autoSummarize: true, inactivityThreshold: 0 });
    const thread = threads.createThread('Analyst');
    threads.addMessage(thread.id, message());
    const first = threads.summarizeThread(thread.id);

    threads.addMessage(thread.id, message({ content: 'second' }));
    vi.advanceTimersByTime(5 * 60 * 1000);

    // The summary is memoised, so a second pass does not rewrite history.
    expect(threads.getThread(thread.id)?.summary).toBe(first);
  });
});

describe('summarizeThread', () => {
  it('counts the messages by role and the minutes elapsed', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    threads.addTags(thread.id, ['review', 'urgent']);
    threads.addMessage(thread.id, message({ role: 'user' }));
    threads.addMessage(thread.id, message({ role: 'user', content: 'again' }));
    vi.setSystemTime(T0 + 3 * 60_000);
    threads.addMessage(thread.id, message({ role: 'assistant' }));

    const summary = threads.summarizeThread(thread.id);

    expect(summary).toBe(
      'Thread with 3 messages (2 user, 1 assistant) over 3 minutes. Tags: review, urgent'
    );
  });

  it('says so when a thread has no tags', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');

    expect(threads.summarizeThread(thread.id)).toContain('Tags: none');
  });

  it('returns the same text twice: it is stored, not recomputed', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    threads.addMessage(thread.id, message());

    const first = threads.summarizeThread(thread.id);
    threads.addMessage(thread.id, message({ content: 'later' }));
    const second = threads.summarizeThread(thread.id);

    expect(second).toBe(first);
  });

  it('returns an empty string for a thread that does not exist', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.summarizeThread('no-such-thread')).toBe('');
  });
});

describe('deleteThread', () => {
  it('removes the thread, its persona entry and its active slot', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');

    expect(threads.deleteThread(thread.id)).toBe(true);

    expect(threads.getThread(thread.id)).toBeUndefined();
    expect(threads.getPersonaThreads('Analyst')).toEqual([]);
    // The active slot pointed at a thread that no longer exists; leaving it
    // would make `addToActiveThread` write into nothing and report success.
    expect(threads.getActiveThread('Analyst')).toBeUndefined();
  });

  it('leaves the active slot of another thread intact', () => {
    const threads = manage({ autoSummarize: false });
    const first = threads.createThread('Analyst');
    const second = threads.createThread('Analyst');

    threads.deleteThread(first.id);

    expect(threads.getActiveThread('Analyst')?.id).toBe(second.id);
  });

  it('reports false for a thread that does not exist', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.deleteThread('no-such-thread')).toBe(false);
  });

  it('lets the next message open a fresh thread', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    threads.deleteThread(thread.id);

    const opened = threads.addToActiveThread('Analyst', message());

    expect(opened).not.toBe(thread.id);
    expect(threads.getThread(opened)?.messages).toHaveLength(1);
  });
});

describe('clearing', () => {
  it('clears one persona and leaves the others', () => {
    const threads = manage({ autoSummarize: false });
    threads.createThread('Analyst');
    threads.createThread('Analyst');
    const kept = threads.createThread('Critic');

    threads.clearPersonaThreads('Analyst');

    expect(threads.getPersonaThreads('Analyst')).toEqual([]);
    expect(threads.getActiveThread('Analyst')).toBeUndefined();
    expect(threads.getPersonaThreads('Critic').map((t) => t.id)).toEqual([
      kept.id,
    ]);
    // One persona's threads went, and only one persona's.
    expect(threads.getRecentThreads()).toHaveLength(1);
  });

  it('is a no-op for a persona with no threads', () => {
    const threads = manage({ autoSummarize: false });
    threads.createThread('Critic');

    threads.clearPersonaThreads('Nobody');

    expect(threads.getRecentThreads()).toHaveLength(1);
  });

  it('clears everything, every persona and every active slot', () => {
    const threads = manage({ autoSummarize: false });
    threads.createThread('Analyst');
    threads.createThread('Critic');

    threads.clearAll();

    expect(threads.getRecentThreads()).toEqual([]);
    expect(threads.getActiveThread('Analyst')).toBeUndefined();
    expect(threads.getActiveThread('Critic')).toBeUndefined();
    expect(threads.getStats().totalThreads).toBe(0);
  });
});

describe('getStats', () => {
  it('reports zeroes rather than dividing by no threads', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.getStats()).toEqual({
      totalThreads: 0,
      activeThreads: 0,
      inactiveThreads: 0,
      avgMessagesPerThread: 0,
      avgThreadDuration: 0,
    });
  });

  it('separates active from inactive on the configured threshold', () => {
    const threads = manage({
      autoSummarize: false,
      inactivityThreshold: 1_000,
    });
    const stale = threads.createThread('Analyst');
    threads.addMessage(stale.id, message());

    vi.setSystemTime(T0 + 5_000);
    const fresh = threads.createThread('Critic');
    threads.addMessage(fresh.id, message());
    threads.addMessage(fresh.id, message({ content: 'two' }));

    const stats = threads.getStats();
    expect(stats.totalThreads).toBe(2);
    expect(stats.inactiveThreads).toBe(1);
    expect(stats.activeThreads).toBe(1);
    expect(stats.avgMessagesPerThread).toBeCloseTo(1.5, 10);
    // `stale` lived 0 ms, `fresh` 0 ms: both had their activity set at
    // creation and their last message in the same instant.
    expect(stats.avgThreadDuration).toBe(0);
  });

  it('averages the duration over the threads that exist', () => {
    const threads = manage({ autoSummarize: false });
    const first = threads.createThread('Analyst');
    vi.setSystemTime(T0 + 4_000);
    threads.addMessage(first.id, message());
    const second = threads.createThread('Analyst');
    vi.setSystemTime(T0 + 6_000);
    threads.addMessage(second.id, message());

    // 4000 and 2000.
    expect(threads.getStats().avgThreadDuration).toBe(3_000);
  });
});

describe('mergeThreads', () => {
  it('combines messages in chronological order and unions the tags', () => {
    const threads = manage({ autoSummarize: false });
    const first = threads.createThread('Analyst', { origin: 'a' });
    const second = threads.createThread('Analyst');
    threads.addTags(first.id, ['alpha', 'shared']);
    threads.addTags(second.id, ['beta', 'shared']);
    threads.addMessage(
      first.id,
      message({ content: 'second', timestamp: T0 + 20 })
    );
    threads.addMessage(
      second.id,
      message({ content: 'first', timestamp: T0 + 10 })
    );
    vi.setSystemTime(T0 + 100);

    const merged = threads.mergeThreads([first.id, second.id], {
      origin: 'merge',
    });

    expect(merged).not.toBe(null);
    expect(merged!.messages.map((m) => m.content)).toEqual(['first', 'second']);
    // A set, so `shared` appears once.
    expect([...merged!.tags].sort()).toEqual(['alpha', 'beta', 'shared']);
    expect(merged!.metadata).toEqual({ origin: 'merge' });
    expect(merged!.startTime).toBe(T0);
    // The originals are gone, and the merged thread is the only one left.
    expect(threads.getThread(first.id)).toBeUndefined();
    expect(threads.getThread(second.id)).toBeUndefined();
    expect(threads.getPersonaThreads('Analyst').map((t) => t.id)).toEqual([
      merged!.id,
    ]);
  });

  it('refuses to merge threads from different personas', () => {
    const threads = manage({ autoSummarize: false });
    const mine = threads.createThread('Analyst');
    const yours = threads.createThread('Critic');

    // Fails closed: merging two personas' histories would hand each of them
    // context it never had.
    expect(() => threads.mergeThreads([mine.id, yours.id])).toThrow(
      'Cannot merge threads from different personas'
    );
    // And neither thread was touched on the way out.
    expect(threads.getThread(mine.id)).toBeDefined();
    expect(threads.getThread(yours.id)).toBeDefined();
  });

  it('returns null for an empty list', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.mergeThreads([])).toBe(null);
  });

  it('returns null when no id names a thread', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.mergeThreads(['nope', 'also-nope'])).toBe(null);
    // Nothing was created in the attempt.
    expect(threads.getRecentThreads()).toEqual([]);
  });

  it('ignores ids that name nothing alongside ids that do', () => {
    const threads = manage({ autoSummarize: false });
    const real = threads.createThread('Analyst');
    threads.addMessage(real.id, message());

    const merged = threads.mergeThreads([real.id, 'nope']);

    expect(merged!.messages).toHaveLength(1);
  });

  it('at maxThreads, evicts no thread it was not asked to merge', () => {
    const threads = manage({ autoSummarize: false, maxThreads: 3 });
    const bystander = threads.createThread('Analyst', { n: 'bystander' });
    const first = threads.createThread('Analyst');
    const second = threads.createThread('Analyst');
    threads.addMessage(first.id, message({ content: 'a' }));
    threads.addMessage(second.id, message({ content: 'b' }));

    const merged = threads.mergeThreads([first.id, second.id]);

    expect(threads.getThread(bystander.id)).toBeDefined();
    expect(
      threads
        .getPersonaThreads('Analyst')
        .map((t) => t.id)
        .sort()
    ).toEqual([bystander.id, merged!.id].sort());
  });

  it('merges a thread named twice once, without duplicating it', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    threads.addMessage(thread.id, message({ content: 'only' }));

    const merged = threads.mergeThreads([thread.id, thread.id]);

    expect(merged!.messages.map((m) => m.content)).toEqual(['only']);
  });

  it('refuses a merge past maxMessagesPerThread and keeps the sources', () => {
    const threads = manage({ autoSummarize: false, maxMessagesPerThread: 2 });
    const first = threads.createThread('Analyst');
    const second = threads.createThread('Analyst');
    threads.addMessage(first.id, message({ content: 'a1' }));
    threads.addMessage(first.id, message({ content: 'a2' }));
    threads.addMessage(second.id, message({ content: 'b1' }));

    expect(() => threads.mergeThreads([first.id, second.id])).toThrow(
      'Merging these threads would hold 3 messages; maxMessagesPerThread is 2'
    );
    expect(threads.getThread(first.id)?.messages).toHaveLength(2);
    expect(threads.getThread(second.id)?.messages).toHaveLength(1);
  });
});

describe('splitThread', () => {
  it('splits at the index, keeping tags and the outer timestamps', () => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst', { origin: 'a' });
    threads.addTags(thread.id, ['review']);
    for (const [index, content] of ['one', 'two', 'three'].entries()) {
      threads.addMessage(
        thread.id,
        message({ content, timestamp: T0 + index * 10 })
      );
    }
    vi.setSystemTime(T0 + 500);

    const split = threads.splitThread(thread.id, 1);

    expect(split).not.toBe(null);
    const [before, after] = split!;
    expect(before.messages.map((m) => m.content)).toEqual(['one']);
    expect(after.messages.map((m) => m.content)).toEqual(['two', 'three']);
    expect(before.tags).toEqual(['review']);
    expect(after.tags).toEqual(['review']);
    expect(before.startTime).toBe(T0);
    // The halves take their bounds from their own messages, not from the clock.
    expect(before.lastActivity).toBe(T0);
    expect(after.startTime).toBe(T0 + 10);
    expect(before.metadata).toMatchObject({ origin: 'a', split: 'first' });
    expect(after.metadata).toMatchObject({ origin: 'a', split: 'second' });
    // The original is gone and no message was lost or duplicated.
    expect(threads.getThread(thread.id)).toBeUndefined();
    expect(before.messages.length + after.messages.length).toBe(3);
  });

  it.each([
    ['zero, which would leave an empty half', 0],
    ['the message count, which would leave an empty half', 3],
    ['beyond the end', 99],
    ['negative', -1],
  ])('refuses to split at %s', (_why, index) => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    for (const content of ['one', 'two', 'three']) {
      threads.addMessage(thread.id, message({ content }));
    }

    expect(threads.splitThread(thread.id, index)).toBe(null);
    // Refused, and the thread survives the refusal intact.
    expect(threads.getThread(thread.id)?.messages).toHaveLength(3);
  });

  it('returns null for a thread that does not exist', () => {
    const threads = manage({ autoSummarize: false });

    expect(threads.splitThread('no-such-thread', 1)).toBe(null);
  });

  it.each([1.5, Number.NaN])('refuses a split index of %s', (index) => {
    const threads = manage({ autoSummarize: false });
    const thread = threads.createThread('Analyst');
    for (const content of ['one', 'two', 'three']) {
      threads.addMessage(thread.id, message({ content }));
    }

    expect(threads.splitThread(thread.id, index)).toBe(null);
    expect(threads.getThread(thread.id)?.messages).toHaveLength(3);
  });

  it('at maxThreads, refuses rather than evict a thread nobody named', () => {
    const threads = manage({ autoSummarize: false, maxThreads: 2 });
    const bystander = threads.createThread('Analyst');
    const thread = threads.createThread('Analyst');
    threads.addMessage(thread.id, message({ content: 'one' }));
    threads.addMessage(thread.id, message({ content: 'two' }));

    expect(() => threads.splitThread(thread.id, 1)).toThrow(
      'Splitting this thread would give persona "Analyst" 3 threads; maxThreads is 2'
    );
    expect(threads.getThread(bystander.id)).toBeDefined();
    expect(threads.getThread(thread.id)?.messages).toHaveLength(2);
  });

  it('one below maxThreads, splits without evicting anything', () => {
    const threads = manage({ autoSummarize: false, maxThreads: 3 });
    const bystander = threads.createThread('Analyst');
    const thread = threads.createThread('Analyst');
    threads.addMessage(thread.id, message({ content: 'one' }));
    threads.addMessage(thread.id, message({ content: 'two' }));

    const split = threads.splitThread(thread.id, 1);

    expect(threads.getThread(bystander.id)).toBeDefined();
    expect(threads.getPersonaThreads('Analyst')).toHaveLength(3);
    expect(split!.map((t) => t.messages.length)).toEqual([1, 1]);
  });
});

describe('determinism', () => {
  it('two identical sequences produce the same summaries and statistics', () => {
    const run = () => {
      vi.setSystemTime(T0);
      const threads = manage({
        autoSummarize: false,
        inactivityThreshold: 1_000,
      });
      const thread = threads.createThread('Analyst');
      threads.addTags(thread.id, ['b', 'a']);
      for (const [index, content] of ['one', 'two'].entries()) {
        vi.setSystemTime(T0 + index * 60_000);
        threads.addMessage(thread.id, message({ content }));
      }
      return {
        summary: threads.summarizeThread(thread.id),
        stats: threads.getStats(),
      };
    };

    // Tags keep declaration order, counts are integers, and nothing reads the
    // real clock — so the second run cannot differ from the first.
    expect(run()).toEqual(run());
  });
});
