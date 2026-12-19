/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — scripted approval decisions, for a `pcl eval` replay only (ADR-031 §5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A suite that replays a workflow with an approval needs that approval
 * decided, and no human is there. A scripted decision answers it — and says
 * so: `decider: "scripted"`, `attestation: "scripted-fixture"`, never
 * `"human"`, in the event and in the audit entry alike. It is a test fixture,
 * never evidence that anyone approved anything.
 *
 * Confinement. `obtainApproval` accepts a scripted decision only from an
 * approver this module built, recognised by {@link SCRIPTED_FIXTURE} — a
 * `Symbol()` (not `Symbol.for`), so it cannot be recreated, held in a module
 * no public entry point of the package exports. The eval harness is its one
 * consumer. Any other approver — the terminal, an MCP client, an HTTP host,
 * a host's own — that returns a scripted decision is refused, explicitly.
 *
 * @module @pcl/runtime/scripted-approver
 */

import { createHash } from 'node:crypto';

import type { ApprovalKind } from '../compose/approval';
import type { ApprovalDecision, ApprovalRequest, Approver } from './approval';

/** Brands an approver built here; unreachable from outside the package. */
export const SCRIPTED_FIXTURE: unique symbol = Symbol(
  'pcl.scripted-fixture-approver'
);

/** One scripted decision, consumed in the order requests arrive. */
export interface ScriptedDecision {
  readonly verdict: 'approved' | 'refused';
  /** When given, the request must be of this kind, or the replay refuses. */
  readonly kind?: ApprovalKind | 'step';
  /** When given, the request must name this target, or the replay refuses. */
  readonly target?: string;
}

/** What a scripted fixture answers — never a human decision. */
export interface ScriptedFixtureDecision {
  readonly verdict: 'approved' | 'refused';
  readonly decider: 'scripted';
  /** The role the request names, echoed: a fixture holds no role. */
  readonly role: string | null;
  /** SHA-256 of the fixture's name: identifies the script, never a person. */
  readonly approver: string;
  readonly attestation: 'scripted-fixture';
}

export interface ScriptedFixtureApprover extends Approver {
  readonly [SCRIPTED_FIXTURE]: true;
  /** Scripted decisions not used yet. */
  remaining(): number;
}

export function isScriptedFixtureApprover(
  approver: Approver | null | undefined
): approver is ScriptedFixtureApprover {
  return (
    approver !== null &&
    approver !== undefined &&
    (approver as Partial<ScriptedFixtureApprover>)[SCRIPTED_FIXTURE] === true
  );
}

/**
 * An approver that answers from `script`, in order. A request that finds no
 * decision left, or one whose `kind` / `target` the script pinned
 * differently, throws — so the runtime refuses, never guesses.
 */
export function scriptedFixtureApprover(
  fixture: string,
  script: readonly ScriptedDecision[]
): ScriptedFixtureApprover {
  const approver = createHash('sha256')
    .update(`pcl.eval.fixture:${fixture}`)
    .digest('hex');
  let next = 0;
  return {
    [SCRIPTED_FIXTURE]: true,
    remaining: () => script.length - next,
    async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
      const entry = script[next];
      if (entry === undefined) {
        throw new Error(
          `no scripted decision is left for the approval of ${request.kind} ${request.target} (the case scripts ${script.length})`
        );
      }
      if (
        (entry.kind !== undefined && entry.kind !== request.kind) ||
        (entry.target !== undefined && entry.target !== request.target)
      ) {
        throw new Error(
          `scripted decision ${next + 1} is for ${entry.kind ?? 'any kind'} ${entry.target ?? 'any target'}, and the approval asked is of ${request.kind} ${request.target}`
        );
      }
      next++;
      const decision: ScriptedFixtureDecision = {
        verdict: entry.verdict,
        decider: 'scripted',
        role: request.role,
        approver,
        attestation: 'scripted-fixture',
      };
      // The Approver contract types a human decision; `obtainApproval` reads
      // this one by its own fields and accepts it from this approver only.
      return decision as unknown as ApprovalDecision;
    },
  };
}
