/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what the arguments of a merge mode mean, decided once
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-028 D12–D14. `merge: debate(rounds: 3, consensus: 0.7)` is read by four
 * consumers — the analyzer (diagnostics), the runtime (`Runtime.loadTeam`),
 * the targets and the document writer — and they must not disagree about which
 * argument is accepted. This is the one reading, as `capability-desugar` is the
 * one reading of `fn` (ADR-026 D2): pure, AST in, settings and problems out.
 *
 * Only `debate` takes arguments, and only two: `rounds` (an integer in
 * ADR-002's iteration range — each round is one model call per member) and
 * `consensus` (a share of the team in (0, 1] — the early stop). Every other
 * argument, on every mode, is a problem with a precise reason.
 *
 * @module @pcl/compose/merge-arguments
 */

import type * as AST from '../ast';
import { WORKFLOW_ITERATION_LIMITS, type Span } from '../types';

/** A debate's declared settings, the shape `TeamConfig.debate` carries. */
export interface DeclaredDebate {
  readonly rounds: number;
  readonly consensus: number | null;
}

/** Why one argument cannot be applied, and what does the job instead. */
export interface MergeArgumentProblem {
  readonly kind:
    | 'empty'
    | 'positional'
    | 'duplicate'
    | 'not-on-this-mode'
    | 'team-setting'
    | 'unknown'
    | 'rounds-invalid'
    | 'rounds-missing'
    | 'consensus-invalid';
  readonly span: Span;
  readonly message: string;
  readonly fix: string;
}

/**
 * The debate a `MergeModeWithArguments` declares, and every argument that
 * cannot be applied. `debate` is null when the mode is not `debate` or when
 * any argument was refused: a half-read debate does not run.
 */
export function readMergeArguments(mode: AST.MergeModeWithArgumentsNode): {
  readonly debate: DeclaredDebate | null;
  readonly problems: readonly MergeArgumentProblem[];
} {
  const problems: MergeArgumentProblem[] = [];
  const given: string = mode.mode;

  if (mode.arguments.length === 0) {
    problems.push({
      kind: 'empty',
      span: mode.span,
      message: `merge: ${given}() takes no empty parentheses`,
      fix:
        given === 'debate'
          ? 'Write merge: debate, or merge: debate(rounds: 3)'
          : `Write merge: ${given}`,
    });
    return { debate: null, problems };
  }

  let rounds: number | null = null;
  let consensus: number | null = null;
  const seen = new Set<string>();

  for (const argument of mode.arguments) {
    const name = argument.name?.name ?? null;
    if (name === null) {
      problems.push({
        kind: 'positional',
        span: argument.span,
        message: `merge: ${given}(…) takes no positional argument`,
        fix:
          given === 'debate'
            ? 'Name it: merge: debate(rounds: 3, consensus: 0.7)'
            : `Write merge: ${given}`,
      });
      continue;
    }
    if (seen.has(name)) {
      problems.push({
        kind: 'duplicate',
        span: argument.span,
        message: `merge: ${given}(…) is given "${name}" twice`,
        fix: 'Keep the one you meant: a second value would silently replace the first',
      });
      continue;
    }
    seen.add(name);

    if (name === 'topic' || name === 'timeout' || name === 'weights') {
      problems.push({
        kind: 'team-setting',
        span: argument.span,
        message: `${name} is a team setting, not an argument of the mode`,
        fix:
          name === 'topic'
            ? 'Write topic: "…" in the team body (read by merge: debate)'
            : name === 'timeout'
              ? 'Write timeout: 45s in the team body'
              : 'Write merge: weighted and a weights { A: 0.6  B: 0.4 } block',
      });
      continue;
    }

    if (name !== 'rounds' && name !== 'consensus') {
      problems.push({
        kind: 'unknown',
        span: argument.span,
        message: `merge: ${given} reads no parameter "${name}"`,
        fix:
          given === 'debate'
            ? 'merge: debate reads rounds and consensus'
            : `Write merge: ${given}`,
      });
      continue;
    }

    if (given !== 'debate') {
      problems.push({
        kind: 'not-on-this-mode',
        span: argument.span,
        message:
          name === 'rounds'
            ? `merge: ${given} answers once per request and has no rounds`
            : `merge: ${given} computes no agreement, so a consensus threshold would be compared with nothing`,
        fix:
          name === 'rounds'
            ? 'Members revise in rounds under merge: debate(rounds: N)'
            : 'Use merge: debate(rounds: N, consensus: x), or quorum: 2/3 to require a number of answers',
      });
      continue;
    }

    const value =
      argument.value.kind === 'NumberLiteral' ? argument.value.value : null;
    if (name === 'rounds') {
      const { min, max } = WORKFLOW_ITERATION_LIMITS;
      if (
        value === null ||
        !Number.isInteger(value) ||
        value < min ||
        value > max
      ) {
        problems.push({
          kind: 'rounds-invalid',
          span: argument.value.span,
          message: `debate rounds must be an integer literal between ${min} and ${max}`,
          fix: 'Each round is one model call per member: the worst case is members × rounds, so keep it small, e.g. rounds: 3',
        });
        continue;
      }
      rounds = value;
    } else {
      if (value === null || !(value > 0 && value <= 1)) {
        problems.push({
          kind: 'consensus-invalid',
          span: argument.value.span,
          message:
            'debate consensus is the share of the team that must give the same answer: a number above 0 and at most 1',
          fix: 'e.g. consensus: 0.7 — 70 % of the members answering identically ends the debate early',
        });
        continue;
      }
      consensus = value;
    }
  }

  if (problems.length === 0 && given === 'debate' && rounds === null) {
    problems.push({
      kind: 'rounds-missing',
      span: mode.span,
      message: 'merge: debate(…) declares no rounds',
      fix: 'Declare how many rounds the members revise in, e.g. debate(rounds: 3, consensus: 0.7) — the worst case is members × rounds model calls, and a debate whose bound is implicit is not one a reader can price',
    });
  }

  if (problems.length > 0 || given !== 'debate' || rounds === null) {
    return { debate: null, problems };
  }
  return { debate: { rounds, consensus }, problems };
}

/** `debate(rounds: 3, consensus: 0.7)` — the spelling every target writes. */
export function debateSpelling(debate: DeclaredDebate): string {
  const parts = [`rounds: ${debate.rounds}`];
  if (debate.consensus !== null) parts.push(`consensus: ${debate.consensus}`);
  return `debate(${parts.join(', ')})`;
}
