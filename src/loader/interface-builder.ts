/**
 * ===============================================================================
 * PCL -- reading an `interface` declaration from a document (ADR-040)
 * ===============================================================================
 *
 * The inverse of `interfaceToNative`. The JSON and YAML targets wrote a
 * persona's `implements: [Searchable]` and no interface at all, so a program
 * exported and re-imported refused every implementer with E_SEMANTIC_036 — and
 * since ADR-040 an interface also provides capabilities, so losing it would
 * lose tools. The interface's `fn`s travel as the `capabilities:` entries
 * keyed `Interface::name`; this reads the rest: what it extends, the
 * properties and the contracts it requires.
 *
 * A property's type is written as PCL source and read back by the PCL parser
 * inside a fixed wrapper, accepted only when that wrapper parsed to exactly one
 * interface holding exactly one property. Text that tries to be anything more
 * is refused, never evaluated.
 *
 * @module @pcl/loader/interface-builder
 */

import type * as AST from '../ast';
import { parse } from '../parser';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import { field, type DocMap, type DocValue } from './document';
import { toIdentifier } from './persona-builder';

/** Keys an interface document carries. */
export const INTERFACE_KEYS: readonly string[] = [
  'extends',
  'properties',
  'verify',
];

export interface BuiltInterface {
  readonly declaration: AST.InterfaceDeclaration | null;
  readonly errors: readonly PCLError[];
}

/** Builds one interface from its program-document mapping. */
export function buildInterface(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltInterface {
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

  const identifier = toIdentifier(name);
  if (identifier === null) {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${name}" cannot name an interface`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { declaration: null, errors };
  }

  for (const entry of root.entries) {
    if (INTERFACE_KEYS.includes(entry.key)) continue;
    error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${entry.key}" in interface "${identifier}"`,
      entry.keySpan,
      `Known fields: ${INTERFACE_KEYS.join(', ')} -- an interface's fn members are its "${identifier}::name" capabilities`
    );
  }

  const extendsClause: AST.TypeReference[] = [];
  for (const item of names(field(root, 'extends'), 'extends', error)) {
    extendsClause.push(reference(item.name, item.span));
  }

  const members: AST.InterfaceMember[] = [];
  const properties = field(root, 'properties');
  if (properties !== undefined) {
    if (properties.kind !== 'map') {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        '"properties" must be a mapping of property names to types',
        properties.span,
        'properties: { tone: String, budget: "Int?" }'
      );
    } else {
      for (const entry of properties.entries) {
        const property = propertyOf(entry.key, entry.keySpan, entry.value);
        if (property === null) {
          error(
            ErrorCode.PARSE_INVALID_FIELD_TYPE,
            `"properties.${entry.key}" is not a property a document can declare`,
            entry.value.span,
            'A property is a name and a PCL type, "?" for an optional one: tone: String'
          );
          continue;
        }
        members.push(property);
      }
    }
  }

  const contracts = names(field(root, 'verify'), 'verify', error);
  if (contracts.length > 0) {
    members.push({
      kind: 'InterfaceContractDeclaration',
      contracts: contracts.map((item) => ({
        kind: 'Identifier',
        name: item.name,
        span: item.span,
      })),
      span: field(root, 'verify')!.span,
    });
  }

  return {
    declaration: {
      kind: 'InterfaceDeclaration',
      decorators: [],
      modifiers: [],
      id: { kind: 'Identifier', name: identifier, span: nameSpan },
      typeParameters: [],
      extends: extendsClause,
      members,
      span: root.span,
    },
    errors,
  };
}

function reference(name: string, span: Span): AST.TypeReference {
  return {
    kind: 'TypeReference',
    typeName: {
      kind: 'QualifiedIdentifier',
      parts: name
        .split('::')
        .map((part) => ({ kind: 'Identifier' as const, name: part, span })),
      span,
    },
    typeArguments: [],
    span,
  };
}

/** A list of names, each an identifier (or a qualified one for `extends`). */
function names(
  value: DocValue | undefined,
  key: 'extends' | 'verify',
  error: (code: ErrorCodeType, message: string, span: Span) => void
): { readonly name: string; readonly span: Span }[] {
  if (value === undefined) return [];
  if (value.kind !== 'seq') {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${key}" must be a list of names`,
      value.span
    );
    return [];
  }
  const out: { name: string; span: Span }[] = [];
  for (const item of value.items) {
    const text =
      item.kind === 'scalar' && typeof item.value === 'string'
        ? item.value
        : null;
    const parts = text?.split('::') ?? [];
    const valid =
      text !== null &&
      (key === 'extends' || parts.length === 1) &&
      parts.every((part) => toIdentifier(part) === part);
    if (!valid) {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `"${key}" holds a value that is not a name`,
        item.span
      );
      continue;
    }
    out.push({ name: text!, span: item.span });
  }
  return out;
}

/** `tone: String`, `budget: "Int?"` — through the parser, never evaluated. */
function propertyOf(
  name: string,
  span: Span,
  value: DocValue
): AST.PropertySignature | null {
  if (toIdentifier(name) !== name) return null;
  if (value.kind !== 'scalar' || typeof value.value !== 'string') return null;
  const text = value.value.trim();
  if (text === '') return null;
  const parsed = parse(`interface __Document { ${name}: ${text} }`);
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'InterfaceDeclaration') return null;
  const [member, ...others] = (only as AST.InterfaceDeclaration).members;
  if (others.length > 0 || member?.kind !== 'PropertySignature') return null;
  if (member.readonly) return null;
  return {
    kind: 'PropertySignature',
    readonly: false,
    name: { kind: 'Identifier', name, span },
    optional: member.optional,
    type: member.type,
    span: value.span,
  };
}
