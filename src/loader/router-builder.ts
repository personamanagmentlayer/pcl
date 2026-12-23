/**
 * ===============================================================================
 * PCL -- reading a `router` declaration from a program document (ADR-018)
 * ===============================================================================
 *
 * The inverse of `routerToPlain`, which `generateJSON` and `generateYAML`
 * write. `routers` was written and was not even a program key: a document
 * carrying one was not recognised as a program at all, and was read as a
 * standalone persona with an unknown field -- so exporting any program with a
 * router produced a document PCL refused to read back.
 *
 * The shape is exactly the writers':
 *
 *   { id, rules: [ { when: { field: [values] }, route }, ... ], fallback }
 *
 * `rules` is a list, never a map: its order is the dispatch order, and the
 * first match wins (ADR-018). Field names and values are carried as written;
 * which fields exist, which values a field admits and whether a rule is
 * reachable are the analyzer's questions (`E_SEMANTIC_047`...`052`), exactly as
 * for a `.pcl`, so a document and a file get the same diagnostics.
 *
 * @module @pcl/loader/router-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import type { DocMap, DocValue } from './document';
import { toIdentifier } from './persona-builder';
import { personaReferenceFromText } from './team-builder';

const ROUTER_KEYS: readonly string[] = ['id', 'rules', 'fallback'];
const RULE_KEYS: readonly string[] = ['when', 'route'];

/** What a document value no routing field holds is, by its shape alone. */
function documentValueNature(value: DocValue): AST.RouterValueNature {
  if (value.kind === 'map') return 'mapping';
  if (value.kind === 'seq') return 'list';
  if (value.value === null) return 'null';
  return typeof value.value === 'number' ? 'number' : 'boolean';
}

export interface BuiltRouter {
  readonly router: AST.RouterDeclaration | null;
  readonly errors: readonly PCLError[];
}

/** Builds one router from a program document's `routers.<Name>` mapping. */
export function buildRouter(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltRouter {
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
      `"${name}" cannot name a router`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { router: null, errors };
  }

  const target = (
    value: DocValue,
    where: string
  ): AST.PersonaReference | null => {
    if (value.kind !== 'scalar' || typeof value.value !== 'string') {
      invalid(`"${where}" must name a persona or a team`, value.span);
      return null;
    }
    return personaReferenceFromText(value.value, value.span, invalid);
  };

  const rules: AST.RouterRule[] = [];
  const rulesSpans: Span[] = [];
  let fallback: AST.PersonaReference | null = null;
  const fallbackSpans: Span[] = [];

  for (const item of root.entries) {
    const value = item.value;
    switch (item.key) {
      case 'id':
        if (value.kind !== 'scalar' || value.value !== identifier) {
          invalid(
            `"routers.${identifier}.id" must repeat the key it is written under`,
            value.span,
            `Write id: ${identifier}, or drop it -- the key is the router's identity`
          );
        }
        break;

      case 'rules': {
        if (value.kind !== 'seq') {
          invalid(
            '"rules" must be a list, in dispatch order',
            value.span,
            'rules: [ { when: { topic: [billing] }, route: BILLING } ]'
          );
          break;
        }
        rulesSpans.push(value.span);
        for (const [index, ruleValue] of value.items.entries()) {
          const where = `rules[${index}]`;
          if (ruleValue.kind !== 'map') {
            invalid(
              `"${where}" must be a mapping { when, route }`,
              ruleValue.span
            );
            continue;
          }
          for (const entry of ruleValue.entries) {
            if (!RULE_KEYS.includes(entry.key)) {
              unknown(entry.key, `a router rule`, RULE_KEYS, entry.keySpan);
            }
          }

          const predicates: AST.RouterPredicate[] = [];
          const when = ruleValue.entries.find((e) => e.key === 'when');
          if (when !== undefined) {
            if (when.value.kind !== 'map') {
              invalid(
                `"${where}.when" must map a field to its values`,
                when.value.span
              );
            } else {
              for (const field of when.value.entries) {
                const fieldName = toIdentifier(field.key);
                if (fieldName === null) {
                  // The key is not an identifier: it is not copied (C5).
                  invalid(
                    `"${where}.when" has a key that cannot name a router field`,
                    field.keySpan
                  );
                  continue;
                }
                const listed =
                  field.value.kind === 'seq'
                    ? field.value.items
                    : [field.value];
                const values: AST.RouterPredicateValue[] = [];
                const unroutable: AST.RouterUnroutableValue[] = [];
                for (const listedValue of listed) {
                  if (
                    listedValue.kind !== 'scalar' ||
                    typeof listedValue.value !== 'string'
                  ) {
                    invalid(
                      `"${where}.when.${fieldName}" values must be strings`,
                      listedValue.span
                    );
                    // Kept by nature, never converted (ADR-076 C4): the
                    // rule is refused by the analyzer and by `load`, rather
                    // than narrowed to the values that happened to be text.
                    unroutable.push({
                      kind: 'RouterUnroutableValue',
                      nature: documentValueNature(listedValue),
                      span: listedValue.span,
                    });
                    continue;
                  }
                  values.push({
                    kind: 'RouterPredicateValue',
                    value: listedValue.value,
                    span: listedValue.span,
                  });
                }
                predicates.push({
                  kind: 'RouterPredicate',
                  field: {
                    kind: 'Identifier',
                    name: fieldName,
                    span: field.keySpan,
                  },
                  values,
                  unroutable,
                  span: field.value.span,
                });
              }
            }
          }

          const routeEntry = ruleValue.entries.find((e) => e.key === 'route');
          const route =
            routeEntry === undefined
              ? (invalid(`"${where}" has no route`, ruleValue.span), null)
              : target(routeEntry.value, `${where}.route`);
          rules.push({
            kind: 'RouterRule',
            predicates,
            route,
            span: ruleValue.span,
          });
        }
        break;
      }

      case 'fallback':
        fallbackSpans.push(value.span);
        fallback = target(value, 'fallback');
        break;

      default:
        unknown(item.key, 'a router document', ROUTER_KEYS, item.keySpan);
    }
  }

  const router: AST.RouterDeclaration = {
    kind: 'RouterDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    rules,
    fallback,
    rulesSpans,
    fallbackSpans,
    span: root.span,
  };

  return { router, errors };
}
