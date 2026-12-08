/**
 * The type vocabulary of a capability field (ADR-013 D2, amendment A1) — read
 * **once** into a `CarriedType`, and walked by every consumer.
 *
 * A model produces JSON, so a field carries what JSON can express and a
 * provider can validate: a scalar, a set of literals, a resource type (ADR-015
 * D1), an `Array<T>` of a carried type, and an object `{ name: T, … }` whose
 * fields are carried in turn, to any depth (A1). Anything else — a persona
 * type, a map, a function, a generic — is refused by name rather than
 * approximated, because a shape that is "mostly" checked is a check that
 * silently does not happen.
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
import { CAPABILITY_SCALAR_TYPES } from '../types';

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
  | { readonly kind: 'object'; readonly fields: readonly CarriedField[] };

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
    | 'array-arity';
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
  if (type.kind !== 'TypeReference') return refuse(type, 'type');

  const reference = type as AST.TypeReference;
  const name = referenceName(reference);
  const args = reference.typeArguments ?? [];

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

/** `label.color`, `items[].name` — a path as a reader writes it. */
export function pathSource(path: readonly string[]): string {
  return path.reduce(
    (out, segment) =>
      segment === '[]'
        ? `${out}[]`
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
  }
}

/**
 * Every resource type below the top of a field, by path — `[]` for one that
 * is the field itself. The access policy governs an argument by its field
 * name (ADR-015 D1); a resource inside an object or an array would be offered
 * to the model and reach the handler with no policy deciding it.
 */
export function nestedResourcePaths(type: CarriedType): readonly string[][] {
  const out: string[][] = [];
  const walk = (at: CarriedType, path: string[]): void => {
    switch (at.kind) {
      case 'resource':
        if (path.length > 0) out.push(path);
        return;
      case 'array':
        walk(at.items, [...path, '[]']);
        return;
      case 'object':
        for (const field of at.fields) walk(field.type, [...path, field.name]);
        return;
      default:
        return;
    }
  };
  walk(type, []);
  return out;
}
