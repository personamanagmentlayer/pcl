/**
 * Which implementation a capability is, and which tool names a declaration
 * inherits (ADR-040).
 *
 * Two questions the desugar and the inheritance resolution both ask, answered
 * once here so the two cannot disagree:
 *
 * - **the implementation key** — `search` for a top-level declaration and for a
 *   persona's own `fn` that replaces nothing; `Searchable::search` for an
 *   interface's `fn`; `Archivist::search` for a persona's `fn` that replaces
 *   one it inherits. The key names the file (`capabilities/<Owner>/<name>.*`)
 *   and the handler; the **tool name** the model, the tool policy, `access`,
 *   `approval` and the audit read is always the key's last segment.
 * - **the inherited tool names** (phase 1) — read from the declarations as
 *   written, before any key exists, which is what lets the desugar decide that
 *   a persona's `fn search` is an override without first resolving what the
 *   persona inherits. Phase 2 (`resolveEffectivePersona`) then resolves the
 *   keys and shapes on the rewritten program, and the two must agree — a test
 *   holds them to it.
 *
 * Pure: every lookup is supplied by the caller.
 *
 * @module pcl/compose/capability-identity
 */

import type * as AST from '../ast';
import type { InterfaceLookup, PersonaLookup } from './persona-inheritance';

/**
 * What resolving inherited capabilities needs to see besides the declaration
 * itself. Every member is required: an absent lookup would read as "inherits
 * nothing", which is how an override silently stops being one.
 */
export interface CapabilityLookups {
  readonly persona: PersonaLookup;
  readonly interface: InterfaceLookup;
  /**
   * The capabilities an interface's `fn` members became, in declaration order,
   * once its program was desugared — an interface imported from another file
   * arrives that way, with no `fn` left in its body.
   */
  readonly interfaceCapabilities: (
    decl: AST.InterfaceDeclaration
  ) => readonly AST.CapabilityDeclaration[];
  /** A capability by implementation key, as written where `from` sits. */
  readonly capability: (
    key: string,
    from: AST.PersonaDeclaration | AST.InterfaceDeclaration
  ) => AST.CapabilityDeclaration | null;
  /**
   * The key a capability declaration runs under — {@link runKey} — or null
   * when these lookups hold no scope for it. Required: a key computed without
   * the enclosing modules sent `module A`'s and `module B`'s `lookup` to one
   * handler.
   */
  readonly capabilityKey: (decl: AST.CapabilityDeclaration) => string | null;
  /**
   * The key of the skill `written` designates where `from` writes it — an
   * ancestor's `requires(Careful)` names its own module's `Careful` (ADR-041
   * D3) — or null when nothing there declares that skill. Two entries are one
   * composition exactly when their keys are equal, never by their spelling.
   */
  readonly skillKey: (
    written: string,
    from: AST.PersonaDeclaration
  ) => string | null;
}

/**
 * `Owner::name` or `name`, as declared — relative to the module the
 * declaration sits in, which is how a document nests it (ADR-041 D10).
 */
export function implementationKey(decl: AST.CapabilityDeclaration): string {
  return keyOf(decl.origin, decl.id.name);
}

/**
 * The key a capability runs under: the path of its enclosing modules, then
 * its implementation key — `lookup`, `Tools::lookup`, `Searchable::search`,
 * `M::Searchable::search`, `M::P::search` (ADR-041 D3 over ADR-040). The
 * handler is registered under it and `capabilities/<segments>/…` holds its
 * file. Unambiguous: a scope never holds a module and another declaration of
 * one name (ADR-041 D5), so a segment is a module or an owner, never both.
 */
export function runKey(
  modulePath: readonly string[],
  decl: AST.CapabilityDeclaration
): string {
  const key = implementationKey(decl);
  return modulePath.length === 0 ? key : `${modulePath.join('::')}::${key}`;
}

/** {@link CapabilityLookups.capabilityKey}, or a declaration no module holds. */
export function capabilityRunKey(
  decl: AST.CapabilityDeclaration,
  lookups: CapabilityLookups
): string {
  // Null only for a declaration the lookups never indexed — one a host built
  // and handed over outside any program, which no module encloses.
  return lookups.capabilityKey(decl) ?? implementationKey(decl);
}

/** The key a declaration of `name` from `origin` has — before it is built. */
export function keyOf(origin: AST.CapabilityOrigin, name: string): string {
  if (origin.kind === 'file') return name;
  if (origin.kind === 'persona' && !origin.redefines) return name;
  return `${origin.name.name}::${name}`;
}

/** The model-facing name of a key: its last segment, always. */
export function toolNameOf(key: string): string {
  const at = key.lastIndexOf('::');
  return at === -1 ? key : key.slice(at + 2);
}

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/**
 * The tool names a persona or interface declares itself: its `fn` members,
 * the capabilities they became once desugared, and — for a persona — the last
 * segment of every name it writes in `capabilities: [...]`.
 */
export function ownToolNames(
  decl: AST.PersonaDeclaration | AST.InterfaceDeclaration,
  lookups: CapabilityLookups
): ReadonlySet<string> {
  const names = new Set<string>();
  if (decl.kind === 'InterfaceDeclaration') {
    for (const member of decl.members) {
      if (member.kind === 'MethodDeclaration') names.add(member.name.name);
    }
    for (const capability of lookups.interfaceCapabilities(decl)) {
      names.add(capability.id.name);
    }
    return names;
  }
  for (const member of decl.body.members) {
    if (member.kind === 'MethodDeclaration') {
      names.add((member as AST.MethodDeclaration).name.name);
    } else if (member.kind === 'PersonaCapabilitiesDeclaration') {
      for (const reference of (member as AST.PersonaCapabilitiesDeclaration)
        .capabilities) {
        names.add(toolNameOf(referenceName(reference)));
      }
    }
  }
  return names;
}

/** The declarations a persona or interface inherits from directly. */
function directSources(
  decl: AST.PersonaDeclaration | AST.InterfaceDeclaration,
  lookups: CapabilityLookups
): (AST.PersonaDeclaration | AST.InterfaceDeclaration)[] {
  const found: (AST.PersonaDeclaration | AST.InterfaceDeclaration | null)[] =
    [];
  if (decl.kind === 'PersonaDeclaration') {
    if (decl.extends != null) {
      found.push(lookups.persona(referenceName(decl.extends), decl));
    }
    for (const reference of decl.implements ?? []) {
      found.push(lookups.interface(referenceName(reference), decl));
    }
  } else {
    for (const reference of decl.extends ?? []) {
      found.push(lookups.interface(referenceName(reference), decl));
    }
  }
  return found.filter(
    (entry): entry is AST.PersonaDeclaration | AST.InterfaceDeclaration =>
      entry !== null
  );
}

/**
 * Every tool name `owner` inherits — through `extends` and `implements`,
 * transitively through interface `extends` (phase 1 of ADR-040).
 *
 * Each declaration is visited once, so a diamond costs its edges and a cycle
 * terminates; an unknown name or a cycle contributes nothing here, because the
 * resolution that reports it (phase 2 and the existing checks) is elsewhere and
 * reporting it twice would be a cascade.
 */
export function inheritedToolNames(
  owner: AST.PersonaDeclaration | AST.InterfaceDeclaration,
  lookups: CapabilityLookups
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const source of inheritedSources(owner, lookups)) {
    for (const name of ownToolNames(source, lookups)) names.add(name);
  }
  return names;
}

/**
 * Every declaration `owner` inherits from — its ancestors, the interfaces
 * they and it implement, and what those interfaces extend — each once. What a
 * swap of one of them has to rebuild `owner` for (ADR-010 A1).
 */
export function inheritedSources(
  owner: AST.PersonaDeclaration | AST.InterfaceDeclaration,
  lookups: CapabilityLookups
): readonly (AST.PersonaDeclaration | AST.InterfaceDeclaration)[] {
  const found: (AST.PersonaDeclaration | AST.InterfaceDeclaration)[] = [];
  const seen = new Set<object>([owner]);
  const pending = directSources(owner, lookups);
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    found.push(next);
    pending.push(...directSources(next, lookups));
  }
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
//                              Shape identity
// ─────────────────────────────────────────────────────────────────────────────

/** Where two shapes first differ, for a message that names the field. */
export interface ShapeDifference {
  readonly side: 'input' | 'output';
  readonly field: string;
  readonly reason: 'removed' | 'added' | 'type' | 'optionality';
}

/**
 * A type as a comparable string: aliases are already expanded in a built
 * shape, `T[]` reads as `Array<T>`, object fields and union members are sorted.
 * Spans and raw spellings never take part.
 */
export function canonicalType(type: AST.TypeNode): string {
  switch (type.kind) {
    case 'TypeReference': {
      const args = type.typeArguments ?? [];
      const name = referenceName(type);
      return args.length === 0
        ? name
        : `${name}<${args.map(canonicalType).join(', ')}>`;
    }
    case 'ArrayType':
      return `Array<${canonicalType(type.elementType)}>`;
    case 'ParenthesizedType':
      return canonicalType(type.type);
    case 'LiteralType':
      return JSON.stringify(type.literal.value);
    case 'UnionType':
      return [...type.types.map(canonicalType)].sort().join(' | ');
    case 'ObjectType':
      return `{ ${[...type.members]
        .map((member) => {
          if (member.kind !== 'PropertySignature') return member.kind;
          const name =
            member.name.kind === 'Identifier'
              ? member.name.name
              : member.name.value;
          return `${name}${member.optional ? '?' : ''}: ${canonicalType(member.type)}`;
        })
        .sort()
        .join(', ')} }`;
    default:
      return type.kind;
  }
}

function fieldsOf(
  shape: AST.CapabilityShape | null
): ReadonlyMap<string, AST.CapabilityField> {
  // An absent input and an empty one agree, as `validateShape` reads them.
  return new Map(
    (shape?.fields ?? []).map((field) => [field.name.name, field])
  );
}

function sideDifference(
  side: 'input' | 'output',
  own: AST.CapabilityShape | null,
  inherited: AST.CapabilityShape | null
): ShapeDifference | null {
  const ownFields = fieldsOf(own);
  const inheritedFields = fieldsOf(inherited);
  for (const [name, field] of inheritedFields) {
    const mine = ownFields.get(name);
    if (!mine) return { side, field: name, reason: 'removed' };
    if (mine.optional !== field.optional) {
      return { side, field: name, reason: 'optionality' };
    }
    if (canonicalType(mine.type) !== canonicalType(field.type)) {
      return { side, field: name, reason: 'type' };
    }
  }
  for (const name of ownFields.keys()) {
    if (!inheritedFields.has(name))
      return { side, field: name, reason: 'added' };
  }
  return null;
}

/**
 * Where a redefinition's shape departs from the inherited one, or null when
 * they are the same capability. Field order never matters; optionality does.
 */
export function shapeDifference(
  own: AST.CapabilityDeclaration,
  inherited: AST.CapabilityDeclaration
): ShapeDifference | null {
  return (
    sideDifference('input', own.input, inherited.input) ??
    sideDifference('output', own.output, inherited.output)
  );
}

/** `search(q: String) -> { hits: Array<String> }`, for a message. */
export function describeSignature(decl: AST.CapabilityDeclaration): string {
  const fields = (shape: AST.CapabilityShape | null): string =>
    (shape?.fields ?? [])
      .map(
        (field) =>
          `${field.name.name}${field.optional ? '?' : ''}: ${canonicalType(field.type)}`
      )
      .join(', ');
  return `${decl.id.name}(${fields(decl.input)}) -> { ${fields(decl.output)} }`;
}
