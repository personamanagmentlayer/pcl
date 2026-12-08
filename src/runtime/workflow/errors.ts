/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Error Taxonomy
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every failure the workflow executor can observe is classified here, because
 * failure policies (ADR-003) depend on the class of a failure:
 *
 * | Error                          | retry | escalate | fallback |
 * | ------------------------------ | ----- | -------- | -------- |
 * | ProviderInvocationError        | yes   | yes      | yes      |
 * | TeamQuorumError                | yes   | yes      | yes      |
 * | TeamMemberTimeoutError         | yes   | yes      | yes      |
 * | TeamMergeError                 | no    | yes      | **no**   |
 * | GateFailedError                | no    | yes      | **no**   |
 * | PersonaContractError           | no    | yes      | **no**   |
 * | PersonaRequestRefusedError     | no    | no       | **no**   |
 * | PersonaArgumentError           | no    | no       | **no**   |
 * | WorkflowInputRefusedError      | no    | no       | **no**   |
 * | LockedPersonaError             | no    | no       | no       |
 * | HandoverRefusedError           | no    | no       | no       |
 * | ApprovalRefusedError           | no    | no       | **no**   |
 * | WorkflowTimeoutError           | no    | no       | no       |
 * | WorkflowCancelledError         | no    | no       | no       |
 * | WorkflowConfigurationError     | no    | no       | no       |
 * | AuditUnavailableError          | no    | no       | no       |
 *
 * A gate failure is never recovered by `fallback`: a fallback that ran after a
 * failed verification would let unverified work through. The same holds for a
 * persona contract failure (ADR-005 D4), whose bounded second attempt is a
 * regeneration handled inside `PersonaInstance`, never a policy applied here.
 * A team's declared `merge: custom(Name)` failing is the same kind of failure
 * (ADR-028 D6): the members answered, and the strategy the file names could
 * not turn their answers into one. A fallback persona would answer unmerged —
 * another merge than the declared one — and a retry would ask every member
 * again to re-roll a strategy defect.
 *
 * Messages never embed provider response bodies or tool output verbatim; the
 * details of a gate failure travel in `GateFailedError.summary`, already
 * sanitized and truncated.
 *
 * @module @pcl/runtime/workflow/errors
 */

export type WorkflowErrorCode =
  | 'PROVIDER_INVOCATION'
  | 'TEAM_QUORUM'
  | 'TEAM_MEMBER_TIMEOUT'
  | 'TEAM_MERGE'
  | 'GATE_FAILED'
  | 'PERSONA_CONTRACT'
  | 'PERSONA_REQUEST_REFUSED'
  | 'ARGUMENT_REFUSED'
  | 'WORKFLOW_INPUT_REFUSED'
  | 'PERSONA_LOCKED'
  | 'HANDOVER_REFUSED'
  | 'APPROVAL_REFUSED'
  | 'WORKFLOW_TIMEOUT'
  | 'WORKFLOW_CANCELLED'
  | 'WORKFLOW_CONFIGURATION'
  | 'HOOK_FAILED'
  | 'AUDIT_UNAVAILABLE';

/** Base class of every classified workflow failure. */
export abstract class WorkflowError extends Error {
  abstract readonly code: WorkflowErrorCode;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The AI provider of a persona failed (network, API error, stream error). */
export class ProviderInvocationError extends WorkflowError {
  readonly code = 'PROVIDER_INVOCATION' as const;

  constructor(
    readonly persona: string,
    readonly provider: string,
    options?: { cause?: unknown }
  ) {
    super(
      `Provider "${provider}" failed for persona "${persona}": ${describeCause(options?.cause)}`,
      options
    );
  }
}

/** Too few team members answered to satisfy the team quorum. */
export class TeamQuorumError extends WorkflowError {
  readonly code = 'TEAM_QUORUM' as const;

  constructor(
    readonly team: string,
    readonly received: number,
    readonly required: number
  ) {
    super(
      `Quorum not met for team "${team}": ${received}/${required} member responses`
    );
  }
}

/**
 * One team member did not answer within the team timeout. This is a member-level
 * failure, not a run-level one: the team's retry policy may try that member
 * again, and the quorum decides whether the team can proceed without it. It
 * deliberately does not extend `WorkflowTimeoutError`, which ends the run.
 */
export class TeamMemberTimeoutError extends WorkflowError {
  readonly code = 'TEAM_MEMBER_TIMEOUT' as const;

  constructor(
    readonly team: string,
    readonly member: string,
    readonly timeoutMs: number
  ) {
    super(
      `Member "${member}" of team "${team}" did not answer within ${timeoutMs}ms`
    );
  }
}

/**
 * Why a team's custom merge strategy produced no merged answer (ADR-028 D6).
 *
 * `failed` — the implementation threw; `timeout` — it did not return within the
 * team's per-attempt budget; `malformed-output` — what it returned is not the
 * declared output contract; `output-too-large` — the merged content exceeds
 * the bound.
 */
export type TeamMergeFailure =
  | 'failed'
  | 'timeout'
  | 'malformed-output'
  | 'output-too-large';

/**
 * A team's declared `merge: custom(Name)` could not produce the merged answer.
 *
 * Never repaired and never replaced by another mode: a merge the file did not
 * name is a different team. `detail` names what was wrong with the output — a
 * field, a type, a member — and never carries the strategy's output or the
 * members' answers, which are untrusted content.
 */
export class TeamMergeError extends WorkflowError {
  readonly code = 'TEAM_MERGE' as const;

  constructor(
    readonly team: string,
    readonly strategy: string,
    readonly reason: TeamMergeFailure,
    readonly detail: string,
    options?: { cause?: unknown }
  ) {
    super(
      `Team "${team}" could not merge with strategy "${strategy}" (${reason}): ${detail}`,
      options
    );
  }
}

/** A gate step did not pass: a verifier reported `fail` or `error`. */
export class GateFailedError extends WorkflowError {
  readonly code = 'GATE_FAILED' as const;

  constructor(
    readonly gate: string,
    readonly verifier: string,
    readonly status: 'fail' | 'error',
    /** Sanitized, truncated verifier output. Untrusted content. */
    readonly summary: string,
    readonly evidenceDigest: string | null
  ) {
    super(
      `Gate "${gate}" (${verifier}) ${status === 'fail' ? 'failed' : 'could not be evaluated'}`
    );
  }
}

/**
 * A persona's output did not satisfy its own `verify { }` contract, after any
 * declared regeneration budget was spent (ADR-005 D4).
 *
 * Deliberately not a {@link ProviderInvocationError}: the provider answered,
 * and the answer is what failed. Deliberately not retryable and not
 * fallback-eligible — a retry would re-roll a stochastic model until the check
 * happened to pass, and a fallback persona need not carry the same contract.
 * A bounded, declared second attempt is handled inside `PersonaInstance`
 * before this error is ever constructed.
 */
export class PersonaContractError extends WorkflowError {
  readonly code = 'PERSONA_CONTRACT' as const;

  constructor(
    readonly persona: string,
    /** Local contract name from the persona's `verify` block. */
    readonly contract: string,
    readonly verifier: string,
    readonly status: 'fail' | 'error',
    /** Sanitized, truncated verifier output. Untrusted content. */
    readonly summary: string,
    readonly evidenceDigest: string | null,
    /** Generations produced in total, including the first. */
    readonly attempts: number
  ) {
    super(
      `Persona "${persona}" violated contract "${contract}" (${verifier}): ` +
        `${status === 'fail' ? 'output rejected' : 'contract could not be evaluated'}` +
        `${attempts > 1 ? ` after ${attempts} attempts` : ''}`
    );
  }
}

/**
 * A mutation of a persona its file declares `lock` on (ADR-016 D1, D2).
 *
 * Raised by every mutation path — the instance setters, `restore`,
 * activation, spawning, re-declaration, the command language, a team holding
 * the persona — and carrying the lock's declared reason, so an operator reading
 * the refusal knows which decision made it. Not retryable, not escalatable, not
 * fallback-eligible: the seal is the intended state, not a failure to recover.
 */
export class LockedPersonaError extends WorkflowError {
  readonly code = 'PERSONA_LOCKED' as const;

  constructor(
    readonly persona: string,
    /** The `lock: "…"` reason, or null for a bare `lock: true`. */
    readonly reason: string | null,
    /** The mutation path refused: `configure`, `restore`, `/persona tone`… */
    readonly path: string
  ) {
    super(
      `Persona "${persona}" is locked${reason !== null ? ` (${reason})` : ''}: ${path} is refused. ` +
        'A lock is declared in the file and lifted only by building a runtime from a different file (ADR-016)'
    );
  }
}

/**
 * A handover of a persona or a team that cannot happen as asked (ADR-016 D4,
 * D7, D8, D9): the source is locked, a member is, the target does not build, a
 * mapping names an unknown member. Raised **before** anything changed: a
 * handover is built whole and installed whole, or not at all.
 */
export class HandoverRefusedError extends WorkflowError {
  readonly code = 'HANDOVER_REFUSED' as const;

  constructor(
    readonly from: string,
    readonly to: string,
    /** Which step refused, for a reader and a test. */
    readonly step:
      | 'locked'
      | 'unknown'
      | 'same'
      | 'target-holds-judgements'
      | 'unknown-member'
      | 'invalid-mapping'
      | 'team-sealed'
      /** `handover gaining` (ADR-031): the human did not approve. */
      | 'not-approved'
      /** The rights changed while the human was deciding (ADR-031 D4). */
      | 'changed'
      /** A persona some `agent(P)` names to decide is pinned (ADR-038 G5). */
      | 'pinned-decider',
    detail: string,
    options?: { cause?: unknown }
  ) {
    super(`Handover ${from} → ${to} refused (${step}): ${detail}`, options);
  }
}

/**
 * A human did not approve what a file put under approval (ADR-031): refused,
 * timed out, answered without the role the file names, or the approver failed.
 *
 * Raised by a workflow `approval(...)` step, which then fails the run (D31),
 * and by a handover under `handover gaining`. A capability call under approval
 * is refused back to the model instead (D27). Not retryable — a human said
 * no, and asking again until someone says yes is the bypass — not
 * escalatable, and never fallback-eligible: routing around a human refusal
 * through a persona is forbidden.
 */
export class ApprovalRefusedError extends WorkflowError {
  readonly code = 'APPROVAL_REFUSED' as const;

  constructor(
    /** What was under approval: `step "release"`, `capability Deploy`, … */
    readonly subject: string,
    readonly outcome:
      | 'refused'
      | 'timeout'
      | 'role-mismatch'
      | 'malformed'
      | 'failed'
      | 'no-approver'
      | 'audit-unavailable',
    detail: string
  ) {
    super(`Approval of ${subject} was not obtained (${outcome}): ${detail}`);
  }
}

/**
 * A request was refused before any provider call, by a `subject:` verifier
 * bound `on_request` in the persona's `access { }` block (ADR-015 D7).
 *
 * Not retryable — the same request would be refused again — and not
 * fallback-eligible: a fallback persona need not carry the same scope, so
 * falling back would answer exactly the request the scope exists to refuse.
 * A verifier that throws or times out refuses too: an undecided scope is not
 * an in-scope request.
 */
export class PersonaRequestRefusedError extends WorkflowError {
  readonly code = 'PERSONA_REQUEST_REFUSED' as const;

  constructor(
    readonly persona: string,
    readonly verifier: string,
    readonly status: 'fail' | 'error',
    /** Sanitized, truncated verifier output. Untrusted content. */
    readonly summary: string,
    readonly evidenceDigest: string | null
  ) {
    super(
      `Persona "${persona}" refused the request: ${
        status === 'fail'
          ? `it is outside the scope verified by ${verifier}`
          : `its scope could not be verified by ${verifier}, and an undecided scope refuses`
      }`
    );
  }
}

/** Why a call's persona arguments were refused (ADR-043 D5). */
export type ArgumentRefusal =
  /** The arguments are not a plain object of named values. */
  | 'not-an-object'
  /** A key names no open parameter of the persona. */
  | 'unknown'
  /** A parameter without default was not given. */
  | 'missing'
  /** A value is not a string. */
  | 'not-a-string'
  /** A string that is not exactly the name of a member of the enum. */
  | 'not-a-member';

/**
 * A call's persona arguments were refused, before any model call, memory
 * write or audit intent (ADR-043 D5): an unknown key, a missing required
 * parameter, a value that is not exactly a member's name.
 *
 * The message names the persona, the parameter and its enum — **never** the
 * value received, which is the caller's content, and never the members: the
 * list is published to the author by `pcl explain`, not to a caller probing
 * for it. An unknown key is not echoed either: it is caller content too. Not
 * retryable and never fallback-eligible — the same call is refused again, and
 * a fallback persona would answer a call nobody may make.
 */
export class PersonaArgumentError extends WorkflowError {
  readonly code = 'ARGUMENT_REFUSED' as const;

  constructor(
    /** The persona — or, for a run's arguments, the workflow — refusing. */
    readonly persona: string,
    /** The parameter refused; null for an unknown key or a non-object. */
    readonly parameter: string | null,
    /** Its enum's name; null when `parameter` is. */
    readonly type: string | null,
    readonly reason: ArgumentRefusal,
    /** A run's arguments are refused by the workflow, for no persona it runs. */
    readonly scope: 'persona' | 'workflow' = 'persona'
  ) {
    super(
      scope === 'workflow'
        ? `Workflow "${persona}" refused its arguments: ${reason === 'unknown' ? 'an argument names no parameter of a persona it runs' : describeArgumentRefusal(persona, parameter, type, reason)}`
        : `Persona "${persona}" refused its arguments: ${describeArgumentRefusal(persona, parameter, type, reason)}`
    );
  }
}

function describeArgumentRefusal(
  persona: string,
  parameter: string | null,
  type: string | null,
  reason: ArgumentRefusal
): string {
  switch (reason) {
    case 'not-an-object':
      return 'arguments are an object of parameter names to member names';
    case 'unknown':
      return `an argument names no open parameter of ${persona}`;
    case 'missing':
      return `parameter "${parameter}" (${type}) has no default and was not given`;
    case 'not-a-string':
      return `the value of parameter "${parameter}" (${type}) is not a member name`;
    case 'not-a-member':
      return `the value of parameter "${parameter}" is not the exact name of a member of ${type}`;
  }
}

/**
 * A workflow's input is not what its `input:` declares (ADR-043 D7), refused
 * before step 1. Each violation names its path and the expected type — never
 * the value, which is the caller's content, and never an undeclared key's
 * name. Not retryable and never fallback-eligible: the same input is refused
 * again, and a fallback would run what the declaration refuses.
 */
export class WorkflowInputRefusedError extends WorkflowError {
  readonly code = 'WORKFLOW_INPUT_REFUSED' as const;

  constructor(
    readonly workflow: string,
    readonly violations: readonly string[]
  ) {
    super(
      `Workflow "${workflow}" refused its input before step 1: ${violations.join('; ')}`
    );
  }
}

/** The run exceeded the `timeout` declared by the workflow. */
export class WorkflowTimeoutError extends WorkflowError {
  readonly code = 'WORKFLOW_TIMEOUT' as const;

  constructor(readonly timeoutMs: number) {
    super(`Workflow timed out after ${timeoutMs}ms`);
  }
}

/** The run was cancelled through `abort()` or the caller's AbortSignal. */
export class WorkflowCancelledError extends WorkflowError {
  readonly code = 'WORKFLOW_CANCELLED' as const;

  constructor() {
    super('Workflow cancelled');
  }
}

/**
 * The workflow cannot run as declared: unknown persona, unregistered verifier,
 * unmapped tier, invalid bound, unsupported expression. These are programming
 * or deployment errors; retrying or falling back would only hide them.
 */
export class WorkflowConfigurationError extends WorkflowError {
  readonly code = 'WORKFLOW_CONFIGURATION' as const;
}

/** Failures worth retrying: transient execution failures of a persona or team. */
export function isRetryable(error: unknown): boolean {
  return (
    error instanceof ProviderInvocationError ||
    error instanceof TeamQuorumError ||
    error instanceof TeamMemberTimeoutError
  );
}

/** Failures a diagnosis persona may address (`on_failure: escalate`). */
export function isEscalatable(error: unknown): boolean {
  return (
    isRetryable(error) ||
    error instanceof GateFailedError ||
    error instanceof PersonaContractError ||
    error instanceof TeamMergeError
  );
}

/** Failures after which a declared `fallback` persona may run. */
export function isFallbackEligible(error: unknown): boolean {
  return isRetryable(error);
}

/** Cancellation and timeouts end the run immediately, whatever the policy. */
export function isTerminal(error: unknown): boolean {
  return (
    error instanceof WorkflowCancelledError ||
    error instanceof WorkflowTimeoutError
  );
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (cause === undefined) return 'unknown error';
  return String(cause);
}

/**
 * A `pre` hook (`onMessage`, `beforeMerge`) did not complete, so what it
 * precedes does not happen (ADR-027 D5). The message names the hook and the
 * capability, never the payload.
 */
export class HookFailedError extends WorkflowError {
  readonly code = 'HOOK_FAILED' as const;

  constructor(
    readonly hook: string,
    readonly capability: string,
    readonly outcome: string
  ) {
    super(
      `@${hook}(${capability}) did not complete (${outcome}): what it precedes was not run`
    );
  }
}

/**
 * The sealed audit log could not be written, so the effect it would have
 * recorded did not happen (ADR-029 D3). Never retried, escalated or recovered
 * by a fallback: an unlogged retry is the same unlogged effect. The cause —
 * the storage error — travels as `cause`, never the entry's content.
 */
export class AuditUnavailableError extends WorkflowError {
  readonly code = 'AUDIT_UNAVAILABLE' as const;

  constructor(
    readonly effect: string,
    options?: { cause?: unknown }
  ) {
    super(
      `The audit log is unavailable, so "${effect}" did not happen: ${
        options?.cause instanceof AuditUnavailableError
          ? 'an earlier write failed'
          : describeCause(options?.cause)
      }. Restore the log storage and check it with pcl audit verify before running again`,
      options
    );
  }
}
