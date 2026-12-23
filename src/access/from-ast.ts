/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an `access { }` declaration, read into a policy (ADR-015 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The one reading of the grammar's access nodes. The analyzer, the inheritance
 * resolution, the runtime and every target call it, so a construct cannot mean
 * one thing to `pcl check` and another to the process that enforces it.
 *
 * What it refuses itself is what only the syntax tree can see — a kind that is
 * not in the vocabulary, a setting in the wrong block, an operand of the wrong
 * shape. Everything decidable on the policy (operands that do not canonicalise,
 * regex fences, resolvers, duplicate names, unreachable allows) is
 * `./compile`'s, located by position and mapped back to a span here.
 *
 * @module @pcl/access/from-ast
 */

import type * as AST from '../ast';
import type { Span } from '../types';
import { VERIFIER_ID_PATTERN } from '../types';
import type { AccessLocation, AccessProblemCode } from './compile';
import type {
  AccessClause,
  AccessKindPolicy,
  AccessPolicy,
  AccessRule,
  AccessSubject,
  PortItem,
} from './policy';
import { positionalRuleName } from './policy';
import {
  PATH_CASES,
  PATH_PLATFORMS,
  RESOURCE_KINDS,
  SETTINGS_BY_KIND,
  SUBJECT_STAGES,
  type AccessPredicate,
  type PathCase,
  type PathMode,
  type PathPlatform,
  type ResourceKind,
} from './vocabulary';

export interface SpannedAccessProblem {
  readonly code: AccessProblemCode;
  readonly message: string;
  readonly suggestion?: string;
  readonly span: Span;
}

export interface AccessFromAst {
  readonly policy: AccessPolicy;
  /** What the tree alone shows to be wrong. */
  readonly problems: readonly SpannedAccessProblem[];
  /** The span a policy position was written at, for `./compile`'s problems. */
  spanOf(at: AccessLocation): Span;
}

interface RuleSpans {
  readonly rule: Span;
  readonly clauses: readonly Span[];
  readonly name: Span | null;
  readonly mode: Span | null;
}

interface BlockSpans {
  readonly block: Span;
  readonly settings: ReadonlyMap<string, Span>;
  readonly rules: readonly RuleSpans[];
}

function operandSpan(clause: AST.AccessClauseDeclaration): Span {
  return clause.operand?.span ?? clause.span;
}

/** Reads one clause's operand in the shape its predicate takes. */
function readClause(
  kind: ResourceKind,
  clause: AST.AccessClauseDeclaration,
  problem: (message: string, span: Span, suggestion?: string) => void
): AccessClause | null {
  const op = clause.predicate.name as AccessPredicate;
  const operand = clause.operand;

  const asString = (): string | null => {
    if (operand?.kind === 'StringLiteral') return operand.value;
    problem(`${op} takes a string`, operandSpan(clause), `${op} "…"`);
    return null;
  };

  const listItems = ():
    | readonly (
        | AST.StringLiteral
        | AST.NumberLiteral
        | AST.AccessRangeOperand
      )[]
    | null => {
    if (operand?.kind === 'AccessListOperand') return operand.items;
    problem(`${op} takes a list`, operandSpan(clause), `${op} [ … ]`);
    return null;
  };

  switch (op) {
    case 'exact':
    case 'under':
    case 'prefix':
    case 'suffix':
    case 'glob':
    case 'matches':
    case 'host':
    case 'cidr': {
      const value = asString();
      return value === null ? null : { op, value };
    }

    case 'one_of': {
      const items = listItems();
      if (items === null) return null;
      const values: (string | number)[] = [];
      for (const item of items) {
        if (
          kind === 'port'
            ? item.kind !== 'NumberLiteral'
            : item.kind !== 'StringLiteral'
        ) {
          problem(
            kind === 'port'
              ? 'a port one_of lists numbers'
              : `a ${kind} one_of lists strings`,
            item.span
          );
          return null;
        }
        values.push((item as AST.StringLiteral | AST.NumberLiteral).value);
      }
      return { op, values };
    }

    case 'scheme': {
      const items = listItems();
      if (items === null) return null;
      const values: string[] = [];
      for (const item of items) {
        if (item.kind !== 'StringLiteral') {
          problem('scheme lists strings', item.span, 'scheme ["https"]');
          return null;
        }
        values.push(item.value);
      }
      return { op, values };
    }

    case 'port': {
      const raw =
        operand?.kind === 'AccessListOperand'
          ? operand.items
          : operand !== null &&
              (operand.kind === 'NumberLiteral' ||
                operand.kind === 'AccessRangeOperand')
            ? [operand]
            : null;
      if (raw === null) {
        problem(
          'port takes a list of ports and ranges',
          operandSpan(clause),
          'port [443, 8000..8080]'
        );
        return null;
      }
      const values: PortItem[] = [];
      for (const item of raw) {
        if (item.kind === 'NumberLiteral') values.push(item.value);
        else if (item.kind === 'AccessRangeOperand') {
          values.push({ min: item.min.value, max: item.max.value });
        } else {
          problem('port lists numbers and ranges', item.span);
          return null;
        }
      }
      return { op, values };
    }

    case 'range': {
      if (operand?.kind !== 'AccessRangeOperand') {
        problem(
          'range takes low..high',
          operandSpan(clause),
          'range 1024..65535'
        );
        return null;
      }
      return { op, min: operand.min.value, max: operand.max.value };
    }

    case 'private_networks':
      if (operand !== null) {
        problem('private_networks takes no operand', operand.span);
        return null;
      }
      return { op };
  }
}

/**
 * Reads an `access { }` declaration. `from` attributes the policy to an
 * ancestor when inheritance reads a parent's block.
 */
export function accessPolicyFromDeclaration(
  decl: AST.PersonaAccessDeclaration,
  from: string | null = null
): AccessFromAst {
  const problems: SpannedAccessProblem[] = [];
  const problem =
    (code: AccessProblemCode) =>
    (message: string, span: Span, suggestion?: string): void => {
      problems.push({
        code,
        message,
        span,
        ...(suggestion ? { suggestion } : {}),
      });
    };
  const malformed = problem('malformed');

  const kinds: AccessKindPolicy[] = [];
  const spans: BlockSpans[] = [];

  for (const block of decl.blocks) {
    const word = block.resource.name;
    if (!(RESOURCE_KINDS as readonly string[]).includes(word)) {
      malformed(
        `"${word}" is not a resource kind`,
        block.resource.span,
        `An access block governs: ${RESOURCE_KINDS.join(', ')}`
      );
      continue;
    }
    const kind = word as ResourceKind;

    if (kind !== 'resource' && block.namespace !== null) {
      malformed(
        `${kind} takes no namespace — only resource K { … } does`,
        block.namespace.span
      );
    }

    let platform: PathPlatform | null = null;
    let pathCase: PathCase = 'sensitive';
    let vocabulary: string[] | null = null;
    const settingSpans = new Map<string, Span>();

    for (const setting of block.settings) {
      const name = setting.name.name;
      if (!SETTINGS_BY_KIND[kind].includes(name)) {
        malformed(
          `"${name}" is not a setting of the ${kind} block`,
          setting.name.span,
          SETTINGS_BY_KIND[kind].length > 0
            ? `The ${kind} block takes: ${SETTINGS_BY_KIND[kind].join(', ')}, then allow and deny rules`
            : `The ${kind} block takes allow and deny rules only`
        );
        continue;
      }
      if (settingSpans.has(name)) {
        malformed(`"${name}" is set twice`, setting.span);
        continue;
      }
      settingSpans.set(name, setting.span);

      const value = setting.value;
      if (name === 'vocabulary') {
        if (!Array.isArray(value)) {
          malformed(
            'vocabulary is a list of labels',
            setting.span,
            'vocabulary ["billing", "security"]'
          );
          continue;
        }
        vocabulary = (value as readonly AST.StringLiteral[]).map((item) =>
          item.value.normalize('NFC')
        );
        continue;
      }
      if (Array.isArray(value)) {
        malformed(`${name} takes a word`, setting.span);
        continue;
      }
      const word = (value as AST.Identifier).name;
      if (name === 'platform') {
        if (!(PATH_PLATFORMS as readonly string[]).includes(word)) {
          malformed(
            `platform "${word}" is not one of ${PATH_PLATFORMS.join(', ')}`,
            (value as AST.Identifier).span
          );
          continue;
        }
        platform = word as PathPlatform;
      } else if (name === 'path_case') {
        if (!(PATH_CASES as readonly string[]).includes(word)) {
          malformed(
            `path_case "${word}" is not one of ${PATH_CASES.join(', ')}`,
            (value as AST.Identifier).span
          );
          continue;
        }
        pathCase = word as PathCase;
      }
    }

    const namespace =
      kind === 'resource' ? (block.namespace?.name ?? null) : null;
    const rules: AccessRule[] = [];
    const ruleSpans: RuleSpans[] = [];
    const counts = { allow: 0, deny: 0 };

    for (const rule of block.rules) {
      const position = counts[rule.effect]++;
      const clauses: AccessClause[] = [];
      const clauseSpans: Span[] = [];
      let complete = true;
      const predicates = new Set<string>();
      for (const clause of rule.clauses) {
        // One predicate once per rule: a rule is a conjunction, and two of one
        // predicate is either redundant or unsatisfiable — never what was
        // meant. It is also what keeps a rule writable as a document mapping.
        if (predicates.has(clause.predicate.name)) {
          malformed(
            `the rule names ${clause.predicate.name} twice`,
            clause.predicate.span,
            clause.predicate.name === 'host' ||
              clause.predicate.name === 'exact'
              ? `Several values are one_of [ … ], or one rule each`
              : 'Write one rule per alternative: rules are alternatives, clauses are conjoined'
          );
          complete = false;
          continue;
        }
        predicates.add(clause.predicate.name);
        const read = readClause(kind, clause, malformed);
        if (read === null) {
          complete = false;
          continue;
        }
        clauses.push(read);
        clauseSpans.push(clause.span);
      }
      if (!complete) continue;

      if (
        rule.resolver !== null &&
        !VERIFIER_ID_PATTERN.test(rule.resolver.value)
      ) {
        malformed(
          `"${rule.resolver.value}" is not a resolver identifier`,
          rule.resolver.span,
          'Lowercase segments separated by "." or "-", e.g. "fs.realpath-inside-root" — an identifier the host registers, never a path or a command'
        );
        continue;
      }

      rules.push({
        // An ancestor's unnamed rule is qualified by the ancestor, so it
        // stays distinct from the child's own `path.deny#1`.
        name:
          rule.name?.name ??
          `${from !== null ? `${from}:` : ''}${positionalRuleName(kind, namespace, rule.effect, position)}`,
        named: rule.name !== null,
        effect: rule.effect,
        mode: (rule.mode?.name as PathMode | undefined) ?? null,
        clauses,
        resolver: rule.resolver?.value ?? null,
        from,
      });
      ruleSpans.push({
        rule: rule.span,
        clauses: clauseSpans,
        name: rule.name?.span ?? null,
        mode: rule.mode?.span ?? null,
      });
    }

    kinds.push({
      kind,
      namespace,
      platform,
      pathCase,
      vocabulary,
      rules,
      from,
    });
    spans.push({ block: block.span, settings: settingSpans, rules: ruleSpans });
  }

  const subjects: AccessSubject[] = [];
  for (const subject of decl.subjects) {
    if (!(SUBJECT_STAGES as readonly string[]).includes(subject.stage.name)) {
      malformed(
        `a subject is verified ${SUBJECT_STAGES.join(', ')}, not "${subject.stage.name}"`,
        subject.stage.span,
        'An output check is a verify { } contract; a subject is decided on the request, before any provider call'
      );
      continue;
    }
    if (!VERIFIER_ID_PATTERN.test(subject.verifier.value)) {
      malformed(
        `"${subject.verifier.value}" is not a verifier identifier`,
        subject.verifier.span
      );
      continue;
    }
    subjects.push({ verifier: subject.verifier.value, from });
  }

  const policy: AccessPolicy = {
    kinds,
    subjects,
    auditValues: decl.auditValues?.value ?? false,
  };

  const spanOf = (at: AccessLocation): Span => {
    if (at.block === null) {
      return at.field === 'subject' && decl.subjects[0]
        ? decl.subjects[0].span
        : decl.span;
    }
    const block = spans[at.block];
    if (!block) return decl.span;
    if (at.rule === undefined) {
      return (
        (at.field ? block.settings.get(at.field) : undefined) ?? block.block
      );
    }
    const rule = block.rules[at.rule];
    if (!rule) return block.block;
    if (at.clause !== undefined) return rule.clauses[at.clause] ?? rule.rule;
    if (at.field === 'name') return rule.name ?? rule.rule;
    if (at.field === 'mode') return rule.mode ?? rule.rule;
    return rule.rule;
  };

  return { policy, problems, spanOf };
}
