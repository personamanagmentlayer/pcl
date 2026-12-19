/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — a CostTracker fed for the life of a server stays bounded
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Fed by every provider call of `pcl serve http`, a tracker that kept every
 * record would grow until the process ran out of memory. Records are retained
 * up to a bound; the totals and groupings are kept incrementally, so they stay
 * exact whatever was dropped; and a question the retained records can no
 * longer answer in full is refused rather than answered short.
 */

import {
  CostTracker,
  CostTrackerRegistry,
  OVERFLOW_GROUP_KEY,
} from '../../../src/runtime/providers/cost-tracker';

const USAGE = { promptTokens: 1_000, completionTokens: 0, totalTokens: 1_000 };

describe('record retention', () => {
  it('keeps the most recent records, and exact totals over all of them', () => {
    const tracker = new CostTracker(undefined, { maxRecords: 3 });
    for (let i = 0; i < 10; i++) {
      tracker.record('anthropic', 'claude-haiku-4-5', USAGE);
    }

    expect(tracker.getRecords()).toHaveLength(3);
    const stats = tracker.getStats();
    expect(stats.requestCount).toBe(10);
    expect(stats.totalTokens).toBe(10_000);
    expect(stats.droppedRecordCount).toBe(7);
    // $1 per million input tokens.
    expect(stats.totalCost).toBeCloseTo(0.01, 12);
    expect(tracker.getProviderCost('anthropic')).toBeCloseTo(0.01, 12);
    expect(tracker.getModelCost('claude-haiku-4-5')).toBeCloseTo(0.01, 12);
  });

  it('refuses a period reaching back to a dropped record, instead of answering short', () => {
    const tracker = new CostTracker(undefined, { maxRecords: 1 });
    tracker.record('anthropic', 'claude-haiku-4-5', USAGE);
    tracker.record('anthropic', 'claude-haiku-4-5', USAGE);

    expect(() =>
      tracker.getCostForPeriod(new Date(0), new Date(Date.now() + 60_000))
    ).toThrow(/older record\(s\) were dropped/);
  });

  it('forgets the dropped history on reset', () => {
    const tracker = new CostTracker(undefined, { maxRecords: 1 });
    tracker.record('anthropic', 'claude-haiku-4-5', USAGE);
    tracker.record('anthropic', 'claude-haiku-4-5', USAGE);
    tracker.reset();

    expect(tracker.getStats().droppedRecordCount).toBe(0);
    expect(
      tracker.getCostForPeriod(new Date(0), new Date(Date.now() + 60_000))
    ).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses maxRecords %p', (value) => {
    expect(() => new CostTracker(undefined, { maxRecords: value })).toThrow(
      RangeError
    );
  });
});

describe('grouping bound', () => {
  it('folds keys past the bound into (other), keeping every total', () => {
    const tracker = new CostTracker(undefined, { maxGroupKeys: 2 });
    for (const model of ['m1', 'm2', 'm3', 'm4']) {
      tracker.record('p', model, USAGE);
    }

    const stats = tracker.getStats();
    expect(Object.keys(stats.byModel).sort()).toEqual(
      ['m1', 'm2', OVERFLOW_GROUP_KEY].sort()
    );
    expect(stats.byModel[OVERFLOW_GROUP_KEY]?.requests).toBe(2);
    expect(stats.requestCount).toBe(4);
    expect(stats.unpricedModels).toEqual(
      ['m1', 'm2', OVERFLOW_GROUP_KEY].sort()
    );
  });
});

describe('CSV export', () => {
  it('quotes separators and defuses a cell that starts like a formula', () => {
    const tracker = new CostTracker();
    tracker.record('=cmd', 'a,b', USAGE);

    const row = tracker.exportCSV().split('\n')[1]!;
    expect(row).toContain(`,'=cmd,"a,b",`);
  });

  it('defuses the registry export the same way', () => {
    const registry = new CostTrackerRegistry();
    registry.recordCall('+p', 'm', USAGE);

    expect(registry.exportCSV()).toContain(`'+p,m,1,1000,`);
  });
});

describe('CostTrackerRegistry.recordCall', () => {
  it('records on the provider tracker and on the global one', () => {
    const registry = new CostTrackerRegistry({ maxRecords: 5 });
    registry.recordCall('anthropic', 'claude-haiku-4-5', USAGE, {
      persona: 'P',
    });
    registry.recordCall('anthropic', 'claude-haiku-4-5', undefined);

    const stats = registry.getStats();
    expect(stats.global.requestCount).toBe(2);
    expect(stats.global.unmeteredRequestCount).toBe(1);
    expect(stats.byProvider['anthropic']?.requestCount).toBe(2);
    expect(stats.global.byPersona).toEqual({
      P: { cost: 0.001, tokens: 1_000, requests: 1 },
    });
  });
});
