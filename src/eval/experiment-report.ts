/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl experiment report`: what an experiment's arms show, and no more
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D7. Offline, from observations: per arm, the number of calls, the
 * pass rate and its 95% Wilson interval — in basis points, computed in fixed
 * point (R5). A difference between two arms is **established** only when
 * their intervals do not overlap and both arms reached `minSamples`: a
 * conservative test, computable with an integer square root, which never
 * announces more than the data holds. No p-value: it needs `erf`, and it
 * invites reading a precision this test does not claim.
 *
 * Nothing is promoted: promoting an arm is editing the file (ADR-067 R2).
 *
 * @module @pcl/eval/experiment-report
 */

import type { ArmObservation } from '../observability/observations';
import type { ObservationRead } from './observations-reader';
import { byCodeUnit, wilsonLowerBp, wilsonUpperBp } from './fit';

export interface ArmReport {
  readonly arm: string;
  readonly n: number;
  readonly pass: number;
  /** ⌊pass × 10 000 / n⌋. */
  readonly passRateBp: number;
  readonly lowerBp: number;
  readonly upperBp: number;
  /** Whether the arm reached `minSamples`. */
  readonly enough: boolean;
  /**
   * Mean tokens per call, rounded down, over the calls that reported tokens;
   * null when none did. `tokenCalls` says how many that is.
   */
  readonly meanTokens: number | null;
  readonly tokenCalls: number;
}

export interface ArmComparison {
  readonly arms: readonly [string, string];
  /** Disjoint intervals, both arms with enough samples. */
  readonly established: boolean;
  /** The arm with the higher interval, when established. */
  readonly higher: string | null;
}

export interface ExperimentReport {
  readonly experiment: string;
  readonly minSamples: number;
  readonly observations: string;
  readonly kept: number;
  readonly skipped: number;
  readonly arms: readonly ArmReport[];
  readonly comparisons: readonly ArmComparison[];
}

export function experimentReport(
  read: ObservationRead,
  experiment: string,
  minSamples: number
): ExperimentReport {
  const byArm = new Map<
    string,
    { n: number; pass: number; tokens: bigint; tokenCalls: number }
  >();
  for (const observation of read.observations as readonly ArmObservation[]) {
    const arm = byArm.get(observation.arm) ?? {
      n: 0,
      pass: 0,
      tokens: 0n,
      tokenCalls: 0,
    };
    arm.n++;
    if (observation.outcome === 'pass') arm.pass++;
    if (observation.tokens !== undefined) {
      arm.tokens += BigInt(observation.tokens);
      arm.tokenCalls++;
    }
    byArm.set(observation.arm, arm);
  }

  const arms: ArmReport[] = [...byArm.keys()].sort(byCodeUnit).map((name) => {
    const arm = byArm.get(name)!;
    return {
      arm: name,
      n: arm.n,
      pass: arm.pass,
      passRateBp: Math.floor((arm.pass * 10_000) / arm.n),
      lowerBp: wilsonLowerBp(arm.pass, arm.n),
      upperBp: wilsonUpperBp(arm.pass, arm.n),
      enough: arm.n >= minSamples,
      meanTokens:
        arm.tokenCalls === 0
          ? null
          : Number(arm.tokens / BigInt(arm.tokenCalls)),
      tokenCalls: arm.tokenCalls,
    };
  });

  const comparisons: ArmComparison[] = [];
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      const a = arms[i]!;
      const b = arms[j]!;
      const disjoint = a.upperBp < b.lowerBp || b.upperBp < a.lowerBp;
      const established = disjoint && a.enough && b.enough;
      comparisons.push({
        arms: [a.arm, b.arm],
        established,
        higher: established ? (a.lowerBp > b.upperBp ? a.arm : b.arm) : null,
      });
    }
  }

  return {
    experiment,
    minSamples,
    observations: read.digest,
    kept: read.kept,
    skipped: read.skipped,
    arms,
    comparisons,
  };
}

/** Basis points as a percentage with two decimals, from integers only. */
export function percent(bp: number): string {
  return `${Math.floor(bp / 100)}.${String(bp % 100).padStart(2, '0')}%`;
}

/** The report as text, one line per arm and per comparison. */
export function renderExperimentReport(report: ExperimentReport): string {
  const lines = [
    `Experiment ${report.experiment} — ${report.kept} observation(s) used, ${report.skipped} skipped (${report.observations})`,
  ];
  if (report.arms.length === 0) {
    lines.push('No arm was observed.');
    return `${lines.join('\n')}\n`;
  }
  for (const arm of report.arms) {
    const tokens =
      arm.meanTokens === null
        ? 'no tokens reported'
        : `${arm.meanTokens} tokens per call, rounded down, over ${arm.tokenCalls} call(s)`;
    lines.push(
      `  ${arm.arm}: ${arm.n} call(s), ${arm.pass} passed — pass rate ${percent(arm.passRateBp)}, 95% interval [${percent(arm.lowerBp)}, ${percent(arm.upperBp)}]${arm.enough ? '' : ` — fewer than ${report.minSamples} calls`}; ${tokens}`
    );
  }
  for (const comparison of report.comparisons) {
    const [a, b] = comparison.arms;
    lines.push(
      comparison.established
        ? `  ${a} vs ${b}: difference established — ${comparison.higher} passes more (intervals do not overlap)`
        : `  ${a} vs ${b}: no difference established (overlapping intervals, or fewer than ${report.minSamples} calls in an arm)`
    );
  }
  if (report.arms.length === 1) {
    lines.push('  One arm only: nothing to compare.');
  }
  return `${lines.join('\n')}\n`;
}
