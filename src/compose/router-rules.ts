/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What makes a router rule unusable (ADR-018, ADR-076 C2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The **one** reading of "is this rule something a router may dispatch on".
 * Two consumers ask it and neither decides it on its own:
 *
 * - the analyzer, which names each fault with its span and code
 *   (`E_SEMANTIC_049`, `E_SEMANTIC_051`);
 * - `Runtime.load`, which refuses the router whole on the first fault, for a
 *   `.pcl` that skipped analysis, a document read by `parseSource`, or an AST
 *   built by hand. A rule with no predicate matches every request, and a
 *   rule whose predicate fell away under a parse error used to be exactly
 *   that — the router sent everything to it (ADR-076 F1).
 *
 * Pure: it reads the declaration and the closed vocabularies, nothing else.
 *
 * @module pcl/compose/router-rules
 */

import type * as AST from '../ast';
import { MESSAGE_PRIORITIES } from '../types';

/** The fields a request carries and something fills (ADR-018 D2). */
export const ROUTING_FIELDS = ['topic', 'tags', 'priority'] as const;

/**
 * Why one predicate cannot be dispatched on, checked in this order: a field
 * the router does not read is named before anything about its values, so
 * `confidence_threshold: 0.8` reads "not a routing field", never "no value".
 */
export type RouterPredicateFault =
  | 'unknown-field'
  | 'unroutable-value'
  | 'no-value'
  | 'unknown-priority';

/** Why one rule cannot be dispatched on, before its predicates are read. */
export type RouterRuleShapeFault = 'no-target' | 'no-predicate';

export type RouterRuleFault = RouterRuleShapeFault | RouterPredicateFault;

/** One fault of a router, where it is. */
export interface RouterRuleFinding {
  /** The rule's index, from 0. */
  readonly rule: number;
  readonly fault: RouterRuleFault;
  readonly span: AST.RouterRule['span'];
}

function isRoutingField(name: unknown): boolean {
  return (ROUTING_FIELDS as readonly unknown[]).includes(name);
}

/**
 * The first fault of a predicate, or null when the router may read it.
 *
 * A value that is not a string — a number in a hand-built AST, or anything
 * the parser kept by nature in `unroutable` — is unroutable: it is never
 * converted to the text it would print as.
 */
export function routerPredicateFault(
  predicate: AST.RouterPredicate
): RouterPredicateFault | null {
  if (!isRoutingField(predicate.field.name)) return 'unknown-field';
  const values: readonly AST.RouterPredicateValue[] = Array.isArray(
    predicate.values
  )
    ? predicate.values
    : [];
  if (
    (predicate.unroutable?.length ?? 0) > 0 ||
    values.some((value) => typeof value.value !== 'string')
  ) {
    return 'unroutable-value';
  }
  if (values.length === 0) return 'no-value';
  if (
    predicate.field.name === 'priority' &&
    values.some(
      (value) =>
        !(MESSAGE_PRIORITIES as readonly string[]).includes(value.value)
    )
  ) {
    return 'unknown-priority';
  }
  return null;
}

/**
 * A rule that names no target, or constrains nothing (`E_SEMANTIC_049`) —
 * both, when it does neither.
 */
export function routerRuleShapeFaults(
  rule: AST.RouterRule
): RouterRuleShapeFault[] {
  const faults: RouterRuleShapeFault[] = [];
  if (!rule.route) faults.push('no-target');
  if (!Array.isArray(rule.predicates) || rule.predicates.length === 0) {
    faults.push('no-predicate');
  }
  return faults;
}

/** Every fault of every rule of a router, in rule order. */
export function routerRuleFaults(
  declaration: AST.RouterDeclaration
): RouterRuleFinding[] {
  const found: RouterRuleFinding[] = [];
  const rules: readonly AST.RouterRule[] = Array.isArray(declaration.rules)
    ? declaration.rules
    : [];
  for (const [index, rule] of rules.entries()) {
    for (const fault of routerRuleShapeFaults(rule)) {
      found.push({ rule: index, fault, span: rule.span });
    }
    const predicates: readonly AST.RouterPredicate[] = Array.isArray(
      rule.predicates
    )
      ? rule.predicates
      : [];
    for (const predicate of predicates) {
      const fault = routerPredicateFault(predicate);
      if (fault !== null) {
        found.push({ rule: index, fault, span: predicate.span });
      }
    }
  }
  return found;
}

/**
 * The refusal `Runtime.load` throws, in fixed words: which rule, why, and the
 * code the analyzer reports it under. Nothing written in the rule is copied
 * into it — not a field name, not a value (ADR-076 C5).
 */
export function routerRuleFaultMessage(
  router: string,
  finding: RouterRuleFinding
): string {
  const rule = `Router "${router}" rule ${finding.rule + 1}`;
  switch (finding.fault) {
    case 'no-target':
      return `${rule} names no target (E_SEMANTIC_049): add route: <Persona>`;
    case 'no-predicate':
      return `${rule} has no predicate, so it would match every request (E_SEMANTIC_049): an unconditional rule is the router's fallback`;
    case 'unknown-field':
      return `${rule} constrains a field the router does not read (E_SEMANTIC_051): a rule constrains topic, tags or priority`;
    case 'unroutable-value':
      return `${rule} gives a routing field a value that is not a word or a string (E_SEMANTIC_051): nothing converts it into one`;
    case 'no-value':
      return `${rule} constrains a field with no value, so it matches nothing (E_SEMANTIC_049)`;
    case 'unknown-priority':
      return `${rule} constrains priority with a value outside ${MESSAGE_PRIORITIES.join(', ')} (E_SEMANTIC_051)`;
  }
}
