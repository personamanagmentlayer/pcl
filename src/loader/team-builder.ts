/**
 * ===============================================================================
 * PCL -- reading a `team` declaration from a program document
 * ===============================================================================
 *
 * The inverse of the team section `generateJSON` and `generateYAML` write.
 * `teams` was listed among the program keys and never read: a JSON or YAML
 * export carried every team, and re-importing it dropped them all without a
 * word -- the key-written-and-not-read defect `round-trip.test.ts` exists to
 * catch, here for a whole statement kind. It surfaced with ADR-028, whose
 * `merge: custom(Name)` must survive a document like every other mode.
 *
 * The vocabulary is exactly what the writers emit, and closed: `id`, `members`,
 * `primary`, `merge`, `quorum`, `conflictOrder`, `delegates`, `weights`,
 * `topic`, `timeout`, `retry`, `hooks`, `risk` (`TEAM_KEYS`). An
 * unknown key is refused, never carried: a team field the runtime does not
 * read is what the analyzer warns about in a `.pcl`, and a document read back
 * has no author watching for a warning.
 *
 * `merge` is a mode name, or `{ custom: Name }` -- a strategy is a **value**
 * here, never parsed out of a string such as `"custom(Name)"`, so no text in a
 * document is ever split into a name that then reaches a path (ADR-028 D10).
 *
 * @module @pcl/loader/team-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';
import { toIdentifier } from './persona-builder';
import { buildHooks } from './hook-builder';
import { buildRisk } from './risk-builder';
import { buildRetry } from './retry-builder';
import {
  isPinnedTableDocument,
  pinnedTableFromDocument,
} from './pinned-table-document';

/** Keys a team document carries -- the writers' vocabulary, nothing more. */
const TEAM_KEYS: readonly string[] = [
  'id',
  'members',
  'primary',
  'merge',
  'quorum',
  'conflictOrder',
  'delegates',
  'weights',
  'topic',
  'timeout',
  'retry',
  'hooks',
  'risk',
];

export interface BuiltTeam {
  readonly team: AST.TeamDeclaration | null;
  readonly errors: readonly PCLError[];
}

/** `45s`, as the writers spell a team timeout: the unit is mandatory. */
const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/** `3xAuditor`, as the writers spell a spawned member. */
const SPAWN = /^(\d+)x([A-Za-z_][A-Za-z0-9_]*)$/;

/**
 * Builds one team from a program document's `teams.<Name>` mapping.
 *
 * The key is the identity, as for personas: an `id:` that disagrees with it is
 * refused rather than either one silently winning.
 */
export function buildTeam(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltTeam {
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

  const identifier = toIdentifier(name);
  if (identifier === null) {
    invalid(
      `"${name}" cannot name a team`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { team: null, errors };
  }

  const reference = (text: string, span: Span): AST.PersonaReference | null =>
    personaReferenceFromText(text, span, invalid);

  const referenceOf = (
    value: DocValue,
    where: string
  ): AST.PersonaReference | null => {
    if (value.kind !== 'scalar' || typeof value.value !== 'string') {
      invalid(`"${where}" must be a persona name`, value.span);
      return null;
    }
    return reference(value.value, value.span);
  };

  const referencesOf = (
    value: DocValue,
    where: string
  ): AST.PersonaReference[] | null => {
    if (value.kind !== 'seq') {
      invalid(`"${where}" must be a list of persona names`, value.span);
      return null;
    }
    const references: AST.PersonaReference[] = [];
    for (const [index, item] of value.items.entries()) {
      const built = referenceOf(item, `${where}[${index}]`);
      if (built) references.push(built);
    }
    return references;
  };

  const numberOf = (
    value: DocValue,
    where: string
  ): AST.NumberLiteral | null => {
    if (value.kind !== 'scalar' || typeof value.value !== 'number') {
      invalid(`"${where}" must be a number`, value.span);
      return null;
    }
    return {
      kind: 'NumberLiteral',
      value: value.value,
      raw: String(value.value),
      span: value.span,
    };
  };

  const members: AST.TeamMember[] = [];

  for (const item of root.entries) {
    const value = item.value;
    switch (item.key) {
      case 'id':
        if (value.kind !== 'scalar' || value.value !== identifier) {
          invalid(
            `"teams.${identifier}.id" must repeat the key it is written under`,
            value.span,
            `Write id: ${identifier}, or drop it -- the key is the team's identity`
          );
        }
        break;

      case 'members': {
        const references = referencesOf(value, 'members');
        if (references) {
          members.push({
            kind: 'TeamMembersDeclaration',
            members: references,
            span: value.span,
          });
        }
        break;
      }

      case 'primary': {
        const primary = referenceOf(value, 'primary');
        if (primary) {
          members.push({
            kind: 'TeamPrimaryDeclaration',
            primary,
            span: value.span,
          });
        }
        break;
      }

      case 'merge': {
        const mode = mergeOf(value, invalid);
        if (mode) {
          members.push({
            kind: 'TeamMergeDeclaration',
            mode,
            span: value.span,
          });
        }
        break;
      }

      case 'quorum': {
        if (value.kind !== 'map') {
          invalid('"quorum" must be { required, total }', value.span);
          break;
        }
        const required = value.entries.find((e) => e.key === 'required');
        const total = value.entries.find((e) => e.key === 'total');
        const extra = value.entries.filter(
          (e) => e.key !== 'required' && e.key !== 'total'
        );
        for (const e of extra) {
          error(
            ErrorCode.PARSE_UNKNOWN_FIELD,
            `Unknown field "${e.key}" in a quorum`,
            e.keySpan,
            'A quorum is { required, total }'
          );
        }
        if (!required || !total) {
          invalid('"quorum" must carry both required and total', value.span);
          break;
        }
        const requiredValue = numberOf(required.value, 'quorum.required');
        const totalValue = numberOf(total.value, 'quorum.total');
        if (requiredValue && totalValue) {
          members.push({
            kind: 'TeamQuorumDeclaration',
            required: requiredValue,
            total: totalValue,
            span: value.span,
          });
        }
        break;
      }

      case 'conflictOrder': {
        const order = referencesOf(value, 'conflictOrder');
        if (order) {
          members.push({
            kind: 'TeamConflictDeclaration',
            order,
            span: value.span,
          });
        }
        break;
      }

      case 'delegates': {
        if (value.kind !== 'map') {
          invalid(
            '"delegates" must map a subject to a member',
            value.span,
            'delegates: { security: Auditor }'
          );
          break;
        }
        const entries: AST.TeamDelegateEntry[] = [];
        for (const e of value.entries) {
          const member = referenceOf(e.value, `delegates.${e.key}`);
          if (!member) continue;
          const topicName = toIdentifier(e.key);
          entries.push({
            kind: 'TeamDelegateEntry',
            topic:
              topicName !== null
                ? { kind: 'Identifier', name: topicName, span: e.keySpan }
                : {
                    kind: 'StringLiteral',
                    value: e.key,
                    raw: JSON.stringify(e.key),
                    span: e.keySpan,
                  },
            member,
            span: e.keySpan,
          });
        }
        members.push({
          kind: 'TeamDelegateDeclaration',
          entries,
          span: value.span,
        });
        break;
      }

      case 'weights': {
        // `weights: { table: { path, sha256 } }` — pinned weights (ADR-067 D5).
        if (isPinnedTableDocument(value)) {
          const table = pinnedTableFromDocument(value, 'weights', (m, span) =>
            invalid(m, span)
          );
          if (table !== null) {
            members.push({
              kind: 'TeamWeightsTableDeclaration',
              table,
              span: value.span,
            });
          }
          break;
        }
        if (value.kind !== 'map') {
          invalid(
            '"weights" must map a member to a number',
            value.span,
            'weights: { Auditor: 0.6, Writer: 0.4 }'
          );
          break;
        }
        const entries: AST.TeamWeightEntry[] = [];
        for (const e of value.entries) {
          const member = toIdentifier(e.key);
          const weight = numberOf(e.value, `weights.${e.key}`);
          if (member === null) {
            invalid(`"${e.key}" cannot name a member`, e.keySpan);
            continue;
          }
          if (!weight) continue;
          entries.push({
            kind: 'TeamWeightEntry',
            member: { kind: 'Identifier', name: member, span: e.keySpan },
            weight,
            span: e.keySpan,
          });
        }
        members.push({
          kind: 'TeamWeightsDeclaration',
          entries,
          span: value.span,
        });
        break;
      }

      case 'topic': {
        if (value.kind !== 'scalar' || typeof value.value !== 'string') {
          invalid(
            '"topic" must be a string',
            value.span,
            'topic: "the release plan"'
          );
          break;
        }
        members.push({
          kind: 'TeamTopicDeclaration',
          topic: {
            kind: 'StringLiteral',
            value: value.value,
            raw: JSON.stringify(value.value),
            span: value.span,
          },
          span: value.span,
        });
        break;
      }

      case 'timeout': {
        const match =
          value.kind === 'scalar' && typeof value.value === 'string'
            ? DURATION.exec(value.value.trim())
            : null;
        if (!match) {
          invalid(
            '"timeout" must be a duration with its unit',
            value.span,
            'timeout: 45s -- ms, s, m, h or d; a bare number would hide its unit'
          );
          break;
        }
        members.push({
          kind: 'TeamTimeoutDeclaration',
          duration: {
            kind: 'DurationLiteral',
            value: Number(match[1]),
            unit: match[2] as AST.DurationLiteral['unit'],
            span: value.span,
          },
          span: value.span,
        });
        break;
      }

      case 'retry': {
        // ADR-050 D2.5, read by the builder the workflow shares: the two
        // clauses have one spelling, so one reader.
        const config = buildRetry(value, errors);
        if (config) {
          members.push({
            kind: 'TeamRetryDeclaration',
            config,
            span: value.span,
          });
        }
        break;
      }

      case 'hooks':
        // ADR-027 D8, read by the builder the persona and workflow share.
        members.push(...buildHooks(value, errors));
        break;

      case 'risk': {
        // ADR-030, read by the builder the persona and workflow share.
        const risk = buildRisk(value, errors);
        if (risk) members.push(risk);
        break;
      }

      default:
        error(
          ErrorCode.PARSE_UNKNOWN_FIELD,
          `Unknown field "${item.key}" in a team document`,
          item.keySpan,
          `Known fields: ${TEAM_KEYS.join(', ')}`
        );
    }
  }

  const team: AST.TeamDeclaration = {
    kind: 'TeamDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    typeParameters: [],
    body: { kind: 'TeamBody', members, span: root.span },
    span: root.span,
  };

  return { team, errors };
}

/**
 * `merge: debate`, or `merge: { custom: Synthesize }` (ADR-028 D10).
 *
 * A mode name is not validated here: the analyzer owns the vocabulary and
 * names the fix (`E_SEMANTIC_007`), exactly as it does for a `.pcl`. The
 * mapping form is closed to one key, so `{ mode: debate }` -- the configuration
 * block no runtime applies -- is refused at the door.
 */
function mergeOf(
  value: DocValue,
  invalid: (message: string, span: Span, suggestion?: string) => void
): AST.MergeModeNode | null {
  if (value.kind === 'scalar' && typeof value.value === 'string') {
    return {
      kind: 'SimpleMergeMode',
      mode: value.value as Extract<
        AST.MergeModeNode,
        { kind: 'SimpleMergeMode' }
      >['mode'],
      span: value.span,
    };
  }

  if (value.kind === 'map') {
    const only = value.entries[0];
    // `{ debate: { rounds: 3, consensus: 0.7 } }` (ADR-028 D13): built as the
    // parser builds `debate(rounds: 3, consensus: 0.7)`, arguments in that
    // order, so the analyzer applies the same bounds to a document.
    if (value.entries.length === 1 && only && only.key === 'debate') {
      const settings = only.value;
      if (settings.kind !== 'map') {
        invalid(
          '"merge.debate" must be { rounds, consensus }',
          settings.span,
          'merge: { debate: { rounds: 3, consensus: 0.7 } }'
        );
        return null;
      }
      const args: AST.MergeArgument[] = [];
      for (const key of ['rounds', 'consensus'] as const) {
        const entry = settings.entries.find((e) => e.key === key);
        if (entry === undefined) continue;
        if (
          entry.value.kind !== 'scalar' ||
          typeof entry.value.value !== 'number'
        ) {
          invalid(`"merge.debate.${key}" must be a number`, entry.value.span);
          return null;
        }
        args.push({
          kind: 'MergeArgument',
          name: { kind: 'Identifier', name: key, span: entry.keySpan },
          value: {
            kind: 'NumberLiteral',
            value: entry.value.value,
            raw: String(entry.value.value),
            span: entry.value.span,
          },
          span: entry.value.span,
        });
      }
      const extra = settings.entries.filter(
        (e) => e.key !== 'rounds' && e.key !== 'consensus'
      );
      if (extra.length > 0) {
        invalid(
          `"merge.debate" carries ${extra.map((e) => `"${e.key}"`).join(', ')}, which a debate does not read`,
          extra[0]!.keySpan,
          'A debate reads rounds and consensus'
        );
        return null;
      }
      return {
        kind: 'MergeModeWithArguments',
        mode: 'debate',
        arguments: args,
        span: value.span,
      };
    }
    if (value.entries.length === 1 && only && only.key === 'custom') {
      const strategy = only.value;
      if (
        strategy.kind === 'scalar' &&
        typeof strategy.value === 'string' &&
        toIdentifier(strategy.value) !== null
      ) {
        return {
          kind: 'CustomMergeMode',
          mode: 'custom',
          strategy: {
            kind: 'Identifier',
            name: strategy.value,
            span: strategy.span,
          },
          argumentCount: 1,
          span: value.span,
        };
      }
      invalid(
        '"merge.custom" must name a strategy',
        strategy.span,
        'merge: { custom: Synthesize } -- the strategy is implemented in the project as capabilities/Synthesize.ts'
      );
      return null;
    }
  }

  invalid(
    '"merge" must be a mode name, { custom: Name } or { debate: { rounds, consensus } }',
    value.span,
    'merge: debate, merge: { debate: { rounds: 3 } }, or merge: { custom: Synthesize }'
  );
  return null;
}

/**
 * A persona reference as the writers spell it — `Name`, `module::Name` or a
 * spawn `3xName` — or null after reporting why it is none. Shared with the
 * router reader, so the two sections cannot disagree on one spelling.
 */
export function personaReferenceFromText(
  text: string,
  span: Span,
  invalid: (message: string, span: Span, suggestion?: string) => void
): AST.PersonaReference | null {
  const spawn = SPAWN.exec(text);
  if (spawn) {
    const count = Number(spawn[1]);
    return {
      kind: 'PersonaReference',
      ref: {
        type: 'spawn',
        count: { kind: 'NumberLiteral', value: count, raw: spawn[1]!, span },
        persona: { kind: 'Identifier', name: spawn[2]!, span },
      },
      span,
    };
  }
  const parts = text.split('::');
  if (parts.some((part) => toIdentifier(part) === null)) {
    invalid(
      `"${text}" is not a persona reference`,
      span,
      'Write a persona name, a qualified name (module::Name) or a spawn (3xName)'
    );
    return null;
  }
  if (parts.length === 1) {
    return {
      kind: 'PersonaReference',
      ref: { type: 'id', id: { kind: 'Identifier', name: text, span } },
      span,
    };
  }
  return {
    kind: 'PersonaReference',
    ref: {
      type: 'qualified',
      path: {
        kind: 'QualifiedIdentifier',
        parts: parts.map((part) => ({
          kind: 'Identifier' as const,
          name: part,
          span,
        })),
        span,
      },
    },
    span,
  };
}
