/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — resource authorization at the one choke point (ADR-015 D2, D6, D9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A model-produced resource reference crosses PCL's boundary in exactly one
 * place: a capability argument, after shape validation and before the handler
 * runs. `authorizeArguments` is called there and nowhere else, so the handler
 * **never receives a refused argument** — and it receives the **canonical**
 * value that was decided, never the raw one: a handler that re-parsed the raw
 * string could reach a different resource than the one authorized.
 *
 * The syntactic half is `src/access/decide.ts`, pure. This module adds what
 * needs I/O or time: the host's **resolvers** (D6), which run only after the
 * syntax allowed, only ever narrow, and **deny** when they throw, time out or
 * answer anything but a well-formed verdict. Their absence refuses.
 *
 * Every decision emits `persona:access` with a **digest** of the value, never
 * the value (D9): a path can be `~/.ssh/id_ed25519` and a URL can carry a token.
 *
 * @module @pcl/runtime/access
 */

import type * as AST from '../ast';
import type { CompiledAccessPolicy } from '../access/compile';
import {
  canonicalArgument,
  decideAccess,
  type PendingResolver,
} from '../access/decide';
import { kindLabel } from '../access/policy';
import { resourceFields } from '../access/shape';
import type { AccessOutcome, ResourceKind } from '../access/vocabulary';
import { DEFAULT_RESOLVER_TIMEOUT_MS } from '../access/vocabulary';
import type {
  ResolverRegistry,
  ResolverRequest,
  ResolverVerdict,
} from '../access/resolver-registry';
import { digestEvidence } from './gates';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESOLVERS (D6)
// ═══════════════════════════════════════════════════════════════════════════════

// The contract and the registry live in `src/access/resolver-registry.ts`,
// beside the merge rule for their three sources (A17); re-exported here, where
// a host has always found them.
export {
  ResolverRegistry,
  type ResolverRequest,
  type ResolverVerdict,
  type ResourceResolver,
} from '../access/resolver-registry';

/** What one resolver call came to, for the decision and the audit trail. */
interface ResolverOutcome {
  readonly verdict: 'allow' | 'deny';
  /** Why a denial happened, for the refusal; never the value. */
  readonly reason: string;
  readonly evidenceDigest: string | null;
}

/**
 * Runs one resolver under its timeout. Every failure **denies**: a thrown
 * error, a timeout, a malformed verdict, an unregistered id, a cancellation.
 */
async function runResolver(
  registry: ResolverRegistry | null,
  pending: PendingResolver,
  request: Omit<ResolverRequest, 'signal' | 'rule' | 'mode'>,
  parent: AbortSignal | undefined
): Promise<ResolverOutcome> {
  const resolver = registry?.get(pending.resolver);
  if (!resolver) {
    return {
      verdict: 'deny',
      reason: `resolver "${pending.resolver}" is not registered, and a missing check refuses`,
      evidenceDigest: null,
    };
  }

  const timeoutMs = resolver.timeoutMs ?? DEFAULT_RESOLVER_TIMEOUT_MS;
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    if (parent?.aborted) {
      return {
        verdict: 'deny',
        reason: 'the invocation was cancelled',
        evidenceDigest: null,
      };
    }
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error(`Resolver timed out after ${timeoutMs}ms`));
        resolve('timeout');
      }, timeoutMs);
    });
    const settled = await Promise.race([
      Promise.resolve()
        .then(() =>
          resolver.resolve({
            ...request,
            mode: pending.mode,
            rule: {
              name: pending.rule.name,
              effect: pending.rule.effect,
              clauses: pending.rule.clauses,
            },
            signal: controller.signal,
          })
        )
        .then(
          (verdict) => ({ kind: 'verdict' as const, verdict }),
          () => ({ kind: 'thrown' as const })
        ),
      timedOut,
    ]);

    if (settled === 'timeout') {
      return {
        verdict: 'deny',
        reason: `resolver "${resolver.id}" timed out after ${timeoutMs}ms, and an undecided check refuses`,
        evidenceDigest: null,
      };
    }
    if (settled.kind === 'thrown') {
      return {
        verdict: 'deny',
        reason: `resolver "${resolver.id}" failed, and a failed check refuses`,
        evidenceDigest: null,
      };
    }
    const verdict = settled.verdict as unknown;
    if (
      typeof verdict !== 'object' ||
      verdict === null ||
      ((verdict as ResolverVerdict).verdict !== 'allow' &&
        (verdict as ResolverVerdict).verdict !== 'deny')
    ) {
      return {
        verdict: 'deny',
        reason: `resolver "${resolver.id}" returned no verdict, and a malformed answer refuses`,
        evidenceDigest: null,
      };
    }
    let evidenceDigest: string | null = null;
    const evidence = (verdict as ResolverVerdict).evidence;
    if (evidence !== undefined) {
      try {
        evidenceDigest = digestEvidence(evidence);
      } catch {
        return {
          verdict: 'deny',
          reason: `resolver "${resolver.id}" returned evidence that cannot be digested`,
          evidenceDigest: null,
        };
      }
    }
    const answer = (verdict as ResolverVerdict).verdict;
    return {
      verdict: answer,
      reason:
        answer === 'deny'
          ? `refused by resolver "${resolver.id}" for rule "${pending.rule.name}"`
          : '',
      evidenceDigest,
    };
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', onAbort);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              AUTHORIZATION
// ═══════════════════════════════════════════════════════════════════════════════

/** One access decision, as `persona:access` records it (D9). */
export interface AccessDecisionRecord {
  readonly persona: string;
  readonly capability: string;
  readonly argument: string;
  /** `path`, `url`, `resource ticket`, or `subject` for a request (D7). */
  readonly kind: string;
  /** The rule that decided, or null for a default refusal. */
  readonly rule: string | null;
  readonly outcome: AccessOutcome;
  /** SHA-256 of the value as the model produced it. Never the value. */
  readonly valueDigest: string;
  readonly resolver: string | null;
  readonly evidenceDigest: string | null;
  readonly durationMs: number;
  /** Present only under `audit_values: true`, which the file declares. */
  readonly value?: string | number;
}

export type AuthorizationResult =
  | {
      readonly ok: true;
      /** The arguments with every resource replaced by its canonical form. */
      readonly args: Readonly<Record<string, unknown>>;
      /**
       * The allow rule that admitted each resource argument, in argument
       * order — what an `approval { rule … }` entry is checked against
       * (ADR-031): a human approves the resource, not the tool.
       */
      readonly allowedBy: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly outcome: AccessOutcome;
    };

export interface AuthorizationInput {
  readonly persona: string;
  readonly capability: AST.CapabilityDeclaration;
  /** Already shape-validated: every declared field has its JSON type. */
  readonly args: Readonly<Record<string, unknown>>;
  /** Null when the persona declares no access: every resource is refused. */
  readonly policy: CompiledAccessPolicy | null;
  readonly resolvers: ResolverRegistry | null;
  readonly auditValues: boolean;
  readonly signal?: AbortSignal;
  readonly record: (decision: AccessDecisionRecord) => void;
}

/**
 * Authorizes every resource argument of one capability call, in declaration
 * order, stopping at the first refusal. Canonicalise → deny → allow → refuse,
 * then the resolvers of an allowed value, each of which only narrows.
 */
export async function authorizeArguments(
  input: AuthorizationInput
): Promise<AuthorizationResult> {
  const args: Record<string, unknown> = { ...input.args };
  const allowedBy: string[] = [];

  for (const field of resourceFields(input.capability)) {
    if (!(field.field in input.args) || input.args[field.field] === undefined) {
      continue;
    }
    const raw = input.args[field.field];
    const started = Date.now();
    const label = kindLabel(field.kind, field.namespace);
    const base = {
      persona: input.persona,
      capability: input.capability.id.name,
      argument: field.field,
      kind: label,
      valueDigest: digestEvidence(raw as never),
      ...(input.auditValues &&
      (typeof raw === 'string' || typeof raw === 'number')
        ? { value: raw }
        : {}),
    };

    if (input.policy === null) {
      input.record({
        ...base,
        rule: null,
        outcome: 'denied-default',
        resolver: null,
        evidenceDigest: null,
        durationMs: Date.now() - started,
      });
      return {
        ok: false,
        outcome: 'denied-default',
        reason: `"${field.field}" is refused: this persona declares no access, and a resource with no rule is refused`,
      };
    }

    const decision = decideAccess(input.policy, {
      kind: field.kind,
      namespace: field.namespace,
      mode: field.mode,
      raw,
    });

    if (decision.outcome !== 'allowed') {
      input.record({
        ...base,
        rule: decision.rule?.name ?? null,
        outcome: decision.outcome,
        resolver: null,
        evidenceDigest: null,
        durationMs: Date.now() - started,
      });
      return {
        ok: false,
        outcome: decision.outcome,
        reason: `"${field.field}" is refused: ${decision.reason}`,
      };
    }

    const canonical = canonicalArgument(decision.canonical);
    for (const pending of decision.pending) {
      const outcome = await runResolver(
        input.resolvers,
        pending,
        {
          persona: input.persona,
          kind: field.kind,
          namespace: field.namespace,
          value: String(canonical),
        },
        input.signal
      );
      // One rule for both effects: for an allow rule `deny` withholds the
      // confirmation, for a deny rule it says the rule applies once resolved.
      if (outcome.verdict === 'deny') {
        input.record({
          ...base,
          rule: pending.rule.name,
          outcome: 'denied-resolver',
          resolver: pending.resolver,
          evidenceDigest: outcome.evidenceDigest,
          durationMs: Date.now() - started,
        });
        return {
          ok: false,
          outcome: 'denied-resolver',
          reason: `"${field.field}" is refused: ${outcome.reason}`,
        };
      }
    }

    input.record({
      ...base,
      rule: decision.rule.name,
      outcome: 'allowed',
      resolver:
        decision.pending.length > 0
          ? decision.pending.map((pending) => pending.resolver).join(',')
          : null,
      evidenceDigest: null,
      durationMs: Date.now() - started,
    });
    args[field.field] = canonical;
    allowedBy.push(decision.rule.name);
  }

  return { ok: true, args, allowedBy };
}
