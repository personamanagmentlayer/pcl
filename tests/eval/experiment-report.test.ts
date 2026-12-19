/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl experiment report`: a difference is established, or it is not
 * (ADR-067 D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  experimentReport,
  percent,
  renderExperimentReport,
} from '../../src/eval/experiment-report';
import { readObservations } from '../../src/eval/observations-reader';
import { observationLine } from '../../src/observability/observations';

function arms(
  spec: Record<string, [pass: number, fail: number, tokens?: number]>
): string {
  return Object.entries(spec)
    .flatMap(([arm, [pass, fail, tokens]]) =>
      Array.from({ length: pass + fail }, (_, i) =>
        observationLine({
          format: 'pcl.observation.v1',
          source: 'run',
          kind: 'arm',
          subject: 'Onboarding',
          arm,
          outcome: i < pass ? 'pass' : 'fail',
          ...(tokens !== undefined ? { tokens: tokens + (i % 2) } : {}),
        })
      )
    )
    .join('');
}

const report = (text: string, minSamples = 30) =>
  experimentReport(
    readObservations(text, { kind: 'arm', subject: 'Onboarding' }),
    'Onboarding',
    minSamples
  );

describe('experimentReport', () => {
  it('establishes a difference when the intervals do not overlap and both arms have enough calls', () => {
    const r = report(arms({ control: [50, 50], treatment: [95, 5] }));
    expect(r.arms.map((a) => [a.arm, a.n, a.passRateBp])).toEqual([
      ['control', 100, 5000],
      ['treatment', 100, 9500],
    ]);
    expect(r.comparisons).toEqual([
      {
        arms: ['control', 'treatment'],
        established: true,
        higher: 'treatment',
      },
    ]);
  });

  it('does not when the intervals overlap', () => {
    const r = report(arms({ control: [50, 50], treatment: [55, 45] }));
    expect(r.comparisons[0]!.established).toBe(false);
    expect(r.comparisons[0]!.higher).toBeNull();
  });

  it('does not when an arm is under min-samples, even with disjoint intervals', () => {
    const r = report(arms({ control: [0, 20], treatment: [20, 0] }), 30);
    expect(r.arms.every((a) => a.upperBp < 10_000 || a.lowerBp > 0)).toBe(true);
    expect(r.comparisons[0]!.established).toBe(false);
    expect(
      report(arms({ control: [0, 20], treatment: [20, 0] }), 20).comparisons[0]!
        .established
    ).toBe(true);
  });

  it('reports mean tokens rounded down over the calls that reported them', () => {
    const r = report(arms({ control: [1, 1, 100], treatment: [2, 0] }));
    expect(r.arms[0]!.meanTokens).toBe(100); // 100 and 101: 100.5 rounded down
    expect(r.arms[0]!.tokenCalls).toBe(2);
    expect(r.arms[1]!.meanTokens).toBeNull();
  });

  it('renders the same text twice, and says when nothing can be compared', () => {
    const text = arms({ control: [50, 50], treatment: [95, 5] });
    expect(renderExperimentReport(report(text))).toBe(
      renderExperimentReport(report(text))
    );
    expect(renderExperimentReport(report(arms({ solo: [3, 1] })))).toContain(
      'One arm only'
    );
    expect(renderExperimentReport(report(''))).toContain('No arm was observed');
  });

  it('formats basis points as a percentage with integers only', () => {
    expect(percent(9500)).toBe('95.00%');
    expect(percent(7224)).toBe('72.24%');
    expect(percent(5)).toBe('0.05%');
  });
});
