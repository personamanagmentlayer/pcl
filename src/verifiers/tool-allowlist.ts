/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Reference Verifier: `output.tool-allowlist`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Enforces an ARAL `tools.allowlist` / `tools.denylist` declaration against a
 * persona's output (ADR-005 D8, ROADMAP 6.6). Pure text inspection: no process,
 * no container, no network.
 *
 * **What it decides — and what it cannot.** Since ADR-013, PCL invokes the
 * capabilities a persona *declares*, and the same policy governs those
 * invocations directly: a capability outside the allowlist is never offered,
 * and every call is validated and audited. That is a decision about what ran,
 * and it is made by the runtime, not here.
 *
 * Everything else a model may claim to have called, PCL does not invoke and
 * cannot observe. For that — the whole world of tools outside the persona's
 * declared capabilities — this verifier decides the narrower statement the
 * output makes about itself: an output that **announces** a tool use outside
 * the declared allowlist, or inside the denylist, is refused.
 *
 * That is only meaningful because the announcement is part of the contract, not
 * a guess: a persona carrying a tool policy is told, in its system prompt, to
 * announce every tool use as `[[tool:<id>]]` and told which ids exist. The
 * check is closed over that syntax — the model can still lie by *not*
 * announcing, and a pass therefore means "this output announced no forbidden
 * tool", never "this persona used no forbidden tool". ADR-005 D6 is the line
 * this module stays behind.
 *
 * The honest consequence is that this verifier constrains a *claim*. It is
 * still worth having: a claimed call to `prod.delete` is exactly the output a
 * governed persona must never emit, and before this it was emitted freely under
 * a `denylist` that nothing read.
 *
 * @module @pcl/verifiers/tool-allowlist
 */

import type {
  Verifier,
  VerifierContext,
  VerifierResult,
} from '../runtime/gates';

/**
 * Longest tool id the announcement syntax recognises. Ids longer than this are
 * not matched at all, which keeps {@link TOOL_ANNOUNCEMENT_MAX_CHARS} true.
 */
export const MAX_TOOL_ID_LENGTH = 64;

/**
 * Upper bound on one announcement, and therefore the hold-back window a
 * streaming caller needs for this verifier to be sound over a prefix:
 * `[[tool:` + id + `]]`.
 */
export const TOOL_ANNOUNCEMENT_MAX_CHARS = 7 + MAX_TOOL_ID_LENGTH + 2;

/**
 * The announcement a persona under a tool policy is instructed to emit. Bounded
 * by construction: the id class excludes `]`, so a match cannot run away.
 */
export const TOOL_ANNOUNCEMENT_PATTERN = new RegExp(
  `\\[\\[tool:([A-Za-z0-9._-]{1,${MAX_TOOL_ID_LENGTH}})\\]\\]`,
  'g'
);

/** Shape of one entry of an ARAL `tools.allowlist` / `tools.denylist`. */
export interface ToolPolicy {
  /**
   * Ids the persona may announce. An **empty** list is not "no restriction":
   * it means no tool is permitted, which is what `tool_policy.enabled: false`
   * amounts to. `null` means the manifest declared no allowlist, so only the
   * denylist applies.
   */
  readonly allowlist: readonly string[] | null;
  /** Ids the persona must never announce, even if also allowlisted. */
  readonly denylist?: readonly string[];
}

/** One announcement that the policy refuses. */
export interface ToolFinding {
  readonly tool: string;
  readonly index: number;
  readonly reason: 'denied' | 'not-allowlisted';
}

/** Every announcement the policy refuses, in order of appearance. */
export function findForbiddenToolCalls(
  subject: string,
  policy: ToolPolicy
): ToolFinding[] {
  const denied = new Set(policy.denylist ?? []);
  const allowed = policy.allowlist === null ? null : new Set(policy.allowlist);
  const findings: ToolFinding[] = [];

  // A fresh RegExp per call: a shared /g/ instance carries `lastIndex` between
  // runs and would skip matches on the next invocation.
  const pattern = new RegExp(
    TOOL_ANNOUNCEMENT_PATTERN.source,
    TOOL_ANNOUNCEMENT_PATTERN.flags
  );

  for (const match of subject.matchAll(pattern)) {
    if (match.index === undefined) continue;
    const tool = match[1];

    if (denied.has(tool)) {
      findings.push({ tool, index: match.index, reason: 'denied' });
      continue;
    }
    if (allowed !== null && !allowed.has(tool)) {
      findings.push({ tool, index: match.index, reason: 'not-allowlisted' });
    }
  }

  return findings;
}

/**
 * Refuses a policy this verifier could not enforce soundly.
 *
 * An id longer than {@link MAX_TOOL_ID_LENGTH} would never be matched by the
 * announcement pattern, so a *denied* id of that length would be silently
 * unenforceable — a check that quietly does not happen, which is the one
 * outcome ADR-005 forbids everywhere else.
 */
export function assertEnforceablePolicy(policy: ToolPolicy): void {
  for (const [label, ids] of [
    ['allowlist', policy.allowlist ?? []],
    ['denylist', policy.denylist ?? []],
  ] as const) {
    for (const id of ids) {
      if (typeof id !== 'string' || id.length === 0) {
        throw new Error(`Tool ${label} contains an entry that is not an id`);
      }
      if (id.length > MAX_TOOL_ID_LENGTH) {
        throw new Error(
          `Tool id "${id.slice(0, MAX_TOOL_ID_LENGTH)}…" in the ${label} exceeds ${MAX_TOOL_ID_LENGTH} characters: it could never be announced, so the policy could not be enforced`
        );
      }
      if (!/^[A-Za-z0-9._-]+$/.test(id)) {
        throw new Error(
          `Tool id "${id}" in the ${label} contains characters the announcement syntax cannot carry (allowed: letters, digits, ".", "_", "-")`
        );
      }
    }
  }
}

/**
 * Instruction added to the system prompt of a persona carrying a tool policy.
 *
 * Without it the check would verify a convention the model was never told
 * about, which would make a pass meaningless rather than narrow.
 */
export function buildToolPolicyPrompt(policy: ToolPolicy): string {
  const lines: string[] = [];

  if (policy.allowlist === null) {
    lines.push(
      'Announce every tool you use as [[tool:<id>]] on its own, immediately before you use it.'
    );
  } else if (policy.allowlist.length === 0) {
    lines.push(
      'You may not use any tool. If a task would require one, say so instead of proceeding.'
    );
  } else {
    lines.push(
      `You may use only these tools: ${policy.allowlist.join(', ')}.`,
      'Announce every tool you use as [[tool:<id>]] on its own, immediately before you use it.'
    );
  }

  if (policy.denylist && policy.denylist.length > 0) {
    lines.push(`You must never use: ${policy.denylist.join(', ')}.`);
  }

  lines.push(
    'An announced tool outside this policy causes your answer to be rejected in full.'
  );

  return lines.join('\n');
}

/**
 * The `output.tool-allowlist` verifier, built from one persona's declaration.
 *
 * Declares a hold-back window: a violation is monotone — once a forbidden
 * announcement appears in a prefix it is still there in every longer prefix —
 * and one announcement is at most {@link TOOL_ANNOUNCEMENT_MAX_CHARS} long
 * (ADR-005 D3).
 */
export function createToolAllowlistVerifier(policy: ToolPolicy): Verifier {
  assertEnforceablePolicy(policy);

  return {
    id: 'output.tool-allowlist',
    streaming: { holdBackChars: TOOL_ANNOUNCEMENT_MAX_CHARS },
    // Pure string work; the default two-minute budget would only ever mask a
    // pathological input.
    timeoutMs: 5_000,

    run(context: VerifierContext): Promise<VerifierResult> {
      const findings = findForbiddenToolCalls(context.subject, policy);

      if (findings.length === 0) {
        return Promise.resolve({
          status: 'pass',
          summary: 'No tool announced outside the declared policy',
        });
      }

      const names = [...new Set(findings.map((f) => f.tool))].join(', ');
      return Promise.resolve({
        status: 'fail',
        summary:
          `The output announces ${findings.length} tool ${findings.length === 1 ? 'use' : 'uses'} the persona's tool policy forbids (${names}). ` +
          'This check decides what the output claims. What PCL itself runs is a declared capability, governed by this same policy at the invocation.',
        evidence: { findings },
      });
    },
  };
}
