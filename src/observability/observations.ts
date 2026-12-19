/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.observation.v1`: what a run verified, one line per decision
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D2. What `pcl fit` learns a table from and `pcl experiment report`
 * reads an experiment from. The runtime is the producer (`ObservationRecorder`,
 * from its events); a host may append its own lines (`source: "host"`).
 *
 * Content-free by construction: declared names, a declared topic, an outcome
 * the runtime verified, counters. Never a prompt, an answer, a caller, or a
 * digest of any of them — and no experiment bucket, which with a public seed
 * re-identifies a caller in a small population (security review C8).
 *
 * `outcome` is what the runtime checked and nothing more: `pass` — an answer
 * arrived and passed the persona's contract (ADR-005); `fail` — the provider
 * failed or the contract refused the answer. It is not a quality: nothing in
 * PCL measures the quality of an answer.
 *
 * @module @pcl/observability/observations
 */

export const OBSERVATION_FORMAT = 'pcl.observation.v1';

/** Where a line comes from. `eval` lines are scripted answers. */
export type ObservationSource = 'run' | 'eval' | 'host';
export const OBSERVATION_SOURCES: readonly ObservationSource[] = [
  'run',
  'eval',
  'host',
];

export type ObservationOutcome = 'pass' | 'fail';

interface ObservationBase {
  readonly format: typeof OBSERVATION_FORMAT;
  readonly source: ObservationSource;
  readonly outcome: ObservationOutcome;
}

/** A persona routed by `route: table(…)`: which provider answered, for which topic. */
export interface RouteObservation extends ObservationBase {
  readonly kind: 'route';
  /** The persona that declares the route. */
  readonly subject: string;
  /** The request's topic; absent when it had none. */
  readonly key?: string;
  /** The provider that answered. */
  readonly candidate: string;
}

/** One member of a team, judged on its own answer — never on being picked. */
export interface MemberObservation extends ObservationBase {
  readonly kind: 'member';
  /** The team. */
  readonly subject: string;
  /** The member. */
  readonly candidate: string;
}

/** One call through an experiment's arm. */
export interface ArmObservation extends ObservationBase {
  readonly kind: 'arm';
  /** The experiment. */
  readonly subject: string;
  readonly arm: string;
  /** Tokens the call used, when the providers reported them. */
  readonly tokens?: number;
}

/** A measured confidence and what became of the answer, for a calibration. */
export interface ConfidenceObservation extends ObservationBase {
  readonly kind: 'confidence';
  /** The persona. */
  readonly subject: string;
  /** The provider that measured it. */
  readonly provider: string;
  /** The measured confidence (ADR-052, `source: measured`), in basis points. */
  readonly confidenceBp: number;
}

export type Observation =
  | RouteObservation
  | MemberObservation
  | ArmObservation
  | ConfidenceObservation;

/** One JSON Lines line, keys in a fixed order: the file is diffable. */
export function observationLine(observation: Observation): string {
  const sorted = Object.fromEntries(
    Object.entries(observation)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
  return `${JSON.stringify(sorted)}\n`;
}
