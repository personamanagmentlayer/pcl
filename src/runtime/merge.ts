/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Merge rules over a list of answers
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The rule of each merge mode that only **reads** answers — combines them, or
 * selects one by a property of the answers themselves — written once. Two
 * callers apply them:
 *
 * - a team, merging its members' responses (`merge: consensus`);
 * - a workflow step `merge(consensus)`, merging the outputs of the parallel
 *   block before it.
 *
 * One implementation, so `consensus` cannot mean one thing in a team and
 * another in a pipeline. What a team adds around a rule — the team identity on
 * the merged response, `conflict:` ordering, statistics — stays in the team.
 *
 * Every function is pure and deterministic: no clock, no random source, no
 * state. `deterministicDraw` is keyed by the round itself, so the same answers
 * draw the same winner on every run.
 *
 * @module @pcl/runtime/merge
 */

import { digestEvidence } from './gates';
import {
  describeConfidence,
  type ResponseConfidence,
} from './providers/confidence';

/** One answer, as the merge rules see it. */
export interface MergeCandidate {
  /** Who answered: a persona id in a team, a branch label in a workflow. */
  readonly label: string;
  readonly content: string;
  /**
   * The answer's confidence with its origin (ADR-052), or `null` when a team
   * member's answer has none — `compare` then says "not available". Absent
   * for a workflow branch, whose output is not an answer that could carry
   * one: `compare` prints nothing for it, rather than a number nobody
   * produced.
   */
  readonly confidence?: ResponseConfidence | null;
}

/** `consensus`: every answer, under one header. */
export function consensusText(contents: readonly string[]): string {
  return (
    `[Consensus from ${contents.length} personas]\n\n` +
    contents.join('\n\n---\n\n')
  );
}

/** `append`: every answer, each labelled with who gave it. */
export function appendText(candidates: readonly MergeCandidate[]): string {
  return candidates
    .map((candidate) => `[${candidate.label}]\n${candidate.content}`)
    .join('\n\n---\n\n');
}

/** `compare`: every answer side by side, in the order given; nothing chosen. */
export function compareText(candidates: readonly MergeCandidate[]): string {
  return candidates
    .map(
      (candidate) =>
        `### ${candidate.label}\n\n${candidate.content}` +
        (candidate.confidence === undefined
          ? ''
          : `\n\n_confidence: ${describeConfidence(candidate.confidence)}_`)
    )
    .join('\n\n');
}

/** The key two answers share when they say the same thing for `vote`. */
export function voteKey(content: string): string {
  return content.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * `vote`: identical answers (normalised for case and whitespace) are one
 * option. Returns the options in first-seen order of the input, so a caller
 * that orders its candidates by preference gets ties in that order.
 */
export function voteTally<T extends MergeCandidate>(
  candidates: readonly T[]
): { readonly options: readonly (readonly T[])[]; readonly best: number } {
  const tally = new Map<string, T[]>();
  for (const candidate of candidates) {
    const key = voteKey(candidate.content);
    const bucket = tally.get(key);
    if (bucket) bucket.push(candidate);
    else tally.set(key, [candidate]);
  }
  const options = [...tally.values()];
  const best = Math.max(...options.map((bucket) => bucket.length));
  return { options, best };
}

/**
 * `random`: a choice with no preference, and reproducible anyway.
 *
 * The draw is keyed by the round itself — the scope (a team id, a workflow
 * step), then every (label, content) pair in canonical order, so it does not
 * depend on arrival order. Same round, same winner; one answer that changes
 * redraws. Not cryptographic randomness: whoever knows the answers knows the
 * winner.
 */
export function deterministicDraw<T extends MergeCandidate>(
  scope: string,
  candidates: readonly T[]
): T {
  const canonical = [...candidates].sort((a, b) => {
    const left = JSON.stringify([a.label, a.content]);
    const right = JSON.stringify([b.label, b.content]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const digest = digestEvidence({
    team: scope,
    round: canonical.map((candidate) => [candidate.label, candidate.content]),
  });
  // 52 bits: exactly representable as a Number, and far above any candidate
  // count, so the modulo bias is not measurable.
  const draw = Number.parseInt(digest.slice(0, 13), 16);
  return canonical[draw % canonical.length]!;
}
