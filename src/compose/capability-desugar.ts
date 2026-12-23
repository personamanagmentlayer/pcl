/**
 * `fn` is the function-shaped spelling of a capability declaration (ADR-026).
 *
 * One resolution, shared by the semantic analyzer, the runtime and the five
 * generation targets (ADR-026 D2) — the same doctrine as
 * `resolveEffectivePersona` next door, and for the same measured reason: three
 * implementations are three sets of rules, and the forgotten one is always a
 * target. Here the stake is sharper still, because the state this replaces was
 * not a disagreement but a trap: a `fn` parsed, its body was discarded in
 * silence, and the TypeScript target emitted an exported function whose body
 * was `throw new Error("Not implemented")`.
 *
 * After this rewrite **no consumer sees a `fn`**: a top-level `fn` has become a
 * `CapabilityDeclaration`, a persona's `fn` has become a declaration plus an
 * entry in that persona's `capabilities: [...]` (D3), and an interface's `fn`
 * a declaration keyed by the interface, which its implementers inherit
 * (ADR-040). Nothing downstream needs to learn a second spelling.
 *
 * Pure: the only lookup that touches a disk — does this project implement that
 * name — is supplied by the caller as a `CapabilityImplementationResolver`, so
 * the analyzer and the runtime cannot disagree about what a declaration means,
 * and a semantic test needs no filesystem.
 *
 * Idempotent: a second pass finds no `fn` left and returns the program it was
 * given, which is what lets three consumers each call it without plumbing the
 * result between them.
 *
 * @module pcl/compose/capability-desugar
 */

import type * as AST from '../ast';
import { enumNameType, literalValuesOf } from '../ast';
import { assertNoRefusedForms } from './refused-forms';
import {
  describeCapabilityType,
  readCarriedType,
  type UncarriedPart,
} from './capability-type';
import { inputTypeSource, type InputField, type InputType } from './input-type';
import {
  canonicalDeclarations,
  indexProgramScopes,
  resolveReference,
  type DeclarationScope,
  type ProgramScopes,
  type ScopedNode,
} from './scope';
import {
  implementationKey,
  inheritedToolNames,
  keyOf,
  runKey,
  type CapabilityLookups,
} from './capability-identity';
import type { CapabilityImplementationResolver, Span } from '../types';
import { COLLECTION_TYPE_LIMITS } from '../types';
import { derivedProgram } from './analysed';

/**
 * Why a `fn` could not become a capability.
 *
 * Returned as data rather than as diagnostics: the analyzer funnels these
 * through its own `error()` so deduplication, origin and suggestion stay in one
 * place, and this module stays testable without a diagnostic bag.
 */
export type FnProblem =
  /**
   * A body in the file — `E_SEMANTIC_060`. The calculation lives in the
   * project, at the path the key names (`Searchable::search` →
   * `capabilities/Searchable/search.ts`, ADR-040).
   */
  | {
      readonly kind: 'body';
      readonly name: string;
      readonly key: string;
      readonly span: Span;
    }
  /**
   * `async` or a modifier on a signature — `E_SEMANTIC_065`. A type parameter
   * and a decorator are refused for every declaration alike, `fn` included
   * (`E_SEMANTIC_125`, `124`; ADR-039), by `./refused-forms`.
   */
  | {
      readonly kind: 'modifier';
      readonly name: string;
      readonly modifier: string;
      readonly span: Span;
    }
  /**
   * `override fn x` with nothing to redefine — `E_SEMANTIC_133` (ADR-040
   * addendum). `owner` is where the `fn` is written; `inherited` the tool
   * names the persona does inherit, so a typo can be pointed at.
   */
  | {
      readonly kind: 'override-without-inherited';
      readonly name: string;
      readonly owner:
        | { readonly kind: 'file' }
        | { readonly kind: 'persona' | 'interface'; readonly name: string };
      readonly inherited: readonly string[];
      readonly span: Span;
    }
  /** No `-> …`: nothing would validate the host's result — `E_SEMANTIC_043`. */
  | {
      readonly kind: 'missing-return-type';
      readonly name: string;
      readonly span: Span;
    }
  /** A return type that is not a shape and names no `type` resolving to one. */
  | {
      readonly kind: 'return-type-not-a-shape';
      readonly name: string;
      readonly described: string;
      readonly span: Span;
    }
  /** A parameter that cannot become a named field: a pattern, a rest, a default. */
  | {
      readonly kind: 'parameter-not-a-field';
      readonly name: string;
      readonly reason: 'pattern' | 'rest' | 'default' | 'untyped';
      readonly span: Span;
    }
  /** A `type` alias that refers to itself, directly or through others. */
  | ({
      readonly kind: 'type-cycle';
      readonly name: string;
      readonly alias: string;
      /** Where in the field the alias is named: `[]` for the field itself. */
      readonly path: readonly string[];
      readonly span: Span;
    } & AliasSite)
  /** An alias that resolves outside the shape vocabulary — named, not approximated. */
  | ({
      readonly kind: 'alias-outside-vocabulary';
      readonly name: string;
      readonly alias: string;
      readonly resolved: string;
      /**
       * The generic alias the chain reached, when that is why it left the
       * vocabulary: a schema has no type parameters, and saying so is a
       * different fix from "use a scalar".
       */
      readonly generic: string | null;
      /**
       * Where in the field the uncarried part sits, alias expanded: `[]` for
       * the field itself, `['tag', 'color']` for `tag: { … }` whose `color`
       * names an alias, or whose alias has a field, that is not carried.
       */
      readonly path: readonly string[];
      readonly span: Span;
    } & AliasSite)
  /**
   * A parameter of a `fn` whose result could not be built, typed with
   * something no field carries. Whether the name is unknown (`E_TYPE_002`) or
   * declared and uncarried (`E_SEMANTIC_043`) is the analyzer's to say.
   */
  | {
      readonly kind: 'field-not-carried';
      readonly name: string;
      readonly field: AST.CapabilityField;
      readonly span: Span;
    }
  /** A `fn` and a `capability` of one name — `E_SEMANTIC_062`. */
  | {
      readonly kind: 'collision';
      readonly name: string;
      readonly span: Span;
    }
  /** Nothing in the project implements it — `E_SEMANTIC_061` (D5). */
  | {
      readonly kind: 'no-implementation';
      readonly name: string;
      /** The run key: modules, then `name` or `Owner::name` (ADR-040, ADR-041). */
      readonly key: string;
      readonly candidates: readonly string[];
      /**
       * For an owned key: the files the **bare** name resolves to. A persona
       * whose `fn` became an override, or a `fn` moved into an interface,
       * leaves its old `capabilities/<name>.*` behind, and that file
       * implements a different capability — the message says so.
       */
      readonly stale: readonly string[];
      /** Why the key is owned: an interface declares it, or it overrides. */
      readonly owner: {
        readonly kind: 'persona' | 'interface';
        readonly name: string;
      } | null;
      readonly span: Span;
    }
  /**
   * Several implementations: refused, never arbitrated by precedence (D4) —
   * for a `fn` and for a `capability { }` alike, since `pcl run` loads the
   * project's file for both and refuses the ambiguity at load.
   */
  | {
      readonly kind: 'ambiguous-implementation';
      readonly name: string;
      readonly paths: readonly string[];
      readonly span: Span;
    }
  /**
   * The project resolver refused the lookup itself: a key the folder cannot
   * hold, or an implementation (or folder) linking out of the project (D7).
   * `pcl run` refuses the same lookup at load.
   */
  | {
      readonly kind: 'unresolvable-implementation';
      readonly name: string;
      readonly reason: string;
      readonly span: Span;
    };

/**
 * Where an alias failed to resolve. Both spellings resolve through one
 * `resolveType`; the spelling only picks the code an author reads —
 * `E_SEMANTIC_065` for a signature, `E_SEMANTIC_043` for an `input { }` /
 * `output { }` block. `field` is the field kept in the rewritten declaration
 * with the type as written, so the analyzer reports it once and a consumer
 * past the analyzer never sees a field silently dropped; null when the alias
 * is a `fn`'s return type, which has no field of its own.
 */
interface AliasSite {
  readonly spelling: AST.CapabilityDeclaration['spelling'];
  readonly field: AST.CapabilityField | null;
}

/** The rewritten program, and every reason a `fn` was refused. */
export interface CapabilityDesugarResult {
  readonly program: AST.Program;
  readonly problems: readonly FnProblem[];
}

/**
 * A `type` or `enum` the program does not declare itself — one a file
 * imports (ADR-037) — as `from` names it: `from` is the alias whose body
 * names it, null for a field. Null when nothing of that name is visible there.
 *
 * Supplied only by the analyzer, which holds the import closure. A runtime or
 * a target is handed the loaded program, which already carries every
 * declaration it names, so they omit it.
 */
export type ForeignTypeLookup = (
  name: string,
  from: AST.TypeDeclaration | null
) => AST.TypeDeclaration | AST.EnumDeclaration | null;

/**
 * The alias a name denotes, read where `from` sits — the field (null) or the
 * alias whose body names it; undefined when the name is no alias there.
 */
type AliasTable = (
  name: string,
  from: AST.TypeDeclaration | null
) => AST.TypeDeclaration | undefined;

/** No alias at all: what a caller holding one persona, and no program, sees. */
const NO_ALIASES: AliasTable = () => undefined;

/** The name a declaration is known by, for a message and for a lookup. */
function typeReferenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/** A type as a reader wrote it, for a message that names what was refused. */
function describeType(type: AST.TypeNode): string {
  switch (type.kind) {
    case 'TypeReference': {
      const reference = type as AST.TypeReference;
      const name = typeReferenceName(reference);
      const args = reference.typeArguments ?? [];
      return args.length > 0
        ? `${name}<${args.map(describeType).join(', ')}>`
        : name;
    }
    case 'ObjectType':
      return 'a shape';
    case 'ArrayType':
      return `${describeType((type as AST.ArrayType).elementType)}[]`;
    default:
      return type.kind;
  }
}

/**
 * Collects every `type X = …` and every `enum X { … }` a signature may name.
 *
 * Generic aliases are collected too, so that a signature naming one is
 * refused **as** generic: a shape is a JSON schema, and a schema has no type
 * parameters. `resolveType` never follows one.
 *
 * An enum is collected as the union of its member names (`enumNameType`),
 * so a field typed with it carries the same `enum` schema and the same runtime
 * check as one typed with the union written out. One whose member has no
 * literal value is not: the analyzer refused it (E_SEMANTIC_134).
 */
function collectAliases(
  statements: readonly AST.Statement[],
  foreign: ForeignTypeLookup | undefined
): {
  readonly scopes: ProgramScopes;
  /** The aliases a field written in `scope` sees (null: the file's). */
  readonly in: (scope: DeclarationScope<ScopedNode> | null) => AliasTable;
  /** The `type` or `enum` an alias was made from (ADR-073 D5). */
  readonly origin: (alias: AST.TypeDeclaration) => AST.Statement | undefined;
  /** A declaration as the alias every reference to it resolves to. */
  readonly aliasOf: (
    decl: AST.TypeDeclaration | AST.EnumDeclaration
  ) => AST.TypeDeclaration | null;
} {
  // Each name resolves where it is written, by the one scope rule (ADR-041
  // D3): a field in module Review sees Review's `Report` before a top-level
  // one, `Review::Report` from outside, and never a module member bare. A
  // flat table let the first `Report` met anywhere answer for every module.
  const scopes = indexProgramScopes(statements);
  const aliases = new WeakMap<AST.Statement, AST.TypeDeclaration | null>();
  const origins = new WeakMap<AST.TypeDeclaration, AST.Statement>();
  const aliasOf = (
    decl: AST.TypeDeclaration | AST.EnumDeclaration
  ): AST.TypeDeclaration | null => {
    if (!aliases.has(decl)) {
      const alias = asAlias(decl);
      aliases.set(decl, alias);
      if (alias !== null) origins.set(alias, decl);
    }
    return aliases.get(decl) ?? null;
  };
  const resolveIn = (
    scope: DeclarationScope<ScopedNode>,
    name: string
  ): AST.TypeDeclaration | null => {
    const resolved = resolveReference(scope, name);
    if (!resolved.ok) return null;
    const declaration = resolved.entry.declaration;
    return declaration.kind === 'TypeDeclaration' ||
      declaration.kind === 'EnumDeclaration'
      ? aliasOf(declaration as AST.TypeDeclaration | AST.EnumDeclaration)
      : null;
  };

  return {
    scopes,
    origin: (alias) => origins.get(alias),
    aliasOf,
    in: (scope) => (name, from) => {
      // A field resolves from where it is written; an alias's body from
      // where that alias is declared. An imported alias's body names what
      // its own file sees, never this one — it has no scope here.
      const origin = from === null ? null : (origins.get(from) ?? null);
      const where =
        from === null
          ? (scope ?? scopes.file)
          : origin === null
            ? null
            : (scopes.scopeOf(origin) ?? null);
      if (where !== null) {
        const local = resolveIn(where, name);
        if (local !== null) return local;
      }
      const imported = foreign?.(name, from) ?? null;
      return imported === null ? undefined : (aliasOf(imported) ?? undefined);
    },
  };
}

/** A `type` as itself; an `enum` as the literal union it denotes, or null. */
/** The aliases `asAlias` made of an enum, so a reader can tell one apart. */
const ENUM_ALIASES = new WeakSet<AST.TypeDeclaration>();

function asAlias(
  decl: AST.TypeDeclaration | AST.EnumDeclaration
): AST.TypeDeclaration | null {
  if (decl.kind === 'TypeDeclaration') return decl;
  const type = enumNameType(decl);
  if (type === null) return null;
  const alias: AST.TypeDeclaration = {
    kind: 'TypeDeclaration',
    decorators: [],
    modifiers: decl.modifiers,
    id: decl.id,
    typeParameters: [],
    type,
    span: decl.span,
  };
  ENUM_ALIASES.add(alias);
  return alias;
}

type Resolution =
  | { readonly kind: 'resolved'; readonly type: AST.TypeNode }
  | {
      readonly kind: 'cycle';
      readonly alias: string;
      /** Where in the field the alias closing the loop is named. */
      readonly path: readonly string[];
    }
  | {
      readonly kind: 'outside';
      readonly alias: string;
      readonly resolved: string;
      readonly generic: string | null;
      /**
       * Where in the field the uncarried part sits: `[]` when the alias
       * itself is what the vocabulary does not carry, `['color']` when the
       * shape `Label` stands for has a field that is not.
       */
      readonly path: readonly string[];
    };

function under(
  segment: string,
  resolution: Exclude<Resolution, { kind: 'resolved' }>
): Resolution {
  return { ...resolution, path: [segment, ...resolution.path] };
}

/**
 * Follows `type` and `enum` aliases until a type that is not one — at the
 * top only. A `fn`'s return type goes through it: a result **is** a shape,
 * and each of its fields is then resolved by {@link resolveFieldType}.
 *
 * Cycles terminate by the visited set rather than by a depth limit: a limit
 * would make a deep-but-finite alias chain fail for the wrong reason, and the
 * refusal has to name the alias that closes the loop. The set holds names:
 * a chain crossing files reaches one declaration per name, the merged
 * namespace of ADR-037 D7.
 */
function followAliases(
  type: AST.TypeNode,
  aliases: AliasTable,
  seen: ReadonlySet<string> = new Set(),
  from: AST.TypeDeclaration | null = null
): Resolution {
  if (type.kind !== 'TypeReference') return { kind: 'resolved', type };
  if (describeCapabilityType(type) !== null) return { kind: 'resolved', type };

  const name = typeReferenceName(type as AST.TypeReference);
  const alias = aliases(name, from);
  if (!alias) return { kind: 'resolved', type };
  if (alias.typeParameters.length > 0) {
    return {
      kind: 'outside',
      alias: name,
      resolved: describeType(type),
      generic: name,
      path: [],
    };
  }
  if (seen.has(name)) return { kind: 'cycle', alias: name, path: [] };

  const next = followAliases(
    alias.type,
    aliases,
    new Set([...seen, name]),
    alias
  );
  // The alias is the name the author wrote, so it is the name the message
  // carries — not the innermost type they never mentioned.
  return next.kind === 'outside' ? { ...next, alias: name } : next;
}

/**
 * A field type with every alias followed, **at every depth** (ADR-013 D2,
 * amendment A1): `Label`, `Array<Label>`, `{ tag: Label }` and the fields of
 * `Label` itself. The result names no alias, so the runtime, the tool schema
 * and the targets read one tree and never a scope.
 *
 * A name that is no alias is returned as written: whether the vocabulary
 * carries it, and whether it names anything at all, is the analyzer's shape
 * check to say — it holds the scope, this pure rewrite does not.
 *
 * An alias whose expansion the vocabulary does not carry is refused **as that
 * alias**, with the path to the part that is not carried — the message names
 * what the author wrote (`Label`, at `color`), not the tree it hides. The
 * visited set travels down one path only, so `{ a: Label, b: Label }` is two
 * uses of one alias, and `type Node = { next: Node }` is a cycle.
 */
function resolveType(
  type: AST.TypeNode,
  aliases: AliasTable,
  seen: ReadonlySet<string>,
  from: AST.TypeDeclaration | null
): Resolution {
  if (type.kind === 'ObjectType') {
    return resolveObject(type as AST.ObjectType, aliases, seen, from);
  }
  if (type.kind === 'TupleType') {
    const tuple = type as AST.TupleType;
    const elements = resolveArguments(
      tuple.elements,
      (index) => `[${index}]`,
      aliases,
      seen,
      from
    );
    if (!Array.isArray(elements)) return elements as Resolution;
    return elements === tuple.elements
      ? { kind: 'resolved', type }
      : { kind: 'resolved', type: { ...tuple, elements } };
  }
  if (type.kind !== 'TypeReference') return { kind: 'resolved', type };

  const reference = type as AST.TypeReference;
  const name = typeReferenceName(reference);
  const args = reference.typeArguments ?? [];

  const segmentOf = ARGUMENT_SEGMENTS[name];
  if (segmentOf !== undefined && args.length > 0) {
    const resolved = resolveArguments(args, segmentOf, aliases, seen, from);
    if (!Array.isArray(resolved)) return resolved as Resolution;
    return resolved === args
      ? { kind: 'resolved', type }
      : { kind: 'resolved', type: { ...reference, typeArguments: resolved } };
  }
  if (describeCapabilityType(type) !== null) return { kind: 'resolved', type };

  const alias = aliases(name, from);
  if (!alias) return { kind: 'resolved', type };
  if (alias.typeParameters.length > 0) {
    return {
      kind: 'outside',
      alias: name,
      resolved: describeType(type),
      generic: name,
      path: [],
    };
  }
  if (seen.has(name)) return { kind: 'cycle', alias: name, path: [] };

  const next = resolveType(
    alias.type,
    aliases,
    new Set([...seen, name]),
    alias
  );
  if (next.kind === 'cycle') return next;
  if (next.kind === 'outside') return { ...next, alias: name };

  const reading = readCarriedType(next.type);
  if (reading.ok) return next;
  return {
    kind: 'outside',
    alias: name,
    resolved: describePart(reading),
    generic: null,
    path: reading.path,
  };
}

/**
 * The built-in forms whose arguments are field types of their own (ADR-072
 * D2), and the path segment a refusal inside each argument carries — the
 * same segments `readCarriedType` gives, so both spellings of a refusal
 * name one place.
 */
const ARGUMENT_SEGMENTS: Readonly<Record<string, (index: number) => string>> = {
  Array: () => '[]',
  Set: () => '[]',
  Option: () => '',
  Map: (index) => (index === 0 ? '' : '<key>'),
  Tuple: (index) => `[${index}]`,
  Result: (index) => (index === 0 ? 'value' : 'error'),
};

/**
 * Each argument resolved, the same array back when none changed; the first
 * refusal, under its segment, otherwise.
 */
function resolveArguments(
  args: readonly AST.TypeNode[],
  segmentOf: (index: number) => string,
  aliases: AliasTable,
  seen: ReadonlySet<string>,
  from: AST.TypeDeclaration | null
): readonly AST.TypeNode[] | Exclude<Resolution, { kind: 'resolved' }> {
  let changed = false;
  const out: AST.TypeNode[] = [];
  for (const [index, argument] of args.entries()) {
    const inner = resolveType(argument, aliases, seen, from);
    if (inner.kind !== 'resolved') {
      const segment = segmentOf(index);
      return segment === ''
        ? inner
        : { ...inner, path: [segment, ...inner.path] };
    }
    changed ||= inner.type !== argument;
    out.push(inner.type);
  }
  return changed ? out : args;
}

function resolveObject(
  type: AST.ObjectType,
  aliases: AliasTable,
  seen: ReadonlySet<string>,
  from: AST.TypeDeclaration | null
): Resolution {
  let changed = false;
  const members: AST.ObjectTypeMember[] = [];
  for (const member of type.members) {
    // Anything but a named property is the vocabulary's to refuse, with
    // its own reason, once the tree is read.
    if (member.kind !== 'PropertySignature') {
      members.push(member);
      continue;
    }
    const property = member as AST.PropertySignature;
    const inner = resolveType(property.type, aliases, seen, from);
    if (inner.kind !== 'resolved') {
      const segment =
        property.name.kind === 'Identifier'
          ? property.name.name
          : property.name.value;
      return under(segment, inner);
    }
    if (inner.type === property.type) {
      members.push(member);
      continue;
    }
    changed = true;
    members.push({ ...property, type: inner.type });
  }
  return { kind: 'resolved', type: changed ? { ...type, members } : type };
}

/** What a refused part is, for a message naming it. */
function describePart(part: UncarriedPart): string {
  switch (part.reason) {
    case 'type':
      return describeType(part.node as AST.TypeNode);
    case 'member-kind':
      return `a ${part.node.kind === 'MethodSignature' ? 'method' : 'index signature'} in a shape`;
    case 'quoted-name':
      return 'a quoted field name';
    case 'readonly':
      return 'a readonly field';
    case 'duplicate':
      return 'a field declared twice';
    case 'array-arity':
      return 'an Array without exactly one item type';
    case 'collection':
      return `${describeType(part.node as AST.TypeNode)}, which breaks its own rule`;
  }
}

/**
 * A field's type with its aliases followed — the same resolution for a `fn`
 * parameter, a `fn` result property and an `input { }` / `output { }` field.
 */
function resolveFieldType(type: AST.TypeNode, aliases: AliasTable): Resolution {
  return resolveType(type, aliases, new Set(), null);
}

/** The problem an unresolved field alias becomes, wherever it was written. */
function aliasProblem(
  resolution: Exclude<Resolution, { kind: 'resolved' }>,
  name: string,
  site: AliasSite,
  span: Span
): FnProblem {
  return resolution.kind === 'cycle'
    ? {
        kind: 'type-cycle',
        name,
        alias: resolution.alias,
        path: resolution.path,
        span,
        ...site,
      }
    : {
        kind: 'alias-outside-vocabulary',
        name,
        alias: resolution.alias,
        resolved: resolution.resolved,
        generic: resolution.generic,
        path: resolution.path,
        span,
        ...site,
      };
}

/** One `name: Type` field of a shape, built from a parameter or a property. */
function field(
  name: AST.Identifier,
  type: AST.TypeNode,
  optional: boolean,
  span: Span,
  bound: AST.Identifier | null = null
): AST.CapabilityField {
  return { kind: 'CapabilityField', name, type, optional, bound, span };
}

/** The signature of a `fn`, whichever node carried it. */
interface Signature {
  readonly id: AST.Identifier;
  readonly modifiers: readonly AST.Modifier[];
  readonly async: boolean;
  readonly parameters: readonly AST.Parameter[];
  readonly returnType: AST.TypeNode | null;
  readonly body: AST.BlockStatement | null;
  readonly span: Span;
}

function signatureOf(
  decl: AST.FunctionDeclaration | AST.MethodDeclaration
): Signature {
  return {
    id: decl.kind === 'FunctionDeclaration' ? decl.id : decl.name,
    modifiers: decl.modifiers,
    async: decl.async,
    parameters: decl.parameters,
    returnType: decl.returnType,
    body: decl.body,
    span: decl.span,
  };
}

/**
 * The input shape a parameter list becomes, and what it could not express.
 *
 * Every refusal is collected rather than the first returned, so one pass names
 * everything the author has to fix instead of sending them round a loop — the
 * rule `validateShape` already follows at runtime.
 */
function inputShape(
  signature: Signature,
  aliases: AliasTable,
  problems: FnProblem[]
): AST.CapabilityShape {
  const name = signature.id.name;
  const fields: AST.CapabilityField[] = [];

  for (const parameter of signature.parameters) {
    if (parameter.rest) {
      problems.push({
        kind: 'parameter-not-a-field',
        name,
        reason: 'rest',
        span: parameter.span,
      });
      continue;
    }
    if (parameter.name.kind !== 'Identifier') {
      problems.push({
        kind: 'parameter-not-a-field',
        name,
        reason: 'pattern',
        span: parameter.span,
      });
      continue;
    }
    // `region: Region = region` binds the argument to a persona parameter
    // (ADR-043 D3): a bare name, and nothing else. Whether it names a
    // parameter, of the field's enum, is the analyzer's to decide
    // (E_SEMANTIC_153). Any other default is a value the file would fix for
    // the model, which ADR-026 refuses: the model produces the arguments.
    const bound =
      parameter.initializer?.kind === 'Identifier'
        ? parameter.initializer
        : null;
    if (parameter.initializer !== null && bound === null) {
      problems.push({
        kind: 'parameter-not-a-field',
        name,
        reason: 'default',
        span: parameter.span,
      });
      continue;
    }
    if (parameter.type === null) {
      problems.push({
        kind: 'parameter-not-a-field',
        name,
        reason: 'untyped',
        span: parameter.span,
      });
      continue;
    }

    const resolved = resolveFieldType(parameter.type, aliases);
    const built = field(
      parameter.name as AST.Identifier,
      resolved.kind === 'resolved' ? resolved.type : parameter.type,
      parameter.optional,
      parameter.span,
      bound
    );
    if (resolved.kind !== 'resolved') {
      problems.push(
        aliasProblem(
          resolved,
          name,
          { spelling: 'fn', field: built },
          parameter.span
        )
      );
    }
    fields.push(built);
  }

  // A capability with no arguments has an empty shape, not an absent one:
  // `validateShape` reads an empty field list and an absent value as agreeing,
  // and an absent shape would mean "unchecked".
  return { kind: 'CapabilityShape', fields, span: signature.span };
}

/**
 * The output shape a return type becomes.
 *
 * A capability's output is a shape because that is what a model's tool result
 * is validated against (ADR-013 D2); so `-> { … }` is the spelling, and a
 * `type` naming such a shape resolves to it. A bare scalar return is refused
 * rather than wrapped in an invented field name: a field nobody wrote is a key
 * the host would have to guess.
 */
function outputShape(
  signature: Signature,
  aliases: AliasTable,
  problems: FnProblem[]
): AST.CapabilityShape | null {
  const name = signature.id.name;

  if (signature.returnType === null) {
    problems.push({ kind: 'missing-return-type', name, span: signature.span });
    return null;
  }

  // The return type itself may be an alias of a shape: followed, but not
  // checked against the field vocabulary — a result **is** a shape.
  const returned = followAliases(signature.returnType, aliases);
  if (returned.kind !== 'resolved') {
    problems.push(
      aliasProblem(
        returned,
        name,
        { spelling: 'fn', field: null },
        signature.returnType.span
      )
    );
    return null;
  }
  const target = returned.type;

  if (target.kind !== 'ObjectType') {
    problems.push({
      kind: 'return-type-not-a-shape',
      name,
      described: describeType(signature.returnType),
      span: signature.returnType.span,
    });
    return null;
  }

  const fields: AST.CapabilityField[] = [];
  for (const member of (target as AST.ObjectType).members) {
    if (member.kind !== 'PropertySignature') {
      problems.push({
        kind: 'return-type-not-a-shape',
        name,
        described: member.kind,
        span: member.span,
      });
      continue;
    }
    const property = member as AST.PropertySignature;
    if (property.name.kind !== 'Identifier') {
      problems.push({
        kind: 'return-type-not-a-shape',
        name,
        described: 'a quoted field name',
        span: property.span,
      });
      continue;
    }
    // `readonly` would change nothing the runtime checks: dropped, it would
    // vanish in silence. Refused here as one level down (`readCarriedType`).
    if (property.readonly) {
      problems.push({
        kind: 'return-type-not-a-shape',
        name,
        described: 'a readonly field',
        span: property.span,
      });
      continue;
    }

    const resolved = resolveFieldType(property.type, aliases);
    const built = field(
      property.name as AST.Identifier,
      resolved.kind === 'resolved' ? resolved.type : property.type,
      property.optional,
      property.span
    );
    if (resolved.kind !== 'resolved') {
      problems.push(
        aliasProblem(
          resolved,
          name,
          { spelling: 'fn', field: built },
          property.span
        )
      );
    }
    fields.push(built);
  }

  return { kind: 'CapabilityShape', fields, span: signature.returnType.span };
}

/**
 * An `input { }` / `output { }` block with its aliases followed, by the same
 * `resolveFieldType` a `fn` signature goes through: one resolution, so the two
 * spellings of one capability produce one tool schema. The shape is returned
 * unchanged — same object — when no field named an alias.
 */
function resolveBlockShape(
  decl: AST.CapabilityDeclaration,
  shape: AST.CapabilityShape,
  aliases: AliasTable,
  problems: FnProblem[]
): AST.CapabilityShape {
  let changed = false;
  const fields = shape.fields.map((written) => {
    const resolved = resolveFieldType(written.type, aliases);
    if (resolved.kind !== 'resolved') {
      problems.push(
        aliasProblem(
          resolved,
          decl.id.name,
          { spelling: decl.spelling, field: written },
          written.span
        )
      );
      return written;
    }
    if (resolved.type === written.type) return written;
    changed = true;
    return { ...written, type: resolved.type };
  });
  return changed ? { ...shape, fields } : shape;
}

/**
 * A capability declaration with its fields' aliases followed; the same object
 * when none named one. Applied whatever the spelling — a `fn` read back from a
 * document arrives already a declaration — and idempotent, since a resolved
 * field names no alias.
 */
function resolveBlockAliases(
  decl: AST.CapabilityDeclaration,
  aliases: AliasTable,
  problems: FnProblem[]
): AST.CapabilityDeclaration {
  const input = decl.input
    ? resolveBlockShape(decl, decl.input, aliases, problems)
    : null;
  const output = decl.output
    ? resolveBlockShape(decl, decl.output, aliases, problems)
    : null;
  if (input === decl.input && output === decl.output) return decl;
  return { ...decl, input, output };
}

/**
 * What a `fn` carries that a signature may not.
 *
 * `async` because a capability invocation is asynchronous by construction and
 * the keyword would suggest a choice the author does not have. A type
 * parameter and a decorator are not asked here: they are refused on every
 * declaration under one code each (ADR-039), and a `fn` is one of them.
 */
function refusedModifiers(signature: Signature, problems: FnProblem[]): void {
  const name = signature.id.name;
  if (signature.async) {
    problems.push({
      kind: 'modifier',
      name,
      modifier: 'async',
      span: signature.span,
    });
  }
  for (const modifier of signature.modifiers) {
    // A persona member's `async` arrives here as a modifier, not as the flag.
    if (modifier.type === 'async' && signature.async) continue;
    if (modifier.type === 'pub') continue; // visibility is a declaration's own
    // Refused for every declaration alike, by the analyzer (E_SEMANTIC_106).
    if (modifier.type === 'priv') continue;
    // A claim checked against what is inherited, by `checkOverride`.
    if (modifier.type === 'override') continue;
    problems.push({
      kind: 'modifier',
      name,
      modifier: modifier.type,
      span: modifier.span,
    });
  }
}

/**
 * `override` is optional before a `fn` that redefines (ADR-040 addendum), and
 * the program is the same with or without it. Written where nothing is
 * redefined, it asserts a structure the program does not have — and the
 * moment a parent's `fn` is renamed, the child's would silently become a new
 * bare capability with another implementation file — so it is refused.
 */
function checkOverride(
  signature: Signature,
  origin: AST.CapabilityOrigin,
  inherited: readonly string[],
  problems: FnProblem[]
): void {
  const marker = signature.modifiers.find((m) => m.type === 'override');
  if (!marker) return;
  if (origin.kind === 'persona' && origin.redefines) return;
  problems.push({
    kind: 'override-without-inherited',
    name: signature.id.name,
    owner:
      origin.kind === 'file'
        ? { kind: 'file' }
        : { kind: origin.kind, name: origin.name.name },
    inherited,
    span: marker.span,
  });
}

/**
 * The parameters of a `fn` that will not become a declaration, whose type the
 * vocabulary does not carry. A built declaration has them checked by the
 * analyzer's shape check; an unbuilt one never reaches it, and one pass must
 * still name everything the author has to fix.
 */
function uncarriedInputs(
  name: string,
  input: AST.CapabilityShape,
  reportedSoFar: readonly FnProblem[],
  out: FnProblem[]
): void {
  const reported = new Set<AST.CapabilityField>();
  for (const problem of reportedSoFar) {
    if ('field' in problem && problem.field) reported.add(problem.field);
  }
  for (const field of input.fields) {
    if (reported.has(field) || describeCapabilityType(field.type) !== null) {
      continue;
    }
    out.push({ kind: 'field-not-carried', name, field, span: field.span });
  }
}

/**
 * The capability a `fn` declares, or null when the signature is not one.
 *
 * Null is returned only when the shapes could not be built: a refused modifier
 * is reported *and* the declaration still produced, so one misplaced `async`
 * does not cascade into "unknown capability" on every persona that names it.
 *
 * `override` never reaches the declaration: it changes nothing, so a marked
 * and an unmarked override produce the same capability, digest included.
 */
function capabilityFrom(
  decl: AST.FunctionDeclaration | AST.MethodDeclaration,
  aliases: AliasTable,
  problems: FnProblem[],
  origin: AST.CapabilityOrigin,
  inherited: readonly string[] = []
): AST.CapabilityDeclaration | null {
  const signature = signatureOf(decl);
  checkOverride(signature, origin, inherited, problems);

  if (signature.body !== null) {
    problems.push({
      kind: 'body',
      name: signature.id.name,
      key: keyOf(origin, signature.id.name),
      span: signature.body.span,
    });
  }

  refusedModifiers(signature, problems);

  const input = inputShape(signature, aliases, problems);
  const beforeOutput = problems.length;
  const output = outputShape(signature, aliases, problems);
  if (output === null) {
    // Reported where the parameters are, before the result, in source order.
    const uncarried: FnProblem[] = [];
    uncarriedInputs(signature.id.name, input, problems, uncarried);
    problems.splice(beforeOutput, 0, ...uncarried);
    return null;
  }

  return {
    kind: 'CapabilityDeclaration',
    spelling: 'fn',
    decorators: [],
    modifiers: signature.modifiers.filter((m) => m.type === 'pub'),
    id: signature.id,
    description: null,
    input,
    output,
    origin,
    span: signature.span,
  };
}

/**
 * `capabilities: [...]` with more names, or a new block carrying them. A name
 * is the implementation key's parts: `[search]`, or `[Archivist, search]` for
 * a `fn` that redefines one the persona inherits (ADR-040).
 */
function grantTo(
  members: readonly AST.PersonaMember[],
  names: readonly (readonly AST.Identifier[])[]
): readonly AST.PersonaMember[] {
  if (names.length === 0) return members;

  const references: AST.TypeReference[] = names.map((parts) => {
    const span = parts[parts.length - 1]!.span;
    return {
      kind: 'TypeReference',
      typeName: { kind: 'QualifiedIdentifier', parts: [...parts], span },
      typeArguments: [],
      span,
    };
  });

  const index = members.findIndex(
    (member) => member.kind === 'PersonaCapabilitiesDeclaration'
  );
  if (index === -1) {
    const block: AST.PersonaCapabilitiesDeclaration = {
      kind: 'PersonaCapabilitiesDeclaration',
      capabilities: references,
      span: references[0]!.span,
    };
    return [...members, block];
  }

  const existing = members[index] as AST.PersonaCapabilitiesDeclaration;
  const merged: AST.PersonaCapabilitiesDeclaration = {
    ...existing,
    capabilities: [...existing.capabilities, ...references],
  };
  return members.map((member, at) => (at === index ? merged : member));
}

/**
 * Rewrites a persona: its `fn` members leave, their capabilities are hoisted,
 * and their names join `capabilities: [...]` (D3).
 *
 * Hoisting rather than nesting is what makes D3 free of new surface: a hoisted
 * declaration is looked up by the same code that looks up a `capability`, and
 * the grant is expressed in the block that already means "may invoke".
 */
function rewritePersona(
  decl: AST.PersonaDeclaration,
  aliases: AliasTable,
  problems: FnProblem[],
  hoisted: AST.CapabilityDeclaration[],
  lookups: CapabilityLookups,
  /**
   * Grant a `fn` even when its shapes could not be built here. True only for
   * {@link desugarPersona}, which sees no `type` aliases and must not lose a
   * grant because of that; a program-level rewrite reports the shape instead.
   */
  grantUnbuilt = false
): AST.PersonaDeclaration {
  const kept: AST.PersonaMember[] = [];
  const granted: (readonly AST.Identifier[])[] = [];
  // Asked only when there is a `fn` to key: phase 1 of ADR-040 reads the
  // declarations as written, so whether this `fn` overrides is known before
  // any key exists — and an override is keyed by the persona, never by name.
  let inherited: ReadonlySet<string> | null = null;
  let inheritedList: readonly string[] = [];

  for (const member of decl.body.members) {
    if (member.kind === 'MethodDeclaration') {
      const method = member as AST.MethodDeclaration;
      if (inherited === null) {
        inherited = inheritedToolNames(decl, lookups);
        inheritedList = [...inherited].sort();
      }
      const redefines = inherited.has(method.name.name);
      const capability = capabilityFrom(
        method,
        aliases,
        problems,
        { kind: 'persona', name: decl.id, redefines },
        inheritedList
      );
      const key = redefines ? [decl.id, method.name] : [method.name];
      if (capability) {
        hoisted.push(capability);
        granted.push(key);
      } else if (grantUnbuilt) {
        granted.push(key);
      }
      continue;
    }
    kept.push(member);
  }

  // Identity, not length: a member rewritten one-for-one would keep the
  // count, and returning the original would carry a `fn` past the rewrite.
  if (
    granted.length === 0 &&
    kept.length === decl.body.members.length &&
    kept.every((member, at) => member === decl.body.members[at])
  ) {
    return decl;
  }

  return {
    ...decl,
    body: {
      ...decl.body,
      members: grantTo(kept, granted),
    },
  };
}

/**
 * One persona as the runtime knows it: its `fn` members gone, their names in
 * `capabilities: [...]` (D3).
 *
 * For a caller that holds a persona and not its program — the prompt target is
 * handed one declaration. It is the same rewrite as {@link desugarCapabilities}
 * applies, not a second one, and it reports nothing: the refusals are the
 * analyzer's, and a persona that reaches a target has passed it. The hoisted
 * declarations are dropped because a persona's prompt names what it may
 * invoke, and the shapes are emitted by the program-level targets.
 */
export function desugarPersona(
  decl: AST.PersonaDeclaration,
  lookups: CapabilityLookups
): AST.PersonaDeclaration {
  // The prompt target is handed one declaration, not a program, so it is
  // asked here: a refused form fails closed rather than vanish from the
  // prompt (ADR-039).
  assertNoRefusedForms(decl, 'Prompt generation');
  return rewritePersona(decl, NO_ALIASES, [], [], lookups, true);
}

/**
 * Rewrites an interface: its `fn` members leave as capabilities keyed by the
 * interface (ADR-040), and it keeps only its properties and `verify { }`.
 */
function rewriteInterface(
  decl: AST.InterfaceDeclaration,
  aliases: AliasTable,
  problems: FnProblem[],
  hoisted: AST.CapabilityDeclaration[]
): AST.InterfaceDeclaration {
  if (!decl.members.some((member) => member.kind === 'MethodDeclaration')) {
    return decl;
  }
  const kept: AST.InterfaceMember[] = [];
  for (const member of decl.members) {
    if (member.kind !== 'MethodDeclaration') {
      kept.push(member);
      continue;
    }
    const capability = capabilityFrom(member, aliases, problems, {
      kind: 'interface',
      name: decl.id,
      redefines: false,
    });
    if (capability) hoisted.push(capability);
  }
  return { ...decl, members: kept };
}

/**
 * The lookups a single program answers by itself: its personas, interfaces
 * and capabilities, modules included, each name resolved where the
 * declaration naming it is written — by the one scope rule (ADR-041 D3, D4):
 * a bare name up the enclosing scopes, `Review::Critic` through an exported
 * member. A module member is never also found under its bare name: that
 * alias let a top-level `Critic` and `Review::Critic` stand for each other.
 *
 * For a caller holding one loaded program (the runtime's input, a target's,
 * `pcl run`'s); the analyzer builds its own, which also follows `import`.
 */
export function lookupsFromProgram(program: AST.Program): CapabilityLookups {
  const scopes = indexProgramScopes(program.statements);
  const find = <T extends AST.Statement>(
    written: string,
    from: object | null,
    kind: T['kind']
  ): T | null => {
    const resolved = resolveReference(
      (from && scopes.scopeOf(from)) || scopes.file,
      written
    );
    return resolved.ok && resolved.entry.declaration.kind === kind
      ? (resolved.entry.declaration as T)
      : null;
  };

  // An interface's `fn`s, by the interface they belong to: its bare name is
  // resolved from where the capability was hoisted, which is beside it.
  const owned = new Map<
    AST.InterfaceDeclaration,
    AST.CapabilityDeclaration[]
  >();
  for (const { declaration } of canonicalDeclarations(scopes)) {
    if (declaration.kind !== 'CapabilityDeclaration') continue;
    const capability = declaration as AST.CapabilityDeclaration;
    if (capability.origin.kind !== 'interface') continue;
    const iface = find<AST.InterfaceDeclaration>(
      capability.origin.name.name,
      capability,
      'InterfaceDeclaration'
    );
    if (iface === null) continue;
    const list = owned.get(iface) ?? [];
    list.push(capability);
    owned.set(iface, list);
  }

  return {
    persona: (name, from) =>
      find<AST.PersonaDeclaration>(name, from, 'PersonaDeclaration'),
    interface: (name, from) =>
      find<AST.InterfaceDeclaration>(name, from, 'InterfaceDeclaration'),
    interfaceCapabilities: (decl) => owned.get(decl) ?? [],
    capability: (key, from) =>
      find<AST.CapabilityDeclaration>(key, from, 'CapabilityDeclaration'),
    // The scope index keys a capability by its implementation key under its
    // modules' path: the run key.
    capabilityKey: (decl) => scopes.keyOf(decl) ?? null,
    skillKey: (written, from) => {
      const resolved = resolveReference(
        scopes.scopeOf(from) || scopes.file,
        written
      );
      return resolved.ok &&
        resolved.entry.declaration.kind === 'SkillDeclaration'
        ? resolved.key
        : null;
    },
  };
}

/**
 * Rewrites `fn` into capabilities, and reports what could not be rewritten.
 *
 * @param program the parsed program, which is never mutated
 * @param implementations what this project implements, when the caller knows —
 *   absent means **nothing is implemented** (ADR-026 D5), which is the
 *   fail-closed reading for a `.pcl` that arrived without a project around it
 */
/** What a workflow's `input:` type denotes for the run's check (ADR-043 D7). */
export type InputTypeReading =
  | { readonly ok: true; readonly type: InputType }
  | {
      readonly ok: false;
      readonly message: string;
      readonly suggestion: string;
      /**
       * Reported where it is written already — a name nothing declares
       * (`E_TYPE_002`), a method in an object type (the parser's refusal) —
       * so the analyzer adds nothing to it; a load still refuses it.
       */
      readonly reported: boolean;
    };

/** A part of an input type no value can be checked against. */
class InputRefusal extends Error {
  constructor(
    message: string,
    readonly reported: boolean
  ) {
    super(message);
  }
}

/** Through aliases, bounded: what a key or an element type resolves to. */
function resolvedInput(type: InputType): InputType {
  let current = type;
  for (let depth = 0; current.kind === 'alias' && depth < 64; depth += 1) {
    current = current.target();
  }
  return current;
}

/** `String` or string literals: what a JSON object key can be. */
function isStringKeyInput(type: InputType): boolean {
  const resolved = resolvedInput(type);
  if (resolved.kind === 'scalar') return resolved.name === 'String';
  // An enum's keys are its member names: strings (ADR-043 D7, F-U4).
  if (resolved.kind === 'enum') return true;
  if (resolved.kind === 'literals') {
    return resolved.values.every((value) => typeof value === 'string');
  }
  return false;
}

/** Scalars that compare as JSON — never `Float`, never a composite. */
function isComparableInput(type: InputType): boolean {
  const resolved = resolvedInput(type);
  switch (resolved.kind) {
    case 'scalar':
      return (
        resolved.name === 'String' ||
        resolved.name === 'Int' ||
        resolved.name === 'Bool'
      );
    case 'literals':
    case 'enum':
      return true;
    case 'union':
      return resolved.members.every(isComparableInput);
    default:
      return false;
  }
}

/** `Map`, `Set`, `Tuple`, `Option`, `Result` as input types (ADR-072). */
const COLLECTION_READERS: Readonly<
  Record<string, (args: readonly InputType[]) => InputType>
> = {
  Option: (args) => {
    if (args.length !== 1)
      throw new InputRefusal('Option takes one type', true);
    return { kind: 'option', inner: args[0]! };
  },
  Set: (args) => {
    if (args.length !== 1 || !isComparableInput(args[0]!)) {
      throw new InputRefusal('a Set holds one comparable element type', true);
    }
    return { kind: 'set', items: args[0]! };
  },
  Map: (args) => {
    if (args.length !== 2 || !isStringKeyInput(args[0]!)) {
      throw new InputRefusal(
        'a Map takes a string key type and a value type',
        true
      );
    }
    return { kind: 'map', key: args[0]!, value: args[1]! };
  },
  Result: (args) => {
    if (args.length !== 2)
      throw new InputRefusal('Result takes two types', true);
    return { kind: 'result', value: args[0]!, error: args[1]! };
  },
  Tuple: (args) => {
    const { minTupleElements, maxTupleElements } = COLLECTION_TYPE_LIMITS;
    if (args.length < minTupleElements || args.length > maxTupleElements) {
      throw new InputRefusal(
        `a Tuple holds ${minTupleElements} to ${maxTupleElements} elements`,
        true
      );
    }
    return { kind: 'tuple', elements: args };
  },
};

const INPUT_SCALARS: Readonly<
  Record<string, Extract<InputType, { kind: 'scalar' }>['name']>
> = {
  String: 'String',
  Int: 'Int',
  Float: 'Float',
  Bool: 'Bool',
  null: 'null',
  Void: 'Void',
};

/**
 * What each workflow's `input:` denotes — `type` and `enum` aliases followed
 * where they are declared, a generic one instantiated by substitution
 * (ADR-039 D2), a recursive one read lazily — or why no value can be checked
 * against it: a method, a declaration that is not a type (a persona, a team),
 * a name nothing declares. Built once per program: the alias table is
 * indexed once, each alias read once.
 */
export function workflowInputReader(
  statements: readonly AST.Statement[],
  foreignTypes?: ForeignTypeLookup
): (
  workflow: AST.WorkflowDeclaration,
  member?: 'input' | 'output'
) => InputTypeReading | null {
  return inputTypeReader(statements, foreignTypes).workflow;
}

/** What `inputTypeReader` reads: a workflow's end, or a type as written. */
export interface InputTypeReader {
  readonly workflow: (
    workflow: AST.WorkflowDeclaration,
    member?: 'input' | 'output'
  ) => InputTypeReading | null;
  /**
   * `type` written inside `owner` — a top-level declaration, whose scope
   * its names resolve in — as the type a value is checked against: a typed
   * constant is held to the rule of a workflow input (ADR-072 D1).
   */
  readonly node: (type: AST.TypeNode, owner: object) => InputTypeReading;
  /**
   * A `type` or `enum` declaration as itself (ADR-073 D5): an enum as its
   * member names, a plain alias as its body, a generic alias as its body
   * with each type parameter standing for itself — an alias node whose
   * `origin` is the parameter, whose target is its constraint (or `Any`),
   * so a `Set<T>` or `Map<K, V>` constrained by it reads as it checks.
   * What the Python target names, never what a value is checked against.
   */
  readonly declaration: (
    decl: AST.TypeDeclaration | AST.EnumDeclaration
  ) => DeclarationTypeReading;
}

/** A declaration read by `InputTypeReader.declaration`. */
export type DeclarationTypeReading =
  | {
      readonly ok: true;
      readonly parameters: readonly {
        readonly name: string;
        readonly constraint: InputType | null;
        readonly default: InputType | null;
      }[];
      readonly type: InputType;
    }
  | { readonly ok: false; readonly message: string };

/**
 * The input types of a program, by the rules of `workflowInputReader`: one
 * alias table, one reading of each alias, for every type checked as a value.
 */
export function inputTypeReader(
  statements: readonly AST.Statement[],
  foreignTypes?: ForeignTypeLookup
): InputTypeReader {
  const aliasTables = collectAliases(statements, foreignTypes);
  const plain = new WeakMap<AST.TypeDeclaration, InputType>();
  const generic = new WeakMap<AST.TypeDeclaration, Map<string, InputType>>();

  const read = (
    node: AST.TypeNode,
    scope: DeclarationScope<ScopedNode> | null,
    from: AST.TypeDeclaration | null,
    bindings: ReadonlyMap<string, InputType>
  ): InputType => {
    switch (node.kind) {
      case 'ParenthesizedType':
        return read(node.type, scope, from, bindings);
      case 'LiteralType':
        return { kind: 'literals', values: [node.literal.value] };
      case 'UnionType': {
        const members = node.types.map((type) =>
          read(type, scope, from, bindings)
        );
        // A union of literals only is one set: `"a" | "b"`, an enum.
        return members.every((member) => member.kind === 'literals')
          ? {
              kind: 'literals',
              values: members.flatMap((member) =>
                member.kind === 'literals' ? member.values : []
              ),
            }
          : { kind: 'union', members };
      }
      case 'IntersectionType':
        return {
          kind: 'intersection',
          members: node.types.map((type) => read(type, scope, from, bindings)),
        };
      case 'ArrayType':
        return {
          kind: 'array',
          items: read(node.elementType, scope, from, bindings),
        };
      case 'TupleType':
        return {
          kind: 'tuple',
          elements: node.elements.map((type) =>
            read(type, scope, from, bindings)
          ),
        };
      case 'ObjectType': {
        const fields: InputField[] = [];
        let index: InputType | null = null;
        for (const member of node.members) {
          if (member.kind === 'MethodSignature') {
            // The parser refuses a method in an object type; one in an AST
            // built by hand is refused here, at load.
            throw new InputRefusal(
              `a method '${member.name.name}' — a value carries no function`,
              true
            );
          }
          if (member.kind === 'IndexSignature') {
            index = read(member.type, scope, from, bindings);
            continue;
          }
          fields.push({
            name:
              member.name.kind === 'Identifier'
                ? member.name.name
                : member.name.value,
            optional: member.optional,
            type: read(member.type, scope, from, bindings),
          });
        }
        return { kind: 'object', fields, index };
      }
      case 'TypeReference':
        return reference(node, scope, from, bindings);
    }
  };

  const reference = (
    node: AST.TypeReference,
    scope: DeclarationScope<ScopedNode> | null,
    from: AST.TypeDeclaration | null,
    bindings: ReadonlyMap<string, InputType>
  ): InputType => {
    const name = typeReferenceName(node);
    const args = node.typeArguments ?? [];
    const bound = args.length === 0 ? bindings.get(name) : undefined;
    if (bound !== undefined) return bound;
    if (args.length === 0 && Object.hasOwn(INPUT_SCALARS, name)) {
      return { kind: 'scalar', name: INPUT_SCALARS[name]! };
    }
    if (args.length === 0 && (name === 'Any' || name === 'Unknown')) {
      return { kind: 'any' };
    }
    if (args.length === 0 && name === 'Never') return { kind: 'never' };
    if (name === 'Array' && args.length === 1) {
      return { kind: 'array', items: read(args[0]!, scope, from, bindings) };
    }
    if (Object.hasOwn(COLLECTION_READERS, name)) {
      const given = args.map((arg) => read(arg, scope, from, bindings));
      // Each refusal below is the analyzer's to report, with its code
      // (E_SEMANTIC_103, 210, 211, 212): this one only keeps a value from
      // being checked against a form no file can declare.
      return COLLECTION_READERS[name]!(given);
    }

    const alias = aliasTables.in(scope)(name, from);
    if (alias === undefined) {
      const declared = resolveReference(scope ?? aliasTables.scopes.file, name);
      throw declared.ok
        ? new InputRefusal(
            `'${name}' names a ${declared.entry.declaration.kind.replace(/Declaration$/, '').toLowerCase()}, not a type a value can be checked against`,
            false
          )
        : new InputRefusal(`'${name}' names nothing visible here`, true);
    }
    if (ENUM_ALIASES.has(alias)) {
      if (args.length > 0) {
        throw new InputRefusal(`'${name}' takes no type argument`, false);
      }
      // Its member names, as `enumNameType` wrote them (ADR-043 D7, F-U4).
      const declared = aliasTables.origin(alias);
      return {
        kind: 'enum',
        name,
        members:
          literalValuesOf(alias.type)?.filter(
            (value): value is string => typeof value === 'string'
          ) ?? [],
        ...(declared?.kind === 'EnumDeclaration'
          ? { declaration: declared as AST.EnumDeclaration }
          : {}),
      };
    }
    const parameters = alias.typeParameters;
    if (parameters.length === 0) {
      if (args.length > 0) {
        throw new InputRefusal(`'${name}' takes no type argument`, false);
      }
      let known = plain.get(alias);
      if (known === undefined) {
        let target: InputType | null = null;
        known = {
          kind: 'alias',
          name,
          target: () => (target ??= read(alias.type, null, alias, new Map())),
          origin: { kind: 'declaration', declaration: alias, arguments: [] },
        };
        plain.set(alias, known);
        // Read now, so a refusal inside it is the workflow's at load —
        // never deferred to the first run. A recursive reference meets the
        // alias node above and stops there.
        known.target();
      }
      return known;
    }

    const required = parameters.filter((p) => p.default == null).length;
    if (args.length < required || args.length > parameters.length) {
      // Its arity is the analyzer's to refuse (E_SEMANTIC_103).
      throw new InputRefusal(
        `'${name}' takes ${required === parameters.length ? required : `${required} to ${parameters.length}`} type argument(s)`,
        false
      );
    }
    const given = args.map((arg) => read(arg, scope, from, bindings));
    const instance = new Map<string, InputType>();
    parameters.forEach((parameter, index) => {
      instance.set(
        parameter.name.name,
        given[index] ?? read(parameter.default!, null, alias, instance)
      );
    });
    const key = [...instance.values()].map(inputTypeSource).join(', ');
    let byArguments = generic.get(alias);
    if (byArguments === undefined) {
      byArguments = new Map();
      generic.set(alias, byArguments);
    }
    let known = byArguments.get(key);
    if (known === undefined) {
      let target: InputType | null = null;
      known = {
        kind: 'alias',
        name: `${name}<${key}>`,
        target: () => (target ??= read(alias.type, null, alias, instance)),
        origin: {
          kind: 'declaration',
          declaration: alias,
          arguments: [...instance.values()],
        },
      };
      byArguments.set(key, known);
      known.target();
    }
    return known;
  };

  const node = (type: AST.TypeNode, owner: object): InputTypeReading => {
    try {
      return {
        ok: true,
        type: read(
          type,
          aliasTables.scopes.scopeOf(owner) ?? null,
          null,
          new Map()
        ),
      };
    } catch (error) {
      if (!(error instanceof InputRefusal)) throw error;
      return {
        ok: false,
        message: `The type ${describeType(type)} cannot check a value: ${error.message}`,
        suggestion:
          'Write it with String, Int, Float, Bool, literals, an enum, an object { name: T, … }, Array<T>, Set<T>, Map<K, V>, Tuple<A, B>, Option<T>, Result<T, E>, or a union of those',
        reported: error.reported,
      };
    }
  };

  // `output:` is read by the same rules (a run's result is checked against
  // it after its last step, as its input is before its first): one type
  // language for both ends of a workflow, never a looser one for the end.
  const workflow: InputTypeReader['workflow'] = (
    workflow,
    member = 'input'
  ) => {
    const declared = workflow.body.members.find(
      (
        candidate
      ): candidate is
        | AST.WorkflowInputDeclaration
        | AST.WorkflowOutputDeclaration =>
        candidate.kind ===
        (member === 'input'
          ? 'WorkflowInputDeclaration'
          : 'WorkflowOutputDeclaration')
    );
    if (declared === undefined) return null;
    const scope = aliasTables.scopes.scopeOf(workflow) ?? null;
    try {
      return {
        ok: true,
        type: read(declared.type, scope, null, new Map()),
      };
    } catch (error) {
      if (!(error instanceof InputRefusal)) throw error;
      return {
        ok: false,
        message: `Workflow ${workflow.id.name} ${member === 'input' ? 'takes input' : 'returns output'} ${describeType(declared.type)}, and ${error.message}`,
        suggestion: `Declare the ${member} with String, Int, Float, Bool, literals, an enum, an object { name: T, … }, T[] / Array<T>, a tuple, or a union of those — or a type alias of one`,
        reported: error.reported,
      };
    }
  };

  const declaration: InputTypeReader['declaration'] = (decl) => {
    const alias = aliasTables.aliasOf(decl);
    if (alias === null) {
      return {
        ok: false,
        message: `enum ${decl.id.name} has a member whose value is not a literal (E_SEMANTIC_134)`,
      };
    }
    try {
      if (decl.kind === 'EnumDeclaration') {
        // Its member names, as a reference to it reads them (F-U4).
        return {
          ok: true,
          parameters: [],
          type: {
            kind: 'enum',
            name: decl.id.name,
            members:
              literalValuesOf(alias.type)?.filter(
                (value): value is string => typeof value === 'string'
              ) ?? [],
            declaration: decl,
          },
        };
      }
      // Each parameter stands for itself; its constraint and default are
      // read with the parameters declared before it already bound.
      const bindings = new Map<string, InputType>();
      const parameters = alias.typeParameters.map((parameter) => {
        const constraint =
          parameter.constraint === null
            ? null
            : read(parameter.constraint, null, alias, bindings);
        const fallback =
          parameter.default === null
            ? null
            : read(parameter.default, null, alias, bindings);
        const name = parameter.name.name;
        bindings.set(name, {
          kind: 'alias',
          name,
          target: () => constraint ?? { kind: 'any' },
          origin: { kind: 'parameter', name },
        });
        return { name, constraint, default: fallback };
      });
      return {
        ok: true,
        parameters,
        type: read(alias.type, null, alias, bindings),
      };
    } catch (error) {
      if (!(error instanceof InputRefusal)) throw error;
      return {
        ok: false,
        message: `type ${decl.id.name} cannot check a value: ${error.message}`,
      };
    }
  };
  return { workflow, node, declaration };
}

export function desugarCapabilities(
  program: AST.Program,
  implementations: CapabilityImplementationResolver | undefined,
  /**
   * What a persona inherits from outside its own body — its parent and
   * interfaces, which another file may hold (ADR-037). Required: without it
   * no `fn` could be known to override, and an override keyed by its bare
   * name runs the parent's code under the child's name.
   */
  lookups: CapabilityLookups,
  /**
   * The `type` and `enum` declarations a file imports — the analyzer's, which
   * checks one file against its import closure. Absent for a loaded program,
   * which carries them as statements.
   */
  foreignTypes?: ForeignTypeLookup
): CapabilityDesugarResult {
  const aliasTables = collectAliases(program.statements, foreignTypes);
  const problems: FnProblem[] = [];

  // Every check below is by run key (ADR-041 D3 over ADR-040): `fn lookup`
  // in `module A` and in `module B` are two capabilities, `A::lookup` and
  // `B::lookup`, implemented in two files — not a collision, and not one file.
  const runKeys = new Map<AST.CapabilityDeclaration, string>();
  const keyed = (
    capability: AST.CapabilityDeclaration,
    path: readonly string[]
  ): string => {
    const key = runKey(path, capability);
    runKeys.set(capability, key);
    return key;
  };

  const declared = new Set<string>();
  // A `fn` that arrived already a declaration — read from a document, which
  // writes `spelling: fn` — promises a file in the project exactly as one
  // rewritten here does (ADR-026 D5), so its implementation is asked too.
  const declaredFn: AST.CapabilityDeclaration[] = [];
  // A `capability { }` promises a handler the host may register, so finding
  // no file is not a defect. Finding two is: `pcl run` loads the project's
  // file for every declared name (ADR-026 D4) and refuses the ambiguity, so
  // the check that passes here would be a run refused at load.
  const declaredBlock: AST.CapabilityDeclaration[] = [];
  const collectDeclared = (
    list: readonly AST.Statement[],
    path: readonly string[]
  ): void => {
    for (const statement of list) {
      if (statement.kind === 'CapabilityDeclaration') {
        const capability = statement as AST.CapabilityDeclaration;
        declared.add(keyed(capability, path));
        if (capability.spelling === 'fn') declaredFn.push(capability);
        else declaredBlock.push(capability);
      } else if (statement.kind === 'ModuleDeclaration') {
        const module = statement as AST.ModuleDeclaration;
        collectDeclared(module.body, [...path, module.id.name]);
      } else if (statement.kind === 'ExportDeclaration') {
        const inner = (statement as AST.ExportDeclaration).declaration;
        if (inner) collectDeclared([inner], path);
      }
    }
  };
  collectDeclared(program.statements, []);

  const fromFn: AST.CapabilityDeclaration[] = [];
  const hoistedFrom = (
    capability: AST.CapabilityDeclaration,
    path: readonly string[]
  ): void => {
    keyed(capability, path);
    fromFn.push(capability);
  };
  // Whether any `fn` was met, rewritten or refused, or a `capability` block
  // had an alias followed. A refused `fn` leaves the program too — its body
  // must not survive into a consumer that walks it — so "nothing was
  // rewritten" is not "nothing changed".
  let changed = false;

  const rewrite = (
    list: readonly AST.Statement[],
    scope: DeclarationScope<ScopedNode> | null,
    /** The modules `list` sits in — what a capability's run key starts with. */
    path: readonly string[]
  ): readonly AST.Statement[] => {
    // The aliases a field written in this list sees (ADR-041 D3).
    const aliases = aliasTables.in(scope);
    const out: AST.Statement[] = [];
    for (const statement of list) {
      switch (statement.kind) {
        case 'ExportDeclaration': {
          // `export fn` and `export persona { fn … }` are the same declarations
          // under a visibility wrapper: rewritten inside it, never skipped. A
          // refused `export fn` leaves with its wrapper — an export of nothing
          // is not a declaration.
          const exported = statement as AST.ExportDeclaration;
          if (exported.declaration === null) {
            out.push(statement);
            break;
          }
          const inner = rewrite([exported.declaration], scope, path);
          if (inner.length === 1 && inner[0] === exported.declaration) {
            out.push(statement);
            break;
          }
          for (const declaration of inner) {
            out.push({
              ...exported,
              declaration: declaration as AST.Declaration,
            });
          }
          break;
        }
        case 'FunctionDeclaration': {
          changed = true;
          const capability = capabilityFrom(
            statement as AST.FunctionDeclaration,
            aliases,
            problems,
            { kind: 'file' }
          );
          if (capability) {
            hoistedFrom(capability, path);
            out.push(capability);
          }
          break;
        }
        case 'PersonaDeclaration': {
          const hoisted: AST.CapabilityDeclaration[] = [];
          const persona = rewritePersona(
            statement as AST.PersonaDeclaration,
            aliases,
            problems,
            hoisted,
            lookups
          );
          if (persona !== statement) changed = true;
          // Before the persona, so a reader meets the declaration before the
          // grant, and so `capabilities: [...]` resolves in a single pass.
          for (const capability of hoisted) {
            hoistedFrom(capability, path);
            out.push(capability);
          }
          out.push(persona);
          break;
        }
        case 'InterfaceDeclaration': {
          const hoisted: AST.CapabilityDeclaration[] = [];
          const rewritten = rewriteInterface(
            statement as AST.InterfaceDeclaration,
            aliases,
            problems,
            hoisted
          );
          if (rewritten !== statement) changed = true;
          // Before the interface, as a persona's are: what an implementer
          // inherits is met before the clause that names it.
          for (const capability of hoisted) {
            hoistedFrom(capability, path);
            out.push(capability);
          }
          out.push(rewritten);
          break;
        }
        case 'CapabilityDeclaration': {
          const resolved = resolveBlockAliases(
            statement as AST.CapabilityDeclaration,
            aliases,
            problems
          );
          if (resolved !== statement) changed = true;
          keyed(resolved, path);
          out.push(resolved);
          break;
        }
        case 'ModuleDeclaration': {
          const module = statement as AST.ModuleDeclaration;
          out.push({
            ...module,
            body: rewrite(
              module.body,
              aliasTables.scopes.moduleScope(module) ?? scope,
              [...path, module.id.name]
            ),
          });
          break;
        }
        default:
          out.push(statement);
      }
    }
    return out;
  };

  const statements = rewrite(program.statements, null, []);

  // Collisions and implementations are checked once, on the result: a `fn`
  // hoisted out of a persona collides with a top-level `capability` exactly as
  // a top-level `fn` does, and the check should not know where it came from.
  const seen = new Set<string>();
  const refused = new Set<AST.CapabilityDeclaration>();
  //
  // Keyed by implementation, not by name (ADR-040): two interfaces each
  // declaring `fn search` are two capabilities, `A::search` and `B::search`,
  // and two personas each overriding one are two more.
  const implementable: AST.CapabilityDeclaration[] = [...declaredFn];
  for (const capability of fromFn) {
    const key = runKeys.get(capability)!;
    if (declared.has(key) || seen.has(key)) {
      problems.push({ kind: 'collision', name: key, span: capability.span });
      refused.add(capability);
      continue;
    }
    seen.add(key);
    implementable.push(capability);
  }

  // Asked once per declaration, and never allowed to throw past the desugar:
  // a key the folder cannot hold (a Windows device name) or a link out of it
  // is a diagnostic with a span, not an analyzer crash.
  const resolveFor = (
    capability: AST.CapabilityDeclaration,
    key: string
  ): readonly string[] | null => {
    if (implementations === undefined) return [];
    try {
      return implementations.resolve(key);
    } catch (error) {
      problems.push({
        kind: 'unresolvable-implementation',
        name: key,
        reason: error instanceof Error ? error.message : String(error),
        span: capability.span,
      });
      return null;
    }
  };

  for (const capability of declaredBlock) {
    if (implementations === undefined) break;
    const key = runKeys.get(capability)!;
    const found = resolveFor(capability, key);
    if (found !== null && found.length > 1) {
      problems.push({
        kind: 'ambiguous-implementation',
        name: key,
        paths: found,
        span: capability.span,
      });
    }
  }

  for (const capability of implementable) {
    const name = capability.id.name;
    const key = runKeys.get(capability)!;
    const found = resolveFor(capability, key);
    if (found === null) continue;
    if (found.length === 0) {
      const origin = capability.origin;
      const owned =
        origin.kind !== 'file' && implementationKey(capability) !== name;
      // The bare name in the same modules: the file an owned key moved from.
      const unowned =
        key.slice(0, key.length - implementationKey(capability).length) + name;
      problems.push({
        kind: 'no-implementation',
        name,
        key,
        candidates: implementations?.candidates(key) ?? [],
        stale: owned ? (implementations?.resolve(unowned) ?? []) : [],
        owner: owned ? { kind: origin.kind, name: origin.name.name } : null,
        span: capability.span,
      });
    } else if (found.length > 1) {
      problems.push({
        kind: 'ambiguous-implementation',
        name: key,
        paths: found,
        span: capability.span,
      });
    }
  }

  if (!changed) return { program, problems };
  return {
    // A colliding `fn` leaves: kept, it would be a second declaration of the
    // name, and every consumer would report the same defect again under its
    // own code (E_SEMANTIC_001 after E_SEMANTIC_062).
    // The rewrite the analysis applies itself, refused declarations removed.
    program: derivedProgram(program, without(statements, refused)),
    problems,
  };
}

/** The statements, minus the given declarations, wherever they are nested. */
function without(
  statements: readonly AST.Statement[],
  refused: ReadonlySet<AST.CapabilityDeclaration>
): AST.Statement[] {
  if (refused.size === 0) return [...statements];
  const out: AST.Statement[] = [];
  for (const statement of statements) {
    if (refused.has(statement as AST.CapabilityDeclaration)) continue;
    if (statement.kind === 'ExportDeclaration') {
      const exported = statement as AST.ExportDeclaration;
      if (
        exported.declaration &&
        refused.has(exported.declaration as AST.CapabilityDeclaration)
      ) {
        continue;
      }
    }
    if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      out.push({ ...module, body: without(module.body, refused) });
      continue;
    }
    out.push(statement);
  }
  return out;
}
