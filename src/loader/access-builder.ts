/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading `access:` from a document (ADR-015, ADR-006)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The exact inverse of `accessToPlain` in `./writer`, so write → read → write
 * is a fixed point on YAML, JSON and Markdown frontmatter alike. It builds the
 * same AST nodes the grammar builds and leaves every vocabulary decision to the
 * analyzer — a kind, a setting or a predicate checked here a second time would
 * be a second list to keep in phase with `src/access/vocabulary.ts`. What it
 * refuses is what only the document shape shows: a value of the wrong JSON
 * type, a key no rule spelling has.
 *
 * @module @pcl/loader/access-builder
 */

import type * as AST from '../ast';
import { ACCESS_PREDICATES } from '../access/vocabulary';
import type { ErrorCodeType, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';

type Report = (
  code: ErrorCodeType,
  message: string,
  span: Span,
  suggestion?: string
) => void;

/** Keys of a rule mapping that are not predicates. */
const RULE_META_KEYS = ['effect', 'mode', 'resolve_with', 'as'];

const RANGE = /^(\d+)\.\.(\d+)$/;

function identifier(name: string, span: Span): AST.Identifier {
  return { kind: 'Identifier', name, span };
}

function stringLiteral(value: string, span: Span): AST.StringLiteral {
  return { kind: 'StringLiteral', value, raw: JSON.stringify(value), span };
}

function numberLiteral(value: number, span: Span): AST.NumberLiteral {
  return { kind: 'NumberLiteral', value, raw: String(value), span };
}

function invalid(
  report: Report,
  label: string,
  expected: string,
  value: DocValue,
  suggestion?: string
): void {
  report(
    ErrorCode.PARSE_INVALID_FIELD_TYPE,
    `"${label}" must be ${expected}`,
    value.span,
    suggestion
  );
}

/** One operand: a string, a number, a `"low..high"` range, or a list of them. */
function operandOf(
  predicate: string,
  value: DocValue,
  label: string,
  report: Report
): AST.AccessOperand | null | undefined {
  const ranged = predicate === 'port' || predicate === 'range';

  const item = (
    entry: DocValue
  ): AST.StringLiteral | AST.NumberLiteral | AST.AccessRangeOperand | null => {
    if (entry.kind !== 'scalar') {
      invalid(report, label, 'a string or a number', entry);
      return null;
    }
    if (typeof entry.value === 'number')
      return numberLiteral(entry.value, entry.span);
    if (typeof entry.value === 'string') {
      const range = ranged ? RANGE.exec(entry.value) : null;
      if (range) {
        return {
          kind: 'AccessRangeOperand',
          min: numberLiteral(Number(range[1]), entry.span),
          max: numberLiteral(Number(range[2]), entry.span),
          span: entry.span,
        };
      }
      return stringLiteral(entry.value, entry.span);
    }
    invalid(report, label, 'a string or a number', entry);
    return null;
  };

  if (value.kind === 'scalar' && value.value === true) return null;
  if (value.kind === 'seq') {
    const items: (
      | AST.StringLiteral
      | AST.NumberLiteral
      | AST.AccessRangeOperand
    )[] = [];
    for (const entry of value.items) {
      const read = item(entry);
      if (read === null) return undefined;
      items.push(read);
    }
    return { kind: 'AccessListOperand', items, span: value.span };
  }
  const single = item(value);
  return single === null ? undefined : single;
}

function readRule(
  entry: DocValue,
  label: string,
  report: Report
): AST.AccessRuleDeclaration | null {
  if (entry.kind !== 'map') {
    invalid(
      report,
      label,
      'a mapping',
      entry,
      '{ effect: allow, mode: read, under: "/srv" }'
    );
    return null;
  }

  let effect: 'allow' | 'deny' | null = null;
  let mode: AST.Identifier | null = null;
  let resolver: AST.StringLiteral | null = null;
  let name: AST.Identifier | null = null;
  const clauses: AST.AccessClauseDeclaration[] = [];

  for (const item of entry.entries) {
    const value = item.value;
    switch (item.key) {
      case 'effect':
        if (
          value.kind === 'scalar' &&
          (value.value === 'allow' || value.value === 'deny')
        ) {
          effect = value.value;
        } else {
          invalid(report, `${label}.effect`, 'allow or deny', value);
        }
        continue;
      case 'mode':
        if (value.kind === 'scalar' && typeof value.value === 'string') {
          mode = identifier(value.value, value.span);
        } else {
          invalid(report, `${label}.mode`, 'read or write', value);
        }
        continue;
      case 'resolve_with':
        if (value.kind === 'scalar' && typeof value.value === 'string') {
          resolver = stringLiteral(value.value, value.span);
        } else {
          invalid(
            report,
            `${label}.resolve_with`,
            'a resolver identifier string',
            value
          );
        }
        continue;
      case 'as':
        if (value.kind === 'scalar' && typeof value.value === 'string') {
          name = identifier(value.value, value.span);
        } else {
          invalid(report, `${label}.as`, 'a rule name', value);
        }
        continue;
    }

    if (!(ACCESS_PREDICATES as readonly string[]).includes(item.key)) {
      report(
        ErrorCode.PARSE_UNKNOWN_FIELD,
        `Unknown field "${item.key}" in an access rule`,
        item.keySpan,
        `A rule carries ${RULE_META_KEYS.join(', ')} and the predicates ${ACCESS_PREDICATES.join(', ')}`
      );
      continue;
    }
    const operand = operandOf(item.key, value, `${label}.${item.key}`, report);
    if (operand === undefined) continue;
    clauses.push({
      kind: 'AccessClauseDeclaration',
      predicate: identifier(item.key, item.keySpan),
      operand,
      span: entry.span,
    });
  }

  if (effect === null) {
    invalid(
      report,
      label,
      'a rule with an effect',
      entry,
      'effect: allow, or effect: deny'
    );
    return null;
  }

  return {
    kind: 'AccessRuleDeclaration',
    effect,
    mode,
    clauses,
    resolver,
    name,
    span: entry.span,
  };
}

function readKindBlock(
  resource: AST.Identifier,
  namespace: AST.Identifier | null,
  value: DocValue,
  label: string,
  report: Report
): AST.AccessKindBlock | null {
  if (value.kind !== 'map') {
    invalid(
      report,
      label,
      'a mapping with a "rules" list',
      value,
      `${label}: { rules: [ … ] }`
    );
    return null;
  }

  const settings: AST.AccessSetting[] = [];
  const rules: AST.AccessRuleDeclaration[] = [];

  for (const item of value.entries) {
    if (item.key === 'rules') {
      if (item.value.kind !== 'seq') {
        invalid(report, `${label}.rules`, 'a list of rules', item.value);
        continue;
      }
      item.value.items.forEach((rule, index) => {
        const read = readRule(rule, `${label}.rules[${index}]`, report);
        if (read) rules.push(read);
      });
      continue;
    }

    // Any other key is a setting, exactly as in the grammar: whether it is a
    // setting **of this kind** is the analyzer's decision (E_SEMANTIC_100).
    const setting = item.value;
    let settingValue: AST.Identifier | readonly AST.StringLiteral[];
    if (setting.kind === 'scalar' && typeof setting.value === 'string') {
      settingValue = identifier(setting.value, setting.span);
    } else if (setting.kind === 'seq') {
      const items: AST.StringLiteral[] = [];
      for (const entry of setting.items) {
        if (entry.kind === 'scalar' && typeof entry.value === 'string') {
          items.push(stringLiteral(entry.value, entry.span));
        } else {
          invalid(report, `${label}.${item.key}`, 'a list of strings', entry);
        }
      }
      settingValue = items;
    } else {
      invalid(
        report,
        `${label}.${item.key}`,
        'a word or a list of strings',
        setting
      );
      continue;
    }
    settings.push({
      kind: 'AccessSetting',
      name: identifier(item.key, item.keySpan),
      value: settingValue,
      span: item.keySpan,
    });
  }

  return {
    kind: 'AccessKindBlock',
    resource,
    namespace,
    settings,
    rules,
    span: value.span,
  };
}

/** Reads `access:` into the node the grammar produces, or null when unreadable. */
export function buildAccessDeclaration(
  value: DocValue,
  report: Report
): AST.PersonaAccessDeclaration | null {
  if (value.kind !== 'map') {
    invalid(
      report,
      'access',
      'a mapping of resource kinds',
      value,
      'access: { path: { platform: posix, rules: [ … ] } }'
    );
    return null;
  }
  const root: DocMap = value;
  const blocks: AST.AccessKindBlock[] = [];
  const subjects: AST.AccessSubjectDeclaration[] = [];
  let auditValues: AST.BooleanLiteral | null = null;

  for (const item of root.entries) {
    if (item.key === 'audit_values') {
      if (
        item.value.kind === 'scalar' &&
        typeof item.value.value === 'boolean'
      ) {
        auditValues = {
          kind: 'BooleanLiteral',
          value: item.value.value,
          span: item.value.span,
        };
      } else {
        invalid(report, 'access.audit_values', 'true or false', item.value);
      }
      continue;
    }

    if (item.key === 'subject') {
      // A list, always — even of one: the writer emits a list, and one
      // spelling per arity is what keeps a document comparable (ADR-023).
      if (item.value.kind !== 'seq') {
        invalid(
          report,
          'access.subject',
          'a list of { verified_by, stage }',
          item.value,
          'subject: [{ verified_by: "scope.in-domain", stage: on_request }]'
        );
        continue;
      }
      for (const entry of item.value.items) {
        if (entry.kind !== 'map') {
          invalid(
            report,
            'access.subject',
            'a mapping { verified_by, stage }',
            entry
          );
          continue;
        }
        const verifier = entry.entries.find(
          (e) => e.key === 'verified_by'
        )?.value;
        const stage = entry.entries.find((e) => e.key === 'stage')?.value;
        for (const extra of entry.entries) {
          if (extra.key !== 'verified_by' && extra.key !== 'stage') {
            report(
              ErrorCode.PARSE_UNKNOWN_FIELD,
              `Unknown field "${extra.key}" in a subject`,
              extra.keySpan,
              'Known fields: verified_by, stage'
            );
          }
        }
        if (
          verifier?.kind !== 'scalar' ||
          typeof verifier.value !== 'string' ||
          stage?.kind !== 'scalar' ||
          typeof stage.value !== 'string'
        ) {
          invalid(
            report,
            'access.subject',
            'a mapping { verified_by: "<verifier.id>", stage: on_request }',
            entry
          );
          continue;
        }
        subjects.push({
          kind: 'AccessSubjectDeclaration',
          verifier: stringLiteral(verifier.value, verifier.span),
          stage: identifier(stage.value, stage.span),
          span: entry.span,
        });
      }
      continue;
    }

    if (item.key === 'resource') {
      if (item.value.kind !== 'map') {
        invalid(
          report,
          'access.resource',
          'a mapping of namespaces',
          item.value,
          'resource: { ticket: { rules: [ … ] } }'
        );
        continue;
      }
      for (const space of item.value.entries) {
        const block = readKindBlock(
          identifier('resource', item.keySpan),
          identifier(space.key, space.keySpan),
          space.value,
          `access.resource.${space.key}`,
          report
        );
        if (block) blocks.push(block);
      }
      continue;
    }

    // Any other key is a kind, as in the grammar; the analyzer owns the list.
    const block = readKindBlock(
      identifier(item.key, item.keySpan),
      null,
      item.value,
      `access.${item.key}`,
      report
    );
    if (block) blocks.push(block);
  }

  return {
    kind: 'PersonaAccessDeclaration',
    blocks,
    subjects,
    auditValues,
    span: root.span,
  };
}
