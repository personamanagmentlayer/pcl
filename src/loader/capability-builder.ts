/**
 * ===============================================================================
 * PCL -- reading a `capability` declaration from a document (ADR-013 D1)
 * ===============================================================================
 *
 * The inverse of `capabilityToNative`. It exists for the same reason the
 * persona reader exists: the JSON and YAML targets emit capability shapes, and
 * a key PCL writes and does not read back is the declared-and-inert surface
 * this language refuses. Without it, exporting a program and re-importing it
 * would turn every persona that declares a capability into one that cannot be
 * loaded at all.
 *
 * A shape carries scalars and arrays of scalars (D2), so the type spelling is
 * small and closed: `String`, `Int`, `Float`, `Bool`, `Array<T>`, each with an
 * optional `?`. Anything else is refused here rather than built into an AST the
 * analyzer would then have to reject -- the error says what a shape may carry.
 *
 * @module @pcl/loader/capability-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { CAPABILITY_SCALAR_TYPES, ErrorCode } from '../types';
import { field, type DocMap, type DocValue } from './document';
import { toIdentifier } from './persona-builder';

/** Keys a capability document carries. */
export const CAPABILITY_KEYS: readonly string[] = [
  'name',
  'description',
  'input',
  'output',
];

export interface BuiltCapability {
  readonly capability: AST.CapabilityDeclaration | null;
  readonly errors: readonly PCLError[];
}

/**
 * Builds one capability from a document mapping.
 *
 * `name` comes from the caller: a program document carries it as the key, a
 * standalone one as a `name:` field.
 */
export function buildCapability(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltCapability {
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
      `"${name}" cannot name a capability`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { capability: null, errors };
  }

  for (const entry of root.entries) {
    if (CAPABILITY_KEYS.includes(entry.key)) continue;
    error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${entry.key}" in a capability document`,
      entry.keySpan,
      `Known fields: ${CAPABILITY_KEYS.join(', ')} -- a capability carries a shape, and nothing that could execute`
    );
  }

  const describedBy = field(root, 'description');
  let description: AST.StringLiteral | null = null;
  if (describedBy !== undefined) {
    if (
      describedBy.kind === 'scalar' &&
      typeof describedBy.value === 'string'
    ) {
      description = {
        kind: 'StringLiteral',
        value: describedBy.value,
        raw: JSON.stringify(describedBy.value),
        span: describedBy.span,
      };
    } else {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        '"description" must be a string',
        describedBy.span
      );
    }
  }

  const shapeOf = (key: 'input' | 'output'): AST.CapabilityShape | null => {
    const value = field(root, key);
    if (value === undefined) return null;
    if (value.kind !== 'map') {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        `"${key}" must be a mapping of field names to types`,
        value.span,
        `${key}: { query: String, limit: "Int?" }`
      );
      return null;
    }

    // No duplicate check: a document mapping has unique keys by construction
    // (the reader refuses a repeated one), and `toIdentifier` accepts a name or
    // refuses it rather than normalising two keys into one.
    const fields: AST.CapabilityField[] = [];
    for (const entry of value.entries) {
      const fieldName = toIdentifier(entry.key);
      if (fieldName === null) {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${entry.key}" cannot name a field`,
          entry.keySpan
        );
        continue;
      }
      const declared = typeOf(entry.value);
      if (declared === null) {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${key}.${entry.key}" is not a type a capability shape can carry`,
          entry.value.span,
          `A shape carries ${CAPABILITY_SCALAR_TYPES.join(', ')} and Array<T> of them, with "?" for optional`
        );
        continue;
      }

      fields.push({
        kind: 'CapabilityField',
        name: { kind: 'Identifier', name: fieldName, span: entry.keySpan },
        type: declared.type,
        optional: declared.optional,
        span: entry.value.span,
      });
    }

    return { kind: 'CapabilityShape', fields, span: value.span };
  };

  const capability: AST.CapabilityDeclaration = {
    kind: 'CapabilityDeclaration',
    // A document declares a capability the **host** registers, never a file in
    // a project: a `.yaml` or `.md` persona has no `fn` spelling, and no
    // project implementation is looked for (ADR-026 D5 applies to `fn` only).
    spelling: 'capability',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    description,
    input: shapeOf('input'),
    output: shapeOf('output'),
    span: root.span,
  };

  return { capability, errors };
}

/** `String`, `Int?`, `Array<String>` -- the closed spelling of D2. */
function typeOf(
  value: DocValue
): { readonly type: AST.TypeNode; readonly optional: boolean } | null {
  if (value.kind !== 'scalar' || typeof value.value !== 'string') return null;

  const text = value.value.trim();
  const optional = text.endsWith('?');
  const bare = optional ? text.slice(0, -1).trim() : text;
  const span = value.span;

  const reference = (
    name: string,
    argument?: AST.TypeNode
  ): AST.TypeReference => ({
    kind: 'TypeReference',
    typeName: {
      kind: 'QualifiedIdentifier',
      parts: [{ kind: 'Identifier', name, span }],
      span,
    },
    typeArguments: argument ? [argument] : [],
    span,
  });

  const scalars = CAPABILITY_SCALAR_TYPES as readonly string[];
  if (scalars.includes(bare)) return { type: reference(bare), optional };

  const array = /^Array<\s*([A-Za-z_][A-Za-z0-9_]*)\s*>$/.exec(bare);
  if (array && scalars.includes(array[1]!)) {
    return { type: reference('Array', reference(array[1]!)), optional };
  }

  return null;
}
