/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one access decision, syntactic half (ADR-015 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The order **is** the decision:
 *
 *     canonicalise → deny rules → allow rules → refuse
 *
 * A deny match refuses at once; an allow match permits; no match refuses. A
 * kind with no block refuses every value: absence is not permission. A
 * predicate that exhausts its step budget refuses too — whether it sat in a
 * deny or an allow rule, the budget never turns into a permission.
 *
 * What this cannot decide it hands back: the resolvers (D6) that must still
 * agree before an allowed value reaches a handler. Running them is I/O, so it
 * is the runtime's (`src/runtime/access.ts`), and they only ever narrow.
 *
 * Pure: a compiled policy and a value in, a decision out.
 *
 * @module @pcl/access/decide
 */

import {
  canonicalEndpoint,
  canonicalHost,
  canonicalPath,
  canonicalPort,
  canonicalProtocol,
  canonicalResource,
  canonicalTopic,
  canonicalUrl,
} from './canonical';
import type { CompiledAccessPolicy, CompiledKind } from './compile';
import type { AccessRule } from './policy';
import { kindLabel } from './policy';
import { evaluateRule, ruleApplies, type CanonicalValue } from './predicate';
import type { AccessOutcome, PathMode, ResourceKind } from './vocabulary';

/**
 * How a path argument is used. `read-write` is a bare `Path`: the capability
 * may do either, so both must be permitted.
 */
export type AccessMode = PathMode | 'read-write' | null;

export interface AccessRequest {
  readonly kind: ResourceKind;
  /** The `K` of `Resource<K>`; null for every other kind. */
  readonly namespace: string | null;
  readonly mode: AccessMode;
  /** The value as the model produced it. Untrusted. */
  readonly raw: unknown;
}

/** A resolver an allowed value must still pass (D6). */
export interface PendingResolver {
  readonly resolver: string;
  readonly rule: AccessRule;
  readonly mode: PathMode | null;
}

export type AccessDecision =
  | {
      readonly outcome: 'allowed';
      readonly canonical: CanonicalValue;
      /** The allow rule that decided (for a read-write path, the write one). */
      readonly rule: AccessRule;
      readonly pending: readonly PendingResolver[];
    }
  | {
      readonly outcome: Exclude<
        AccessOutcome,
        'allowed' | 'denied-resolver' | 'denied-subject'
      >;
      readonly canonical: CanonicalValue | null;
      readonly rule: AccessRule | null;
      /** One sentence a model can act on; never the value itself. */
      readonly reason: string;
    };

type Denied = Extract<AccessDecision, { reason: string }>;

function findKind(
  policy: CompiledAccessPolicy,
  kind: ResourceKind,
  namespace: string | null
): CompiledKind | null {
  return (
    policy.kinds.find(
      (entry) =>
        entry.policy.kind === kind &&
        (kind !== 'resource' || entry.policy.namespace === namespace)
    ) ?? null
  );
}

function canonicalise(
  block: CompiledKind,
  raw: unknown
): { ok: true; value: CanonicalValue } | { ok: false; reason: string } {
  const policy = block.policy;
  switch (policy.kind) {
    case 'path':
      return canonicalPath(raw, {
        // A compiled path block always has a platform: compilation refuses one
        // without.
        platform: policy.platform ?? 'posix',
        pathCase: policy.pathCase,
      });
    case 'url':
      return canonicalUrl(raw);
    case 'host':
      return canonicalHost(raw);
    case 'port':
      return canonicalPort(raw);
    case 'protocol':
      return canonicalProtocol(raw);
    case 'endpoint':
      return canonicalEndpoint(raw);
    case 'resource':
      return canonicalResource(raw);
    case 'topic':
      return canonicalTopic(raw, policy.vocabulary ?? []);
  }
}

/** Deny, then allow, then refuse — for one mode of use. */
function decideMode(
  block: CompiledKind,
  value: CanonicalValue,
  mode: PathMode | null
):
  | {
      readonly allowed: true;
      readonly rule: AccessRule;
      readonly pending: PendingResolver[];
    }
  | Denied {
  const label = kindLabel(block.policy.kind, block.policy.namespace);
  const pendingDenies: PendingResolver[] = [];

  for (const deny of block.rules) {
    if (deny.rule.effect !== 'deny' || !ruleApplies(deny.rule, mode)) continue;
    const outcome = evaluateRule(deny, value);
    if (outcome === 'budget-exhausted') {
      return {
        outcome: 'denied-budget',
        canonical: value,
        rule: deny.rule,
        reason: `the ${label} rule "${deny.rule.name}" exhausted its step budget, and an exhausted check refuses`,
      };
    }
    if (outcome === 'match') {
      return {
        outcome: 'denied-rule',
        canonical: value,
        rule: deny.rule,
        reason: `denied by the ${label} rule "${deny.rule.name}"`,
      };
    }
    // A deny the syntax could not see may still be decided by its resolver:
    // a host name that resolves to a private address, a symlink into `.git`.
    if (deny.rule.resolver !== null) {
      pendingDenies.push({
        resolver: deny.rule.resolver,
        rule: deny.rule,
        mode,
      });
    }
  }

  for (const allow of block.rules) {
    // `ruleApplies` is what keeps `allow read` from being a permission to
    // write: a rule for the other mode is skipped, never matched.
    if (allow.rule.effect !== 'allow' || !ruleApplies(allow.rule, mode))
      continue;
    const outcome = evaluateRule(allow, value);
    if (outcome === 'budget-exhausted') {
      return {
        outcome: 'denied-budget',
        canonical: value,
        rule: allow.rule,
        reason: `the ${label} rule "${allow.rule.name}" exhausted its step budget, and an exhausted check refuses`,
      };
    }
    if (outcome === 'match') {
      const pending: PendingResolver[] = [];
      if (allow.rule.resolver !== null) {
        pending.push({ resolver: allow.rule.resolver, rule: allow.rule, mode });
      }
      return {
        allowed: true,
        rule: allow.rule,
        pending: [...pending, ...pendingDenies],
      };
    }
  }

  return {
    outcome: 'denied-default',
    canonical: value,
    rule: null,
    reason: `no ${label} rule${mode !== null ? ` for ${mode}` : ''} allows it, and access is denied by default`,
  };
}

/**
 * Decides one resource argument against a compiled policy.
 *
 * A URL or an endpoint carrying a scheme is also held to the persona's
 * `protocol { }` block when it declares one: a scheme outside it is refused
 * (D3), by the same deny-then-allow order.
 */
export function decideAccess(
  policy: CompiledAccessPolicy,
  request: AccessRequest
): AccessDecision {
  const label = kindLabel(request.kind, request.namespace);
  const block = findKind(policy, request.kind, request.namespace);
  if (!block) {
    return {
      outcome: 'denied-default',
      canonical: null,
      rule: null,
      reason: `this persona declares no ${label} block, and a kind with no block is refused`,
    };
  }

  const canonical = canonicalise(block, request.raw);
  if (!canonical.ok) {
    return {
      outcome: 'denied-invalid',
      canonical: null,
      rule: null,
      reason: `not a canonical ${label}: ${canonical.reason}`,
    };
  }
  const value = canonical.value;

  const modes: (PathMode | null)[] =
    request.kind !== 'path'
      ? [null]
      : request.mode === 'read-write'
        ? ['read', 'write']
        : [request.mode];

  let decidedBy: AccessRule | null = null;
  const pending: PendingResolver[] = [];
  for (const mode of modes) {
    const decided = decideMode(block, value, mode);
    if (!('allowed' in decided)) return decided;
    decidedBy = decided.rule;
    for (const entry of decided.pending) {
      if (
        !pending.some((p) => p.rule === entry.rule && p.mode === entry.mode)
      ) {
        pending.push(entry);
      }
    }
  }

  const scheme =
    value.kind === 'url'
      ? value.scheme
      : value.kind === 'endpoint'
        ? value.scheme
        : null;
  const protocols = findKind(policy, 'protocol', null);
  if (scheme !== null && protocols) {
    const decided = decideMode(
      protocols,
      { kind: 'protocol', value: scheme },
      null
    );
    if (!('allowed' in decided)) {
      return {
        ...decided,
        canonical: value,
        reason: `its scheme "${scheme}" is refused: ${decided.reason}`,
      };
    }
    pending.push(...decided.pending);
  }

  return {
    outcome: 'allowed',
    canonical: value,
    rule: decidedBy as AccessRule,
    pending,
  };
}

/** The canonical value as the handler receives it: a string, or a port number. */
export function canonicalArgument(value: CanonicalValue): string | number {
  return value.value;
}
