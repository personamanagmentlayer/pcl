/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the one place an approval is decided (ADR-031, ADR-038)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * {@link obtainApproval} is the **only** function that answers "may this
 * proceed?" for what a file put under approval: a capability call, a call an
 * access rule admitted, a handover that gains rights, a workflow step. Every
 * site calls it and nothing else, so the rules below hold everywhere at once:
 *
 *   - **No answer refuses.** The timeout comes from the file or the project,
 *     never from this code (D29); when it elapses the request is refused. A
 *     decider that throws, answers late, answers malformed, or answers
 *     without the role the file names, refuses too.
 *   - **Three deciders, one point** (ADR-038). `human` — a human holding the
 *     role, through the host's {@link Approver}; `requester` — the human
 *     driving the session, through the same approver, with no role; `agent` —
 *     another declared persona, through an {@link AgentDecider} the runtime
 *     builds. The host's approver must say `decider: "human"` in every
 *     decision (Q7): a decision that does not is malformed, and refused.
 *   - **An agent is a filter, never human oversight.** Its decision is one
 *     fresh call with no history (G3), answered as a closed JSON verdict and
 *     nothing else (G4); a provider failure, a timeout, a malformed answer or
 *     a cancellation refuses — never a fallback to a human or a bypass (G6).
 *   - **PCL authenticates nobody.** The host decides who holds a role (D30)
 *     and hands PCL a pseudonym of the approver, never an identity (ADR-029
 *     D20). Nothing a requesting model produces can become a decision.
 *   - **Written before the effect.** With an audit log, an approval is appended
 *     durably before the caller acts on it, with who decided it (G7); a failed
 *     append means the approval was not obtained (ADR-029 D18).
 *   - **Autonomous mode bypasses here and only here** (ADR-030 D24, user
 *     decision D34): for a persona holding both keys — its own
 *     `autonomous: "…"` and the host's `allowAutonomous` — no decider is
 *     asked, human, requester or agent alike, for what its level requires and
 *     for every `approval { }` entry it declares or inherits. The bypass is
 *     appended to the audit log first; no log, no bypass. A workflow
 *     `approval(...)` step belongs to no persona, holds no key, and is always
 *     decided by its decider.
 *
 * @module @pcl/runtime/approval
 */

import { digestEvidence } from './gates';
import {
  isScriptedFixtureApprover,
  type ScriptedFixtureDecision,
} from './scripted-approver';
import { AGENT_VERDICT_LIMITS, type ApprovalKind } from '../compose/approval';

/** Who an approval is asked of (ADR-038). */
export type ApprovalDeciderKind = 'human' | 'requester' | 'agent';

/** What a decider is asked to decide. The decider sees it; events carry digests. */
export interface ApprovalRequest {
  /** Unique per request: what the decision, the events and the log name. */
  readonly id: string;
  /** The persona the action belongs to, or null for a workflow step. */
  readonly persona: string | null;
  /** The workflow, for a step. */
  readonly workflow: string | null;
  readonly kind: ApprovalKind | 'step';
  /** Capability name, access rule name, `gaining`, or the step's reason. */
  readonly target: string;
  /**
   * Who decides: `human` — a human holding {@link role}; `requester` — the
   * human driving the session, with no role; `agent` — the persona
   * {@link agent}, which the host's approver is never asked about.
   */
  readonly decider: ApprovalDeciderKind;
  /** The role the decision must carry (D30) for `human`; null otherwise. */
  readonly role: string | null;
  /** The persona that decides, for `agent`; null otherwise. */
  readonly agent: string | null;
  /** How long the decider has, in milliseconds (D29). */
  readonly withinMs: number;
  /** The step's reason, or what is about to happen, for the decider to read. */
  readonly reason: string | null;
  /**
   * What will run if approved: the canonical, authorised arguments of a
   * capability, the rights delta of a handover. The decider sees it; it never
   * leaves the request — events and the log carry its digest.
   */
  readonly subject: unknown;
  /** SHA-256 of {@link subject}: what the decision is pinned to. */
  readonly subjectDigest: string;
  readonly requestedAt: Date;
}

/** A host's answer. Built by the host, never from model output. */
export interface ApprovalDecision {
  readonly verdict: 'approved' | 'refused';
  /**
   * The host's attestation that a human decided (ADR-038 Q7). Required: a
   * decision without it is malformed and refused, so a host written before
   * agent deciders existed fails loudly rather than being read as anything.
   */
  readonly decider: 'human';
  /**
   * The role the approver holds — the host's attestation (D30) — for a request
   * naming one; null for a `requester` request, which carries none.
   */
  readonly role: string | null;
  /**
   * The approver's pseudonym: a hex SHA-256 (HMAC) under the host's own salt,
   * never the identity (ADR-029 D20). The CLI's uses `PCL_AUDIT_SALT` (D32).
   */
  readonly approver: string;
  /**
   * `host` — the host verified the role (SSO, a directory); `self` — the
   * approver declared it themselves (the terminal approver). PCL verifies
   * neither, and the log says which it was.
   */
  readonly attestation: 'host' | 'self';
}

/** The host's approver: one decision per request, within its time. */
export interface Approver {
  decide(
    request: ApprovalRequest,
    signal: AbortSignal
  ): Promise<ApprovalDecision>;
}

/** What one agent call produced: its raw answer, and what answered it. */
export interface AgentAnswer {
  /** The model's whole answer, unparsed: {@link parseAgentVerdict} decides. */
  readonly content: string;
  /** The provider that answered — `AIProvider.name`. */
  readonly provider: string;
  /** The model id the provider reported, or null when it reported none. */
  readonly model: string | null;
}

/**
 * The persona `agent(P)` names, as the runtime built it (ADR-038). Never
 * constructed by a host: it is pinned at load (G5) and called only from
 * {@link obtainApproval}.
 */
export interface AgentDecider {
  readonly persona: string;
  /** SHA-256 of `P`'s effective definition, spans excluded, pinned at load (G5). */
  readonly definitionDigest: string;
  /** One fresh call, with no history, answered within the signal (G3, G4). */
  decide(request: ApprovalRequest, signal: AbortSignal): Promise<AgentAnswer>;
}

/** Why an approval was not obtained — one vocabulary for every site. */
export type ApprovalFailure =
  | 'refused'
  | 'timeout'
  | 'role-mismatch'
  | 'malformed'
  | 'failed'
  | 'no-approver'
  | 'audit-unavailable';

export type ApprovalOutcome =
  | {
      readonly approved: true;
      readonly bypassed: boolean;
      /** The human's pseudonym; null for an agent or a bypass. */
      readonly approver: string | null;
    }
  | {
      readonly approved: false;
      readonly outcome: ApprovalFailure;
      readonly reason: string;
    };

/** The two keys of autonomous mode, granted (ADR-030 D24). */
export interface AutonomyGrant {
  readonly persona: string;
  /** The file's `autonomous: "reason"`. */
  readonly reason: string;
}

/** The slice of the audit log approval writes to (ADR-029, `AuditLog`). */
export interface ApprovalAudit {
  /** Appends before the effect, durably, or throws: the effect must not run. */
  intent(
    effect: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>
  ): void;
}

/** An approval was asked for: identifiers and the subject's digest only. */
export interface ApprovalRequestedRecord {
  readonly id: string;
  readonly persona: string | null;
  readonly workflow: string | null;
  readonly kind: ApprovalKind | 'step';
  readonly target: string;
  /** Who is asked. */
  readonly decider: ApprovalDeciderKind;
  readonly role: string | null;
  readonly agent: string | null;
  readonly withinMs: number;
  readonly subjectDigest: string;
}

/** An approval was decided, or failed to be: identifiers and counters only. */
export interface ApprovalDecidedRecord {
  readonly id: string;
  readonly persona: string | null;
  readonly workflow: string | null;
  readonly kind: ApprovalKind | 'step';
  readonly target: string;
  /**
   * Who decided: the decider asked, or `autonomous` when both keys bypassed it
   * (D34). On a failure, the decider that was asked and did not answer.
   */
  readonly decider: ApprovalDeciderKind | 'autonomous' | 'scripted';
  readonly role: string | null;
  readonly agent: string | null;
  readonly outcome: 'approved' | 'bypassed' | ApprovalFailure;
  /**
   * The pseudonym, never the identity; null when no human decided. For a
   * `scripted` decision, the digest of the eval fixture — never a person.
   */
  readonly approver: string | null;
  /**
   * `scripted-fixture`: a `pcl eval` replay's scripted decision — no human
   * decided, and `decider` says `scripted` too.
   */
  readonly attestation: 'host' | 'self' | 'scripted-fixture' | null;
  /** SHA-256 of an agent's rationale, never its text; null otherwise (G7). */
  readonly rationaleDigest: string | null;
  readonly durationMs: number;
}

/** What an approval event carries: identifiers, digests and counters only. */
export type ApprovalEvent =
  | ({ readonly type: 'approval:requested' } & ApprovalRequestedRecord)
  | ({ readonly type: 'approval:decided' } & ApprovalDecidedRecord);

export interface ApprovalContext {
  /** The host's approver, for `human` and `requester` requests. */
  readonly approver: Approver | null;
  /** The persona the request's `agent(P)` names, as the runtime pinned it. */
  readonly agent?: AgentDecider | null;
  readonly audit: ApprovalAudit | null;
  readonly autonomy: AutonomyGrant | null;
  readonly emit: (event: ApprovalEvent) => void;
  readonly signal?: AbortSignal;
}

/** A pseudonym: 64 lowercase hex characters. */
const PSEUDONYM = /^[0-9a-f]{64}$/;

let requestCounter = 0;

/** A request id: unique per process, never derived from content. */
export function newApprovalId(): string {
  return `approval-${Date.now()}-${++requestCounter}`;
}

/** The digest a request is pinned to. */
export function approvalSubjectDigest(subject: unknown): string {
  return digestEvidence(subject ?? null);
}

/**
 * What an agent reads for one request (ADR-038 G3): the kind, the target, the
 * reason and the subject — nothing of the requester's conversation, memory or
 * history — as one JSON object between delimiters. `<` and `>` are escaped,
 * so nothing in the subject can close the delimiter and speak outside it.
 */
export function agentApprovalMessage(request: ApprovalRequest): string {
  const data = JSON.stringify({
    kind: request.kind,
    target: request.target,
    reason: request.reason,
    subject: request.subject ?? null,
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
  return `<approval_request>\n${data}\n</approval_request>`;
}

/**
 * An agent's answer, read against the closed verdict (ADR-038 G4): exactly
 * one JSON object with `verdict` (`approved` | `refused`) and a non-empty
 * `rationale` of at most {@link AGENT_VERDICT_LIMITS.rationaleChars}
 * characters, and nothing else — no text around it, no other key. Anything
 * else is the reason it is not one, which refuses.
 */
export function parseAgentVerdict(
  content: string
):
  | { readonly verdict: 'approved' | 'refused'; readonly rationale: string }
  | { readonly problem: string } {
  if (content.length > AGENT_VERDICT_LIMITS.answerChars) {
    return {
      problem: `the answer is ${content.length} characters, above ${AGENT_VERDICT_LIMITS.answerChars}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.trim());
  } catch {
    return { problem: 'the answer is not a JSON object alone' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { problem: 'the answer is not a JSON object' };
  }
  const keys = Object.keys(parsed).sort();
  if (keys.length !== 2 || keys[0] !== 'rationale' || keys[1] !== 'verdict') {
    return {
      problem: `the answer carries ${keys.length === 0 ? 'no key' : keys.map((key) => `"${key}"`).join(', ')}, and a verdict is exactly "verdict" and "rationale"`,
    };
  }
  const { verdict, rationale } = parsed as Record<string, unknown>;
  if (verdict !== 'approved' && verdict !== 'refused') {
    return { problem: 'the verdict is neither "approved" nor "refused"' };
  }
  if (typeof rationale !== 'string' || rationale.trim() === '') {
    return { problem: 'the rationale is not a non-empty string' };
  }
  if (rationale.length > AGENT_VERDICT_LIMITS.rationaleChars) {
    return {
      problem: `the rationale is ${rationale.length} characters, above ${AGENT_VERDICT_LIMITS.rationaleChars}`,
    };
  }
  return { verdict, rationale };
}

/**
 * Obtains a decision for `request`, or the reason none was obtained. Never
 * throws: every failure is an outcome, and every outcome is an event.
 */
export async function obtainApproval(
  context: ApprovalContext,
  request: ApprovalRequest
): Promise<ApprovalOutcome> {
  const started = Date.now();
  const base = {
    id: request.id,
    persona: request.persona,
    workflow: request.workflow,
    kind: request.kind,
    target: request.target,
    role: request.role,
    agent: request.agent,
  };
  context.emit({
    type: 'approval:requested',
    ...base,
    decider: request.decider,
    withinMs: request.withinMs,
    subjectDigest: request.subjectDigest,
  });

  const decided = (
    outcome: 'approved' | 'bypassed' | ApprovalFailure,
    approver: string | null,
    attestation: 'host' | 'self' | 'scripted-fixture' | null,
    rationaleDigest: string | null = null
  ): void =>
    context.emit({
      type: 'approval:decided',
      ...base,
      decider:
        outcome === 'bypassed'
          ? 'autonomous'
          : attestation === 'scripted-fixture'
            ? 'scripted'
            : request.decider,
      outcome,
      approver,
      attestation,
      rationaleDigest,
      durationMs: Date.now() - started,
    });

  const refuse = (
    outcome: ApprovalFailure,
    reason: string
  ): ApprovalOutcome => {
    decided(outcome, null, null);
    return { approved: false, outcome, reason };
  };

  // Autonomous mode (D24, D34): both keys granted, the bypass is written
  // first and no decider — human, requester or agent — is asked. With no
  // audit log there is no bypass — the audit is the one thing autonomy never
  // waives — and the decider is asked as if the mode were off.
  if (context.autonomy !== null && context.audit !== null) {
    try {
      context.audit.intent('approval:bypassed', request.persona, {
        ...base,
        subjectDigest: request.subjectDigest,
        decider: 'autonomous',
        waived: request.decider,
        autonomous: context.autonomy.reason,
      });
    } catch (error) {
      return refuse(
        'audit-unavailable',
        `autonomous mode could not record its bypass, so it did not bypass: ${describe(error)}`
      );
    }
    decided('bypassed', null, null);
    return { approved: true, bypassed: true, approver: null };
  }

  if (request.decider === 'agent')
    return decideByAgent(context, request, base, decided, refuse);

  if (context.approver === null) {
    return refuse(
      'no-approver',
      request.decider === 'requester'
        ? 'no approver is registered, so the person driving the session cannot confirm'
        : 'no approver is registered, so no human can decide'
    );
  }

  const approver = context.approver;
  const decision = await decideWithin(context, request, (signal) =>
    approver.decide(request, signal)
  );
  if ('failure' in decision) return refuse(decision.failure, decision.reason);

  const answer = decision.answer as ApprovalDecision | ScriptedFixtureDecision;
  // A scripted fixture (ADR-031 §5) is recognised by either of its marks, so
  // a decision carrying one and not the other is malformed, never human.
  const scripted =
    typeof answer === 'object' &&
    answer !== null &&
    ((answer as { decider?: unknown }).decider === 'scripted' ||
      (answer as { attestation?: unknown }).attestation === 'scripted-fixture');
  if (scripted && !isScriptedFixtureApprover(approver)) {
    return refuse(
      'malformed',
      'the approver answered with a scripted fixture (decider "scripted", attestation "scripted-fixture"), which only a pcl eval replay accepts: a test fixture is never evidence that a human approved'
    );
  }
  if (
    typeof answer !== 'object' ||
    answer === null ||
    (answer.verdict !== 'approved' && answer.verdict !== 'refused') ||
    typeof answer.approver !== 'string' ||
    !PSEUDONYM.test(answer.approver) ||
    (scripted
      ? answer.decider !== 'scripted' ||
        answer.attestation !== 'scripted-fixture'
      : answer.attestation !== 'host' && answer.attestation !== 'self') ||
    (answer.role !== null && typeof answer.role !== 'string')
  ) {
    return refuse(
      'malformed',
      'the approver answered with something that is not a decision (a verdict, decider "human", the role, a 64-hex pseudonym and an attestation)'
    );
  }
  if (!scripted && (answer as { decider?: unknown }).decider !== 'human') {
    return refuse(
      'malformed',
      'the approver\'s decision does not say decider: "human". Since ADR-038 a host approver attests that a human decided in every decision it returns; a decision without it is not read as one'
    );
  }
  if (answer.role !== request.role) {
    return refuse(
      'role-mismatch',
      request.role === null
        ? `the decision carries role "${answer.role}", and this asks the person driving the session, with no role`
        : `the decision carries ${answer.role === null ? 'no role' : `role "${answer.role}"`}, and this needs "${request.role}"`
    );
  }
  if (answer.verdict === 'refused') {
    decided('refused', answer.approver, answer.attestation);
    return {
      approved: false,
      outcome: 'refused',
      reason: scripted
        ? 'the eval fixture scripted a refusal'
        : request.role === null
          ? 'the person driving the session refused'
          : `a human holding "${request.role}" refused`,
    };
  }

  // On disk before the caller acts on it (ADR-029 D18). A scripted fixture
  // is journalled as one: `decider: "scripted"`, never the human it stands in for.
  if (context.audit !== null) {
    try {
      context.audit.intent('approval', request.persona, {
        ...base,
        subjectDigest: request.subjectDigest,
        decider: scripted ? 'scripted' : request.decider,
        approver: answer.approver,
        attestation: answer.attestation,
      });
    } catch (error) {
      return refuse(
        'audit-unavailable',
        `the approval could not be recorded, so it does not count: ${describe(error)}`
      );
    }
  }
  decided('approved', answer.approver, answer.attestation);
  return { approved: true, bypassed: false, approver: answer.approver };
}

/**
 * `agent(P)` decides (ADR-038). Every failure refuses, and none falls back to
 * a human or a bypass (G6). An approval is written with who decided it — the
 * persona, its pinned definition, the model that answered and the digest of
 * its rationale, never the text (G7) — before the effect.
 */
async function decideByAgent(
  context: ApprovalContext,
  request: ApprovalRequest,
  base: Readonly<Record<string, unknown>>,
  decided: (
    outcome: 'approved' | 'bypassed' | ApprovalFailure,
    approver: string | null,
    attestation: 'host' | 'self' | null,
    rationaleDigest?: string | null
  ) => void,
  refuse: (outcome: ApprovalFailure, reason: string) => ApprovalOutcome
): Promise<ApprovalOutcome> {
  const agent = context.agent ?? null;
  if (
    agent === null ||
    request.agent === null ||
    agent.persona !== request.agent
  ) {
    return refuse(
      'no-approver',
      `no persona is pinned to decide as agent(${request.agent ?? '?'}), so nothing can decide`
    );
  }

  const answered = await decideWithin(context, request, (signal) =>
    agent.decide(request, signal)
  );
  if ('failure' in answered) return refuse(answered.failure, answered.reason);

  const verdict = parseAgentVerdict(answered.answer.content);
  if ('problem' in verdict) {
    return refuse(
      'malformed',
      `agent(${agent.persona}) did not answer with a verdict: ${verdict.problem}`
    );
  }
  const rationaleDigest = digestEvidence(verdict.rationale);
  if (verdict.verdict === 'refused') {
    decided('refused', null, null, rationaleDigest);
    return {
      approved: false,
      outcome: 'refused',
      reason: `agent(${agent.persona}) refused`,
    };
  }

  if (context.audit !== null) {
    try {
      context.audit.intent('approval', request.persona, {
        ...base,
        subjectDigest: request.subjectDigest,
        decider: 'agent',
        agentDefinitionDigest: agent.definitionDigest,
        provider: answered.answer.provider,
        model: answered.answer.model,
        rationaleDigest,
      });
    } catch (error) {
      return refuse(
        'audit-unavailable',
        `the approval could not be recorded, so it does not count: ${describe(error)}`
      );
    }
  }
  decided('approved', null, null, rationaleDigest);
  return { approved: true, bypassed: false, approver: null };
}

/** The decider's answer within `withinMs`, or the reason there is none. */
async function decideWithin<T>(
  context: ApprovalContext,
  request: ApprovalRequest,
  ask: (signal: AbortSignal) => Promise<T>
): Promise<
  | { readonly answer: T }
  | { readonly failure: ApprovalFailure; readonly reason: string }
> {
  const controller = new AbortController();
  const outer = context.signal;
  const onAbort = () => controller.abort(outer?.reason);
  if (outer?.aborted) {
    return {
      failure: 'failed',
      reason: 'the run was cancelled before a decision',
    };
  }
  outer?.addEventListener('abort', onAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), request.withinMs);
  });
  const cancelled = new Promise<'cancelled'>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve('cancelled'), {
      once: true,
    });
  });

  try {
    const answered = Promise.resolve()
      .then(() => ask(controller.signal))
      .then(
        (answer) => ({ answer }) as const,
        (error: unknown) => ({ error }) as const
      );
    const first = await Promise.race([answered, timeout, cancelled]);
    if (first === 'timeout') {
      controller.abort();
      return {
        failure: 'timeout',
        reason: `no decision within ${Math.round(request.withinMs / 1000)}s, and no answer is not a yes`,
      };
    }
    if (first === 'cancelled') {
      return {
        failure: 'failed',
        reason: 'the run was cancelled before a decision',
      };
    }
    if ('error' in first) {
      return {
        failure: 'failed',
        reason: `the ${request.decider === 'agent' ? `agent(${request.agent ?? '?'})` : 'approver'} failed: ${describe(first.error)}`,
      };
    }
    return { answer: first.answer };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
