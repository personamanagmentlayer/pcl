/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inherited access boundary only narrows (ADR-015 D8, ADR-010 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `narrowAccessPolicy`, beside `narrowToolPolicy`: deny rules **union**, allow
 * rules **intersect geometrically**. A child's `under "/srv/project/out"` is
 * accepted under a parent's `under "/srv/project"`; `under "/srv"` is refused
 * as a widened rule, naming both rules and both personas. Refused, never
 * quietly intersected: a persona that runs with less than its file states is
 * the silent degradation this language refuses everywhere.
 *
 * Containment is `ruleContains` — the one relation `E_SEMANTIC_067` and
 * ADR-016's rights delta also read. A `matches` rule is accepted under a parent
 * only when the pattern is textually identical: regex containment is refused,
 * not approximated.
 *
 * @module @pcl/access/narrow
 */

import { compileClause, ruleContains, type CompiledRule } from './predicate';
import type {
  AccessKindPolicy,
  AccessPolicy,
  AccessRule,
  AccessSubject,
} from './policy';
import { kindLabel } from './policy';

/** Why a child's access block was refused against its ancestor's. */
export interface WidenedAccess {
  readonly kind: string;
  /** The child's rule, or null when the problem is a block setting. */
  readonly rule: string | null;
  /** The ancestor rule it was compared with, when one exists. */
  readonly parentRule: string | null;
  readonly parent: string;
  readonly reason:
    | 'outside-every-parent-rule'
    | 'undecided'
    | 'resolver-dropped'
    | 'kind-not-granted'
    | 'setting-mismatch'
    | 'vocabulary-widened'
    | 'audit-values';
  readonly detail: string;
}

export interface NarrowedAccess {
  readonly policy: AccessPolicy | null;
  readonly problems: readonly WidenedAccess[];
}

/** Rules compiled for comparison; an uncompilable rule is reported elsewhere. */
function compileRules(block: AccessKindPolicy): CompiledRule[] | null {
  const out: CompiledRule[] = [];
  for (const rule of block.rules) {
    const clauses = [];
    for (const clause of rule.clauses) {
      const compiled = compileClause(block, clause);
      if (!compiled.ok) return null;
      clauses.push(compiled.clause);
    }
    out.push({ rule, clauses });
  }
  return out;
}

function inherit<T extends { readonly from: string | null }>(
  item: T,
  parent: string
): T {
  return item.from === null ? { ...item, from: parent } : item;
}

/**
 * A rule as the child carries it: attributed to the ancestor, and — when it
 * has only a positional name — qualified by it, so `Base:path.deny#1` and the
 * child's own `path.deny#1` stay two rules in a refusal and in the audit trail.
 */
function inheritRule(rule: AccessRule, parent: string): AccessRule {
  if (rule.from !== null) return rule;
  return {
    ...rule,
    from: parent,
    name: rule.named ? rule.name : `${parent}:${rule.name}`,
  };
}

function inheritBlock(
  block: AccessKindPolicy,
  parent: string
): AccessKindPolicy {
  return {
    ...inherit(block, parent),
    rules: block.rules.map((rule) => inheritRule(rule, parent)),
  };
}

/**
 * Merges a parent's access policy under a child's, narrowing only.
 *
 * - No parent policy: the child's stands — the parent made no claim.
 * - No child policy: the parent's, attributed to it.
 * - A kind only the parent governs: inherited whole.
 * - A kind only the child governs: refused if it allows anything — inside a
 *   declared policy, a kind with no block is refused, so allowing it widens.
 * - A kind both govern: the settings must agree; denies union; every child
 *   allow must lie inside a parent allow carrying the same resolver, and the
 *   child's allows then **replace** the parent's — narrower by construction.
 * - Subjects union; `audit_values` cannot be turned on under a parent that
 *   keeps values out of its audit trail.
 */
export function narrowAccessPolicy(
  child: AccessPolicy | null,
  parent: AccessPolicy | null,
  parentName: string
): NarrowedAccess {
  if (parent === null) return { policy: child, problems: [] };
  if (child === null) {
    return {
      policy: {
        kinds: parent.kinds.map((block) => inheritBlock(block, parentName)),
        subjects: parent.subjects.map((subject) =>
          inherit(subject, parentName)
        ),
        auditValues: parent.auditValues,
      },
      problems: [],
    };
  }

  const problems: WidenedAccess[] = [];
  const kinds: AccessKindPolicy[] = [];

  const sameKind = (a: AccessKindPolicy, b: AccessKindPolicy) =>
    a.kind === b.kind && a.namespace === b.namespace;

  for (const parentBlock of parent.kinds) {
    if (!child.kinds.some((block) => sameKind(block, parentBlock))) {
      kinds.push(inheritBlock(parentBlock, parentName));
    }
  }

  for (const childBlock of child.kinds) {
    const label = kindLabel(childBlock.kind, childBlock.namespace);
    const parentBlock = parent.kinds.find((block) =>
      sameKind(block, childBlock)
    );

    if (!parentBlock) {
      const allows = childBlock.rules.filter((rule) => rule.effect === 'allow');
      for (const rule of allows) {
        problems.push({
          kind: label,
          rule: rule.name,
          parentRule: null,
          parent: parentName,
          reason: 'kind-not-granted',
          detail: `'${parentName}' declares access with no ${label} block, so it refuses every ${label}`,
        });
      }
      kinds.push(childBlock);
      continue;
    }

    if (
      childBlock.platform !== parentBlock.platform ||
      childBlock.pathCase !== parentBlock.pathCase
    ) {
      problems.push({
        kind: label,
        rule: null,
        parentRule: null,
        parent: parentName,
        reason: 'setting-mismatch',
        detail: `platform/path_case ${childBlock.platform ?? '-'}/${childBlock.pathCase} differs from '${parentName}''s ${parentBlock.platform ?? '-'}/${parentBlock.pathCase} — one value would be read two ways`,
      });
    }

    if (childBlock.vocabulary !== null) {
      const outside = childBlock.vocabulary.filter(
        (label) => !(parentBlock.vocabulary ?? []).includes(label)
      );
      if (outside.length > 0) {
        problems.push({
          kind: label,
          rule: null,
          parentRule: null,
          parent: parentName,
          reason: 'vocabulary-widened',
          detail: `the vocabulary adds ${outside.map((l) => `"${l}"`).join(', ')}, which '${parentName}' would refuse`,
        });
      }
    }

    const parentRules = compileRules(parentBlock);
    const childRules = compileRules(childBlock);
    const childAllows = (childRules ?? []).filter(
      (entry) => entry.rule.effect === 'allow'
    );
    const parentAllows = (parentRules ?? []).filter(
      (entry) => entry.rule.effect === 'allow'
    );

    if (parentRules !== null && childRules !== null) {
      for (const allow of childAllows) {
        let verdict: 'contained' | 'undecided' | 'resolver' | 'outside' =
          'outside';
        let compared: AccessRule | null = null;
        for (const candidate of parentAllows) {
          const contained = ruleContains(candidate, allow);
          if (contained === true) {
            if (
              candidate.rule.resolver !== null &&
              candidate.rule.resolver !== allow.rule.resolver
            ) {
              verdict = 'resolver';
              compared = candidate.rule;
              continue;
            }
            verdict = 'contained';
            compared = candidate.rule;
            break;
          }
          if (contained === 'undecided' && verdict === 'outside') {
            verdict = 'undecided';
            compared = candidate.rule;
          }
        }

        if (verdict === 'contained') continue;
        problems.push({
          kind: label,
          rule: allow.rule.name,
          parentRule: compared?.name ?? null,
          parent: parentName,
          reason:
            verdict === 'undecided'
              ? 'undecided'
              : verdict === 'resolver'
                ? 'resolver-dropped'
                : 'outside-every-parent-rule',
          detail:
            verdict === 'undecided'
              ? `whether it lies inside "${compared?.name}" needs regex containment, which is refused rather than approximated — write the parent's pattern verbatim, or an enumerated rule`
              : verdict === 'resolver'
                ? `"${compared?.name}" requires resolve_with "${compared?.resolver}", which this rule drops`
                : `it is not inside any allow rule of '${parentName}'s ${label} block`,
        });
      }
    }

    // Denies union: the parent's first, attributed, then the child's. Allows:
    // the child's, each of which was just checked to lie inside the parent's.
    const denies = [
      ...parentBlock.rules
        .filter((rule) => rule.effect === 'deny')
        .map((rule) => inheritRule(rule, parentName)),
      ...childBlock.rules.filter((rule) => rule.effect === 'deny'),
    ];
    const allows = childBlock.rules.filter((rule) => rule.effect === 'allow');

    kinds.push({ ...childBlock, rules: [...denies, ...allows] });
  }

  if (child.auditValues && !parent.auditValues) {
    problems.push({
      kind: 'access',
      rule: null,
      parentRule: null,
      parent: parentName,
      reason: 'audit-values',
      detail: `audit_values: true would put values in the audit trail '${parentName}' keeps them out of`,
    });
  }

  const subjects: AccessSubject[] = parent.subjects.map((subject) =>
    inherit(subject, parentName)
  );
  for (const subject of child.subjects) {
    if (!subjects.some((entry) => entry.verifier === subject.verifier)) {
      subjects.push(subject);
    }
  }

  return {
    policy: { kinds, subjects, auditValues: child.auditValues },
    problems,
  };
}
