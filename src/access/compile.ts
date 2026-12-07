/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a policy, checked and compiled (ADR-015 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One function decides whether a policy is sound, and the same one produces the
 * compiled form the runtime enforces. The analyzer reports its problems with
 * spans; the runtime **refuses to load** a persona whose policy has any — a
 * `Runtime` can be handed an AST that never went through the analyzer, and a
 * policy it could not compile is not a policy it may run with less of.
 *
 * Problems are located by position (block, rule, clause), never by span: this
 * module knows nothing of source text, and the analyzer maps a position back to
 * the token the author wrote.
 *
 * @module @pcl/access/compile
 */

import type { AccessKindPolicy, AccessPolicy } from './policy';
import { kindLabel } from './policy';
import {
  compileClause,
  ruleContains,
  type CompiledClause,
  type CompiledRule,
} from './predicate';
import type { PathMode, ResourceKind } from './vocabulary';
import { builtinResolverKinds } from './vocabulary';

/** Which diagnostic a problem becomes. */
export type AccessProblemCode =
  /** `E_SEMANTIC_100` — a construct that does not mean anything. */
  | 'malformed'
  /** `E_SEMANTIC_067` — an allow rule that can never fire. */
  | 'unreachable'
  /** `E_SEMANTIC_068` — two rules sharing an `as` name. */
  | 'duplicate-name'
  /** `E_SEMANTIC_069` — a `matches` pattern outside the linear subset. */
  | 'regex'
  /** `E_SEMANTIC_070` — a containment claim with no resolver. */
  | 'missing-resolver'
  /** `E_SEMANTIC_071` — a topic, or a subject, with no vocabulary. */
  | 'missing-vocabulary';

/** Where in the policy a problem sits: a block, and within it a rule or clause. */
export interface AccessLocation {
  readonly block: number | null;
  readonly rule?: number;
  readonly clause?: number;
  /** A block setting (`platform`, `vocabulary`), or `subject` / `name`. */
  readonly field?: string;
}

export interface AccessProblem {
  readonly code: AccessProblemCode;
  readonly message: string;
  readonly suggestion?: string;
  readonly at: AccessLocation;
}

export interface CompiledKind {
  readonly policy: AccessKindPolicy;
  readonly rules: readonly CompiledRule[];
}

/** A policy whose every operand is canonical and every pattern compiled. */
export interface CompiledAccessPolicy {
  readonly source: AccessPolicy;
  readonly kinds: readonly CompiledKind[];
}

export interface PolicyCompilation {
  /** Null when any problem was found: nothing half-compiled is enforced. */
  readonly compiled: CompiledAccessPolicy | null;
  readonly problems: readonly AccessProblem[];
}

/**
 * Whether an allow rule claims a containment PCL cannot decide alone (D6):
 * a path rule that permits writing. Lexical containment cannot see a symlink,
 * and writing through one is the escape that matters.
 */
function claimsWriteContainment(
  kind: ResourceKind,
  effect: 'allow' | 'deny',
  mode: PathMode | null
): boolean {
  return kind === 'path' && effect === 'allow' && mode !== 'read';
}

/**
 * Checks a policy and compiles it.
 *
 * `capabilityKinds` is not consulted here: whether a block governs anything is
 * a question about the persona's capabilities, which the analyzer and the
 * runtime answer beside this (`E_SEMANTIC_066`).
 */
export function compileAccessPolicy(policy: AccessPolicy): PolicyCompilation {
  const problems: AccessProblem[] = [];
  const kinds: CompiledKind[] = [];
  const names = new Map<string, AccessLocation>();
  const seenKinds = new Set<string>();

  policy.kinds.forEach((block, blockIndex) => {
    const label = kindLabel(block.kind, block.namespace);

    if (seenKinds.has(label)) {
      problems.push({
        code: 'malformed',
        message: `access declares the ${label} block twice`,
        suggestion:
          'Merge the rules into one block: one kind, one decision order',
        at: { block: blockIndex },
      });
    }
    seenKinds.add(label);

    if (block.kind === 'resource' && block.namespace === null) {
      problems.push({
        code: 'malformed',
        message: 'a resource block names its namespace',
        suggestion: 'resource ticket { allow prefix "PROJ-" }',
        at: { block: blockIndex },
      });
    }
    if (block.kind === 'path' && block.platform === null) {
      problems.push({
        code: 'malformed',
        message: 'a path block declares its platform',
        suggestion:
          'Add platform: posix or platform: windows — a defaulted platform is a wrong decision in half the deployments',
        at: { block: blockIndex, field: 'platform' },
      });
    }
    if (block.kind !== 'path' && block.platform !== null) {
      problems.push({
        code: 'malformed',
        message: `platform applies to a path block, not to ${label}`,
        at: { block: blockIndex, field: 'platform' },
      });
    }
    if (block.kind !== 'topic' && block.vocabulary !== null) {
      problems.push({
        code: 'malformed',
        message: `vocabulary applies to a topic block, not to ${label}`,
        at: { block: blockIndex, field: 'vocabulary' },
      });
    }
    if (block.kind === 'topic' && block.vocabulary === null) {
      problems.push({
        code: 'missing-vocabulary',
        message: 'a topic block declares no vocabulary',
        suggestion:
          'Add vocabulary ["billing", "security"]: a topic is a label from a declared list, and an unknown label is refused rather than read as a new topic',
        at: { block: blockIndex, field: 'vocabulary' },
      });
    }
    if (block.kind === 'topic' && block.vocabulary !== null) {
      if (block.vocabulary.length === 0) {
        problems.push({
          code: 'missing-vocabulary',
          message: 'a topic vocabulary lists no label',
          at: { block: blockIndex, field: 'vocabulary' },
        });
      }
      if (new Set(block.vocabulary).size !== block.vocabulary.length) {
        problems.push({
          code: 'malformed',
          message: 'a topic vocabulary lists a label twice',
          at: { block: blockIndex, field: 'vocabulary' },
        });
      }
    }

    const rules: CompiledRule[] = [];
    block.rules.forEach((rule, ruleIndex) => {
      const at = { block: blockIndex, rule: ruleIndex };

      // Names are unique per declaring persona: an inherited rule keeps the
      // name its ancestor gave it, and is told apart by `from`.
      const nameKey = `${rule.from ?? ''}|${rule.name}`;
      if (rule.named) {
        const previous = names.get(nameKey);
        if (previous) {
          problems.push({
            code: 'duplicate-name',
            message: `two access rules are named "${rule.name}"`,
            suggestion:
              'A name identifies one rule in a refusal and in the audit trail; rename one',
            at: { ...at, field: 'name' },
          });
        } else {
          names.set(nameKey, at);
        }
      }

      if (rule.mode !== null && block.kind !== 'path') {
        problems.push({
          code: 'malformed',
          message: `"${rule.mode}" qualifies a path rule, not a ${label} rule`,
          at: { ...at, field: 'mode' },
        });
      }
      if (rule.clauses.length === 0) {
        problems.push({
          code: 'malformed',
          message: `an ${rule.effect} rule with no predicate`,
          suggestion:
            'Say what the rule is about: under "/srv", host ".acme.com", one_of […]',
          at,
        });
      }

      const clauses: CompiledClause[] = [];
      rule.clauses.forEach((clause, clauseIndex) => {
        const compiled = compileClause(block, clause);
        if (!compiled.ok) {
          problems.push({
            code: compiled.refusal.code,
            message: compiled.refusal.message,
            ...(compiled.refusal.suggestion
              ? { suggestion: compiled.refusal.suggestion }
              : {}),
            at: { ...at, clause: clauseIndex },
          });
          return;
        }
        clauses.push(compiled.clause);
      });

      // A shipped resolver decides one family of kinds, and the filesystem one
      // needs the rule's root: both are decidable here, so neither is left to
      // a denial at the first call (A17).
      const builtin =
        rule.resolver !== null ? builtinResolverKinds(rule.resolver) : null;
      if (builtin !== null && !builtin.includes(block.kind)) {
        problems.push({
          code: 'malformed',
          message: `resolver "${rule.resolver}" decides ${builtin.join(', ')} rules, not a ${label} rule`,
          at,
        });
      }
      if (
        rule.resolver === 'fs.realpath-inside-root' &&
        block.kind === 'path' &&
        !rule.clauses.some((clause) => clause.op === 'under')
      ) {
        problems.push({
          code: 'malformed',
          message: `resolver "fs.realpath-inside-root" checks containment under the rule's root, and the rule names none`,
          suggestion:
            'Give the rule an under "<root>" clause: the resolver resolves that root and the target, and compares them',
          at,
        });
      }

      if (
        claimsWriteContainment(block.kind, rule.effect, rule.mode) &&
        rule.resolver === null
      ) {
        problems.push({
          code: 'missing-resolver',
          message: `${rule.named ? `"${rule.name}" permits` : 'a path rule permits'} writing with no resolve_with`,
          suggestion:
            'A lexical path cannot see a symlink, and writing through one is the escape that matters: add resolve_with "fs.realpath-inside-root" (a resolver your host registers), or narrow the rule to read',
          at,
        });
      }
      if (
        rule.effect === 'deny' &&
        rule.resolver === null &&
        rule.clauses.some((clause) => clause.op === 'private_networks')
      ) {
        problems.push({
          code: 'missing-resolver',
          message: 'deny private_networks with no resolve_with',
          suggestion:
            'A host name resolving to 10.0.0.5 is a resolution-time fact the file cannot see: add resolve_with "net.resolves-public" (a resolver your host registers)',
          at,
        });
      }

      rules.push({ rule, clauses });
    });

    kinds.push({ policy: block, rules });
  });

  if (
    policy.subjects.length > 0 &&
    !policy.kinds.some(
      (block) => block.kind === 'topic' && block.vocabulary !== null
    )
  ) {
    problems.push({
      code: 'missing-vocabulary',
      message: 'a subject contract with no topic vocabulary',
      suggestion:
        'Declare topic { vocabulary [ … ] }: it is the scope the subject verifier decides against, and the scope the prompt states',
      at: { block: null, field: 'subject' },
    });
  }

  // An allow rule a deny rule wholly covers can never fire: the deny is
  // decided first (D2). Checked only on rules that compiled — a malformed one
  // has already been reported.
  if (
    problems.every(
      (problem) => problem.code !== 'malformed' && problem.code !== 'regex'
    )
  ) {
    kinds.forEach((kind, blockIndex) => {
      kind.rules.forEach((allow, ruleIndex) => {
        if (allow.rule.effect !== 'allow') return;
        const blocker = kind.rules.find(
          (deny) =>
            deny.rule.effect === 'deny' && ruleContains(deny, allow) === true
        );
        if (blocker) {
          problems.push({
            code: 'unreachable',
            message: `${allow.rule.named ? `"${allow.rule.name}"` : 'an allow rule'} can never fire: ${blocker.rule.named ? `"${blocker.rule.name}"` : 'a deny rule'} covers everything it allows, and deny is decided first`,
            suggestion:
              'Remove the allow rule, or narrow the deny rule so the permission means something',
            at: { block: blockIndex, rule: ruleIndex },
          });
        }
      });
    });
  }

  return {
    compiled: problems.length === 0 ? { source: policy, kinds } : null,
    problems,
  };
}
