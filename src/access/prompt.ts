/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a persona is told, and what `explain` prints (ADR-015 D7, D9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * In **one** place because `pcl compile --target prompt` and the runtime must
 * say the same thing: a compiled prompt that described rules the runtime does
 * not enforce — or stayed silent about ones it does — would describe a persona
 * nobody is running (the `buildCapabilityPrompt` rationale, ADR-013).
 *
 * The wording keeps the three classes of right apart (ADR-005 D7): a rule is
 * stated as **enforced before the capability runs**; a bound subject as
 * **refused before it reaches you**. Nothing here is worded as guidance,
 * because nothing here is.
 *
 * @module @pcl/access/prompt
 */

import type { AccessPolicy, AccessRule } from './policy';
import { describeClause, kindLabel } from './policy';

function ruleSentence(rule: AccessRule): string {
  const clauses = rule.clauses.map(describeClause).join(' ');
  const mode = rule.mode !== null ? ` ${rule.mode}` : '';
  const resolver =
    rule.resolver !== null ? `, also checked by ${rule.resolver}` : '';
  const name = rule.named ? ` (${rule.name})` : '';
  return `${rule.effect}${mode} ${clauses}${resolver}${name}`;
}

/**
 * The prompt section of a persona's access policy, or `''` when it declares
 * none. Deny rules are listed first because they are decided first.
 *
 * `rules` is false when the persona is offered no capability: the rules
 * govern capability arguments, and describing them to a model that can call
 * nothing would be instructions about a tool it does not have. The request
 * scope is stated either way — it applies to every request.
 */
export function buildAccessPrompt(
  policy: AccessPolicy | null,
  rules: boolean
): string {
  if (policy === null) return '';
  const lines: string[] = [];

  if (rules && policy.kinds.length > 0) {
    lines.push(
      'Resource access is enforced before a capability runs: an argument outside these rules is refused, and the refusal names the rule that decided.'
    );
    for (const block of policy.kinds) {
      const settings = [
        ...(block.platform !== null ? [block.platform] : []),
        ...(block.kind === 'path' && block.pathCase === 'insensitive'
          ? ['case-insensitive']
          : []),
        ...(block.vocabulary !== null
          ? [`vocabulary: ${block.vocabulary.join(', ')}`]
          : []),
      ];
      const ordered = [
        ...block.rules.filter((rule) => rule.effect === 'deny'),
        ...block.rules.filter((rule) => rule.effect === 'allow'),
      ];
      lines.push(
        `- ${kindLabel(block.kind, block.namespace)}${settings.length > 0 ? ` (${settings.join('; ')})` : ''}: ${
          ordered.length > 0
            ? ordered.map(ruleSentence).join('; ')
            : 'nothing is allowed'
        }`
      );
    }
    lines.push(
      'A kind of resource not listed here is refused, and so is anything no allow rule covers.'
    );
  }

  const scope = policy.kinds.find(
    (block) => block.kind === 'topic'
  )?.vocabulary;
  if (policy.subjects.length > 0) {
    lines.push(
      `Requests outside this scope are refused before they reach you${scope ? `: ${scope.join(', ')}` : ''}.`
    );
  }

  return lines.join('\n');
}

/** One row of the effective access surface, as `pcl explain` prints it. */
export interface AccessSurfaceRow {
  readonly kind: string;
  readonly rule: string;
  readonly effect: 'allow' | 'deny';
  readonly mode: string;
  readonly predicate: string;
  readonly resolver: string;
  /** `own`, or `inherited from P`. */
  readonly origin: string;
}

/**
 * The effective access surface as a table (the UI/UX condition of ADR-015):
 * kind, rule, predicate, resolver, origin — denies first, as decided.
 */
export function describeAccessSurface(
  policy: AccessPolicy | null
): readonly AccessSurfaceRow[] {
  if (policy === null) return [];
  const rows: AccessSurfaceRow[] = [];
  for (const block of policy.kinds) {
    const ordered = [
      ...block.rules.filter((rule) => rule.effect === 'deny'),
      ...block.rules.filter((rule) => rule.effect === 'allow'),
    ];
    for (const rule of ordered) {
      rows.push({
        kind: kindLabel(block.kind, block.namespace),
        rule: rule.name,
        effect: rule.effect,
        mode: rule.mode ?? (block.kind === 'path' ? 'read, write' : '-'),
        predicate: rule.clauses.map(describeClause).join(' '),
        resolver: rule.resolver ?? '-',
        origin: rule.from === null ? 'own' : `inherited from ${rule.from}`,
      });
    }
  }
  return rows;
}
