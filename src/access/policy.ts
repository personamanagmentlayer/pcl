/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an access policy as data (ADR-015 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What a persona's `access { }` block means, as plain JSON-safe data: no spans,
 * no AST, no functions. It is what the runtime enforces, what inheritance
 * narrows, what the prompt states, what `pcl explain` prints and what the
 * TypeScript target emits — one shape for all of them, so the five targets
 * cannot describe a policy the runtime is not running.
 *
 * Operands are kept **as written** here and canonicalised by `./compile` at
 * load, by the same functions that canonicalise a model's arguments.
 *
 * @module @pcl/access/policy
 */

import type {
  AccessPredicate,
  PathCase,
  PathMode,
  PathPlatform,
  ResourceKind,
} from './vocabulary';

/** A port operand: a single port, or an inclusive range. */
export type PortItem = number | { readonly min: number; readonly max: number };

/** One predicate of a rule; a rule's clauses are a conjunction. */
export type AccessClause =
  | {
      readonly op: Exclude<
        AccessPredicate,
        'one_of' | 'scheme' | 'port' | 'range' | 'private_networks'
      >;
      readonly value: string;
    }
  | { readonly op: 'one_of'; readonly values: readonly (string | number)[] }
  | { readonly op: 'scheme'; readonly values: readonly string[] }
  | { readonly op: 'port'; readonly values: readonly PortItem[] }
  | { readonly op: 'range'; readonly min: number; readonly max: number }
  | { readonly op: 'private_networks' };

export type AccessEffect = 'allow' | 'deny';

export interface AccessRule {
  /**
   * The rule's name in refusals and in the audit trail: its `as` name, or a
   * positional one (`path.deny#2`) when it declares none.
   */
  readonly name: string;
  /** Whether `name` was written with `as`, or synthesised from the position. */
  readonly named: boolean;
  readonly effect: AccessEffect;
  /** `read` / `write` on a path rule; null applies to both. */
  readonly mode: PathMode | null;
  readonly clauses: readonly AccessClause[];
  /** Host resolver the rule delegates its stateful half to (D6). */
  readonly resolver: string | null;
  /** The ancestor the rule was inherited from, or null for the persona's own. */
  readonly from: string | null;
}

export interface AccessKindPolicy {
  readonly kind: ResourceKind;
  /** The namespace of a `resource K { }` block; null for every other kind. */
  readonly namespace: string | null;
  /** Required on `path`; null on every other kind. */
  readonly platform: PathPlatform | null;
  readonly pathCase: PathCase;
  /** The labels a `topic { }` block declares; null when it declares none. */
  readonly vocabulary: readonly string[] | null;
  readonly rules: readonly AccessRule[];
  /** Ancestor the whole block was inherited from, or null. */
  readonly from: string | null;
}

/** `subject: verified_by "id" on_request` (D7). */
export interface AccessSubject {
  readonly verifier: string;
  readonly from: string | null;
}

export interface AccessPolicy {
  readonly kinds: readonly AccessKindPolicy[];
  /** Request-stage verifiers; inheritance unions them. */
  readonly subjects: readonly AccessSubject[];
  /** `audit_values: true` — the audit event carries the value (D9). */
  readonly auditValues: boolean;
}

/** The block governing a kind (and namespace), or null — absence refuses. */
export function kindPolicy(
  policy: AccessPolicy,
  kind: ResourceKind,
  namespace: string | null = null
): AccessKindPolicy | null {
  return (
    policy.kinds.find(
      (block) =>
        block.kind === kind &&
        (kind !== 'resource' || block.namespace === namespace)
    ) ?? null
  );
}

/** A kind's label as an author wrote it: `path`, `resource ticket`. */
export function kindLabel(
  kind: ResourceKind,
  namespace: string | null
): string {
  return kind === 'resource' && namespace !== null
    ? `resource ${namespace}`
    : kind;
}

/** The positional name of an unnamed rule: `path.deny#2`. */
export function positionalRuleName(
  kind: ResourceKind,
  namespace: string | null,
  effect: AccessEffect,
  index: number
): string {
  const label =
    kind === 'resource' && namespace !== null ? `resource.${namespace}` : kind;
  return `${label}.${effect}#${index + 1}`;
}

/** One clause as an author writes it, for prompts, refusals and `explain`. */
export function describeClause(clause: AccessClause): string {
  switch (clause.op) {
    case 'one_of':
      return `one_of [${clause.values.map((v) => JSON.stringify(v)).join(', ')}]`;
    case 'scheme':
      return `scheme [${clause.values.map((v) => JSON.stringify(v)).join(', ')}]`;
    case 'port':
      return `port [${clause.values
        .map((item) =>
          typeof item === 'number' ? String(item) : `${item.min}..${item.max}`
        )
        .join(', ')}]`;
    case 'range':
      return `range ${clause.min}..${clause.max}`;
    case 'private_networks':
      return 'private_networks';
    default:
      return `${clause.op} ${JSON.stringify(clause.value)}`;
  }
}

/** One rule as an author writes it, without its name. */
export function describeRule(rule: AccessRule): string {
  return [
    rule.effect,
    ...(rule.mode !== null ? [rule.mode] : []),
    ...rule.clauses.map(describeClause),
    ...(rule.resolver !== null
      ? [`resolve_with ${JSON.stringify(rule.resolver)}`]
      : []),
  ].join(' ');
}

/** Every resolver id a policy names, for the load-time registration check. */
export function policyResolvers(policy: AccessPolicy): readonly string[] {
  const ids = new Set<string>();
  for (const block of policy.kinds) {
    for (const rule of block.rules) {
      if (rule.resolver !== null) ids.add(rule.resolver);
    }
  }
  return [...ids];
}
