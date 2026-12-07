/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading `approval:` from a document (ADR-031, ADR-038, ADR-006)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The exact inverse of `approvalToPlain` in `./writer`, so write → read → write
 * is a fixed point on YAML, JSON and Markdown frontmatter alike:
 *
 * ```yaml
 * approval:
 *   default_within: 15m
 *   role: release-manager
 *   entries:
 *     - { capability: Deploy, within: 5m }
 *     - { capability: Notify, agent: SafetyReviewer }
 *     - { capability: Search, requester: true }
 *     - { rule: prod_write }
 *     - { handover: gaining }
 * ```
 *
 * A decider is one of `role: <name>`, `agent: <Persona>`, `requester: true`,
 * on the block or on an entry — at most one in each place.
 *
 * It builds the nodes the grammar builds and leaves every vocabulary decision
 * to the analyzer (`src/compose/approval.ts`); it refuses only what the
 * document shape shows — a value of the wrong JSON type, an unknown key, two
 * deciders in one place.
 *
 * @module @pcl/loader/approval-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';

type Report = (
  code: ErrorCodeType,
  message: string,
  span: Span,
  suggestion?: string
) => void;

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/** The entry keys that name what is gated — the analyzer checks the rest. */
const ENTRY_KINDS = ['capability', 'rule', 'handover'];

/** The keys that name who decides (ADR-038). */
const DECIDER_KEYS = ['role', 'agent', 'requester'];

function invalid(
  report: Report,
  label: string,
  expected: string,
  value: DocValue
): void {
  report(
    ErrorCode.PARSE_INVALID_FIELD_TYPE,
    `"${label}" must be ${expected}`,
    value.span,
    'approval: { default_within: 15m, role: release-manager, entries: [ { capability: Deploy } ] }'
  );
}

function durationOf(
  report: Report,
  label: string,
  value: DocValue
): AST.DurationLiteral | null {
  const text =
    value.kind === 'scalar' && typeof value.value === 'string'
      ? DURATION.exec(value.value.trim())
      : null;
  if (text === null) {
    invalid(report, label, 'a duration such as "15m"', value);
    return null;
  }
  return {
    kind: 'DurationLiteral',
    value: Number(text[1]),
    unit: text[2] as 'ms' | 's' | 'm' | 'h' | 'd',
    span: value.span,
  };
}

/** `role: x`, `agent: P` or `requester: true`, as the node the grammar builds. */
function deciderOf(
  report: Report,
  label: string,
  key: string,
  value: DocValue,
  keySpan: Span
): AST.ApprovalDecider | null {
  if (key === 'requester') {
    if (value.kind !== 'scalar' || value.value !== true) {
      invalid(
        report,
        label,
        'true — the human driving the session confirms',
        value
      );
      return null;
    }
    return { kind: 'ApprovalRequester', span: keySpan };
  }
  if (value.kind !== 'scalar' || typeof value.value !== 'string') {
    invalid(
      report,
      label,
      key === 'agent'
        ? 'the name of the persona that decides, such as "SafetyReviewer"'
        : 'a role name, such as "release-manager"',
      value
    );
    return null;
  }
  if (key === 'agent') {
    return {
      kind: 'ApprovalAgent',
      persona: word(value.value, value.span),
      span: value.span,
    };
  }
  return {
    kind: 'ApprovalRole',
    value: {
      kind: 'StringLiteral',
      value: value.value,
      raw: JSON.stringify(value.value),
      span: value.span,
    },
    span: value.span,
  };
}

function word(name: string, span: Span): AST.Identifier {
  return { kind: 'Identifier', name, span };
}

/** Reports a second decider in one place; true when `current` is already set. */
function secondDecider(
  report: Report,
  where: string,
  current: AST.ApprovalDecider | null,
  keySpan: Span
): boolean {
  if (current === null) return false;
  report(
    ErrorCode.PARSE_UNKNOWN_FIELD,
    `${where} carries at most one decider (ADR-038)`,
    keySpan,
    'Keep one of role, agent or requester'
  );
  return true;
}

/** `approval:` as the node the grammar builds, or null with the problem reported. */
export function buildApprovalDeclaration(
  value: DocValue,
  report: Report
): AST.PersonaApprovalDeclaration | null {
  if (value.kind !== 'map') {
    invalid(report, 'approval', 'a mapping', value);
    return null;
  }
  const root: DocMap = value;
  let defaultWithin: AST.DurationLiteral | null = null;
  let decider: AST.ApprovalDecider | null = null;
  const entries: AST.ApprovalEntry[] = [];

  for (const item of root.entries) {
    if (DECIDER_KEYS.includes(item.key)) {
      if (secondDecider(report, 'The approval block', decider, item.keySpan))
        continue;
      decider = deciderOf(
        report,
        `approval.${item.key}`,
        item.key,
        item.value,
        item.keySpan
      );
      continue;
    }
    switch (item.key) {
      case 'default_within':
        defaultWithin = durationOf(
          report,
          'approval.default_within',
          item.value
        );
        break;
      case 'entries': {
        if (item.value.kind !== 'seq') {
          invalid(report, 'approval.entries', 'a list of entries', item.value);
          break;
        }
        for (const raw of item.value.items) {
          const entry = buildEntry(raw, report);
          if (entry !== null) entries.push(entry);
        }
        break;
      }
      default:
        report(
          ErrorCode.PARSE_UNKNOWN_FIELD,
          `Unknown field "${item.key}" in approval`,
          item.keySpan,
          'An approval block has default_within, one of role / agent / requester, and entries'
        );
    }
  }

  return {
    kind: 'PersonaApprovalDeclaration',
    defaultWithin,
    decider,
    entries,
    span: root.span,
  };
}

function buildEntry(value: DocValue, report: Report): AST.ApprovalEntry | null {
  if (value.kind !== 'map') {
    invalid(
      report,
      'approval.entries[]',
      'a mapping such as { capability: Deploy }',
      value
    );
    return null;
  }
  let target: AST.Identifier | null = null;
  let name: AST.Identifier | null = null;
  let within: AST.DurationLiteral | null = null;
  let decider: AST.ApprovalDecider | null = null;

  for (const item of value.entries) {
    if (item.key === 'within') {
      within = durationOf(report, 'approval.entries[].within', item.value);
    } else if (DECIDER_KEYS.includes(item.key)) {
      if (secondDecider(report, 'An approval entry', decider, item.keySpan))
        continue;
      decider = deciderOf(
        report,
        `approval.entries[].${item.key}`,
        item.key,
        item.value,
        item.keySpan
      );
    } else if (target === null) {
      // The kind is the key, as written: `capability`, `rule`, `handover` — or
      // a misspelling the analyzer refuses with its span (E_SEMANTIC_094).
      if (
        item.value.kind !== 'scalar' ||
        typeof item.value.value !== 'string'
      ) {
        invalid(report, `approval.entries[].${item.key}`, 'a name', item.value);
        return null;
      }
      target = word(item.key, item.keySpan);
      name = word(item.value.value, item.value.span);
    } else {
      report(
        ErrorCode.PARSE_UNKNOWN_FIELD,
        `An approval entry names one action; "${item.key}" is a second`,
        item.keySpan,
        `One of ${ENTRY_KINDS.join(', ')} per entry, with within and one of ${DECIDER_KEYS.join(', ')}`
      );
    }
  }
  if (target === null || name === null) {
    invalid(
      report,
      'approval.entries[]',
      `one of ${ENTRY_KINDS.join(', ')}`,
      value
    );
    return null;
  }
  return {
    kind: 'ApprovalEntry',
    target,
    name,
    within,
    decider,
    span: value.span,
  };
}
