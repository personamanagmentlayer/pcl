/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an `experiment` read from a program document (ADR-067 D6, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The shape `generateJSON` and `generateYAML` write, read back to the node the
 * grammar produces, so a document is held to exactly the rules a `.pcl` is:
 *
 *   experiments:
 *     Onboarding:
 *       id: Onboarding
 *       assign_by: caller
 *       seed: "2026-12"            # or { template: "${Seed}" } for a constant
 *       arms:
 *         - { name: control, target: WelcomeV1, share: "90%" }
 *         - { name: treatment, target: WelcomeV2, share: "10%" }
 *
 * `arms` is a list, never a map: a canonical JSON sorts a map's keys, and the
 * order a file declares its arms in is the order a reader expects back. A
 * share is the text of the `.pcl` share, read as such — never a number, so
 * `12.5%` is not a float anywhere.
 *
 * @module @pcl/loader/experiment-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';
import { readTemplate } from './named-value-builder';
import { toIdentifier } from './persona-builder';
import { personaReferenceFromText } from './team-builder';

const EXPERIMENT_KEYS: readonly string[] = ['id', 'assign_by', 'seed', 'arms'];
const ARM_KEYS: readonly string[] = ['name', 'target', 'share'];

export interface BuiltExperiment {
  readonly experiment: AST.ExperimentDeclaration | null;
  readonly errors: readonly PCLError[];
}

/** Builds one experiment from a program document's `experiments.<Name>` mapping. */
export function buildExperiment(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltExperiment {
  const errors: PCLError[] = [];
  const error = (
    code: ErrorCodeType,
    message: string,
    span: Span,
    suggestion?: string
  ): void => {
    errors.push({
      code,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  };
  const invalid = (message: string, span: Span, suggestion?: string): void =>
    error(ErrorCode.PARSE_INVALID_FIELD_TYPE, message, span, suggestion);
  const unknown = (
    key: string,
    where: string,
    known: readonly string[],
    span: Span
  ) =>
    error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${key}" in ${where}`,
      span,
      `Known fields: ${known.join(', ')}`
    );

  const identifier = toIdentifier(name);
  if (identifier === null) {
    invalid(
      `"${name}" cannot name an experiment`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { experiment: null, errors };
  }

  let assignBy: AST.Identifier | null = null;
  let seed: AST.Expression | null = null;
  const arms: AST.ExperimentArm[] = [];
  const assignBySpans: Span[] = [];
  const seedSpans: Span[] = [];
  const armsSpans: Span[] = [];

  for (const item of root.entries) {
    const value = item.value;
    switch (item.key) {
      case 'id':
        if (value.kind !== 'scalar' || value.value !== identifier) {
          invalid(
            `"experiments.${identifier}.id" must repeat the key it is written under`,
            value.span,
            `Write id: ${identifier}, or drop it -- the key is the experiment's identity`
          );
        }
        break;

      case 'assign_by': {
        assignBySpans.push(value.span);
        const unit =
          value.kind === 'scalar' && typeof value.value === 'string'
            ? toIdentifier(value.value)
            : null;
        if (unit === null) {
          invalid(
            '"assign_by" must be a word',
            value.span,
            'assign_by: caller'
          );
          break;
        }
        assignBy = { kind: 'Identifier', name: unit, span: value.span };
        break;
      }

      case 'seed':
        seedSpans.push(value.span);
        seed = seedOf(value, errors, invalid);
        break;

      case 'arms':
        armsSpans.push(value.span);
        if (value.kind !== 'seq') {
          invalid(
            '"arms" must be a list of { name, target, share }',
            value.span,
            'arms: [ { name: control, target: WelcomeV1, share: "90%" } ]'
          );
          break;
        }
        for (const [index, armValue] of value.items.entries()) {
          const arm = armOf(armValue, `arms[${index}]`, invalid, unknown);
          if (arm !== null) arms.push(arm);
        }
        break;

      default:
        unknown(
          item.key,
          'an experiment document',
          EXPERIMENT_KEYS,
          item.keySpan
        );
    }
  }

  return {
    experiment: {
      kind: 'ExperimentDeclaration',
      decorators: [],
      modifiers: [],
      id: { kind: 'Identifier', name: identifier, span: nameSpan },
      assignBy,
      seed,
      arms,
      assignBySpans,
      seedSpans,
      armsSpans,
      span: root.span,
    },
    errors,
  };
}

function seedOf(
  value: DocValue,
  errors: PCLError[],
  invalid: (message: string, span: Span, suggestion?: string) => void
): AST.Expression | null {
  if (value.kind === 'scalar' && typeof value.value === 'string') {
    return {
      kind: 'StringLiteral',
      value: value.value,
      raw: JSON.stringify(value.value),
      span: value.span,
    };
  }
  const template = readTemplate(value, 'seed', errors);
  if (template !== null) return template;
  if (value.kind !== 'map') {
    invalid(
      '"seed" must be a string, or { template: "${Name}" } for a constant',
      value.span,
      'seed: "2026-12"'
    );
  }
  return null;
}

function armOf(
  value: DocValue,
  where: string,
  invalid: (message: string, span: Span, suggestion?: string) => void,
  unknown: (
    key: string,
    where: string,
    known: readonly string[],
    span: Span
  ) => void
): AST.ExperimentArm | null {
  if (value.kind !== 'map') {
    invalid(`"${where}" must be a mapping { name, target, share }`, value.span);
    return null;
  }
  for (const entry of value.entries) {
    if (!ARM_KEYS.includes(entry.key)) {
      unknown(entry.key, 'an experiment arm', ARM_KEYS, entry.keySpan);
    }
  }
  const field = (key: string) => value.entries.find((e) => e.key === key);
  const nameEntry = field('name');
  const targetEntry = field('target');
  const shareEntry = field('share');
  const nameText =
    nameEntry?.value.kind === 'scalar' &&
    typeof nameEntry.value.value === 'string'
      ? toIdentifier(nameEntry.value.value)
      : null;
  if (nameEntry === undefined || nameText === null) {
    invalid(
      `"${where}.name" must name the arm`,
      nameEntry?.value.span ?? value.span
    );
    return null;
  }
  if (
    targetEntry === undefined ||
    targetEntry.value.kind !== 'scalar' ||
    typeof targetEntry.value.value !== 'string'
  ) {
    invalid(
      `"${where}.target" must name a persona or a team`,
      targetEntry?.value.span ?? value.span
    );
    return null;
  }
  const target = personaReferenceFromText(
    targetEntry.value.value,
    targetEntry.value.span,
    invalid
  );
  if (target === null) return null;

  let share: AST.ExperimentShare | null = null;
  if (shareEntry !== undefined) {
    const text =
      shareEntry.value.kind === 'scalar' &&
      typeof shareEntry.value.value === 'string'
        ? shareEntry.value.value
        : null;
    if (text === null) {
      invalid(
        `"${where}.share" must be a percentage written as text`,
        shareEntry.value.span,
        'share: "90%" — a string, so 12.5% is never read as a float'
      );
      return null;
    }
    const percent = text.endsWith('%');
    share = {
      kind: 'ExperimentShare',
      raw: percent ? text.slice(0, -1) : text,
      percent,
      span: shareEntry.value.span,
    };
  }

  return {
    kind: 'ExperimentArm',
    name: { kind: 'Identifier', name: nameText, span: nameEntry.value.span },
    target,
    share,
    span: value.span,
  };
}
