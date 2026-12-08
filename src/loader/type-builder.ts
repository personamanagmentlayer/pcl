/**
 * ===============================================================================
 * PCL -- reading `type` aliases and `enum`s from a document (ADR-006 D6)
 * ===============================================================================
 *
 * The inverse of `typeAliasToNative` and `enumToNative`. A program document
 * carried no type declaration at all, so a workflow whose `input` named an
 * alias or an enum compiled, exported, and re-imported as E_TYPE_002.
 *
 * A type is written as PCL source and read back by the PCL parser inside a
 * fixed wrapper, accepted only when that wrapper parsed to exactly one alias
 * with exactly the parameters the document lists. Text that tries to be
 * anything more is refused, never evaluated. An enum member's value is a
 * document scalar, so it never goes through the parser at all.
 *
 * @module @pcl/loader/type-builder
 */

import type * as AST from '../ast';
import { parse } from '../parser';
import type { PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import { field, type DocMap, type DocValue } from './document';
import { toIdentifier } from './persona-builder';
import { respan } from './workflow-builder';

/** Keys a generic alias's mapping carries. */
const GENERIC_TYPE_KEYS: readonly string[] = ['parameters', 'type'];

export interface BuiltTypeAlias {
  readonly declaration: AST.TypeDeclaration | null;
  readonly errors: readonly PCLError[];
}

export interface BuiltEnum {
  readonly declaration: AST.EnumDeclaration | null;
  readonly errors: readonly PCLError[];
}

function invalid(message: string, span: Span, suggestion: string): PCLError {
  return {
    code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
    message: `${message}\n\nSuggestion: ${suggestion}`,
    span,
  };
}

function identifierOf(name: string, span: Span): AST.Identifier | null {
  return toIdentifier(name) === name
    ? { kind: 'Identifier', name, span }
    : null;
}

/**
 * One `types:` entry: `Notice: "{ body: String }"`, or
 * `Box: { parameters: [T], type: "{ value: T }" }` for a generic alias.
 */
export function buildTypeAlias(
  name: string,
  value: DocValue,
  nameSpan: Span
): BuiltTypeAlias {
  const id = identifierOf(name, nameSpan);
  if (id === null) {
    return {
      declaration: null,
      errors: [
        invalid(
          `"${name}" cannot name a type`,
          nameSpan,
          'A name starts with a letter or "_" and continues with letters, digits or "_"'
        ),
      ],
    };
  }

  const written = writtenAlias(name, value);
  if ('error' in written) return { declaration: null, errors: [written.error] };

  const read = readAlias(written.parameters, written.type);
  if (read === null) {
    return {
      declaration: null,
      errors: [
        invalid(
          `"types.${name}" is not a type a document can declare`,
          value.span,
          'Write the type as PCL source, e.g. Notice: "{ body: String }", or Box: { parameters: [T], type: "{ value: T }" }'
        ),
      ],
    };
  }

  return {
    declaration: {
      kind: 'TypeDeclaration',
      decorators: [],
      modifiers: [],
      id,
      typeParameters: respan(read.typeParameters, value.span),
      type: respan(read.type, value.span),
      span: value.span,
    },
    errors: [],
  };
}

type WrittenAlias =
  | { readonly parameters: readonly string[]; readonly type: string }
  | { readonly error: PCLError };

/** The parameter and type texts an entry holds, before any parsing. */
function writtenAlias(name: string, value: DocValue): WrittenAlias {
  if (value.kind === 'scalar' && typeof value.value === 'string') {
    return { parameters: [], type: value.value };
  }
  if (value.kind !== 'map') {
    return {
      error: invalid(
        `"types.${name}" must be a type written as text, or a mapping for a generic type`,
        value.span,
        'Notice: "{ body: String }"'
      ),
    };
  }
  const unknown = value.entries.find(
    (entry) => !GENERIC_TYPE_KEYS.includes(entry.key)
  );
  if (unknown !== undefined) {
    return {
      error: {
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: `Unknown field "${unknown.key}" in type "${name}"\n\nSuggestion: Known fields: ${GENERIC_TYPE_KEYS.join(', ')}`,
        span: unknown.keySpan,
      },
    };
  }
  const parameters = field(value, 'parameters');
  const type = field(value, 'type');
  const texts =
    parameters?.kind === 'seq'
      ? parameters.items.map((item) =>
          item.kind === 'scalar' && typeof item.value === 'string'
            ? item.value
            : null
        )
      : null;
  if (
    texts === null ||
    texts.length === 0 ||
    texts.some((text) => text === null) ||
    type?.kind !== 'scalar' ||
    typeof type.value !== 'string'
  ) {
    return {
      error: invalid(
        `"types.${name}" must hold "parameters", a non-empty list of type parameters, and "type", the type as text`,
        value.span,
        'Box: { parameters: [T], type: "{ value: T }" }'
      ),
    };
  }
  return { parameters: texts as string[], type: type.value };
}

/**
 * The alias the texts denote, or null. One parse of a fixed wrapper: exactly
 * one statement, a `type` alias, with exactly as many parameters as the
 * document listed — a parameter text holding a comma cannot smuggle a second.
 */
function readAlias(
  parameters: readonly string[],
  type: string
): {
  readonly typeParameters: readonly AST.TypeParameter[];
  readonly type: AST.TypeNode;
} | null {
  if (type.trim() === '' || parameters.some((text) => text.trim() === '')) {
    return null;
  }
  const clause = parameters.length > 0 ? `<${parameters.join(', ')}>` : '';
  const parsed = parse(`type __Document${clause} = ${type}`);
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'TypeDeclaration') return null;
  if (only.typeParameters.length !== parameters.length) return null;
  return { typeParameters: only.typeParameters, type: only.type };
}

/** One `enums:` entry: `Channel: { email: null, sms: "text", fax: 3 }`. */
export function buildEnum(
  name: string,
  value: DocValue,
  nameSpan: Span
): BuiltEnum {
  const id = identifierOf(name, nameSpan);
  if (id === null) {
    return {
      declaration: null,
      errors: [
        invalid(
          `"${name}" cannot name an enum`,
          nameSpan,
          'A name starts with a letter or "_" and continues with letters, digits or "_"'
        ),
      ],
    };
  }
  if (value.kind !== 'map' || value.entries.length === 0) {
    return {
      declaration: null,
      errors: [
        invalid(
          `"enums.${name}" must be a non-empty mapping of member names to values`,
          value.span,
          'Channel: { email: null, sms: "text" } -- null when a member has no value'
        ),
      ],
    };
  }

  const errors: PCLError[] = [];
  const members: AST.EnumMember[] = [];
  for (const entry of value.entries) {
    const member = identifierOf(entry.key, entry.keySpan);
    const initializer =
      entry.value.kind === 'scalar'
        ? literalOf(entry.value.value, entry.value.span)
        : undefined;
    if (member === null || initializer === undefined) {
      errors.push(
        invalid(
          `"enums.${name}.${entry.key}" is not an enum member a document can declare`,
          entry.value.span,
          'A member is a name and a string, number or boolean value, or null for none'
        )
      );
      continue;
    }
    members.push({
      kind: 'EnumMember',
      name: member,
      initializer,
      span: entry.value.span,
    });
  }

  return {
    declaration:
      errors.length > 0
        ? null
        : {
            kind: 'EnumDeclaration',
            decorators: [],
            modifiers: [],
            id,
            members,
            span: value.span,
          },
    errors,
  };
}

/** A document scalar as the literal the parser would build, null for none. */
function literalOf(
  value: string | number | boolean | null,
  span: Span
): AST.Expression | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    return { kind: 'StringLiteral', value, raw: JSON.stringify(value), span };
  }
  if (typeof value === 'number') {
    return { kind: 'NumberLiteral', value, raw: String(value), span };
  }
  return { kind: 'BooleanLiteral', value, span };
}
