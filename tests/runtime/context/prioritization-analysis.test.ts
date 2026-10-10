/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading and reshaping an importance distribution
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/runtime/context/prioritization.test.ts` covers scoring a message and
 * sorting by the result. What it never reaches is the part that reads the
 * distribution back — `analyzeImportanceDistribution`, `rebalanceImportances`,
 * `updateConfig`, `getConfig` — and the scoring branches the shipped weights do
 * not happen to exercise: the four length bands, and a role outside the three
 * the type allows.
 *
 * The clock is pinned throughout. Recency is an exponential decay over
 * `Date.now() - message.timestamp`, and the shipped `recent-messages` rule
 * compares against `Date.now()` as well, so every score here would otherwise
 * drift with the wall clock between the message being built and being scored.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ContextPrioritizer } from '../../../src/runtime/context/prioritization';
import type {
  ContextMessage,
  PrioritizationConfig,
} from '../../../src/runtime/memory/types';
import { DEFAULT_PRIORITIZATION_CONFIG } from '../../../src/runtime/memory/types';

const T0 = Date.UTC(2026, 9, 10, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function message(overrides: Partial<ContextMessage> = {}): ContextMessage {
  return {
    id: `msg-${overrides.importance ?? 0}-${overrides.content ?? 'x'}`,
    role: 'user',
    content: 'a message',
    timestamp: T0,
    tokenCount: 10,
    importance: 0,
    metadata: {},
    ...overrides,
  };
}

/** Importance scoring off, so the input importances are what gets analysed. */
function plain(overrides: Partial<PrioritizationConfig> = {}) {
  return new ContextPrioritizer({ enabled: false, ...overrides });
}

function scoring(overrides: Partial<PrioritizationConfig> = {}) {
  return new ContextPrioritizer({
    enabled: true,
    rules: [],
    recencyWeight: 0,
    roleWeight: 0,
    lengthWeight: 1,
    keywordWeight: 0,
    keywords: [],
    ...overrides,
  });
}

describe('analyzeImportanceDistribution', () => {
  it('reports zeroes for no messages rather than dividing by none', () => {
    expect(plain().analyzeImportanceDistribution([])).toEqual({
      min: 0,
      max: 0,
      avg: 0,
      median: 0,
      p25: 0,
      p75: 0,
      p90: 0,
    });
  });

  it('describes a known distribution exactly', () => {
    // Ten values 0.0 .. 0.9, handed in out of order so the method's own sort is
    // what puts them in order.
    const messages = [9, 1, 7, 3, 5, 0, 8, 2, 6, 4].map((n) =>
      message({ importance: n / 10, content: `m${n}` })
    );

    const distribution = plain().analyzeImportanceDistribution(messages);

    expect(distribution.min).toBeCloseTo(0, 10);
    expect(distribution.max).toBeCloseTo(0.9, 10);
    expect(distribution.avg).toBeCloseTo(0.45, 10);
    // Percentiles index at `floor(length * p)`, so the 50th of ten sorted
    // values is the sixth — 0.5, not the midpoint 0.45.
    expect(distribution.median).toBeCloseTo(0.5, 10);
    expect(distribution.p25).toBeCloseTo(0.2, 10);
    expect(distribution.p75).toBeCloseTo(0.7, 10);
    expect(distribution.p90).toBeCloseTo(0.9, 10);
  });

  it('clamps the index rather than running off the end', () => {
    const single = [message({ importance: 0.4 })];

    const distribution = plain().analyzeImportanceDistribution(single);

    // `floor(1 * 0.9)` is 0 and `floor(1 * 1)` would be out of range; every
    // percentile is the one value there is, and none is undefined.
    expect(distribution).toEqual({
      min: 0.4,
      max: 0.4,
      avg: 0.4,
      median: 0.4,
      p25: 0.4,
      p75: 0.4,
      p90: 0.4,
    });
  });

  it('does not reorder the array it was handed', () => {
    const messages = [
      message({ importance: 0.9, content: 'high' }),
      message({ importance: 0.1, content: 'low' }),
    ];

    plain().analyzeImportanceDistribution(messages);

    // The sort happens on the mapped importances, so the messages the caller
    // still holds are in the order it passed them.
    expect(messages.map((m) => m.content)).toEqual(['high', 'low']);
  });

  it('gives the same answer twice for the same input', () => {
    const messages = [0.3, 0.8, 0.1].map((importance, index) =>
      message({ importance, content: `m${index}` })
    );
    const prioritizer = plain();

    expect(prioritizer.analyzeImportanceDistribution(messages)).toEqual(
      prioritizer.analyzeImportanceDistribution(messages)
    );
  });
});

describe('rebalanceImportances', () => {
  it('stretches a narrow band onto the full range', () => {
    const messages = [0.4, 0.5, 0.6].map((importance, index) =>
      message({ importance, content: `m${index}` })
    );

    const rebalanced = plain().rebalanceImportances(messages);

    expect(rebalanced.map((m) => m.importance)).toEqual([0, 0.5, 1]);
    // New objects: the caller's messages are untouched.
    expect(messages.map((m) => m.importance)).toEqual([0.4, 0.5, 0.6]);
    expect(rebalanced[0]).not.toBe(messages[0]);
  });

  it('keeps every other field of the message', () => {
    const original = message({
      importance: 0.2,
      content: 'keep me',
      role: 'system',
      tokenCount: 77,
      metadata: { source: 'test' },
    });

    const [rebalanced] = plain().rebalanceImportances([
      original,
      message({ importance: 0.9, content: 'other' }),
    ]);

    expect(rebalanced).toEqual({ ...original, importance: 0 });
  });

  it('returns the messages unchanged when they all score the same', () => {
    const messages = [
      message({ importance: 0.5 }),
      message({ importance: 0.5 }),
    ];

    // Not all zero, and not a division by a zero range.
    expect(plain().rebalanceImportances(messages)).toBe(messages);
  });

  it('returns an empty list unchanged', () => {
    const empty: ContextMessage[] = [];

    expect(plain().rebalanceImportances(empty)).toBe(empty);
  });

  it('is idempotent: rebalancing a rebalanced list changes nothing', () => {
    const prioritizer = plain();
    const once = prioritizer.rebalanceImportances(
      [0.4, 0.5, 0.6].map((importance, index) =>
        message({ importance, content: `m${index}` })
      )
    );

    expect(
      prioritizer.rebalanceImportances(once).map((m) => m.importance)
    ).toEqual(once.map((m) => m.importance));
  });
});

describe('the length bands', () => {
  it.each([
    ['below 50 tokens, scaled towards zero', 0, 0],
    ['at the bottom of the short band', 25, 0.15],
    ['at the 50-token boundary', 50, 0.3],
    ['inside the short band', 75, 0.4],
    ['at the 100-token boundary', 100, 0.5],
    ['inside the optimal band', 300, 0.75],
    ['at the top of the optimal band', 500, 1],
    ['just past the optimal band', 600, 0.9],
    ['where the length penalty reaches its cap', 800, 0.7],
    ['far past the cap, which does not deepen', 20_000, 0.7],
  ])('scores a message %s', (_label, tokenCount, expected) => {
    // Only the length weight is set, so the score is the band's own output.
    const scored = scoring().computeImportance(message({ tokenCount }));

    expect(scored.importance).toBeCloseTo(expected, 10);
  });

  it('never scores outside 0 to 1, whatever the weights', () => {
    const extreme = new ContextPrioritizer({
      enabled: true,
      rules: [],
      recencyWeight: 10,
      roleWeight: 10,
      lengthWeight: 10,
      keywordWeight: 10,
      keywords: [],
    });

    for (const tokenCount of [0, 10, 500, 100_000]) {
      const scored = extreme.computeImportance(message({ tokenCount }));
      expect(scored.importance).toBeGreaterThanOrEqual(0);
      expect(scored.importance).toBeLessThanOrEqual(1);
    }
  });
});

describe('the role band', () => {
  it.each([
    ['system', 1],
    ['user', 0.7],
    ['assistant', 0.5],
  ] as const)('scores a %s turn at %s', (role, expected) => {
    const prioritizer = scoring({ lengthWeight: 0, roleWeight: 1 });

    expect(
      prioritizer.computeImportance(message({ role })).importance
    ).toBeCloseTo(expected, 10);
  });

  it('gives an unknown role the lowest score rather than none', () => {
    const prioritizer = scoring({ lengthWeight: 0, roleWeight: 1 });
    // A role outside the union the type allows — what arrives from a stored
    // conversation or a host that writes its own messages. The branch exists;
    // this is what it does.
    const odd = { ...message(), role: 'tool' } as unknown as ContextMessage;

    expect(prioritizer.computeImportance(odd).importance).toBeCloseTo(0.3, 10);
  });
});

describe('recency', () => {
  it('decays with a half-life of thirty minutes', () => {
    const prioritizer = scoring({ lengthWeight: 0, recencyWeight: 1 });
    const halfLife = 30 * 60 * 1000;

    const now = prioritizer.computeImportance(message({ timestamp: T0 }));
    const aged = prioritizer.computeImportance(
      message({ timestamp: T0 - halfLife })
    );

    expect(now.importance).toBeCloseTo(1, 10);
    expect(aged.importance).toBeCloseTo(Math.exp(-1), 10);
  });

  it('caps a message dated in the future at 1 rather than above it', () => {
    const prioritizer = scoring({ lengthWeight: 0, recencyWeight: 1 });

    expect(
      prioritizer.computeImportance(message({ timestamp: T0 + 60 * 60 * 1000 }))
        .importance
    ).toBe(1);
  });
});

describe('keyword scoring', () => {
  it('is neutral when no keywords are configured', () => {
    const prioritizer = scoring({ lengthWeight: 0, keywordWeight: 1 });

    // 0.5, not 0: an unconfigured filter must not push every message down.
    expect(
      prioritizer.computeImportance(message({ content: 'anything' })).importance
    ).toBeCloseTo(0.5, 10);
  });

  it('saturates at half the keywords matched', () => {
    const prioritizer = scoring({
      lengthWeight: 0,
      keywordWeight: 1,
      keywords: ['alpha', 'beta', 'gamma', 'delta'],
    });

    const one = prioritizer.computeImportance(message({ content: 'alpha' }));
    const two = prioritizer.computeImportance(
      message({ content: 'alpha beta' })
    );
    const all = prioritizer.computeImportance(
      message({ content: 'alpha beta gamma delta' })
    );

    expect(one.importance).toBeCloseTo(0.5, 10);
    // Normalised by half the keyword count, so two of four already saturate.
    expect(two.importance).toBeCloseTo(1, 10);
    expect(all.importance).toBeCloseTo(1, 10);
  });

  it('matches case-insensitively', () => {
    const prioritizer = scoring({
      lengthWeight: 0,
      keywordWeight: 1,
      keywords: ['Security'],
    });

    expect(
      prioritizer.computeImportance(message({ content: 'a SECURITY review' }))
        .importance
    ).toBeCloseTo(1, 10);
  });
});

describe('updateConfig and getConfig', () => {
  it('replaces the weights it is given and keeps the rest', () => {
    const prioritizer = scoring({ lengthWeight: 1, roleWeight: 0 });

    prioritizer.updateConfig({ roleWeight: 0.5 });

    const config = prioritizer.getConfig();
    expect(config.roleWeight).toBe(0.5);
    expect(config.lengthWeight).toBe(1);
  });

  it('re-sorts the rules when they are replaced', () => {
    const prioritizer = scoring();

    prioritizer.updateConfig({
      rules: [
        { name: 'low', condition: () => true, importanceBoost: 1, priority: 1 },
        {
          name: 'high',
          condition: () => true,
          importanceBoost: 1,
          priority: 9,
        },
      ],
    });

    // Highest priority first, whatever order they were handed in.
    expect(prioritizer.getRules().map((rule) => rule.name)).toEqual([
      'high',
      'low',
    ]);
  });

  it('leaves the rule order alone when rules are not part of the update', () => {
    const prioritizer = scoring({
      rules: [
        {
          name: 'first',
          condition: () => true,
          importanceBoost: 1,
          priority: 1,
        },
        {
          name: 'second',
          condition: () => true,
          importanceBoost: 1,
          priority: 2,
        },
      ],
    });

    prioritizer.updateConfig({ enabled: true });

    expect(prioritizer.getRules().map((rule) => rule.name)).toEqual([
      'first',
      'second',
    ]);
  });

  it('turns scoring off through updateConfig', () => {
    const prioritizer = scoring();
    const original = message({ importance: 0.123 });

    prioritizer.updateConfig({ enabled: false });

    // The message comes back as it went in, importance included.
    expect(prioritizer.computeImportance(original)).toBe(original);
  });

  it('hands out a copy of the configuration', () => {
    const prioritizer = scoring({ roleWeight: 0.25 });
    const taken = prioritizer.getConfig() as PrioritizationConfig;

    prioritizer.updateConfig({ roleWeight: 0.75 });

    // A caller holding a snapshot is not shown a later value through it.
    expect(taken.roleWeight).toBe(0.25);
    expect(prioritizer.getConfig().roleWeight).toBe(0.75);
  });
});

describe('the shipped rules', () => {
  it('applies every matching rule, multiplicatively, clamped at 1', () => {
    const prioritizer = new ContextPrioritizer({
      enabled: true,
      rules: [
        {
          name: 'double',
          condition: () => true,
          importanceBoost: 2,
          priority: 5,
        },
        {
          name: 'halve',
          condition: () => true,
          importanceBoost: 0.5,
          priority: 1,
        },
      ],
      recencyWeight: 0,
      roleWeight: 0,
      lengthWeight: 1,
      keywordWeight: 0,
      keywords: [],
    });

    // Length band at 500 tokens scores 1; x2 then x0.5 lands back on 1 after
    // the clamp, which is where a single x2 would also land. A score of 0.5
    // makes the composition visible instead.
    const scored = prioritizer.computeImportance(message({ tokenCount: 100 }));
    expect(scored.importance).toBeCloseTo(0.5, 10);
  });

  it('boosts a system turn by the factor the default configuration declares', () => {
    const shipped = new ContextPrioritizer();
    const rule = DEFAULT_PRIORITIZATION_CONFIG.rules.find(
      (candidate) => candidate.name === 'system-messages'
    );

    expect(rule?.importanceBoost).toBe(2);
    expect(rule?.condition(message({ role: 'system' }))).toBe(true);
    expect(rule?.condition(message({ role: 'user' }))).toBe(false);
    // And the prioritizer built from those defaults scores a system turn above
    // the same text said by the user.
    const asSystem = shipped.computeImportance(message({ role: 'system' }));
    const asUser = shipped.computeImportance(message({ role: 'user' }));
    expect(asSystem.importance).toBeGreaterThan(asUser.importance);
  });

  it('scores the same message the same way on the pinned clock', () => {
    const shipped = new ContextPrioritizer();
    const subject = message({ role: 'system', tokenCount: 600, content: 'x' });

    // The shipped `recent-messages` rule reads `Date.now()`, so two scorings a
    // few real milliseconds apart would differ without a pinned clock. They
    // must not: an importance that depends on when it was computed is not an
    // importance.
    expect(shipped.computeImportance(subject).importance).toBe(
      shipped.computeImportance(subject).importance
    );
  });
});
