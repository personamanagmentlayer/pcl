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
 * A field's type is written as PCL source with an optional trailing `?`: a
 * scalar, `Array<T>`, a resource type, a literal set, or a nested object
 * `{ name: T, … }` (D2, amendment A1). Anything the vocabulary does not carry
 * is refused here rather than built into an AST the analyzer would then have
 * to reject -- the error says what a shape may carry.
 *
 * @module @pcl/loader/capability-builder
 */

import type * as AST from '../ast';
import { literalValuesOf } from '../ast';
import { parse } from '../parser';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { CAPABILITY_SCALAR_TYPES, ErrorCode } from '../types';
import {
  field,
  type DocMap,
  type DocScalarValue,
  type DocValue,
} from './document';
import { toIdentifier } from './persona-builder';
import { isResourceTypeName } from '../access/shape';
import { describeCapabilityType } from '../compose/capability-type';

/** Keys a capability document carries. */
export const CAPABILITY_KEYS: readonly string[] = [
  'name',
  'spelling',
  'owner',
  'description',
  'input',
  'output',
];

/** What declares each name of the document: an owner of a capability key. */
export type CapabilityOwners = ReadonlyMap<string, 'persona' | 'interface'>;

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
  nameSpan: Span,
  /**
   * The document's personas and interfaces (ADR-040): a key `Owner::name`
   * is re-homed to its owner, which must be one of them.
   */
  owners: CapabilityOwners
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

  // `name`, or `Owner::name` for an interface's `fn` and an override
  // (ADR-040): one owner at most, each segment an identifier.
  const segments = name.split('::');
  const identifier =
    segments.length <= 2 ? toIdentifier(segments[segments.length - 1]!) : null;
  const ownerName = segments.length === 2 ? toIdentifier(segments[0]!) : null;
  if (identifier === null || (segments.length === 2 && ownerName === null)) {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${name}" cannot name a capability`,
      nameSpan,
      'A key is a name, or Owner::name for the fn of an interface or an override: each starts with a letter or "_" and continues with letters, digits or "_"'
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
      // `region: "Region = region"`: an input field bound to a persona
      // parameter (ADR-043 D3), in the PCL spelling of the `fn` it came
      // from. Only an input binds: the model never produces it, and a
      // result is the host's.
      const bound = boundSuffix(entry.value);
      if (bound !== null && key === 'output') {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${key}.${entry.key}" binds a parameter, and a result field is the host's to produce`,
          entry.value.span,
          'Bind an argument, in input: — region: "Region = region"'
        );
        continue;
      }
      const declared = typeOf(bound === null ? entry.value : bound.type);
      if (declared !== null && bound !== null && declared.optional) {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${key}.${entry.key}" is optional and bound: a bound argument is always supplied`,
          entry.value.span,
          `Remove the "?": ${entry.key}: "${String(bound.type.value).replace(/\?$/, '')} = ${bound.name}"`
        );
        continue;
      }
      if (declared === null) {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${key}.${entry.key}" is not a type a capability shape can carry`,
          entry.value.span,
          `A shape carries ${CAPABILITY_SCALAR_TYPES.join(', ')}, a set of literals, a resource type (Path, Url, Host, Port, Protocol, Endpoint, Resource<K>, Topic), Array<T> of a carried type and an object { name: T, … } of carried fields, with "?" for optional`
        );
        continue;
      }

      fields.push({
        kind: 'CapabilityField',
        name: { kind: 'Identifier', name: fieldName, span: entry.keySpan },
        type: declared.type,
        optional: declared.optional,
        bound:
          bound === null
            ? null
            : { kind: 'Identifier', name: bound.name, span: entry.value.span },
        span: entry.value.span,
      });
    }

    return { kind: 'CapabilityShape', fields, span: value.span };
  };

  const spelling = spellingOf(root, error);
  const origin = originOf(root, ownerName, identifier, nameSpan, owners, error);
  if (spelling === null || origin === null) return { capability: null, errors };

  const capability: AST.CapabilityDeclaration = {
    kind: 'CapabilityDeclaration',
    // `spelling: fn` is what the writer emits for a `fn`: it promises a file
    // in the project, and the analyzer looks for it (ADR-026 D5). Absent, the
    // host registers what runs.
    spelling,
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    description,
    input: shapeOf('input'),
    output: shapeOf('output'),
    origin,
    span: root.span,
  };

  return { capability, errors };
}

type ReportError = (
  code: ErrorCodeType,
  message: string,
  span: Span,
  suggestion?: string
) => void;

/** `spelling: fn` or `spelling: capability` (the default), nothing else. */
function spellingOf(
  root: DocMap,
  error: ReportError
): 'fn' | 'capability' | null {
  const value = field(root, 'spelling');
  if (value === undefined) return 'capability';
  if (
    value.kind === 'scalar' &&
    (value.value === 'fn' || value.value === 'capability')
  ) {
    return value.value;
  }
  error(
    ErrorCode.PARSE_INVALID_FIELD_TYPE,
    '"spelling" must be fn or capability',
    value.span,
    'spelling: fn marks a capability implemented in the project (capabilities/<key>.ts)'
  );
  return null;
}

/**
 * Who declares the capability (ADR-040): the owner a key `Owner::name`
 * names — an interface, or the persona that overrides — or `owner: P` for a
 * persona's own `fn` that replaces nothing. An owner the document does not
 * declare is refused: a key re-homed to nobody would be an implementation
 * nothing inherits.
 */
function originOf(
  root: DocMap,
  ownerName: string | null,
  name: string,
  nameSpan: Span,
  owners: CapabilityOwners,
  error: ReportError
): AST.CapabilityOrigin | null {
  const written = field(root, 'owner');
  if (written !== undefined && ownerName !== null) {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${ownerName}::${name}" names its owner in its key, and "owner" again`,
      written.span,
      'Keep the key: Owner::name already says who declares it'
    );
    return null;
  }
  let owner = ownerName;
  let span = nameSpan;
  if (written !== undefined) {
    if (written.kind !== 'scalar' || typeof written.value !== 'string') {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        '"owner" must be the name of a persona',
        written.span
      );
      return null;
    }
    owner = written.value;
    span = written.span;
  }
  if (owner === null) return { kind: 'file' };

  const kind = owners.get(owner);
  if (kind === undefined || (written !== undefined && kind !== 'persona')) {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `capability "${name}" names ${owner} as its owner, which this document does not declare${written !== undefined ? ' as a persona' : ''}`,
      span,
      `Declare ${owner} under personas or interfaces, or key the capability by its name alone`
    );
    return null;
  }
  return {
    kind,
    name: { kind: 'Identifier', name: owner, span },
    // An owned key on a persona is an override; `owner:` is a persona's own
    // `fn` that replaces nothing. An interface's `fn` never redefines here.
    redefines: kind === 'persona' && ownerName !== null,
  };
}

/** `String`, `Int?`, `Array<String>` -- the closed spelling of D2. */
/**
 * `"eu" | "us" = region` → the type text and the parameter it binds. The name
 * is matched at the very end, outside any quote — a literal ends with `"` —
 * so text inside a string literal is never read as a binding.
 */
function boundSuffix(
  value: DocValue
): { readonly type: DocScalarValue; readonly name: string } | null {
  if (value.kind !== 'scalar' || typeof value.value !== 'string') return null;
  const match = /^(.*\S)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(
    value.value.trim()
  );
  return match === null
    ? null
    : { type: { ...value, value: match[1]! }, name: match[2]! };
}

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

  // The resource types (ADR-015 D1): `Url`, `Path<read>`, `Resource<ticket>`.
  // Built as the grammar builds them; whether the argument is well formed —
  // `Path<execute>`, a bare `Resource` — is the analyzer's to refuse, with the
  // message it gives a `.pcl` file.
  const resource = /^([A-Za-z]+)(?:<\s*([A-Za-z_][A-Za-z0-9_]*)\s*>)?$/.exec(
    bare
  );
  if (resource && isResourceTypeName(resource[1]!)) {
    return {
      type: reference(
        resource[1]!,
        resource[2] !== undefined ? reference(resource[2]) : undefined
      ),
      optional,
    };
  }

  // A literal set, `"draft" | "final"` — read by the PCL parser inside a fixed
  // wrapper and accepted only when that wrapper parsed to exactly one type
  // alias whose type is literals only. Text that tries to be anything more is
  // refused, never evaluated.
  const literals = literalSetType(bare, span);
  if (literals !== null) return { type: literals, optional };

  // A nested shape, an array of anything but a scalar (ADR-013 D2,
  // amendment A1) or one of the five forms of ADR-072 D2:
  // `{ name: String, color?: String }`, `Array<{ … }>`, `Map<String, Int>`,
  // `Option<Int>`, `[String, Int]`. Read by
  // the same parser inside the same fixed wrapper, and accepted only when the
  // vocabulary carries the whole tree — a name the document cannot resolve,
  // since a written shape names no alias, is refused here.
  const nested = carriedTypeFromSource(bare, span);
  if (nested !== null) return { type: nested, optional };

  return null;
}

/** The one type `text` spells, or null when it spells anything else. */
function typeFromSource(text: string): AST.TypeNode | null {
  const parsed = parse(`type __Document = ${text}`);
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'TypeDeclaration') return null;
  return only.type;
}

/** The spellings read by the parser: a shape, `[A, B]`, and the built-in forms. */
const PARSED_TYPE_PREFIXES = [
  '{',
  '[',
  'Array<',
  'Option<',
  'Map<',
  'Set<',
  'Tuple<',
  'Result<',
] as const;

function carriedTypeFromSource(text: string, span: Span): AST.TypeNode | null {
  if (!PARSED_TYPE_PREFIXES.some((prefix) => text.startsWith(prefix))) {
    return null;
  }
  const type = typeFromSource(text);
  if (type === null || describeCapabilityType(type) === null) return null;
  // Every node at the document value: the wrapper's offsets mean nothing in
  // the document, and a diagnostic must point where the author can look.
  return withSpan(type, span);
}

function withSpan<T>(node: T, span: Span): T {
  if (Array.isArray(node)) return node.map((item) => withSpan(item, span)) as T;
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = key === 'span' ? span : withSpan(value, span);
  }
  return out as T;
}

function literalSetType(text: string, span: Span): AST.TypeNode | null {
  if (!/^["0-9tf]/.test(text)) return null;
  const type = typeFromSource(text);
  if (type === null) return null;
  const values = literalValuesOf(type);
  if (values === null) return null;
  const literal = (value: AST.LiteralTypeValue): AST.LiteralType => ({
    kind: 'LiteralType',
    literal:
      typeof value === 'string'
        ? { kind: 'StringLiteral', value, raw: JSON.stringify(value), span }
        : typeof value === 'number'
          ? { kind: 'NumberLiteral', value, raw: String(value), span }
          : { kind: 'BooleanLiteral', value, span },
    span,
  });
  return values.length === 1
    ? literal(values[0]!)
    : { kind: 'UnionType', types: values.map(literal), span };
}
