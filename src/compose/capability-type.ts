/**
 * The type vocabulary of a capability field (ADR-013 D2, amendment A1) — read
 * **once** into a `CarriedType`, and walked by every consumer.
 *
 * A model produces JSON, so a field carries what JSON can express and a
 * provider can validate: a scalar, a set of literals, a resource type (ADR-015
 * D1), an `Array<T>` of a carried type, an object `{ name: T, … }` whose
 * fields are carried in turn, to any depth (A1), and the five forms of
 * ADR-072 D2 — `Option`, `Map`, `Set`, `Tuple`, `Result` — each of which has
 * one JSON Schema. Anything else — a persona type, a function, a generic — is
 * refused by name rather than approximated, because a shape that is "mostly"
 * checked is a check that silently does not happen.
 *
 * One reading for the alias resolution, the analyzer, the runtime's argument
 * and result checks, the tool schema, the TypeScript target and the document
 * reader: each used to re-parse `TypeReference` names on its own, and a
 * vocabulary read five ways is five vocabularies.
 *
 * Structural only. Whether a resource type may stand where it does — an
 * argument at the top of an input shape, never in a result nor below a field
 * (ADR-015 D1 governs an argument by its field name) — is the analyzer's to
 * refuse, with the path, and the runtime's to refuse again.
 *
 * @module pcl/compose/capability-type
 */

import type * as AST from '../ast';
import { literalSetSource, literalValuesOf } from '../ast';
import { isResourceTypeName } from '../access/shape';
import { CAPABILITY_SCALAR_TYPES, COLLECTION_TYPE_LIMITS } from '../types';

/** A field type a tool schema carries, its aliases already followed. */
export type CarriedType =
  | { readonly kind: 'scalar'; readonly name: string }
  | {
      readonly kind: 'resource';
      readonly name: string;
      /** `Path<read>`, `Resource<ticket>`: the type as written, for a message. */
      readonly source: string;
    }
  | {
      readonly kind: 'literals';
      readonly values: readonly AST.LiteralTypeValue[];
    }
  | { readonly kind: 'array'; readonly items: CarriedType }
  | { readonly kind: 'object'; readonly fields: readonly CarriedField[] }
  /** `Option<T>`: `T` or `null` (ADR-072 D6). */
  | { readonly kind: 'option'; readonly inner: CarriedType }
  /**
   * `Map<K, V>`: a JSON object. `keys` is null for `String` keys, else the
   * closed set of key names (string literals, an enum's member names), each
   * optional (ADR-072 D1, ADR-043 A1 M4).
   */
  | {
      readonly kind: 'map';
      readonly keys: readonly string[] | null;
      readonly value: CarriedType;
    }
  /** `Set<T>`: an array whose items are unique by typed JSON equality. */
  | { readonly kind: 'set'; readonly items: CarriedType }
  /** `Tuple<A, B, …>` and `[A, B, …]`: a fixed-length array. */
  | { readonly kind: 'tuple'; readonly elements: readonly CarriedType[] }
  /** `Result<T, E>`: `{ ok: true, value }` or `{ ok: false, error }` (D11). */
  | {
      readonly kind: 'result';
      readonly value: CarriedType;
      readonly error: CarriedType;
    };

/** One field of a nested object, in declaration order. */
export interface CarriedField {
  readonly name: string;
  readonly optional: boolean;
  readonly type: CarriedType;
}

/** Why a type is not carried, and where inside it. */
export interface UncarriedPart {
  /** Field names from the field down, `[]` for an array's items. */
  readonly path: readonly string[];
  /** The node refused: the offending type, or the member of an object. */
  readonly node: AST.TypeNode | AST.ObjectTypeMember;
  readonly reason:
    | 'type'
    | 'member-kind'
    | 'quoted-name'
    | 'readonly'
    | 'duplicate'
    | 'array-arity'
    /**
     * One of the five forms of ADR-072 broken by its own rule — arity, a Map
     * key that is no string, a Set element that cannot be compared, an Option
     * of a type that admits null. `node` is the form; the analyzer names the
     * rule with its own code (`E_SEMANTIC_103`, `210`–`214`).
     */
    | 'collection';
}

export type CarriedReading =
  | { readonly ok: true; readonly type: CarriedType }
  | ({ readonly ok: false } & UncarriedPart);

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

function refuse(
  node: AST.TypeNode | AST.ObjectTypeMember,
  reason: UncarriedPart['reason'],
  path: readonly string[] = []
): CarriedReading {
  return { ok: false, path, node, reason };
}

function within(segment: string, inner: CarriedReading): CarriedReading {
  return inner.ok ? inner : { ...inner, path: [segment, ...inner.path] };
}

/**
 * The carried type a field type denotes, or the first part of it that is not
 * one — with its path, so a refusal names `label.color`, not `label`.
 */
export function readCarriedType(type: AST.TypeNode): CarriedReading {
  // A literal set — `"draft" | "final"`, `1 | 2`, `true` — is a JSON
  // `enum` / `const`: a schema carries it, and the runtime checks membership.
  const literals = literalValuesOf(type);
  if (literals !== null)
    return { ok: true, type: { kind: 'literals', values: literals } };

  if (type.kind === 'ObjectType') return readObject(type);
  if (type.kind === 'TupleType') {
    return readTuple(type, (type as AST.TupleType).elements);
  }
  if (type.kind !== 'TypeReference') return refuse(type, 'type');

  const reference = type as AST.TypeReference;
  const name = referenceName(reference);
  const args = reference.typeArguments ?? [];

  const collection = COLLECTION_READERS[name];
  if (collection !== undefined) return collection(reference, args);

  if ((CAPABILITY_SCALAR_TYPES as readonly string[]).includes(name)) {
    return args.length === 0
      ? { ok: true, type: { kind: 'scalar', name } }
      : refuse(type, 'type');
  }

  // A resource type is carried as a string (a number for `Port`) and decided
  // by the persona's access policy before the handler runs (ADR-015 D1). Its
  // own spelling — `Path<read>`, `Resource<K>` — is checked where the field is.
  if (isResourceTypeName(name)) {
    const argument = args[0];
    const source =
      argument && argument.kind === 'TypeReference'
        ? `${name}<${referenceName(argument as AST.TypeReference)}>`
        : name;
    return { ok: true, type: { kind: 'resource', name, source } };
  }

  if (name === 'Array') {
    if (args.length !== 1) return refuse(type, 'array-arity');
    const items = within('[]', readCarriedType(args[0]!));
    return items.ok
      ? { ok: true, type: { kind: 'array', items: items.type } }
      : items;
  }

  return refuse(type, 'type');
}

/** Reads each argument, its refusal carrying `segment` (none when empty). */
function readArgument(argument: AST.TypeNode, segment: string): CarriedReading {
  const inner = readCarriedType(argument);
  return segment === '' ? inner : within(segment, inner);
}

/** A key a JSON object can have: `String` (null) or string literals. */
function stringKeys(type: CarriedType): readonly string[] | null | undefined {
  if (type.kind === 'scalar') return type.name === 'String' ? null : undefined;
  if (type.kind !== 'literals') return undefined;
  return type.values.every((value) => typeof value === 'string')
    ? (type.values as readonly string[])
    : undefined;
}

/** `String`, `Int`, `Bool` or literals: what typed JSON equality compares. */
function isComparable(type: CarriedType): boolean {
  if (type.kind === 'literals') return true;
  return (
    type.kind === 'scalar' &&
    (type.name === 'String' || type.name === 'Int' || type.name === 'Bool')
  );
}

function readTuple(
  node: AST.TypeNode,
  args: readonly AST.TypeNode[]
): CarriedReading {
  const { minTupleElements, maxTupleElements } = COLLECTION_TYPE_LIMITS;
  if (args.length < minTupleElements || args.length > maxTupleElements) {
    return refuse(node, 'collection');
  }
  const elements: CarriedType[] = [];
  for (const [index, argument] of args.entries()) {
    const element = readArgument(argument, `[${index}]`);
    if (!element.ok) return element;
    elements.push(element.type);
  }
  return { ok: true, type: { kind: 'tuple', elements } };
}

type CollectionReader = (
  node: AST.TypeReference,
  args: readonly AST.TypeNode[]
) => CarriedReading;

/**
 * The five forms of ADR-072 D2, each read only when its own rule holds; one
 * that breaks it is refused as the form (`collection`), so the analyzer can
 * report the rule's code rather than "not carried".
 */
const COLLECTION_READERS: Readonly<Record<string, CollectionReader>> = {
  Option: (node, args) => {
    if (args.length !== 1) return refuse(node, 'collection');
    const inner = readArgument(args[0]!, '');
    if (!inner.ok) return inner;
    // `Option<Option<T>>` would make two nulls of one (E_SEMANTIC_213).
    if (inner.type.kind === 'option') return refuse(node, 'collection');
    return { ok: true, type: { kind: 'option', inner: inner.type } };
  },
  Map: (node, args) => {
    if (args.length !== 2) return refuse(node, 'collection');
    const key = readArgument(args[0]!, '');
    if (!key.ok) return refuse(node, 'collection');
    const keys = stringKeys(key.type);
    if (keys === undefined) return refuse(node, 'collection');
    const value = readArgument(args[1]!, '<key>');
    if (!value.ok) return value;
    return { ok: true, type: { kind: 'map', keys, value: value.type } };
  },
  Set: (node, args) => {
    if (args.length !== 1) return refuse(node, 'collection');
    const items = readArgument(args[0]!, '[]');
    if (!items.ok) return items;
    if (!isComparable(items.type)) return refuse(node, 'collection');
    return { ok: true, type: { kind: 'set', items: items.type } };
  },
  Tuple: (node, args) => readTuple(node, args),
  Result: (node, args) => {
    if (args.length !== 2) return refuse(node, 'collection');
    const value = readArgument(args[0]!, 'value');
    if (!value.ok) return value;
    const error = readArgument(args[1]!, 'error');
    if (!error.ok) return error;
    return {
      ok: true,
      type: { kind: 'result', value: value.type, error: error.type },
    };
  },
};

function readObject(type: AST.ObjectType): CarriedReading {
  const fields: CarriedField[] = [];
  const seen = new Set<string>();
  for (const member of type.members) {
    if (member.kind !== 'PropertySignature')
      return refuse(member, 'member-kind');
    const property = member as AST.PropertySignature;
    if (property.name.kind !== 'Identifier')
      return refuse(member, 'quoted-name');
    const name = property.name.name;
    // A shape describes JSON a model or a host produces: `readonly` would
    // change nothing the runtime checks, and is refused rather than dropped.
    if (property.readonly) return refuse(member, 'readonly', [name]);
    if (seen.has(name)) return refuse(member, 'duplicate', [name]);
    seen.add(name);
    const inner = within(name, readCarriedType(property.type));
    if (!inner.ok) return inner;
    fields.push({ name, optional: property.optional, type: inner.type });
  }
  return { ok: true, type: { kind: 'object', fields } };
}

/**
 * The carried type a capability field declares, or null when a tool schema
 * cannot carry it — the **one** vocabulary, read by the alias resolution for
 * both spellings, by the analyzer's shape check and by every consumer past it.
 */
export function describeCapabilityType(type: AST.TypeNode): CarriedType | null {
  const reading = readCarriedType(type);
  return reading.ok ? reading.type : null;
}

/**
 * `label.color`, `items[].name`, `pair[1]`, `labels.<key>` — a path as a
 * reader writes it. A field name is an identifier, so a segment opening with
 * `[` is always a position.
 */
export function pathSource(path: readonly string[]): string {
  return path.reduce(
    (out, segment) =>
      segment.startsWith('[')
        ? `${out}${segment}`
        : out === ''
          ? segment
          : `${out}.${segment}`,
    ''
  );
}

/**
 * `String`, `Array<Int>`, `{ name: String, color?: String }` — a carried type
 * as PCL source, fields in declaration order: what a refusal says it expected.
 */
export function carriedTypeSource(type: CarriedType): string {
  switch (type.kind) {
    case 'scalar':
      return type.name;
    case 'resource':
      return type.source;
    case 'literals':
      return literalSetSource(type.values);
    case 'array':
      return `Array<${carriedTypeSource(type.items)}>`;
    case 'object':
      return type.fields.length === 0
        ? '{}'
        : `{ ${type.fields
            .map(
              (field) =>
                `${field.name}${field.optional ? '?' : ''}: ${carriedTypeSource(field.type)}`
            )
            .join(', ')} }`;
    case 'option':
      return `Option<${carriedTypeSource(type.inner)}>`;
    case 'map':
      return `Map<${type.keys === null ? 'String' : literalSetSource(type.keys)}, ${carriedTypeSource(type.value)}>`;
    case 'set':
      return `Set<${carriedTypeSource(type.items)}>`;
    case 'tuple':
      return `Tuple<${type.elements.map(carriedTypeSource).join(', ')}>`;
    case 'result':
      return `Result<${carriedTypeSource(type.value)}, ${carriedTypeSource(type.error)}>`;
  }
}

/** The carried types directly inside one, each with its path segment. */
export function carriedChildren(
  type: CarriedType
): readonly (readonly [string, CarriedType])[] {
  switch (type.kind) {
    case 'array':
    case 'set':
      return [['[]', type.items]];
    case 'object':
      return type.fields.map((field) => [field.name, field.type] as const);
    case 'option':
      return [['', type.inner]];
    case 'map':
      return [['<key>', type.value]];
    case 'tuple':
      return type.elements.map((element, i) => [`[${i}]`, element] as const);
    case 'result':
      return [
        ['value', type.value],
        ['error', type.error],
      ];
    default:
      return [];
  }
}

/**
 * Every resource type below the top of a field, by path — `[]` for one that
 * is the field itself. The access policy governs an argument by its field
 * name (ADR-015 D1); a resource inside an object, an array or any of the five
 * forms would be offered to the model and reach the handler with no policy
 * deciding it. `Option<Path<read>>` is nested too: `null` is no path for a
 * policy to decide, and the field would be governed only when present.
 */
export function nestedResourcePaths(type: CarriedType): readonly string[][] {
  const out: string[][] = [];
  const walk = (at: CarriedType, path: string[], below: boolean): void => {
    if (at.kind === 'resource') {
      if (below) out.push(path);
      return;
    }
    for (const [segment, child] of carriedChildren(at)) {
      walk(child, segment === '' ? path : [...path, segment], true);
    }
  };
  walk(type, [], false);
  return out;
}
