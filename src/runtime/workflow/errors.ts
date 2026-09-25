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
 * | GateFailedError                | no    | yes      | **no**   |
 * | PersonaContractError           | no    | yes      | **no**   |
 * | WorkflowTimeoutError           | no    | no       | no       |
 * | WorkflowCancelledError         | no    | no       | no       |
 * | WorkflowConfigurationError     | no    | no       | no       |
 *
 * A gate failure is never recovered by `fallback`: a fallback that ran after a
 * failed verification would let unverified work through. The same holds for a
 * persona contract failure (ADR-005 D4), whose bounded second attempt is a
 * regeneration handled inside `PersonaInstance`, never a policy applied here.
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
  | 'GATE_FAILED'
  | 'PERSONA_CONTRACT'
  | 'WORKFLOW_TIMEOUT'
  | 'WORKFLOW_CANCELLED'
  | 'WORKFLOW_CONFIGURATION';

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
    error instanceof PersonaContractError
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
