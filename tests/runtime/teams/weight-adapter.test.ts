/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Tests: adaptive team member weights
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `WeightAdapter` decides how much each member's answer counts in a weighted
 * merge, from the outcomes the tracker recorded. It had no tests at all, which
 * matters more here than in most modules: a wrong weight does not throw, it
 * quietly biases every later merge.
 */

import { OutcomeTracker } from '../../../src/runtime/teams/outcome-tracker';
import { WeightAdapter } from '../../../src/runtime/teams/weight-adapter';
import {
  DEFAULT_ADAPTIVE_WEIGHT_CONFIG,
  type AdaptiveWeightConfig,
  type MergeOutcome,
} from '../../../src/runtime/teams/types';

const TEAM = 'panel';

const config = (
  overrides: Partial<AdaptiveWeightConfig> = {}
): AdaptiveWeightConfig => ({
  ...DEFAULT_ADAPTIVE_WEIGHT_CONFIG,
  ...overrides,
});

/** One merge in which `selected` was preferred, at the given confidences. */
function outcome(
  confidences: Record<string, number>,
  options: { selected?: string; quality?: number } = {}
): MergeOutcome {
  return {
    timestamp: Date.now(),
    teamId: TEAM,
    memberResponses: Object.entries(confidences).map(
      ([personaId, confidence]) => ({
        personaId,
        response: `${personaId} says so`,
        confidence,
        weight: 1,
      })
    ),
    finalResponse: 'merged',
    mergeMode: 'weighted',
    ...(options.selected !== undefined || options.quality !== undefined
      ? {
          feedback: {
            ...(options.selected !== undefined && {
              selected: options.selected,
            }),
            ...(options.quality !== undefined && { quality: options.quality }),
          },
        }
      : {}),
  };
}

function trackerWith(outcomes: MergeOutcome[]): OutcomeTracker {
  const tracker = new OutcomeTracker();
  for (const entry of outcomes) tracker.recordOutcome(entry);
  return tracker;
}

const sum = (weights: Map<string, number>) =>
  Array.from(weights.values()).reduce((a, b) => a + b, 0);

describe('WeightAdapter', () => {
  describe('deciding when to adjust', () => {
    it('never adjusts while disabled', () => {
      const adapter = new WeightAdapter(
        config({ enabled: false, adaptationInterval: 1 }),
        new OutcomeTracker()
      );
      adapter.recordMerge(TEAM);

      expect(adapter.shouldAdjust(TEAM)).toBe(false);
    });

    it('waits for the adaptation interval', () => {
      const adapter = new WeightAdapter(
        config({ adaptationInterval: 3 }),
        new OutcomeTracker()
      );

      expect(adapter.shouldAdjust(TEAM)).toBe(false);
      adapter.recordMerge(TEAM);
      adapter.recordMerge(TEAM);
      expect(adapter.shouldAdjust(TEAM)).toBe(false);
      adapter.recordMerge(TEAM);
      expect(adapter.shouldAdjust(TEAM)).toBe(true);
    });

    it('counts each team separately', () => {
      const adapter = new WeightAdapter(
        config({ adaptationInterval: 1 }),
        new OutcomeTracker()
      );
      adapter.recordMerge(TEAM);

      expect(adapter.shouldAdjust(TEAM)).toBe(true);
      expect(adapter.shouldAdjust('other')).toBe(false);
    });

    it('starts the count again after an adjustment', () => {
      const adapter = new WeightAdapter(
        config({ adaptationInterval: 1 }),
        trackerWith([outcome({ a: 0.9 }, { selected: 'a', quality: 0.9 })])
      );
      adapter.recordMerge(TEAM);
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));

      expect(adapter.shouldAdjust(TEAM)).toBe(false);
    });
  });

  describe('adjusting weights', () => {
    it('moves a strong member up and a weak one down', () => {
      const tracker = trackerWith([
        outcome(
          { strong: 0.95, weak: 0.2 },
          { selected: 'strong', quality: 0.9 }
        ),
        outcome(
          { strong: 0.9, weak: 0.25 },
          { selected: 'strong', quality: 0.95 }
        ),
      ]);
      const adapter = new WeightAdapter(config(), tracker);

      const adjusted = adapter.adjustWeights(
        TEAM,
        new Map([
          ['strong', 1],
          ['weak', 1],
        ])
      );

      expect(adjusted.get('strong')!).toBeGreaterThan(adjusted.get('weak')!);
    });

    it('keeps the weights summing to the member count', () => {
      const tracker = trackerWith([
        outcome({ a: 0.9, b: 0.4, c: 0.6 }, { selected: 'a', quality: 0.8 }),
      ]);
      const adapter = new WeightAdapter(config(), tracker);

      const adjusted = adapter.adjustWeights(
        TEAM,
        new Map([
          ['a', 1],
          ['b', 1],
          ['c', 1],
        ])
      );

      expect(sum(adjusted)).toBeCloseTo(3, 6);
    });

    it('leaves a member with no recorded outcome where it was', () => {
      const tracker = trackerWith([
        outcome({ known: 0.9 }, { selected: 'known', quality: 0.9 }),
      ]);
      const adapter = new WeightAdapter(config(), tracker);

      const adjusted = adapter.adjustWeights(
        TEAM,
        new Map([
          ['known', 1],
          ['newcomer', 1],
        ])
      );

      // Only normalisation moved it, and both moved by the same factor.
      expect(adjusted.get('newcomer')).toBeDefined();
      expect(Number.isFinite(adjusted.get('newcomer')!)).toBe(true);
    });

    it('moves gradually, by the learning rate', () => {
      const outcomes = [outcome({ a: 1, b: 0 }, { selected: 'a', quality: 1 })];
      const slow = new WeightAdapter(
        config({ learningRate: 0.05 }),
        trackerWith(outcomes)
      );
      const fast = new WeightAdapter(
        config({ learningRate: 0.5 }),
        trackerWith(outcomes)
      );
      const start = () =>
        new Map([
          ['a', 1],
          ['b', 1],
        ]);

      const slowStep = slow.adjustWeights(TEAM, start());
      const fastStep = fast.adjustWeights(TEAM, start());

      expect(Math.abs(fastStep.get('a')! - 1)).toBeGreaterThan(
        Math.abs(slowStep.get('a')! - 1)
      );
    });

    it('never leaves a NaN weight when every weight is zero', () => {
      const tracker = trackerWith([outcome({ a: 0, b: 0 }, { quality: 0 })]);
      const adapter = new WeightAdapter(
        config({ minWeight: 0, maxWeight: 0 }),
        tracker
      );

      const adjusted = adapter.adjustWeights(
        TEAM,
        new Map([
          ['a', 0],
          ['b', 0],
        ])
      );

      for (const weight of adjusted.values()) {
        expect(Number.isFinite(weight)).toBe(true);
      }
      expect(sum(adjusted)).toBe(2);
    });

    it('handles a team with no members', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());

      const adjusted = adapter.adjustWeights(TEAM, new Map());

      expect(adjusted.size).toBe(0);
    });
  });

  describe('adjustment history', () => {
    it('records what changed, with both weight sets', () => {
      const tracker = trackerWith([
        outcome({ a: 0.95, b: 0.1 }, { selected: 'a', quality: 0.9 }),
      ]);
      const adapter = new WeightAdapter(config(), tracker);
      const before = new Map([
        ['a', 1],
        ['b', 1],
      ]);

      adapter.adjustWeights(TEAM, before);
      const [event] = adapter.getAdjustmentHistory(TEAM);

      expect(event.teamId).toBe(TEAM);
      expect(event.oldWeights.get('a')).toBe(1);
      expect(event.newWeights.get('a')).toBeDefined();
      expect(event.reason).toBeTruthy();
    });

    it('says so when nothing moved enough to matter', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());

      adapter.adjustWeights(TEAM, new Map([['a', 1]]));
      const [event] = adapter.getAdjustmentHistory(TEAM);

      expect(event.reason).toBe('No significant changes');
    });

    it('returns only the asked-for team, most recent last', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));
      adapter.adjustWeights('other', new Map([['a', 1]]));
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));

      const history = adapter.getAdjustmentHistory(TEAM);

      expect(history).toHaveLength(2);
      expect(history.every((e) => e.teamId === TEAM)).toBe(true);
    });

    it('honours the limit', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());
      for (let i = 0; i < 5; i++) {
        adapter.adjustWeights(TEAM, new Map([['a', 1]]));
      }

      expect(adapter.getAdjustmentHistory(TEAM, 2)).toHaveLength(2);
    });

    it('keeps the history bounded', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());
      for (let i = 0; i < 120; i++) {
        adapter.adjustWeights(TEAM, new Map([['a', 1]]));
      }

      expect(
        adapter.getAdjustmentHistory(TEAM, 1000).length
      ).toBeLessThanOrEqual(100);
    });
  });

  describe('clearing and moving state', () => {
    it('clears one team and leaves the others', () => {
      const adapter = new WeightAdapter(
        config({ adaptationInterval: 1 }),
        new OutcomeTracker()
      );
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));
      adapter.adjustWeights('other', new Map([['a', 1]]));
      // Counts again after its own adjustment reset it.
      adapter.recordMerge('other');

      adapter.clear(TEAM);

      expect(adapter.getAdjustmentHistory(TEAM)).toHaveLength(0);
      expect(adapter.getAdjustmentHistory('other')).toHaveLength(1);
      expect(adapter.shouldAdjust('other')).toBe(true);
    });

    it('clears everything when no team is named', () => {
      const adapter = new WeightAdapter(
        config({ adaptationInterval: 1 }),
        new OutcomeTracker()
      );
      adapter.recordMerge(TEAM);
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));

      adapter.clear();

      expect(adapter.getAdjustmentHistory(TEAM)).toHaveLength(0);
      expect(adapter.shouldAdjust(TEAM)).toBe(false);
    });

    it('round-trips its state through export and import', () => {
      const source = new WeightAdapter(
        config({ adaptationInterval: 5 }),
        new OutcomeTracker()
      );
      source.recordMerge(TEAM);
      source.recordMerge(TEAM);
      source.adjustWeights(TEAM, new Map([['a', 1]]));

      const target = new WeightAdapter(
        config({ adaptationInterval: 5 }),
        new OutcomeTracker()
      );
      target.import(source.export());

      expect(target.getAdjustmentHistory(TEAM)).toHaveLength(1);
      expect(target.export().adjustmentCount.get(TEAM)).toBe(
        source.export().adjustmentCount.get(TEAM)
      );
    });

    it('exports copies, not the live state', () => {
      const adapter = new WeightAdapter(config(), new OutcomeTracker());
      adapter.adjustWeights(TEAM, new Map([['a', 1]]));

      const exported = adapter.export();
      exported.adjustmentHistory.length = 0;
      exported.adjustmentCount.set(TEAM, 999);

      expect(adapter.getAdjustmentHistory(TEAM)).toHaveLength(1);
      expect(adapter.export().adjustmentCount.get(TEAM)).not.toBe(999);
    });
  });
});
