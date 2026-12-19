/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what an approving persona may be (ADR-038 G1, G2, Q8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `agent(P)` lets a declared persona decide an approval. It is a **filter**,
 * never human oversight, and the guards below are what keep it one. Each is
 * read here once, so the analyzer, the runtime's load-time re-check and the
 * targets agree on what they mean:
 *
 *   - G1 — no self-designation: `P` is not the requester, not one of its
 *     ancestors or descendants, not a persona step of the same workflow.
 *   - G2 — `P` only decides: it holds nothing a decision could use to act or
 *     to remember.
 *   - Q8 — a warning, never a refusal, when `P` and the requester declare the
 *     same provider and model class: one model would judge its own request.
 *
 * @module @pcl/compose/approval-decider
 */

import type * as AST from '../ast';
import { workflowChildExpressions as workflowChildren } from '../ast';
import type { Span } from '../types';
import { ownApproval, type ApprovalPolicy } from './approval';
import {
  effectiveProperty,
  effectiveProviders,
  type EffectivePersona,
} from './persona-inheritance';
import { ownAutonomy } from './risk';

/**
 * What a persona holds beyond deciding (G2), in a closed order. Each would let
 * a decision act (`capabilities`, `hooks`, `share` — a governed tool), widen
 * what it touches (`access`), defer to someone else (`approval`), waive a
 * control (`autonomous`), remember across decisions (`memory`, `cache`), or
 * run more than one turn (`verify`, which regenerates).
 */
export type DeciderOnlyViolation =
  | 'capabilities'
  | 'access'
  | 'approval'
  | 'autonomous'
  | 'hooks'
  | 'share'
  | 'retrieval'
  | 'memory'
  | 'cache'
  | 'escalation'
  | 'verify';

const MEMBER_VIOLATIONS: ReadonlyArray<
  readonly [AST.PersonaMember['kind'], DeciderOnlyViolation]
> = [
  ['PersonaCapabilitiesDeclaration', 'capabilities'],
  ['HookDeclaration', 'hooks'],
  ['PersonaShareDeclaration', 'share'],
  ['PersonaRetrievalDeclaration', 'retrieval'],
  ['PersonaMemoryDeclaration', 'memory'],
  ['PersonaCacheDeclaration', 'cache'],
  ['PersonaLowConfidenceDeclaration', 'escalation'],
];

/** What `P` holds that an approving persona may not (G2), or nothing. */
export function deciderOnlyViolations(
  decl: AST.PersonaDeclaration,
  effective: EffectivePersona
): readonly DeciderOnlyViolation[] {
  const found = new Set<DeciderOnlyViolation>();
  for (const [kind, violation] of MEMBER_VIOLATIONS) {
    if (kind === 'PersonaCapabilitiesDeclaration') {
      // Every capability it may invoke — its own, its parent's and its
      // interfaces' (ADR-040): a decider that inherits a tool can still act.
      if (effective.capabilities.length > 0) found.add(violation);
      continue;
    }
    if (effective.members.some((entry) => entry.member.kind === kind)) {
      found.add(violation);
    }
  }
  if (effective.access !== null) found.add('access');
  if (
    (effective.approvals?.entries.length ?? 0) > 0 ||
    ownApproval(decl) !== null
  ) {
    found.add('approval');
  }
  if (ownAutonomy(decl) !== null) found.add('autonomous');
  if (
    decl.body.members.some(
      (member) => member.kind === 'PersonaVerifyDeclaration'
    )
  ) {
    found.add('verify');
  }
  const order: readonly DeciderOnlyViolation[] = [
    'capabilities',
    'access',
    'approval',
    'autonomous',
    'hooks',
    'share',
    'retrieval',
    'memory',
    'cache',
    'escalation',
    'verify',
  ];
  return order.filter((violation) => found.has(violation));
}

/** What a G2 diagnostic says to remove, per violation. */
export const DECIDER_ONLY_FIX: Readonly<Record<DeciderOnlyViolation, string>> =
  {
    capabilities: 'capabilities — a decision never acts',
    access: 'access { } — it has nothing to touch',
    approval: 'approval { } — a decider does not defer its own decision',
    autonomous: 'autonomous — there is nothing to waive',
    hooks: 'hooks — they run capabilities',
    share: 'share { } — its publish tool is a capability',
    retrieval:
      'retrieval { } — it sends each request to a capability (ADR-066)',
    memory: 'memory { } — each decision is made without history',
    cache: 'cache — a decision is never replayed',
    escalation:
      'on_low_confidence — a decision is the decider’s own, never handed to another persona (ADR-067 D10)',
    verify:
      'verify { } — a decision is one turn, checked by the runtime’s closed schema',
  };

/**
 * How `agent` relates to `requester` if it designates itself (G1): the same
 * persona, one of its ancestors, or one of its descendants. Null otherwise.
 */
export function selfDesignation(
  requester: EffectivePersona,
  agent: EffectivePersona
): 'self' | 'ancestor' | 'descendant' | null {
  if (agent.name === requester.name) return 'self';
  if (requester.ancestry.includes(agent.name)) return 'ancestor';
  if (agent.ancestry.includes(requester.name)) return 'descendant';
  return null;
}

/**
 * The provider and model class `agent` and `requester` both declare (Q8), as
 * a phrase, or null when they differ or either declares no provider — an
 * undeclared provider is the host's, and cannot be compared from the file.
 */
export function sharedModel(
  requester: EffectivePersona,
  agent: EffectivePersona
): string | null {
  const theirs = effectiveProviders(requester);
  const ours = effectiveProviders(agent);
  if (theirs === null || ours === null) return null;
  const names = new Set(theirs.sources.map((source) => source.name.name));
  const shared = ours.sources
    .map((source) => source.name.name)
    .filter((name) => names.has(name));
  if (shared.length === 0) return null;
  // The model choice, as the file states it: a tier, a pinned id (ADR-048
  // D2), or neither — the provider's default. Two personas share a model
  // only when they make the same choice; `tier` against `model` is not
  // decidable from the file, so it is not reported.
  const choice = (effective: EffectivePersona): string | null => {
    for (const setting of ['tier', 'model'] as const) {
      const value = effectiveProperty(effective, [setting])?.initializer;
      if (value?.kind === 'StringLiteral')
        return `${setting} ${(value as AST.StringLiteral).value}`;
      if (value?.kind === 'Identifier')
        return `${setting} ${(value as AST.Identifier).name}`;
    }
    return null;
  };
  const model = choice(agent);
  if (choice(requester) !== model) return null;
  return `provider ${shared.join(', ')}${model !== null ? `, ${model}` : ', the provider’s default model'}`;
}

/**
 * The personas a persona's `agent(P)` entries name, as written, once each, in
 * entry order. Read from the **effective** policy, so an inherited entry names
 * its decider too. The runtime pins each one (G5); the prompt target frames
 * each one with the approval duty — the one answer to "who decides for this
 * persona", taken by both (ADR-045 D5).
 */
export function policyAgentDeciders(policy: ApprovalPolicy | null): string[] {
  const names: string[] = [];
  for (const entry of policy?.entries ?? []) {
    if (entry.decider?.kind !== 'agent') continue;
    if (!names.includes(entry.decider.persona)) {
      names.push(entry.decider.persona);
    }
  }
  return names;
}

/**
 * The personas a workflow's `approval(...)` steps name with `agent(P)`, as
 * written, once each, in step order — the workflow half of the same answer.
 */
export function workflowAgentDeciders(decl: AST.WorkflowDeclaration): string[] {
  const names: string[] = [];
  for (const step of workflowApprovalSteps(decl)) {
    if (step.decider?.kind !== 'ApprovalAgent') continue;
    if (!names.includes(step.decider.persona.name)) {
      names.push(step.decider.persona.name);
    }
  }
  return names;
}

/** Every `approval(...)` step of a workflow, in source order. */
export function workflowApprovalSteps(
  decl: AST.WorkflowDeclaration
): AST.WorkflowApprovalExpr[] {
  const steps: AST.WorkflowApprovalExpr[] = [];
  const visit = (expr: AST.WorkflowExpression): void => {
    if (expr.kind === 'WorkflowApprovalExpr') steps.push(expr);
    for (const child of workflowChildren(expr)) visit(child);
  };
  for (const member of decl.body.members) {
    if (member.kind === 'WorkflowStepsDeclaration') {
      visit((member as AST.WorkflowStepsDeclaration).steps);
    }
  }
  return steps;
}

/**
 * The personas a workflow names **directly** — its steps, its `fallback:`, its
 * `escalate(…)` — the runtime's load-time G1 re-check. The analyzer checks
 * the transitive set (teams, routers, composed workflows) at compile time.
 */
export function workflowDirectPersonas(
  decl: AST.WorkflowDeclaration
): string[] {
  const names = new Set<string>();
  const reference = (ref: AST.PersonaReference): string =>
    ref.ref.type === 'id'
      ? ref.ref.id.name
      : ref.ref.type === 'spawn'
        ? ref.ref.persona.name
        : ref.ref.path.parts.map((part) => part.name).join('::');
  const visit = (expr: AST.WorkflowExpression): void => {
    if (expr.kind === 'WorkflowPersonaRef') names.add(reference(expr.ref));
    for (const child of workflowChildren(expr)) visit(child);
  };
  for (const member of decl.body.members) {
    if (member.kind === 'WorkflowStepsDeclaration') visit(member.steps);
    if (member.kind === 'WorkflowFallbackDeclaration')
      names.add(reference(member.fallback));
    if (
      member.kind === 'WorkflowOnFailureDeclaration' &&
      member.policy.kind === 'FailurePolicyEscalate'
    ) {
      names.add(reference(member.policy.persona));
    }
  }
  return [...names];
}
