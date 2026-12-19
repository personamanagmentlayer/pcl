/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what an `experiment` declares, read once (ADR-067 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The one reading of an `experiment` declaration — the analyzer's, the
 * runtime's at load, the targets' — so the arms a file declares and the arms
 * a run assigns to cannot differ.
 *
 * A share is read from the number's own text, never from a float: `12.5%` is
 * exactly 1 250 basis points, and the shares add up to exactly 10 000 or the
 * declaration is refused. The arms are kept **in the order of their names**
 * (UTF-16 code units): that is the order the cumulative shares are laid out
 * in, so sorting the lines of a file never moves a caller to another arm.
 *
 * Only what can be decided from the declaration itself is decided here;
 * whether a target names a persona or a team is the analyzer's, from the
 * program's scopes.
 *
 * @module @pcl/compose/experiment
 */

import type * as AST from '../ast';
import {
  EXPERIMENT_LIMITS,
  EXPERIMENT_UNITS,
  ErrorCode,
  type ErrorCodeType,
  type Span,
} from '../types';

export interface ExperimentArmPlan {
  readonly name: string;
  /** The target as written: a persona or team name, possibly qualified. */
  readonly target: AST.PersonaReference;
  /** Basis points: 9 000 for `90%`. */
  readonly bp: number;
}

export interface ExperimentPlan {
  readonly name: string;
  readonly assignBy: 'caller';
  readonly seed: string;
  /** In the order of their names, the order the shares are laid out in. */
  readonly arms: readonly ExperimentArmPlan[];
}

export interface ExperimentProblem {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
}

/** `90` → 9 000, `12.5` → 1 250, `0.25` → 25; null for anything else. */
export function shareBasisPoints(raw: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw);
  if (match === null) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const bp = whole * 100 + fraction;
  return bp > 10_000 ? null : bp;
}

/** `9000` → `90%`, `1250` → `12.5%`: how a share is written back. */
export function shareText(bp: number): string {
  const whole = Math.floor(bp / 100);
  const fraction = bp % 100;
  if (fraction === 0) return `${whole}%`;
  return `${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}%`;
}

/** The name a target designates, as a reference is read everywhere else. */
export function armTargetName(target: AST.PersonaReference): string {
  switch (target.ref.type) {
    case 'id':
      return target.ref.id.name;
    case 'qualified':
      return target.ref.path.parts.map((part) => part.name).join('::');
    case 'spawn':
      return target.ref.persona.name;
  }
}

/**
 * The plan an experiment declares, or the problems that refuse it. Never
 * throws; `plan` is null whenever any problem was found.
 */
export function readExperiment(decl: AST.ExperimentDeclaration): {
  readonly plan: ExperimentPlan | null;
  readonly problems: readonly ExperimentProblem[];
} {
  const problems: ExperimentProblem[] = [];
  const name = decl.id.name;
  const malformed = (span: Span, message: string, suggestion: string) =>
    problems.push({
      code: ErrorCode.SEMANTIC_EXPERIMENT_MALFORMED,
      message: `Experiment "${name}": ${message}`,
      suggestion,
      span,
    });

  for (const [member, spans] of [
    ['assign_by', decl.assignBySpans],
    ['seed', decl.seedSpans],
    ['arms', decl.armsSpans],
  ] as const) {
    if (spans.length > 1) {
      malformed(
        spans[1]!,
        `${member} is declared twice, and only one can apply`,
        `Keep one ${member}`
      );
    }
  }

  if (decl.assignBy === null) {
    malformed(
      decl.id.span,
      'it declares no assign_by: whom it assigns is the point of an experiment',
      'Add assign_by: caller — the authenticated caller of each call'
    );
  } else if (
    !(EXPERIMENT_UNITS as readonly string[]).includes(decl.assignBy.name)
  ) {
    malformed(
      decl.assignBy.span,
      `"${decl.assignBy.name}" is not a unit it can assign by`,
      'Write assign_by: caller. A request field would let a caller choose its own arm'
    );
  }

  let seed: string | null = null;
  if (decl.seed === null) {
    malformed(
      decl.id.span,
      'it declares no seed',
      'Add seed: "2026-12" — changing the seed is how an experiment reassigns everyone'
    );
  } else if (decl.seed.kind !== 'StringLiteral') {
    malformed(
      decl.seed.span,
      'its seed is not a string',
      'Write the seed as a string, or a constant holding one: seed: "2026-12"'
    );
  } else {
    const text = decl.seed.value;
    if (text.length === 0 || text.length > EXPERIMENT_LIMITS.seedChars) {
      malformed(
        decl.seed.span,
        `its seed is ${text.length === 0 ? 'empty' : `longer than ${EXPERIMENT_LIMITS.seedChars} characters`}`,
        `A seed is 1 to ${EXPERIMENT_LIMITS.seedChars} characters: seed: "2026-12"`
      );
    } else {
      seed = text;
    }
  }

  const { min, max } = EXPERIMENT_LIMITS.arms;
  if (decl.arms.length < min || decl.arms.length > max) {
    malformed(
      decl.armsSpans[0] ?? decl.id.span,
      `it declares ${decl.arms.length} arm${decl.arms.length === 1 ? '' : 's'}, and an experiment has ${min} to ${max}`,
      decl.arms.length < min
        ? 'An experiment with one arm compares nothing: declare the persona directly, or add an arm'
        : `Split it into experiments of at most ${max} arms`
    );
  }

  const seen = new Set<string>();
  const arms: ExperimentArmPlan[] = [];
  let total = 0;
  let sharesRead = true;
  for (const arm of decl.arms) {
    if (seen.has(arm.name.name)) {
      malformed(
        arm.name.span,
        `the arm "${arm.name.name}" is declared twice`,
        'Give each arm its own name'
      );
    }
    seen.add(arm.name.name);
    if (arm.target.ref.type === 'spawn') {
      malformed(
        arm.target.span,
        `the arm "${arm.name.name}" targets a spawn`,
        `An arm sends each call to one persona or team: write ${arm.target.ref.persona.name}`
      );
    }
    const share = arm.share;
    const bp =
      share !== null && share.percent ? shareBasisPoints(share.raw) : null;
    if (share === null || !share.percent) {
      sharesRead = false;
      malformed(
        share?.span ?? arm.span,
        `the arm "${arm.name.name}" has ${share === null ? 'no share' : `the bare number ${share.raw}`}`,
        `Write its share as a percentage: ${arm.name.name}: ${armTargetName(arm.target)} 50%`
      );
    } else if (bp === null || bp === 0) {
      sharesRead = false;
      malformed(
        share.span,
        `the share of "${arm.name.name}" is ${share.raw}%, and a share is above 0% with at most two decimals`,
        'Write it as 50%, 12.5% or 0.25% — an arm with no share receives nobody: remove it'
      );
    } else {
      total += bp;
      arms.push({ name: arm.name.name, target: arm.target, bp });
    }
  }

  if (sharesRead && decl.arms.length > 0 && total !== 10_000) {
    problems.push({
      code: ErrorCode.SEMANTIC_EXPERIMENT_SHARES,
      message: `Experiment "${name}": its shares add up to ${shareText(total)}, not 100%`,
      suggestion:
        'Adjust the shares so they add up to exactly 100%: every caller is assigned to one arm',
      span: decl.armsSpans[0] ?? decl.id.span,
    });
  }

  if (problems.length > 0 || seed === null) return { plan: null, problems };
  arms.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { plan: { name, assignBy: 'caller', seed, arms }, problems };
}
