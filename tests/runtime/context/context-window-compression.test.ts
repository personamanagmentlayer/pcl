/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what ContextWindow's compression actually does
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `ContextWindow` compresses itself the moment `currentTokens / maxTokens`
 * reaches `compressionThreshold`. Half the class was unreached by its own suite:
 * the compression pass, the summaries it produces, the eviction branch it falls
 * into when the messages it must preserve already exceed the target, and the
 * deduplication path that keeps the more important of two near-duplicates.
 *
 * What is asserted here is structural: which messages survive, that nothing is
 * both kept and summarised, that a summary names the ids it replaced, and that
 * two identical sequences compress identically. The clock is pinned, because a
 * summary embeds two ISO timestamps and `Date.now()` would make the text differ
 * between runs.
 *
 * What is deliberately **not** asserted is that compression reduces the token
 * count, because it does not. Measured by probe on 2026-10-10: six 20-token
 * messages into a window of `maxTokens: 100` leave `currentTokens: 136` and
 * `utilizationPercentage: 1.36` — the placeholder summary costs more tokens than
 * the messages it replaces, so each pass inflates. That is reported as a defect
 * rather than pinned here: a test that asserted 136 would make the inflation
 * look intended. See the report accompanying this change.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ContextWindow } from '../../../src/runtime/context/context-window';
import type { ContextMessage } from '../../../src/runtime/memory/types';
import { DEFAULT_CONTEXT_WINDOW_CONFIG } from '../../../src/runtime/memory/types';

const T0 = Date.UTC(2026, 9, 10, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

type NewMessage = Omit<ContextMessage, 'id' | 'timestamp'>;

function draft(overrides: Partial<NewMessage> = {}): NewMessage {
  return {
    role: 'user',
    content: 'a message',
    tokenCount: 10,
    importance: 0.5,
    metadata: {},
    ...overrides,
  };
}

/**
 * A window wide enough that nothing compresses on its own. Compression is
 * triggered on purpose in the tests that are about it.
 */
function quiet(overrides: Partial<typeof DEFAULT_CONTEXT_WINDOW_CONFIG> = {}) {
  return new ContextWindow({
    maxTokens: 1_000_000,
    compressionThreshold: 1,
    semanticDeduplication: false,
    ...overrides,
  });
}

describe('membership and removal', () => {
  it('removes a message and gives back its tokens', () => {
    const window = quiet();
    const kept = window.addMessage(draft({ content: 'kept' }));
    const gone = window.addMessage(draft({ content: 'gone', tokenCount: 40 }));

    expect(window.removeMessage(gone.id)).toBe(true);

    expect(window.getMessages().map((m) => m.content)).toEqual(['kept']);
    // The token count is the sum of what is present, not of what was ever added.
    expect(window.getStats().currentTokens).toBe(10);
    expect(window.getMessages()[0]!.id).toBe(kept.id);
  });

  it('reports false for a message it does not hold, and changes nothing', () => {
    const window = quiet();
    window.addMessage(draft());

    expect(window.removeMessage('no-such-message')).toBe(false);
    expect(window.getStats().currentTokens).toBe(10);
  });

  it('removes a message only once', () => {
    const window = quiet();
    const message = window.addMessage(draft({ tokenCount: 25 }));

    expect(window.removeMessage(message.id)).toBe(true);
    // A second removal must not subtract the tokens again and drive the count
    // negative.
    expect(window.removeMessage(message.id)).toBe(false);
    expect(window.getStats().currentTokens).toBe(0);
  });

  it('refuses nothing on updateImportance but reports what it did', () => {
    const window = quiet();
    const message = window.addMessage(draft());

    expect(window.updateImportance(message.id, 2)).toBe(true);
    expect(window.updateImportance('no-such-message', 0.5)).toBe(false);

    // Clamped into 0-1 rather than stored as given.
    expect(window.getMessages()[0]!.importance).toBe(1);
    expect(window.updateImportance(message.id, -5)).toBe(true);
    expect(window.getMessages()[0]!.importance).toBe(0);
  });

  it('selects by time range on the pinned clock, inclusive at both ends', () => {
    const window = quiet();
    window.addMessage(draft({ content: 'before' }));
    vi.setSystemTime(T0 + 1_000);
    window.addMessage(draft({ content: 'inside' }));
    vi.setSystemTime(T0 + 2_000);
    window.addMessage(draft({ content: 'after' }));

    expect(
      window.getMessagesInRange(T0 + 1_000, T0 + 2_000).map((m) => m.content)
    ).toEqual(['inside', 'after']);
    expect(window.getMessagesInRange(T0 + 1_001, T0 + 1_999)).toEqual([]);
  });

  it('returns the most important messages, ties on declaration order', () => {
    const window = quiet();
    window.addMessage(draft({ content: 'first-tied', importance: 0.5 }));
    window.addMessage(draft({ content: 'top', importance: 0.9 }));
    window.addMessage(draft({ content: 'second-tied', importance: 0.5 }));

    expect(window.getImportantMessages(2).map((m) => m.content)).toEqual([
      'top',
      'first-tied',
    ]);
  });

  it('returns the last N in order for getRecentMessages', () => {
    const window = quiet();
    for (const content of ['one', 'two', 'three']) {
      window.addMessage(draft({ content }));
    }

    expect(window.getRecentMessages(2).map((m) => m.content)).toEqual([
      'two',
      'three',
    ]);
    // More than it holds is not an error.
    expect(window.getRecentMessages(99)).toHaveLength(3);
  });
});

describe('compression', () => {
  /**
   * Threshold 0.8 of 100 tokens, target 50 tokens, preserving the most recent
   * two and the most important one.
   *
   * With these sizes the preserved set exceeds the target, so this
   * configuration takes the **eviction** branch and writes no summary. Probed
   * before these tests were written: it is the branch a plausible-looking
   * configuration actually reaches.
   */
  function evicting() {
    return new ContextWindow({
      maxTokens: 100,
      compressionThreshold: 0.8,
      compressionRatio: 0.5,
      preserveRecent: 2,
      preserveImportant: 1,
      semanticDeduplication: false,
    });
  }

  /**
   * The **summarising** branch, which needs the preserved set to fit inside the
   * target. One recent and one important message, and `fill` makes the newest
   * message the most important, so a single 20-token message is preserved
   * against a 50-token target and everything older is summarised.
   */
  function summarising() {
    return new ContextWindow({
      maxTokens: 100,
      compressionThreshold: 0.8,
      compressionRatio: 0.5,
      preserveRecent: 1,
      preserveImportant: 1,
      semanticDeduplication: false,
    });
  }

  /** Four 20-token turns a minute apart, importance rising with time. */
  function fill(
    window: ContextWindow,
    roles: readonly ContextMessage['role'][] = ['user', 'user', 'user', 'user']
  ): ContextMessage[] {
    return roles.map((role, index) => {
      vi.setSystemTime(T0 + index * 60_000);
      return window.addMessage(
        draft({
          content: `m${index}`,
          role,
          tokenCount: 20,
          importance: index / 10,
        })
      );
    });
  }

  it('does not run below the threshold', () => {
    const window = evicting();
    window.addMessage(draft({ tokenCount: 70 }));

    // 70 of 100 is below 0.8: nothing is summarised and nothing is lost.
    expect(window.getSummaries()).toEqual([]);
    expect(window.getMessages()).toHaveLength(1);
  });

  it('runs on the pass that reaches the threshold', () => {
    const window = evicting();
    window.addMessage(draft({ content: 'oldest', tokenCount: 40 }));
    window.addMessage(draft({ content: 'middle', tokenCount: 20 }));
    window.addMessage(draft({ content: 'newest', tokenCount: 20 }));

    // 80 of 100 reaches 0.8, and 80 preserved tokens exceed the 50-token
    // target, so the pass evicts: the oldest and largest turn goes.
    expect(window.getMessages().map((m) => m.content)).toEqual([
      'middle',
      'newest',
    ]);
    expect(window.getSummaries()).toEqual([]);
  });

  it('a summary names exactly the messages it replaced, in conversation order', () => {
    const window = summarising();
    const added = fill(window);

    const [summary] = window.getSummaries();
    expect(summary).toBeDefined();
    // m0, m1, m2 in the order they were said. This read [m2, m1, m0] because
    // the importance sort reordered the array the collection loop then walked.
    expect(summary!.originalMessages).toEqual([
      added[0]!.id,
      added[1]!.id,
      added[2]!.id,
    ]);
    // And the ids it names are gone from the window: nothing is both kept and
    // summarised, which would double-count the conversation.
    const present = new Set(window.getMessages().map((m) => m.id));
    for (const id of summary!.originalMessages) {
      expect(present.has(id)).toBe(false);
    }
    expect([...present]).toEqual([added[3]!.id]);
  });

  it('describes the roles and a timespan that runs forwards', () => {
    const window = summarising();
    fill(window, ['system', 'user', 'user', 'assistant']);

    const [summary] = window.getSummaries();
    expect(summary!.summary).toContain('[Summary of 3 messages');
    // Roles counted in conversation order: the system turn opened it.
    expect(summary!.summary).toContain('1 system message, 2 user messages');
    // Earliest first. This read `12:02:00 to 12:00:00` - a span running
    // backwards, from a summary describing a conversation it had reversed.
    expect(summary!.summary).toContain(
      `timespan: ${new Date(T0).toISOString()} to ${new Date(
        T0 + 2 * 60_000
      ).toISOString()}`
    );
  });

  it('keeps the most important message even when it is the oldest', () => {
    const window = evicting();
    const crucial = window.addMessage(
      draft({ content: 'crucial', importance: 1, tokenCount: 10 })
    );
    window.addMessage(
      draft({ content: 'filler-1', importance: 0, tokenCount: 10 })
    );
    window.addMessage(
      draft({ content: 'filler-2', importance: 0, tokenCount: 30 })
    );
    window.addMessage(
      draft({ content: 'newest', importance: 0, tokenCount: 30 })
    );

    // 80 of 100 triggers the pass. Preserved: the two most recent plus the one
    // most important — which is the first message added.
    const surviving = window.getMessages().map((m) => m.id);
    expect(surviving).toContain(crucial.id);
  });

  it('drops rather than summarises when the preserved set already overflows', () => {
    const window = new ContextWindow({
      maxTokens: 100,
      compressionThreshold: 0.8,
      compressionRatio: 0.5, // target 50 tokens
      preserveRecent: 10, // more than the target can hold
      preserveImportant: 10,
      semanticDeduplication: false,
    });
    for (const content of ['one', 'two', 'three', 'four']) {
      window.addMessage(draft({ content, tokenCount: 20 }));
    }

    // Everything was to be preserved and 80 tokens exceed the 50-token target,
    // so the pass takes the eviction branch: the newest messages that fit are
    // kept and no summary is written at all.
    expect(window.getSummaries()).toEqual([]);
    // Scanned newest-first, keeping each turn that still fits: 'four' and
    // 'three' come to 40, and 'two' would make 60 against a target of 50.
    expect(window.getMessages().map((m) => m.content)).toEqual([
      'three',
      'four',
    ]);
    expect(window.getStats().currentTokens).toBeLessThanOrEqual(50);
  });

  it('counts the messages a summary stands in for in the statistics', () => {
    const window = summarising();
    fill(window);

    const stats = window.getStats();
    expect(stats.summaryCount).toBe(1);
    expect(stats.deduplicatedCount).toBe(3);
    expect(stats.messageCount).toBe(1);
    // The ratio the statistics report is the ratio the summary recorded: three
    // 20-token turns stood in for by one summary.
    const [summary] = window.getSummaries();
    expect(summary!.compressionRatio).toBeCloseTo(summary!.tokenCount / 60, 10);
    expect(stats.compressionRatio).toBeCloseTo(summary!.compressionRatio, 10);
  });

  it('writes no summary when every message is preserved', () => {
    const window = new ContextWindow({
      maxTokens: 100,
      compressionThreshold: 0.1,
      compressionRatio: 1, // target 100, so the preserved set fits
      preserveRecent: 10,
      preserveImportant: 10,
      semanticDeduplication: false,
    });

    window.addMessage(draft({ content: 'only', tokenCount: 10 }));

    // The pass runs - 10 of 100 reaches the 0.1 threshold - finds nothing it
    // may drop, and returns without writing a summary of no messages.
    expect(window.getMessages().map((m) => m.content)).toEqual(['only']);
    expect(window.getSummaries()).toEqual([]);
    expect(window.getStats().currentTokens).toBe(10);
  });

  it('preserveRecent of zero preserves none, not all', () => {
    const window = new ContextWindow({
      maxTokens: 100,
      compressionThreshold: 0.5,
      compressionRatio: 1,
      preserveRecent: 0,
      preserveImportant: 0,
      semanticDeduplication: false,
    });
    window.addMessage(draft({ content: 'only', tokenCount: 50 }));

    // `slice(-0)` is `slice(0)`, so this preserved the whole conversation and
    // the pass found nothing to summarise - compression configured off by
    // accident rather than on.
    expect(window.getMessages()).toEqual([]);
    expect(window.getSummaries()).toHaveLength(1);
  });

  it('reports a finite ratio for messages that declare no tokens', () => {
    const window = new ContextWindow({
      maxTokens: 1,
      compressionThreshold: 0,
      compressionRatio: 1,
      preserveRecent: 0,
      preserveImportant: 0,
      semanticDeduplication: false,
    });
    window.addMessage(draft({ tokenCount: 0 }));

    // `summaryTokens / 0` put Infinity in the entry, and `getStats` divides by
    // this field.
    expect(window.getSummaries()).toHaveLength(1);
    for (const summary of window.getSummaries()) {
      expect(Number.isFinite(summary.compressionRatio)).toBe(true);
    }
    expect(Number.isFinite(window.getStats().compressionRatio)).toBe(true);
  });

  it('reports a compression ratio of 1 when nothing has been summarised', () => {
    const window = quiet();
    window.addMessage(draft());

    // Not 0, and not a division by no summaries.
    expect(window.getStats().compressionRatio).toBe(1);
  });

  it('clears summaries along with messages', () => {
    const window = summarising();
    fill(window);
    expect(window.getSummaries()).toHaveLength(1);

    window.clear();

    // A summary left behind would describe a conversation that no longer
    // exists, and would keep counting against the token total.
    expect(window.getSummaries()).toEqual([]);
    expect(window.getMessages()).toEqual([]);
    expect(window.getStats().currentTokens).toBe(0);
  });

  it('compresses two identical sequences identically', () => {
    const run = () => {
      vi.setSystemTime(T0);
      const window = summarising();
      fill(window);
      return {
        messages: window.getMessages().map((m) => m.content),
        summaries: window.getSummaries().map((s) => s.summary),
        stats: window.getStats(),
      };
    };

    // Ids are random UUIDs, so they are excluded; everything a caller reasons
    // about is compared, and must agree.
    expect(run()).toEqual(run());
  });
});

describe('deduplication', () => {
  function deduplicating(threshold = 0.9) {
    return new ContextWindow({
      maxTokens: 1_000_000,
      compressionThreshold: 1,
      semanticDeduplication: true,
      deduplicationThreshold: threshold,
    });
  }

  it('does nothing when deduplication is switched off', () => {
    const window = quiet();
    window.addMessage(draft({ content: 'the same sentence' }));
    window.addMessage(draft({ content: 'the same sentence' }));

    expect(window.deduplicateMessages()).toEqual([]);
    expect(window.getMessages()).toHaveLength(2);
  });

  it('keeps the first of two equally important duplicates', () => {
    const window = deduplicating();
    const first = window.addMessage(
      draft({ content: 'the same sentence', importance: 0.5 })
    );
    const second = window.addMessage(
      draft({ content: 'the same sentence', importance: 0.5 })
    );

    const removed = window.deduplicateMessages();

    // Ties break on declaration order, so the later copy goes.
    expect(removed).toEqual([second.id]);
    expect(window.getMessages().map((m) => m.id)).toEqual([first.id]);
  });

  it('keeps the more important of two duplicates, even when it came second', () => {
    const window = deduplicating();
    const weak = window.addMessage(
      draft({ content: 'the same sentence', importance: 0.1 })
    );
    const strong = window.addMessage(
      draft({ content: 'the same sentence', importance: 0.9 })
    );

    const removed = window.deduplicateMessages();

    expect(removed).toEqual([weak.id]);
    expect(window.getMessages().map((m) => m.id)).toEqual([strong.id]);
    // And its tokens went with it.
    expect(window.getStats().currentTokens).toBe(10);
  });

  it('leaves unrelated messages alone', () => {
    const window = deduplicating();
    window.addMessage(draft({ content: 'the quick brown fox' }));
    window.addMessage(draft({ content: 'entirely different wording here' }));

    expect(window.deduplicateMessages()).toEqual([]);
    expect(window.getMessages()).toHaveLength(2);
  });

  it('removes every copy beyond the first in one pass', () => {
    const window = deduplicating();
    const kept = window.addMessage(draft({ content: 'repeat me' }));
    window.addMessage(draft({ content: 'repeat me' }));
    window.addMessage(draft({ content: 'repeat me' }));

    const removed = window.deduplicateMessages();

    expect(removed).toHaveLength(2);
    expect(window.getMessages().map((m) => m.id)).toEqual([kept.id]);
  });

  it('skips a message an earlier comparison already removed', () => {
    const window = deduplicating();
    const first = window.addMessage(draft({ content: 'repeat me' }));
    const unrelated = window.addMessage(
      draft({ content: 'nothing like the others at all' })
    );
    window.addMessage(draft({ content: 'repeat me' }));

    const removed = window.deduplicateMessages();

    // The third message is removed while comparing against the first; the scan
    // then reaches it again from the second, and must not count it twice.
    expect(removed).toHaveLength(1);
    expect(window.getMessages().map((m) => m.id)).toEqual([
      first.id,
      unrelated.id,
    ]);
  });

  it('treats two empty messages as duplicates of each other', () => {
    const window = deduplicating();
    const first = window.addMessage(draft({ content: '' }));
    window.addMessage(draft({ content: '' }));

    // This class splits on whitespace without filtering, so an empty string
    // tokenises to one empty token and two empty messages score 1. Worth
    // naming because `SemanticDeduplicator` answers 0 for the same pair: it
    // normalises first and guards an empty union. The two implementations of
    // "similarity" in this module do not agree, and only one of them is
    // reachable through `ContextWindow`.
    expect(window.deduplicateMessages()).toHaveLength(1);
    expect(window.getMessages().map((m) => m.id)).toEqual([first.id]);
  });

  it('is idempotent: a second pass removes nothing', () => {
    const window = deduplicating();
    window.addMessage(draft({ content: 'repeat me' }));
    window.addMessage(draft({ content: 'repeat me' }));

    window.deduplicateMessages();

    expect(window.deduplicateMessages()).toEqual([]);
  });
});

describe('estimateTokenCount', () => {
  it('rounds up, so no text is free', () => {
    expect(ContextWindow.estimateTokenCount('')).toBe(0);
    expect(ContextWindow.estimateTokenCount('a')).toBe(1);
    expect(ContextWindow.estimateTokenCount('abcd')).toBe(1);
    expect(ContextWindow.estimateTokenCount('abcde')).toBe(2);
  });

  it('is a static estimate, not the provider tokenizer', () => {
    // Named here because the mistake is tempting: trimming a request to a
    // model's window uses the **provider's** `countTokens`
    // (`src/runtime/context-budget.ts`). This four-characters-per-token rule is
    // only for this class's own accounting and must not be read as a token
    // count any provider agrees with.
    expect(ContextWindow.estimateTokenCount('x'.repeat(400))).toBe(100);
  });
});
