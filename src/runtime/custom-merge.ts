/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: custom(Name)`: the contract between a team and its strategy
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-028. A merge strategy is a computation, so it never lives in the file
 * (ADR-025): the file names it, the project implements it (ADR-026 D4), and
 * this module is everything PCL decides about the call — what goes in, what
 * may come out, and how long it may take.
 *
 *   1. **The input is data, in canonical order.** Members answer concurrently,
 *      so arrival order is not reproducible; the strategy receives the answers
 *      in the team's **declaration** order, whatever order they arrived in.
 *      Two runs over the same answers hand the strategy the same input.
 *   2. **The output is validated, never repaired.** Exactly `content` (a
 *      non-empty string) and `attribution` (the responding members it drew
 *      on, at least one, no duplicate, no stranger). An unknown field is
 *      refused rather than dropped, as an undeclared capability argument is
 *      (ADR-013 D2): output that is not the contract is a strategy defect.
 *   3. **Bounded twice.** The team's per-attempt budget bounds the time, and
 *      {@link MAX_CUSTOM_MERGE_CONTENT_CHARS} bounds the merged content. The
 *      caller's `AbortSignal` and the time bound both abort the signal the
 *      strategy is handed, so a subprocess strategy is killed (ADR-026 D6).
 *   4. **Fail closed.** Every failure is a {@link TeamMergeError} naming the
 *      reason; none falls back to another mode, because a team whose declared
 *      merge did not run did not answer.
 *
 * The strategy is called through the same `CapabilityHandler` signature a
 * capability implementation has, so the project folder, the ESM loader, the
 * subprocess protocol and the host's `RuntimeConfig.capabilities` map are
 * reused rather than doubled. The `persona` field of the call context carries
 * the **team** name: it is who is calling.
 *
 * @module @pcl/runtime/custom-merge
 */

import type { CapabilityHandler } from './capabilities';
import { sanitizeUntrustedText } from './gates';
import type { ConfidenceSource } from './providers/confidence';
import { TeamMergeError, WorkflowCancelledError } from './workflow/errors';

/**
 * Longest merged content a strategy may return, in characters.
 *
 * The merged answer travels on as a step's output and into the next prompt;
 * a strategy that returned without bound would make the next invocation's
 * size depend on code PCL cannot see. 256 Ki characters is far above any
 * concatenation of members' answers under their own token ceilings.
 */
export const MAX_CUSTOM_MERGE_CONTENT_CHARS = 262_144;

/** One member's answer, as the strategy receives it. */
export interface CustomMergeAnswer {
  readonly member: string;
  readonly content: string;
  /**
   * The answer's confidence in [0, 1], or `null` when it has none — never a
   * number nobody produced (ADR-052).
   */
  readonly confidence: number | null;
  /**
   * Where `confidence` comes from: `measured` by the provider, its declared
   * `estimate`, a host `override`, or `null` with a null confidence. A
   * strategy that ranks on confidence should read this before trusting it.
   */
  readonly confidenceSource: ConfidenceSource | null;
}

/** What a strategy is called with (ADR-028 D4). */
export interface CustomMergeInput {
  readonly team: string;
  readonly strategy: string;
  /** Answers of the members that responded, in declaration order. */
  readonly responses: readonly CustomMergeAnswer[];
  /** Declared members that did not answer (quorum), in declaration order. */
  readonly absent: readonly string[];
}

/** What a strategy must return (ADR-028 D5). */
export interface CustomMergeOutput {
  readonly content: string;
  /** The responding members the merged content draws on. */
  readonly attribution: readonly string[];
}

/**
 * The input, in canonical order.
 *
 * `declared` is the team's member list in declaration order; answers are
 * placed by it, never by arrival. A member listed twice (a spawned persona)
 * keeps the position of its first mention.
 */
export function customMergeInput(
  team: string,
  strategy: string,
  declared: readonly string[],
  answers: readonly CustomMergeAnswer[]
): CustomMergeInput {
  const rank = (member: string): number => {
    const index = declared.indexOf(member);
    return index === -1 ? declared.length : index;
  };
  // Ties (unknown members, or one member answering twice) are broken by the
  // member name, then the content: never by arrival.
  const responses = [...answers].sort(
    (a, b) =>
      rank(a.member) - rank(b.member) ||
      compare(a.member, b.member) ||
      compare(a.content, b.content)
  );
  const answered = new Set(responses.map((answer) => answer.member));
  const absent = declared.filter(
    (member, index) =>
      !answered.has(member) && declared.indexOf(member) === index
  );
  return { team, strategy, responses, absent };
}

/** Why an output was refused, naming the field and never echoing a value. */
export type CustomMergeOutputVerdict =
  | { readonly ok: true; readonly output: CustomMergeOutput }
  | {
      readonly ok: false;
      readonly reason: 'malformed-output' | 'output-too-large';
      readonly detail: string;
    };

/**
 * Validates what a strategy returned against the output contract.
 *
 * `responding` is the set attribution may draw from: a strategy cannot credit
 * a member that did not answer, nor one the team does not have.
 */
export function validateCustomMergeOutput(
  value: unknown,
  responding: readonly string[]
): CustomMergeOutputVerdict {
  const malformed = (detail: string): CustomMergeOutputVerdict => ({
    ok: false,
    reason: 'malformed-output',
    detail,
  });

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return malformed(
      `expected { content, attribution }, got ${describe(value)}`
    );
  }

  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter(
    (key) => key !== 'content' && key !== 'attribution'
  );
  if (unknown.length > 0) {
    return malformed(
      `undeclared field${unknown.length === 1 ? '' : 's'} ${unknown
        .map((key) => `"${key}"`)
        .join(', ')} — the output is exactly { content, attribution }`
    );
  }

  const { content, attribution } = record;
  if (typeof content !== 'string') {
    return malformed(`"content" is ${describe(content)}, expected a string`);
  }
  if (content.trim() === '') {
    return malformed('"content" is empty — a merge that says nothing');
  }
  if (content.length > MAX_CUSTOM_MERGE_CONTENT_CHARS) {
    return {
      ok: false,
      reason: 'output-too-large',
      detail: `"content" is ${content.length} characters, above the bound of ${MAX_CUSTOM_MERGE_CONTENT_CHARS}`,
    };
  }

  if (!Array.isArray(attribution)) {
    return malformed(
      `"attribution" is ${describe(attribution)}, expected an array of member names`
    );
  }
  if (attribution.length === 0) {
    return malformed(
      '"attribution" is empty — a merged answer credits at least one member'
    );
  }
  const seen = new Set<string>();
  for (const [index, entry] of attribution.entries()) {
    if (typeof entry !== 'string') {
      return malformed(
        `"attribution[${index}]" is ${describe(entry)}, expected a member name`
      );
    }
    if (seen.has(entry)) {
      return malformed(`"attribution" names "${entry}" twice`);
    }
    if (!responding.includes(entry)) {
      return malformed(
        `"attribution" names "${entry}", which is not a member that answered (${responding.join(', ')})`
      );
    }
    seen.add(entry);
  }

  return {
    ok: true,
    output: { content, attribution: [...(attribution as string[])] },
  };
}

/**
 * Calls the strategy under the time bound and the caller's signal, and
 * returns a validated output — or throws.
 *
 * Throws {@link TeamMergeError} for every strategy failure and
 * {@link WorkflowCancelledError} when the caller cancelled: a cancellation is
 * the run ending, not the strategy failing, and must not read as a defect in
 * the project's code.
 */
export async function invokeCustomMerge(
  handler: CapabilityHandler,
  input: CustomMergeInput,
  options: { readonly timeoutMs: number; readonly signal?: AbortSignal }
): Promise<CustomMergeOutput> {
  const { team, strategy } = input;
  if (options.signal?.aborted) throw new WorkflowCancelledError();

  const controller = new AbortController();
  let rejectBound: (error: Error) => void = () => undefined;
  const bound = new Promise<never>((_, reject) => {
    rejectBound = reject;
  });
  // One listener, removed in `finally`: a long-lived run signal must not
  // collect one closure per merge.
  const onAbort = (): void => {
    controller.abort();
    rejectBound(new WorkflowCancelledError());
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort();
    rejectBound(
      new TeamMergeError(
        team,
        strategy,
        'timeout',
        `no result within ${options.timeoutMs}ms`
      )
    );
  }, options.timeoutMs);

  let value: unknown;
  try {
    value = await Promise.race([
      handler(input as unknown as Readonly<Record<string, unknown>>, {
        persona: team,
        signal: controller.signal,
      }),
      bound,
    ]);
  } catch (error) {
    if (
      error instanceof WorkflowCancelledError ||
      error instanceof TeamMergeError
    ) {
      throw error;
    }
    if (options.signal?.aborted) throw new WorkflowCancelledError();
    // The implementation's own message names its defect. It is the project's
    // text, yet it may quote a member's answer, so it is stripped of control
    // characters and truncated before it reaches a failure report.
    const message = error instanceof Error ? error.message : String(error);
    throw new TeamMergeError(
      team,
      strategy,
      'failed',
      `the implementation threw: ${sanitizeUntrustedText(message, 500)}`,
      { cause: error }
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }

  const verdict = validateCustomMergeOutput(
    value,
    input.responses.map((answer) => answer.member)
  );
  if (!verdict.ok) {
    throw new TeamMergeError(team, strategy, verdict.reason, verdict.detail);
  }
  return verdict.output;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}
