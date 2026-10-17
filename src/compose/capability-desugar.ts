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
 * `CapabilityDeclaration`, and a persona's `fn` has become a declaration plus an
 * entry in that persona's `capabilities: [...]` (D3). Nothing downstream needs
 * to learn a second spelling.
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
import {
  CAPABILITY_SCALAR_TYPES,
  type CapabilityImplementationResolver,
  type Span,
} from '../types';

/**
 * Why a `fn` could not become a capability.
 *
 * Returned as data rather than as diagnostics: the analyzer funnels these
 * through its own `error()` so deduplication, origin and suggestion stay in one
 * place, and this module stays testable without a diagnostic bag.
 */
export type FnProblem =
  /** A body in the file — `E_SEMANTIC_060`. The calculation lives in the project. */
  | { readonly kind: 'body'; readonly name: string; readonly span: Span }
  /** `async`, a type parameter or a decorator on a signature — `E_SEMANTIC_065`. */
  | {
      readonly kind: 'modifier';
      readonly name: string;
      readonly modifier: string;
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
  | {
      readonly kind: 'type-cycle';
      readonly name: string;
      readonly alias: string;
      readonly span: Span;
    }
  /** An alias that resolves outside the shape vocabulary — named, not approximated. */
  | {
      readonly kind: 'alias-outside-vocabulary';
      readonly name: string;
      readonly alias: string;
      readonly resolved: string;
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
      readonly candidates: readonly string[];
      readonly span: Span;
    }
  /** Several implementations: refused, never arbitrated by precedence (D4). */
  | {
      readonly kind: 'ambiguous-implementation';
      readonly name: string;
      readonly paths: readonly string[];
      readonly span: Span;
    };

/** The rewritten program, and every reason a `fn` was refused. */
export interface CapabilityDesugarResult {
  readonly program: AST.Program;
  readonly problems: readonly FnProblem[];
}

/** `type X = …` declarations a signature may name, by name. */
type AliasTable = ReadonlyMap<string, AST.TypeDeclaration>;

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
 * Collects every `type X = …` a signature may name.
 *
 * Generic aliases are left out rather than mis-resolved: a shape is a JSON
 * schema, and a schema has no type parameters. A signature naming one lands on
 * `alias-outside-vocabulary`, which says so.
 */
function collectAliases(statements: readonly AST.Statement[]): AliasTable {
  const table = new Map<string, AST.TypeDeclaration>();
  const walk = (list: readonly AST.Statement[]): void => {
    for (const statement of list) {
      if (statement.kind === 'TypeDeclaration') {
        const decl = statement as AST.TypeDeclaration;
        if (decl.typeParameters.length === 0 && !table.has(decl.id.name)) {
          table.set(decl.id.name, decl);
        }
        continue;
      }
      if (statement.kind === 'ModuleDeclaration') {
        walk((statement as AST.ModuleDeclaration).body);
        continue;
      }
      if (statement.kind === 'ExportDeclaration') {
        const inner = (statement as AST.ExportDeclaration).declaration;
        if (inner) walk([inner]);
      }
    }
  };
  walk(statements);
  return table;
}

/** Whether a type is one a tool schema can carry (ADR-013 D2's vocabulary). */
function isShapeVocabulary(type: AST.TypeNode): boolean {
  if (type.kind !== 'TypeReference') return false;
  const reference = type as AST.TypeReference;
  const name = typeReferenceName(reference);
  const scalars = CAPABILITY_SCALAR_TYPES as readonly string[];
  if (scalars.includes(name)) return true;
  if (name !== 'Array') return false;
  const [item] = reference.typeArguments ?? [];
  if (!item || item.kind !== 'TypeReference') return false;
  return scalars.includes(typeReferenceName(item as AST.TypeReference));
}

type Resolution =
  | { readonly kind: 'resolved'; readonly type: AST.TypeNode }
  | { readonly kind: 'cycle'; readonly alias: string }
  | {
      readonly kind: 'outside';
      readonly alias: string;
      readonly resolved: string;
    };

/**
 * Follows `type` aliases until a type the vocabulary carries, or a shape.
 *
 * Cycles terminate by the visited set rather than by a depth limit: a limit
 * would make a deep-but-finite alias chain fail for the wrong reason, and the
 * refusal has to name the alias that closes the loop.
 */
function resolveType(
  type: AST.TypeNode,
  aliases: AliasTable,
  seen: ReadonlySet<string> = new Set()
): Resolution {
  if (type.kind !== 'TypeReference') return { kind: 'resolved', type };

  const name = typeReferenceName(type as AST.TypeReference);
  if (isShapeVocabulary(type)) return { kind: 'resolved', type };

  const alias = aliases.get(name);
  if (!alias) {
    return { kind: 'outside', alias: name, resolved: describeType(type) };
  }
  if (seen.has(name)) return { kind: 'cycle', alias: name };

  const next = resolveType(alias.type, aliases, new Set([...seen, name]));
  if (next.kind === 'outside') {
    // The alias is the name the author wrote, so it is the name the message
    // carries — not the innermost type they never mentioned.
    return { kind: 'outside', alias: name, resolved: next.resolved };
  }
  return next;
}

/** One `name: Type` field of a shape, built from a parameter or a property. */
function field(
  name: AST.Identifier,
  type: AST.TypeNode,
  optional: boolean,
  span: Span
): AST.CapabilityField {
  return { kind: 'CapabilityField', name, type, optional, span };
}

/** The signature of a `fn`, whichever node carried it. */
interface Signature {
  readonly id: AST.Identifier;
  readonly decorators: readonly AST.Decorator[];
  readonly modifiers: readonly AST.Modifier[];
  readonly async: boolean;
  readonly typeParameters: readonly AST.TypeParameter[];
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
    decorators: decl.decorators,
    modifiers: decl.modifiers,
    async: decl.async,
    typeParameters: decl.typeParameters,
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
): AST.CapabilityShape | null {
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
    if (parameter.initializer !== null) {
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

    const resolved = resolveType(parameter.type, aliases);
    if (resolved.kind === 'cycle') {
      problems.push({
        kind: 'type-cycle',
        name,
        alias: resolved.alias,
        span: parameter.span,
      });
      continue;
    }
    if (resolved.kind === 'outside') {
      problems.push({
        kind: 'alias-outside-vocabulary',
        name,
        alias: resolved.alias,
        resolved: resolved.resolved,
        span: parameter.span,
      });
      continue;
    }

    fields.push(
      field(
        parameter.name as AST.Identifier,
        resolved.type,
        parameter.optional,
        parameter.span
      )
    );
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

  let target: AST.TypeNode = signature.returnType;
  if (target.kind === 'TypeReference' && !isShapeVocabulary(target)) {
    const resolved = resolveType(target, aliases);
    if (resolved.kind === 'cycle') {
      problems.push({
        kind: 'type-cycle',
        name,
        alias: resolved.alias,
        span: signature.returnType.span,
      });
      return null;
    }
    if (resolved.kind === 'outside') {
      problems.push({
        kind: 'alias-outside-vocabulary',
        name,
        alias: resolved.alias,
        resolved: resolved.resolved,
        span: signature.returnType.span,
      });
      return null;
    }
    target = resolved.type;
  }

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

    const resolved = resolveType(property.type, aliases);
    if (resolved.kind === 'cycle') {
      problems.push({
        kind: 'type-cycle',
        name,
        alias: resolved.alias,
        span: property.span,
      });
      continue;
    }
    if (resolved.kind === 'outside') {
      problems.push({
        kind: 'alias-outside-vocabulary',
        name,
        alias: resolved.alias,
        resolved: resolved.resolved,
        span: property.span,
      });
      continue;
    }

    fields.push(
      field(
        property.name as AST.Identifier,
        resolved.type,
        property.optional,
        property.span
      )
    );
  }

  return { kind: 'CapabilityShape', fields, span: signature.returnType.span };
}

/**
 * What a `fn` carries that a signature may not.
 *
 * `async` because a capability invocation is asynchronous by construction and
 * the keyword would suggest a choice the author does not have; a type parameter
 * because a schema has none; a decorator because nothing consumes one here and
 * ADR-025 D4 refuses a construct without a consumer.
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
    if (modifier.type === 'async') continue; // already named above
    if (modifier.type === 'pub') continue; // visibility is a declaration's own
    problems.push({
      kind: 'modifier',
      name,
      modifier: modifier.type,
      span: modifier.span,
    });
  }
  for (const parameter of signature.typeParameters) {
    problems.push({
      kind: 'modifier',
      name,
      modifier: `type parameter ${parameter.name.name}`,
      span: parameter.span,
    });
  }
  for (const decorator of signature.decorators) {
    problems.push({
      kind: 'modifier',
      name,
      modifier: 'a decorator',
      span: decorator.span,
    });
  }
}

/**
 * The capability a `fn` declares, or null when the signature is not one.
 *
 * Null is returned only when the shapes could not be built: a refused modifier
 * is reported *and* the declaration still produced, so one misplaced `async`
 * does not cascade into "unknown capability" on every persona that names it.
 */
function capabilityFrom(
  decl: AST.FunctionDeclaration | AST.MethodDeclaration,
  aliases: AliasTable,
  problems: FnProblem[]
): AST.CapabilityDeclaration | null {
  const signature = signatureOf(decl);

  if (signature.body !== null) {
    problems.push({
      kind: 'body',
      name: signature.id.name,
      span: signature.body.span,
    });
  }

  refusedModifiers(signature, problems);

  const input = inputShape(signature, aliases, problems);
  const output = outputShape(signature, aliases, problems);
  if (output === null) return null;

  return {
    kind: 'CapabilityDeclaration',
    spelling: 'fn',
    decorators: [],
    modifiers: signature.modifiers.filter((m) => m.type === 'pub'),
    id: signature.id,
    description: null,
    input,
    output,
    span: signature.span,
  };
}

/** `capabilities: [...]` with one more name, or a new block carrying it. */
function grantTo(
  members: readonly AST.PersonaMember[],
  names: readonly AST.Identifier[]
): readonly AST.PersonaMember[] {
  if (names.length === 0) return members;

  const references: AST.TypeReference[] = names.map((name) => ({
    kind: 'TypeReference',
    typeName: { kind: 'QualifiedIdentifier', parts: [name], span: name.span },
    typeArguments: [],
    span: name.span,
  }));

  const index = members.findIndex(
    (member) => member.kind === 'PersonaCapabilitiesDeclaration'
  );
  if (index === -1) {
    const block: AST.PersonaCapabilitiesDeclaration = {
      kind: 'PersonaCapabilitiesDeclaration',
      capabilities: references,
      span: names[0]!.span,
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
  /**
   * Grant a `fn` even when its shapes could not be built here. True only for
   * {@link desugarPersona}, which sees no `type` aliases and must not lose a
   * grant because of that; a program-level rewrite reports the shape instead.
   */
  grantUnbuilt = false
): AST.PersonaDeclaration {
  const kept: AST.PersonaMember[] = [];
  const granted: AST.Identifier[] = [];

  for (const member of decl.body.members) {
    if (member.kind === 'MethodDeclaration') {
      const method = member as AST.MethodDeclaration;
      const capability = capabilityFrom(method, aliases, problems);
      if (capability) {
        hoisted.push(capability);
        granted.push(capability.id);
      } else if (grantUnbuilt) {
        granted.push(method.name);
      }
      continue;
    }
    if (member.kind === 'PersonaDeclaration') {
      kept.push(
        rewritePersona(
          member as AST.PersonaDeclaration,
          aliases,
          problems,
          hoisted,
          grantUnbuilt
        )
      );
      continue;
    }
    kept.push(member);
  }

  // Identity, not length: a nested persona rewritten one-for-one keeps the
  // count, and returning the original would carry its `fn` past the rewrite.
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
  decl: AST.PersonaDeclaration
): AST.PersonaDeclaration {
  return rewritePersona(decl, new Map(), [], [], true);
}

/**
 * Rewrites `fn` into capabilities, and reports what could not be rewritten.
 *
 * @param program the parsed program, which is never mutated
 * @param implementations what this project implements, when the caller knows —
 *   absent means **nothing is implemented** (ADR-026 D5), which is the
 *   fail-closed reading for a `.pcl` that arrived without a project around it
 */
export function desugarCapabilities(
  program: AST.Program,
  implementations?: CapabilityImplementationResolver
): CapabilityDesugarResult {
  const aliases = collectAliases(program.statements);
  const problems: FnProblem[] = [];

  const declared = new Set<string>();
  const collectDeclared = (list: readonly AST.Statement[]): void => {
    for (const statement of list) {
      if (statement.kind === 'CapabilityDeclaration') {
        declared.add((statement as AST.CapabilityDeclaration).id.name);
      } else if (statement.kind === 'ModuleDeclaration') {
        collectDeclared((statement as AST.ModuleDeclaration).body);
      } else if (statement.kind === 'ExportDeclaration') {
        const inner = (statement as AST.ExportDeclaration).declaration;
        if (inner) collectDeclared([inner]);
      }
    }
  };
  collectDeclared(program.statements);

  const fromFn: AST.CapabilityDeclaration[] = [];
  // Whether any `fn` was met, rewritten or refused. A refused one leaves the
  // program too — its body must not survive into a consumer that walks it — so
  // "nothing was rewritten" is not "nothing changed".
  let metFn = false;

  const rewrite = (
    list: readonly AST.Statement[]
  ): readonly AST.Statement[] => {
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
          const inner = rewrite([exported.declaration]);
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
          metFn = true;
          const capability = capabilityFrom(
            statement as AST.FunctionDeclaration,
            aliases,
            problems
          );
          if (capability) {
            fromFn.push(capability);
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
            hoisted
          );
          if (persona !== statement) metFn = true;
          // Before the persona, so a reader meets the declaration before the
          // grant, and so `capabilities: [...]` resolves in a single pass.
          for (const capability of hoisted) {
            fromFn.push(capability);
            out.push(capability);
          }
          out.push(persona);
          break;
        }
        case 'ModuleDeclaration': {
          const module = statement as AST.ModuleDeclaration;
          out.push({ ...module, body: rewrite(module.body) });
          break;
        }
        default:
          out.push(statement);
      }
    }
    return out;
  };

  const statements = rewrite(program.statements);

  // Collisions and implementations are checked once, on the result: a `fn`
  // hoisted out of a persona collides with a top-level `capability` exactly as
  // a top-level `fn` does, and the check should not know where it came from.
  const seen = new Set<string>();
  const refused = new Set<AST.CapabilityDeclaration>();
  for (const capability of fromFn) {
    const name = capability.id.name;
    if (declared.has(name) || seen.has(name)) {
      problems.push({ kind: 'collision', name, span: capability.span });
      refused.add(capability);
      continue;
    }
    seen.add(name);

    const found = implementations?.resolve(name) ?? [];
    if (found.length === 0) {
      problems.push({
        kind: 'no-implementation',
        name,
        candidates: implementations?.candidates(name) ?? [],
        span: capability.span,
      });
    } else if (found.length > 1) {
      problems.push({
        kind: 'ambiguous-implementation',
        name,
        paths: found,
        span: capability.span,
      });
    }
  }

  if (!metFn) return { program, problems };
  return {
    // A colliding `fn` leaves: kept, it would be a second declaration of the
    // name, and every consumer would report the same defect again under its
    // own code (E_SEMANTIC_001 after E_SEMANTIC_062).
    program: { ...program, statements: without(statements, refused) },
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
