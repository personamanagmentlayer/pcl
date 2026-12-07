/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — resource types in a capability shape (ADR-015 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `path: Path<read>`, `target: Url`, `ticket: Resource<ticket>`. Declaring the
 * type is what makes an argument governable; this module is the one reading of
 * those types, shared by the analyzer (which refuses a malformed one), the
 * runtime (which authorizes each such argument) and the targets.
 *
 * On the wire every resource is a JSON string except `Port`, a number: a model
 * produces JSON, and nothing is coerced (ADR-013 D2).
 *
 * @module @pcl/access/shape
 */

import type * as AST from '../ast';
import type { AccessMode } from './decide';
import {
  CAPABILITY_RESOURCE_TYPES,
  PATH_MODES,
  RESOURCE_KINDS,
  RESOURCE_TYPE_OF_KIND,
  type ResourceKind,
} from './vocabulary';

/** A resource-typed capability field, as the access check reads it. */
export interface ResourceField {
  readonly field: string;
  readonly kind: ResourceKind;
  /** `K` of `Resource<K>`; null for every other kind. */
  readonly namespace: string | null;
  /** How a `Path` is used; null for every other kind. */
  readonly mode: AccessMode;
  readonly optional: boolean;
}

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/** Whether a type name is one of the resource types. */
export function isResourceTypeName(name: string): boolean {
  return (CAPABILITY_RESOURCE_TYPES as readonly string[]).includes(name);
}

/** The kind a resource type name carries. */
function kindOfType(name: string): ResourceKind | null {
  return (
    RESOURCE_KINDS.find((kind) => RESOURCE_TYPE_OF_KIND[kind] === name) ?? null
  );
}

/**
 * Why a resource type is written wrongly, or null when it is well formed.
 *
 * `Path` takes an optional `<read>` or `<write>`; `Resource` requires `<K>`;
 * every other resource type takes no argument.
 */
export function resourceTypeProblem(type: AST.TypeNode): string | null {
  if (type.kind !== 'TypeReference') return null;
  const reference = type as AST.TypeReference;
  const name = referenceName(reference);
  if (!isResourceTypeName(name)) return null;
  const args = reference.typeArguments ?? [];
  const argName =
    args.length === 1 && args[0]!.kind === 'TypeReference'
      ? referenceName(args[0] as AST.TypeReference)
      : null;

  if (name === 'Path') {
    if (args.length === 0) return null;
    return argName !== null &&
      (PATH_MODES as readonly string[]).includes(argName)
      ? null
      : 'Path takes <read> or <write>, or nothing for a path the capability may both read and write';
  }
  if (name === 'Resource') {
    return argName !== null && /^[A-Za-z_][A-Za-z0-9_]*$/.test(argName)
      ? null
      : 'Resource names its namespace: Resource<ticket>, governed by resource ticket { … }';
  }
  return args.length === 0 ? null : `${name} takes no type argument`;
}

/** The resource field a capability field declares, or null for a scalar one. */
export function resourceFieldOf(
  field: AST.CapabilityField
): ResourceField | null {
  if (field.type.kind !== 'TypeReference') return null;
  const reference = field.type as AST.TypeReference;
  const name = referenceName(reference);
  const kind = kindOfType(name);
  if (kind === null || resourceTypeProblem(field.type) !== null) return null;
  const arg = reference.typeArguments?.[0];
  const argName =
    arg && arg.kind === 'TypeReference'
      ? referenceName(arg as AST.TypeReference)
      : null;

  return {
    field: field.name.name,
    kind,
    namespace: kind === 'resource' ? argName : null,
    mode:
      kind !== 'path'
        ? null
        : argName === 'read' || argName === 'write'
          ? argName
          : 'read-write',
    optional: field.optional,
  };
}

/** Every resource field of a capability's input shape. */
export function resourceFields(
  decl: AST.CapabilityDeclaration
): readonly ResourceField[] {
  const out: ResourceField[] = [];
  for (const field of decl.input?.fields ?? []) {
    const resource = resourceFieldOf(field);
    if (resource) out.push(resource);
  }
  return out;
}

/** The JSON Schema a resource field is offered to a model as. */
export function resourceJsonSchema(
  kind: ResourceKind
): Record<string, unknown> {
  switch (kind) {
    case 'port':
      return { type: 'integer', minimum: 1, maximum: 65_535 };
    case 'path':
      return { type: 'string', description: 'An absolute filesystem path' };
    case 'url':
      return { type: 'string', description: 'An absolute URL' };
    case 'host':
      return { type: 'string', description: 'A host name or IP address' };
    case 'protocol':
      return { type: 'string', description: 'A scheme or protocol name' };
    case 'endpoint':
      return {
        type: 'string',
        description: 'host[:port], optionally scheme://',
      };
    case 'resource':
      return { type: 'string', description: 'An identifier' };
    case 'topic':
      return { type: 'string', description: 'A topic label' };
  }
}
