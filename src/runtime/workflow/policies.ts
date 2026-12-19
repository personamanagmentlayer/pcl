/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Policies
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Resolves the declarative options of a workflow (`retry`, `timeout`,
 * `fallback`, `when`, `on_failure`, `gates`, `request`) into the values the
 * executor applies.
 *
 * The semantic analyzer reports the same problems with source locations, but
 * an AST can reach the runtime without analysis (built programmatically,
 * deserialized). Resolution therefore validates again and fails closed with
 * {@link WorkflowConfigurationError}: no silent default, no truncation.
 *
 * @module @pcl/runtime/workflow/policies
 */

import type * as AST from '../../ast';
import { workflowChildExpressions } from '../../ast';
import {
  durationToMs,
  MESSAGE_PRIORITIES,
  type MessagePriority,
  SUPPORTED_BACKOFF_STRATEGIES,
  VERIFIER_ID_PATTERN,
  WORKFLOW_ESCALATION_LIMITS,
  RETRY_LIMITS,
  WORKFLOW_TIMEOUT_LIMITS_MS,
} from '../../types';
import type { RequestMetadata } from '../router';
import type { BackoffPolicy, BackoffStrategy } from './backoff';
import { WorkflowConfigurationError } from './errors';

export interface RetryPolicy extends BackoffPolicy {
  /** Additional attempts after the first one. */
  readonly count: number;
}

export type OnFailurePolicy =
  | { readonly kind: 'fail' }
  | {
      readonly kind: 'escalate';
      readonly persona: string;
      readonly maxRounds: number;
    };

export interface WorkflowPolicies {
  readonly steps: AST.WorkflowExpression;
  readonly retry: RetryPolicy;
  readonly timeoutMs: number | null;
  readonly fallback: string | null;
  readonly when: AST.Expression | null;
  readonly onFailure: OnFailurePolicy;
  /** Gate name → verifier identifier. */
  readonly gates: ReadonlyMap<string, string>;
  /**
   * The `request { }` defaults (ADR-019 D1), validated. Empty when the
   * workflow declares none. The run's metadata are the caller's values
   * overlaid on these, field by field.
   */
  readonly request: RequestMetadata;
  /**
   * The heads handed the run's images (ADR-064 A1), by the key each name
   * designates; null when the workflow declares no `images:` — every
   * invocation is handed them (ADR-064 D1).
   */
  readonly images: ReadonlySet<string> | null;
}

export const DEFAULT_RETRY_DELAY_MS = 1_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;

/**
 * No retry, with the backoff a declared count would use: what a workflow or a
 * team without `retry:` runs on, and what the TypeScript target writes for it.
 */
export const NO_RETRY: RetryPolicy = {
  count: 0,
  strategy: 'exponential',
  delayMs: DEFAULT_RETRY_DELAY_MS,
  maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
  jitter: true,
};

export function resolveWorkflowPolicies(
  workflow: AST.WorkflowDeclaration
): WorkflowPolicies {
  const name = workflow.id.name;
  const seen = new Set<string>();
  const once = (kind: string, label: string) => {
    if (seen.has(kind)) {
      throw new WorkflowConfigurationError(
        `Workflow ${name} declares '${label}' more than once (E_SEMANTIC_017)`
      );
    }
    seen.add(kind);
  };

  let steps: AST.WorkflowExpression | null = null;
  let retry = NO_RETRY;
  let timeoutMs: number | null = null;
  let fallback: string | null = null;
  let when: AST.Expression | null = null;
  let onFailure: OnFailurePolicy = { kind: 'fail' };
  let request: RequestMetadata = {};
  let images: Set<string> | null = null;
  const gates = new Map<string, string>();

  for (const member of workflow.body.members) {
    switch (member.kind) {
      case 'WorkflowStepsDeclaration':
        once(member.kind, 'steps');
        steps = member.steps;
        break;
      case 'WorkflowRetryDeclaration':
        once(member.kind, 'retry');
        retry = resolveRetryPolicy(`Workflow ${name}`, member.config);
        break;
      case 'WorkflowTimeoutDeclaration':
        once(member.kind, 'timeout');
        timeoutMs = resolveTimeout(name, member);
        break;
      case 'WorkflowFallbackDeclaration':
        once(member.kind, 'fallback');
        fallback = personaReferenceName(member.fallback);
        break;
      case 'WorkflowConditionDeclaration':
        once(member.kind, 'when');
        when = member.condition;
        break;
      case 'WorkflowOnFailureDeclaration':
        once(member.kind, 'on_failure');
        onFailure = resolveOnFailure(name, member);
        break;
      case 'WorkflowRequestDeclaration':
        once(member.kind, 'request');
        request = resolveRequest(name, member);
        break;
      case 'WorkflowImagesDeclaration':
        once(member.kind, 'images');
        images = resolveImageRecipients(name, member);
        break;
      case 'WorkflowGatesDeclaration':
        once(member.kind, 'gates');
        for (const binding of member.gates) {
          const gate = binding.name.name;
          const verifier = binding.verifier.value;
          if (gates.has(gate)) {
            throw new WorkflowConfigurationError(
              `Workflow ${name} declares gate '${gate}' more than once (E_SEMANTIC_017)`
            );
          }
          if (verifier.length > 128 || !VERIFIER_ID_PATTERN.test(verifier)) {
            throw new WorkflowConfigurationError(
              `Workflow ${name}: invalid verifier identifier "${verifier}" for gate '${gate}' (E_SEMANTIC_018)`
            );
          }
          gates.set(gate, verifier);
        }
        break;
    }
  }

  if (!steps) {
    throw new WorkflowConfigurationError(`Workflow ${name} has no steps`);
  }

  return {
    steps,
    retry,
    timeoutMs,
    fallback,
    when,
    onFailure,
    gates,
    request,
    images,
  };
}

/**
 * `images: [ … ]`, re-checked for an AST that skipped analysis: a list that
 * designates nothing, a name twice or a spawn is refused (E_SEMANTIC_185),
 * never read as "every step". Whether each name is a head the workflow
 * invokes is the executor's preflight, which knows what is loaded.
 */
function resolveImageRecipients(
  name: string,
  decl: AST.WorkflowImagesDeclaration
): Set<string> {
  if (decl.recipients.length === 0) {
    throw new WorkflowConfigurationError(
      `Workflow ${name} declares images: [], which hands the run's images to no step (E_SEMANTIC_185)`
    );
  }
  const recipients = new Set<string>();
  for (const recipient of decl.recipients) {
    if (recipient.ref.type === 'spawn') {
      throw new WorkflowConfigurationError(
        `Workflow ${name}: images: designates a spawn; name the persona (E_SEMANTIC_185)`
      );
    }
    const key = personaReferenceName(recipient);
    if (recipients.has(key)) {
      throw new WorkflowConfigurationError(
        `Workflow ${name}: images: designates "${key}" twice (E_SEMANTIC_185)`
      );
    }
    recipients.add(key);
  }
  return recipients;
}

/** Names of all gates referenced by `gate(...)` steps, in traversal order. */
export function collectGateReferences(
  expr: AST.WorkflowExpression,
  into: string[] = []
): string[] {
  if (expr.kind === 'WorkflowGateExpr') {
    for (const gate of expr.gates) into.push(gate.name);
  }
  for (const child of workflowChildExpressions(expr)) {
    collectGateReferences(child, into);
  }
  return into;
}

/**
 * Names of all routers referenced by `route(R)` steps, in traversal order —
 * checked before the first step, as gates are (ADR-019 D3).
 */
export function collectRouteReferences(
  expr: AST.WorkflowExpression,
  into: string[] = []
): string[] {
  if (expr.kind === 'WorkflowRouteExpr') into.push(expr.router.name);
  for (const child of workflowChildExpressions(expr)) {
    collectRouteReferences(child, into);
  }
  return into;
}

export function personaReferenceName(ref: AST.PersonaReference): string {
  switch (ref.ref.type) {
    case 'id':
      return ref.ref.id.name;
    case 'qualified':
      return ref.ref.path.parts.map((part) => part.name).join('::');
    case 'spawn':
      return ref.ref.persona.name;
    default:
      throw new WorkflowConfigurationError('Invalid persona reference');
  }
}

/**
 * A declared `retry:` value, workflow or team, as the policy the runtime
 * applies (ADR-050 D2.7). `owner` prefixes every refusal — `Workflow W`,
 * `Team "T"` — so the message says whose clause is wrong.
 *
 * The one resolution of a retry value: the workflow executor, the team loader
 * and the TypeScript target all call it, so a count, a default delay or a
 * backoff cannot mean one thing to the runtime and another to a target.
 * Validated again for an AST that skipped analysis, and refused rather than
 * clamped (`E_SEMANTIC_019`).
 */
export function resolveRetryPolicy(
  owner: string,
  config: AST.NumberLiteral | AST.RetryConfigNode
): RetryPolicy {
  const count =
    config.kind === 'NumberLiteral' ? config.value : config.count.value;
  const { min, max } = RETRY_LIMITS;
  if (!Number.isInteger(count) || count < min || count > max) {
    throw new WorkflowConfigurationError(
      `${owner}: invalid retry count ${count}, expected an integer between ${min} and ${max} (E_SEMANTIC_019)`
    );
  }

  if (config.kind === 'NumberLiteral') {
    return { ...NO_RETRY, count };
  }

  const strategy = config.backoff ?? 'exponential';
  if (!(SUPPORTED_BACKOFF_STRATEGIES as readonly string[]).includes(strategy)) {
    throw new WorkflowConfigurationError(
      `${owner}: backoff strategy '${strategy}' is not supported (E_SEMANTIC_019)`
    );
  }

  const delayMs = config.delay
    ? durationToMs(config.delay)
    : DEFAULT_RETRY_DELAY_MS;
  const maxDelayMs = config.maxDelay
    ? durationToMs(config.maxDelay)
    : Math.max(DEFAULT_MAX_RETRY_DELAY_MS, delayMs);
  for (const [label, value] of [
    ['delay', delayMs],
    ['maxDelay', maxDelayMs],
  ] as const) {
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      value > WORKFLOW_TIMEOUT_LIMITS_MS.max
    ) {
      throw new WorkflowConfigurationError(
        `${owner}: invalid retry ${label} (E_SEMANTIC_019)`
      );
    }
  }
  if (maxDelayMs < delayMs) {
    throw new WorkflowConfigurationError(
      `${owner}: retry maxDelay is shorter than delay (E_SEMANTIC_019)`
    );
  }

  return {
    count,
    strategy: strategy as BackoffStrategy,
    delayMs,
    maxDelayMs,
    jitter: config.jitter,
  };
}

/**
 * The worst case of one team invocation, in member invocations, known before
 * anything runs (ADR-025, ADR-050 D2.2): every member answers at most
 * `1 + retries` times per round, and a debate has `rounds` rounds (1 for every
 * other mode). A member that is itself a team multiplies by its own worst
 * case, which the Markdown target prints for that team. A member that
 * escalates on a low confidence (ADR-067 D10) makes two calls where others
 * make one — its draft and its target's answer — so it counts twice.
 */
export function teamWorstCaseMemberCalls(
  members: number,
  retries: number,
  rounds = 1,
  escalating = 0
): number {
  return (members + escalating) * (1 + retries) * rounds;
}

function resolveTimeout(
  workflow: string,
  decl: AST.WorkflowTimeoutDeclaration
): number {
  const ms = durationToMs(decl.duration);
  const { min, max } = WORKFLOW_TIMEOUT_LIMITS_MS;
  if (!Number.isFinite(ms) || ms < min || ms > max) {
    throw new WorkflowConfigurationError(
      `Workflow ${workflow}: invalid timeout, expected a duration between 1ms and 24h (E_SEMANTIC_019)`
    );
  }
  return ms;
}

function resolveOnFailure(
  workflow: string,
  decl: AST.WorkflowOnFailureDeclaration
): OnFailurePolicy {
  const policy = decl.policy;
  if (policy.kind === 'FailurePolicyFail') {
    return { kind: 'fail' };
  }
  if (!policy.maxRounds) {
    throw new WorkflowConfigurationError(
      `Workflow ${workflow}: unbounded escalation, declare the maximum number of rounds, e.g. escalate(Debugger, 2) (E_SEMANTIC_011)`
    );
  }
  const rounds = policy.maxRounds.value;
  const { min, max } = WORKFLOW_ESCALATION_LIMITS;
  if (!Number.isInteger(rounds) || rounds < min || rounds > max) {
    throw new WorkflowConfigurationError(
      `Workflow ${workflow}: invalid escalation bound ${rounds}, expected an integer between ${min} and ${max} (E_SEMANTIC_019)`
    );
  }
  return {
    kind: 'escalate',
    persona: personaReferenceName(policy.persona),
    maxRounds: rounds,
  };
}

/**
 * `request { }`, validated again for an AST that skipped analysis (ADR-002
 * A1): the analyzer's `E_SEMANTIC_051` and `E_SEMANTIC_017`, refused here as a
 * configuration error before the first step. No repair: an unknown field is
 * not dropped, a list is not reduced to its first element.
 */
function resolveRequest(
  workflow: string,
  decl: AST.WorkflowRequestDeclaration
): RequestMetadata {
  const seen = new Set<string>();
  let topic: string | undefined;
  let tags: readonly string[] | undefined;
  let priority: MessagePriority | undefined;

  for (const entry of decl.fields) {
    const field = entry.field.name;
    if (seen.has(field)) {
      throw new WorkflowConfigurationError(
        `Workflow ${workflow}: request { } declares "${field}" more than once (E_SEMANTIC_017)`
      );
    }
    seen.add(field);
    const values = entry.values.map((value) => value.value);
    const single = !entry.list && values.length === 1;

    if (field === 'topic' && single) {
      topic = values[0];
    } else if (field === 'tags' && values.length > 0) {
      tags = Object.freeze([...values]);
    } else if (
      field === 'priority' &&
      single &&
      (MESSAGE_PRIORITIES as readonly string[]).includes(values[0]!)
    ) {
      priority = values[0] as MessagePriority;
    } else {
      throw new WorkflowConfigurationError(
        `Workflow ${workflow}: request { ${field} } is not a valid request field — topic takes one string, tags a list, priority one of ${MESSAGE_PRIORITIES.join(', ')} (E_SEMANTIC_051)`
      );
    }
  }

  return Object.freeze({
    ...(topic !== undefined && { topic }),
    ...(tags !== undefined && { tags }),
    ...(priority !== undefined && { priority }),
  });
}
