/**
 * Cost accounting with prompt caching and unknown models.
 */

import {
  ANTHROPIC_MODEL_CATALOG,
  rejectsSamplingParameters,
} from '../../../src/runtime/providers/anthropic-models';
import {
  CostCalculator,
  CostTracker,
  KNOWN_MODEL_PRICING,
} from '../../../src/runtime/providers/cost-tracker';

describe('prompt cache pricing', () => {
  const calculator = new CostCalculator();

  it('prices cache reads and writes separately from uncached input', () => {
    const breakdown = calculator.calculateCostBreakdown(
      {
        promptTokens: 1_000_000,
        completionTokens: 100_000,
        totalTokens: 1_100_000,
        cacheReadTokens: 600_000,
        cacheWriteTokens: 200_000,
      },
      'claude-opus-5'
    );

    expect(breakdown.known).toBe(true);
    expect(breakdown.input).toBeCloseTo(0.2 * 5, 10); // 200k uncached at $5/M
    expect(breakdown.cacheRead).toBeCloseTo(0.6 * 0.5, 10); // 0.1 × input
    expect(breakdown.cacheWrite).toBeCloseTo(0.2 * 6.25, 10); // 1.25 × input
    expect(breakdown.output).toBeCloseTo(0.1 * 25, 10);
    expect(breakdown.total).toBeCloseTo(1 + 0.3 + 1.25 + 2.5, 10);
  });

  it('uses the published cache read rate when it differs from 0.1 × input', () => {
    expect(KNOWN_MODEL_PRICING['claude-fable-5-1'].cacheReadCostPer1M).toBe(
      0.25
    );
  });

  it('prices cached tokens at the input rate when no cache rate is known', () => {
    const usage = {
      promptTokens: 1_000_000,
      completionTokens: 0,
      totalTokens: 1_000_000,
      cacheReadTokens: 500_000,
    };
    expect(calculator.calculateCost(usage, 'gpt-4-turbo')).toBeCloseTo(10, 10);
  });

  it('keeps the legacy behaviour of pricing without cache fields', () => {
    const usage = {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      totalTokens: 2_000_000,
    };
    expect(
      calculator.calculateCost(usage, 'claude-3-5-sonnet-20241022')
    ).toBeCloseTo(18, 10);
  });

  it('reports unpriced models instead of hiding them in a zero total', () => {
    const tracker = new CostTracker();
    const record = tracker.record('x', 'unknown-model', {
      promptTokens: 10,
      completionTokens: 10,
      totalTokens: 20,
    });
    tracker.record('anthropic', 'claude-haiku-4-5', {
      promptTokens: 1_000_000,
      completionTokens: 0,
      totalTokens: 1_000_000,
    });

    expect(record.pricingKnown).toBe(false);
    const stats = tracker.getStats();
    expect(stats.unpricedRequestCount).toBe(1);
    expect(stats.unpricedModels).toEqual(['unknown-model']);
    expect(stats.totalCost).toBeCloseTo(1, 10);
    expect(tracker.exportCSV().split('\n')[0]).toContain('cacheReadTokens');
  });
});

describe('Anthropic model catalog', () => {
  it('lists current models only once', () => {
    const ids = ANTHROPIC_MODEL_CATALOG.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('claude-opus-5');
  });

  it.each([
    ['claude-opus-5', true],
    ['claude-fable-5-1', true],
    ['claude-sonnet-5', true],
    ['claude-opus-4-8', true],
    ['anthropic.claude-opus-4-7', true],
    ['claude-sonnet-4-6', false],
    ['claude-haiku-4-5', false],
    ['claude-opus-4-6', false],
    ['claude-3-haiku-20240307', false],
  ])('knows whether %s rejects sampling parameters', (model, rejects) => {
    expect(rejectsSamplingParameters(model)).toBe(rejects);
  });
});
