/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — which arm of an experiment a caller is in (ADR-067 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A hash, never a draw. The SHA-256 of
 * `"pcl.experiment.v1\0" + name + "\0" + seed + "\0" + caller`, its first 64
 * bits read as an unsigned integer modulo 10 000, picks a point; the arms,
 * in the order of their names, are laid out by their shares in basis points,
 * and the arm the point falls in is the caller's. The same caller, the same
 * name, the same seed give the same arm in every process, on every machine,
 * for as long as the file does not change — and changing the seed is the one
 * way to reassign everyone, written in the file.
 *
 * The bias of the modulo is under 10 000 / 2^64 ≈ 5·10⁻¹⁶ per arm.
 *
 * The point is never reported: with a public seed and the name, it narrows
 * a caller to one in 10 000 of a known population (security review C8). An
 * assignment is announced by experiment and arm only.
 *
 * @module @pcl/runtime/experiment
 */

import { createHash } from 'node:crypto';
import type { ExperimentPlan } from '../compose/experiment';
import { WorkflowConfigurationError } from './workflow/errors';

/**
 * A call reached an experiment and carries no authenticated caller
 * (ADR-067 D6). Refused before any provider is called, rather than sent to
 * a default arm: a silent default would put every call without a caller in
 * one arm and bias what the experiment measures. Deterministic, so never
 * retried nor fallen back from.
 */
export class ExperimentCallerMissingError extends WorkflowConfigurationError {
  constructor(readonly experiment: string) {
    super(
      `Experiment "${experiment}" assigns by caller, and this call carries none: ` +
        'pass the authenticated caller (SendOptions.caller, WorkflowRunOptions.caller, ' +
        "`pcl run --caller`, a `pcl eval` case's caller) — an experiment never picks an arm for nobody"
    );
    this.name = 'ExperimentCallerMissingError';
  }
}

/** The point of [0, 10 000) a caller falls on in one experiment. */
export function assignmentPoint(
  experiment: string,
  seed: string,
  caller: string
): number {
  const digest = createHash('sha256')
    .update(`pcl.experiment.v1\0${experiment}\0${seed}\0${caller}`, 'utf8')
    .digest();
  return Number(digest.readBigUInt64BE(0) % 10_000n);
}

/** The arm `caller` is in. */
export function assignArm(
  plan: ExperimentPlan,
  caller: string
): { readonly arm: string; readonly target: string } {
  const point = assignmentPoint(plan.name, plan.seed, caller);
  let upTo = 0;
  for (const arm of plan.arms) {
    upTo += arm.bp;
    if (point < upTo) return { arm: arm.name, target: targetKey(arm.target) };
  }
  // Unreachable for a plan `readExperiment` accepted: its shares add up to
  // exactly 10 000. Refused rather than defaulted for a hand-built one.
  throw new WorkflowConfigurationError(
    `Experiment "${plan.name}": its shares do not add up to 100% (E_SEMANTIC_197)`
  );
}

/** The persona or team keys an experiment's arms send calls to, in arm order. */
export function experimentTargets(plan: ExperimentPlan): string[] {
  return plan.arms.map((arm) => targetKey(arm.target));
}

function targetKey(target: ExperimentPlan['arms'][number]['target']): string {
  switch (target.ref.type) {
    case 'id':
      return target.ref.id.name;
    case 'qualified':
      return target.ref.path.parts.map((part) => part.name).join('::');
    case 'spawn':
      return target.ref.persona.name;
  }
}
