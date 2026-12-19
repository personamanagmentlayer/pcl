/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Where a name is declared, and whether it can be named from here (ADR-041)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One rule for scope, in one place. A declaration has one name outside its
 * **unit** — a file or a module — the name it runs under:
 *
 * - a **bare name** `n` written in scope S resolves in S, then in each scope
 *   that contains S, up to the file. It never descends into a module;
 * - a **path** `h::s1::…::sk` resolves its head `h` as a bare name, which must
 *   be a module; each later segment must be declared **directly** in the
 *   module reached so far, and be visible from S — exported by that module, or
 *   S is that module or inside it. Every segment but the last is a module.
 *
 * The canonical key of a declaration is the path of its enclosing modules
 * followed by its name: `Review::Critic`, `A::B::X`, `Top`. It is the runtime
 * key, the CLI selector and the name in a document, so a resolution returns it.
 *
 * Before this module, three resolvers disagreed (ADR-041, finding 5): the
 * analyzer walked the full lexical chain, the runtime tried `[ns::n, n]` only,
 * and the generation context indexed every module member under its bare name
 * too. `check` then accepted what `load` refused, and a top-level `Critic` and
 * `Review::Critic` overwrote each other. The analyzer, the runtime, the
 * targets and the LSP now each describe their storage as a
 * {@link DeclarationScope} and ask {@link resolveDeclarationName}; the
 * visibility rule exists nowhere else.
 *
 * Pure: no I/O, no state across calls.
 *
 * @module pcl/compose/scope
 */

import type * as AST from '../ast';
import { ErrorCode } from '../types';
import { implementationKey } from './capability-identity';

// ─────────────────────────────────────────────────────────────────────────────
//                              The scope model
// ─────────────────────────────────────────────────────────────────────────────

/** One declaration as a scope holds it. */
export interface ScopeEntry<D> {
  /** The name it is declared under in its scope — one identifier. */
  readonly name: string;
  readonly declaration: D;
  /** Visible outside the unit that directly contains it (ADR-041 D2). */
  readonly exported: boolean;
  /** The scope the declaration opens when it is a module; null otherwise. */
  readonly module: DeclarationScope<D> | null;
}

/**
 * A scope as a consumer stores it: what is declared directly in it, and the
 * scope that contains it. The analyzer adapts its symbol tables, the runtime
 * its registry of loaded keys, a target the program it emits.
 */
export interface DeclarationScope<D> {
  /** The scope that contains this one; null for a file. */
  readonly parent: DeclarationScope<D> | null;
  /** Module path of this scope: `[]` for a file, `['Review']` inside `module Review`. */
  readonly path: readonly string[];
  /** The declaration named `name` directly in this scope. */
  own(name: string): ScopeEntry<D> | undefined;
  /** Every name declared directly in this scope, in declaration order. */
  names(): readonly string[];
}

/** Why a path names nothing (ADR-041 D3). */
export type PathRefusalReason =
  | 'unknown-head'
  | 'not-a-module'
  | 'no-such-member'
  | 'not-exported';

export interface ResolvedDeclaration<D> {
  readonly ok: true;
  /** The canonical key: enclosing module path, then the name. */
  readonly key: string;
  readonly entry: ScopeEntry<D>;
  /** The scope the declaration is declared in. */
  readonly holder: DeclarationScope<D>;
}

export interface PathRefusal<D> {
  readonly ok: false;
  readonly reason: PathRefusalReason;
  /** The path as written. */
  readonly written: readonly string[];
  /** Index of the segment that failed. */
  readonly segment: number;
  /**
   * For `not-a-module`: the canonical key of the declaration that is not a
   * module. For `no-such-member` and `not-exported`: the module's key. Empty
   * for `unknown-head`.
   */
  readonly owner: string;
  /** For `not-a-module`: the entry found where a module was needed. */
  readonly found: ScopeEntry<D> | null;
  /** For `no-such-member` and `not-exported`: what the module exports. */
  readonly exports: readonly string[];
}

export type DeclarationResolution<D> = ResolvedDeclaration<D> | PathRefusal<D>;

/** `Review::Critic` → `['Review', 'Critic']`; a bare name is one segment. */
export function splitPath(written: string): readonly string[] {
  return written.split('::');
}

/** The canonical key of `name` declared in `scope`. */
export function canonicalKey(
  scope: { readonly path: readonly string[] },
  name: string
): string {
  return scope.path.length === 0 ? name : `${scope.path.join('::')}::${name}`;
}

/** True when `scope` is `module` or lies inside it. */
export function isWithin<D>(
  scope: DeclarationScope<D>,
  module: DeclarationScope<D>
): boolean {
  for (
    let current: DeclarationScope<D> | null = scope;
    current !== null;
    current = current.parent
  ) {
    if (current === module) return true;
  }
  return false;
}

/**
 * A bare name, walked up from `from` to the file. Never descends into a
 * module: a module member is named by its path from outside it.
 */
export function lookupBare<D>(
  from: DeclarationScope<D>,
  name: string
): ResolvedDeclaration<D> | null {
  for (
    let scope: DeclarationScope<D> | null = from;
    scope !== null;
    scope = scope.parent
  ) {
    const entry = scope.own(name);
    if (entry) {
      return { ok: true, key: canonicalKey(scope, name), entry, holder: scope };
    }
  }
  return null;
}

/** The names `module` exports, in declaration order. */
export function exportsOf<D>(module: DeclarationScope<D>): readonly string[] {
  return module.names().filter((name) => module.own(name)?.exported === true);
}

/**
 * Resolves a name written in `from` — bare or a path — by the one rule of
 * ADR-041 D3. The kind of the declaration found is the caller's to check: an
 * `extends` naming a team is that position's diagnostic, not this one's.
 */
export function resolveDeclarationName<D>(
  from: DeclarationScope<D>,
  written: string | readonly string[]
): DeclarationResolution<D> {
  const segments = typeof written === 'string' ? splitPath(written) : written;
  const refuse = (
    reason: PathRefusalReason,
    segment: number,
    owner: string,
    found: ScopeEntry<D> | null,
    exports: readonly string[]
  ): PathRefusal<D> => ({
    ok: false,
    reason,
    written: segments,
    segment,
    owner,
    found,
    exports,
  });

  const head = lookupBare(from, segments[0] ?? '');
  if (head === null) return refuse('unknown-head', 0, '', null, []);

  let current: ResolvedDeclaration<D> = head;
  for (let index = 1; index < segments.length; index += 1) {
    const module = current.entry.module;
    if (module === null) {
      return refuse('not-a-module', index - 1, current.key, current.entry, []);
    }
    const name = segments[index]!;
    const entry = module.own(name);
    if (!entry) {
      return refuse(
        'no-such-member',
        index,
        current.key,
        null,
        exportsOf(module)
      );
    }
    if (!entry.exported && !isWithin(from, module)) {
      return refuse(
        'not-exported',
        index,
        current.key,
        entry,
        exportsOf(module)
      );
    }
    current = {
      ok: true,
      key: canonicalKey(module, name),
      entry,
      holder: module,
    };
  }
  return current;
}

/**
 * A reference as a position writes it, which may also be an owned capability
 * key (`Searchable::search`, ADR-040). The head decides, lexically: a head
 * that is a module makes the reference a path, resolved by
 * {@link resolveDeclarationName}; any other head makes it a key, which names
 * one declaration in the nearest scope holding it. D5 keeps a scope from
 * holding a module and another declaration of one name, so the two readings
 * never compete for one spelling.
 */
export function resolveReference<D>(
  from: DeclarationScope<D>,
  written: string
): DeclarationResolution<D> {
  const segments = splitPath(written);
  if (segments.length > 1) {
    const head = lookupBare(from, segments[0]!);
    if (head !== null && head.entry.module === null) {
      const owned = lookupBare(from, written);
      if (owned !== null) return owned;
    }
  }
  return resolveDeclarationName(from, segments);
}

/** What the path of a value, `Review::Channel.Email`, names (ADR-041 A5). */
export type EnumPathResolution<D> =
  | {
      readonly ok: true;
      /** The canonical key of the enum. */
      readonly key: string;
      readonly enum: D;
    }
  /** No declaration: an unknown head, or E_SEMANTIC_137 past it. */
  | { readonly ok: false; readonly refusal: PathRefusal<D> }
  /** A declaration that is not an enum: a value names no member of it. */
  | {
      readonly ok: false;
      readonly refusal: null;
      readonly key: string;
      readonly found: ScopeEntry<D>;
    };

/**
 * The enum a path in a value names, by the one rule of D3 —
 * {@link resolveDeclarationName}, never the owned-key reading of
 * {@link resolveReference}: `Critic::search.x` is a path whose head is not a
 * module. `isEnum` tells an enum in the consumer's storage.
 */
export function resolveEnumPath<D>(
  from: DeclarationScope<D>,
  written: readonly string[],
  isEnum: (declaration: D) => boolean
): EnumPathResolution<D> {
  const resolved = resolveDeclarationName(from, written);
  if (!resolved.ok) return { ok: false, refusal: resolved };
  if (!isEnum(resolved.entry.declaration)) {
    return {
      ok: false,
      refusal: null,
      key: resolved.key,
      found: resolved.entry,
    };
  }
  return { ok: true, key: resolved.key, enum: resolved.entry.declaration };
}

/**
 * The enum a **bare** name denotes in `Name.member`: the declaration
 * {@link lookupBare} finds — the nearest of that name, of any kind — when it
 * is an enum, null otherwise (ADR-041 A9). A nearer persona `Channel` hides
 * an outer `enum Channel` here as it does in every other position; the rule
 * that let an enum win over it was a second rule for one name.
 */
export function lookupBareEnum<D>(
  from: DeclarationScope<D>,
  name: string,
  isEnum: (declaration: D) => boolean
): D | null {
  const found = lookupBare(from, name);
  return found !== null && isEnum(found.entry.declaration)
    ? found.entry.declaration
    : null;
}

/**
 * `A :: B` between two bare names lexes like the path `A::B`. The head
 * decides (ADR-041 D6): a head that resolves to a **module** makes a path,
 * never a composition; a head that resolves to a persona, team or workflow
 * makes the composition `A :: B`. A scope never holds a module and another
 * declaration of one name (D5), so the nearest declaration of the head is the
 * whole answer. Returns the composed names, or null for a path or a name.
 *
 * The semantic analyzer and the runtime apply this same rule, each resolving
 * the head in its own store.
 */
export function qualifiedCompositionParts(
  ref: AST.PersonaReference,
  headIsModule: (head: string) => boolean,
  headIsStep: (head: string) => boolean
): readonly string[] | null {
  // ASTs can be built programmatically: a malformed reference is not a
  // composition, and is reported as such when its step runs.
  if (ref?.ref?.type !== 'qualified') return null;
  const parts = ref.ref.path.parts.map((part) => part.name);
  const head = parts[0];
  if (parts.length < 2 || head === undefined || headIsModule(head)) {
    return null;
  }
  return headIsStep(head) ? parts : null;
}

/**
 * The modules visible from `from` — its own and every enclosing scope's,
 * nested ones included when reachable by a path — that declare `name`,
 * by the path that names the member from `from`. What a diagnostic offers
 * for a bare name that a module holds (ADR-041, "write `Review::Critic`").
 */
export function modulePathsDeclaring<D>(
  from: DeclarationScope<D>,
  name: string
): readonly { readonly path: string; readonly exported: boolean }[] {
  const found: { path: string; exported: boolean }[] = [];
  const seen = new Set<DeclarationScope<D>>();
  const visit = (
    module: DeclarationScope<D>,
    written: string,
    depth: number
  ): void => {
    // A path is as long as the nesting it crosses; the bound keeps a cyclic
    // adapter (a scope that is its own member) from walking forever.
    if (seen.has(module) || depth > 32) return;
    seen.add(module);
    const member = module.own(name);
    if (member) {
      found.push({
        path: `${written}::${name}`,
        exported: member.exported || isWithin(from, module),
      });
    }
    for (const inner of module.names()) {
      const entry = module.own(inner);
      if (entry?.module) visit(entry.module, `${written}::${inner}`, depth + 1);
    }
  };
  const shadowed = new Set<string>();
  for (
    let scope: DeclarationScope<D> | null = from;
    scope !== null;
    scope = scope.parent
  ) {
    for (const moduleName of scope.names()) {
      if (shadowed.has(moduleName)) continue;
      shadowed.add(moduleName);
      const entry = scope.own(moduleName);
      if (entry?.module) visit(entry.module, moduleName, 0);
    }
  }
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
//                              Diagnostics
// ─────────────────────────────────────────────────────────────────────────────

export interface PathDiagnostic {
  readonly code: (typeof ErrorCode)[keyof typeof ErrorCode];
  readonly message: string;
  readonly suggestion: string;
}

/**
 * E_SEMANTIC_137 for a path that does not resolve past its head, in the words
 * every consumer uses. Null for an unknown head: an unknown name is reported
 * by the position that wrote it, with that position's code.
 */
export function describePathRefusal<D>(
  refusal: PathRefusal<D>
): PathDiagnostic | null {
  const path = refusal.written.join('::');
  const segment = refusal.written[refusal.segment] ?? '';
  const exports =
    refusal.exports.length > 0
      ? `It exports: ${refusal.exports.join(', ')}`
      : 'It exports nothing';
  switch (refusal.reason) {
    case 'unknown-head':
      return null;
    case 'not-a-module':
      return {
        code: ErrorCode.SEMANTIC_PATH_UNRESOLVED,
        message: `'${path}': '${refusal.owner}' is ${describeKind(refusal.found)} — a path goes through modules only`,
        suggestion: `Name '${refusal.owner}' directly. A path such as Review::Critic names a declaration inside module Review`,
      };
    case 'no-such-member':
      return {
        code: ErrorCode.SEMANTIC_PATH_UNRESOLVED,
        message: `'${path}': module ${refusal.owner} declares no '${segment}'`,
        suggestion: exports,
      };
    case 'not-exported':
      return {
        code: ErrorCode.SEMANTIC_PATH_UNRESOLVED,
        message: `'${path}': '${segment}' is declared in module ${refusal.owner} but not exported`,
        suggestion: `Write \`export\` before its declaration in module ${refusal.owner}, or name it from inside the module. ${exports}`,
      };
  }
}

/** "a persona", "a team", … for an entry whose declaration is an AST node or a symbol. */
function describeKind<D>(entry: ScopeEntry<D> | null): string {
  const declaration = entry?.declaration as
    | { readonly kind?: unknown; readonly declaration?: { kind?: unknown } }
    | undefined;
  const raw =
    typeof declaration?.kind === 'string'
      ? declaration.kind
      : typeof declaration?.declaration?.kind === 'string'
        ? declaration.declaration.kind
        : '';
  const word = KIND_WORDS[raw] ?? KIND_WORDS[raw.toLowerCase()] ?? null;
  return word === null
    ? 'not a module'
    : `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}, not a module`;
}

const KIND_WORDS: Readonly<Record<string, string>> = {
  PersonaDeclaration: 'persona',
  TeamDeclaration: 'team',
  WorkflowDeclaration: 'workflow',
  SkillDeclaration: 'skill',
  TypeDeclaration: 'type',
  InterfaceDeclaration: 'interface',
  EnumDeclaration: 'enum',
  CapabilityDeclaration: 'capability',
  RouterDeclaration: 'router',
  ExperimentDeclaration: 'experiment',
  StateMachineDeclaration: 'state machine',
  ConstDeclaration: 'constant',
  persona: 'persona',
  team: 'team',
  workflow: 'workflow',
  skill: 'skill',
  type: 'type',
  interface: 'interface',
  enum: 'enum',
  capability: 'capability',
  router: 'router',
  experiment: 'experiment',
  state_machine: 'state machine',
  constant: 'constant',
};

/**
 * The sentence an unknown **bare** name gets when a module visible from the
 * reference declares it: "write `Review::Critic`" (ADR-041 D3). Null when no
 * module does.
 */
export function bareNameHint<D>(
  from: DeclarationScope<D>,
  name: string
): string | null {
  if (name.includes('::')) return null;
  const paths = modulePathsDeclaring(from, name);
  if (paths.length === 0) return null;
  if (paths.length === 1) {
    const only = paths[0]!;
    const module = only.path.slice(0, only.path.lastIndexOf('::'));
    return (
      `'${name}' is declared in module ${module}: write ${only.path}` +
      (only.exported ? '' : `, and export it from ${module}`)
    );
  }
  return `'${name}' is declared in several modules: write one of ${paths
    .map((entry) => entry.path + (entry.exported ? '' : ' (not exported)'))
    .join(', ')}`;
}

// ─────────────────────────────────────────────────────────────────────────────
//                         The scopes of a program's AST
// ─────────────────────────────────────────────────────────────────────────────

/** A declaration statement as an AST scope holds it. */
export type ScopedNode = AST.Statement;

export interface ProgramScopes {
  /** The file scope: top-level declarations. */
  readonly file: DeclarationScope<ScopedNode>;
  /** The scope `node` is declared in, for every declaration indexed. */
  scopeOf(node: object): DeclarationScope<ScopedNode> | undefined;
  /** The scope a module declaration opens. */
  moduleScope(
    module: AST.ModuleDeclaration
  ): DeclarationScope<ScopedNode> | undefined;
  /** The canonical key of an indexed declaration. */
  keyOf(node: object): string | undefined;
  /**
   * Two declarations of one name in one scope where a module is one of them
   * (ADR-041 D5) — a reopened module, or a module sharing a name. The
   * analyzer reports them as E_SEMANTIC_104; a consumer past it refuses them.
   */
  readonly moduleClashes: readonly ModuleClash[];
}

export interface ModuleClash {
  readonly key: string;
  readonly first: ScopedNode;
  readonly second: ScopedNode;
}

class AstScope implements DeclarationScope<ScopedNode> {
  readonly entries = new Map<string, ScopeEntry<ScopedNode>>();
  readonly order: string[] = [];

  constructor(
    readonly parent: AstScope | null,
    readonly path: readonly string[]
  ) {}

  own(name: string): ScopeEntry<ScopedNode> | undefined {
    return this.entries.get(name);
  }

  names(): readonly string[] {
    return this.order;
  }
}

/** The name a declaration is declared under in its scope, or null. */
export function declaredName(statement: AST.Statement): string | null {
  switch (statement.kind) {
    case 'CapabilityDeclaration':
      return implementationKey(statement as AST.CapabilityDeclaration);
    case 'ModuleDeclaration':
      return moduleName(statement as AST.ModuleDeclaration);
    // A file or module constant shares the namespace of every declaration of
    // its scope (ADR-042 D2): `const Critic` beside `persona Critic` is
    // E_SEMANTIC_104, and a path or a template name is never ambiguous.
    case 'PersonaDeclaration':
    case 'TeamDeclaration':
    case 'WorkflowDeclaration':
    case 'SkillDeclaration':
    case 'TypeDeclaration':
    case 'InterfaceDeclaration':
    case 'EnumDeclaration':
    case 'RouterDeclaration':
    case 'ExperimentDeclaration':
    case 'StateMachineDeclaration':
    case 'FunctionDeclaration':
    case 'ConstDeclaration': {
      const id = (statement as { readonly id?: { readonly name?: unknown } })
        .id;
      return typeof id?.name === 'string' ? id.name : null;
    }
    default:
      return null;
  }
}

/**
 * A module's name. One identifier (ADR-041 D7); an AST built by hand with a
 * qualified id is read by its segments joined, so the refusal that follows
 * names what was written rather than crashing on it.
 */
function moduleName(module: AST.ModuleDeclaration): string {
  const id = module.id as unknown as {
    readonly name?: unknown;
    readonly parts?: readonly { readonly name?: unknown }[];
  };
  if (typeof id?.name === 'string') return id.name;
  if (Array.isArray(id?.parts)) {
    return id.parts.map((part) => String(part?.name ?? '')).join('::');
  }
  return '';
}

/** `pub persona P` — the modifier spelling of `export` (ADR-041 D2). */
export function hasPub(statement: AST.Statement): boolean {
  const modifiers = (statement as { readonly modifiers?: unknown }).modifiers;
  return (
    Array.isArray(modifiers) &&
    modifiers.some(
      (modifier: { readonly type?: unknown }) => modifier?.type === 'pub'
    )
  );
}

/**
 * Indexes a program — its file scope and every module, nested ones included.
 *
 * Reads every spelling of visibility: `export <declaration>`, `export { … }`
 * of the same unit (in any position: the canonical loaded form puts it last),
 * and `pub`. The first declaration of a name in a scope wins; a later one is
 * the analyzer's E_SEMANTIC_104, and a clash involving a module is also
 * returned, so a consumer past the analyzer can fail closed on it.
 */
export function indexProgramScopes(
  statements: readonly AST.Statement[]
): ProgramScopes {
  const scopes = new WeakMap<object, AstScope>();
  const modules = new WeakMap<AST.ModuleDeclaration, AstScope>();
  const keys = new WeakMap<object, string>();
  const moduleClashes: ModuleClash[] = [];

  const fill = (body: readonly AST.Statement[], scope: AstScope): void => {
    const named: string[] = [];
    for (const statement of body) {
      let declaration: AST.Statement | null = statement;
      let exported = false;
      if (statement.kind === 'ExportDeclaration') {
        const wrapper = statement as AST.ExportDeclaration;
        for (const specifier of wrapper.specifiers) {
          named.push(specifier.local.name);
        }
        declaration = wrapper.declaration;
        exported = true;
      }
      if (declaration === null) continue;
      const name = declaredName(declaration);
      if (name === null) continue;
      exported ||= hasPub(declaration);
      // An owned capability key (`Critic::search`, ADR-040) is no name a path
      // reaches — a path goes through modules only — so it is never exported,
      // whatever wrapper the persona that owns it carried.
      if (name.includes('::')) exported = false;

      const existing = scope.entries.get(name);
      if (existing) {
        if (
          existing.declaration.kind === 'ModuleDeclaration' ||
          declaration.kind === 'ModuleDeclaration'
        ) {
          moduleClashes.push({
            key: canonicalKey(scope, name),
            first: existing.declaration,
            second: declaration,
          });
        }
        continue;
      }

      let opened: AstScope | null = null;
      if (declaration.kind === 'ModuleDeclaration') {
        const module = declaration as AST.ModuleDeclaration;
        opened = new AstScope(scope, [...scope.path, name]);
        modules.set(module, opened);
        fill(module.body, opened);
      }
      scope.entries.set(name, {
        name,
        declaration,
        exported,
        module: opened,
      });
      scope.order.push(name);
      scopes.set(declaration, scope);
      keys.set(declaration, canonicalKey(scope, name));
    }
    // `export { A }` makes a declaration of this unit visible; it declares
    // nothing, and a name it lists that the unit does not declare is the
    // analyzer's E_TYPE_002 (no re-export, ADR-041 D2).
    for (const name of named) {
      const entry = scope.entries.get(name);
      if (entry && !entry.exported) {
        scope.entries.set(name, { ...entry, exported: true });
      }
    }
  };

  const file = new AstScope(null, []);
  fill(statements, file);
  return {
    file,
    scopeOf: (node) => scopes.get(node),
    moduleScope: (module) => modules.get(module),
    keyOf: (node) => keys.get(node),
    moduleClashes,
  };
}

/**
 * Resolves `written` from where `from` is declared, in one program. `from`
 * null resolves from the file scope. What `lookupsFromProgram`, the
 * generation context and the LSP ask.
 */
export function resolveInProgram(
  scopes: ProgramScopes,
  from: object | null,
  written: string | readonly string[]
): DeclarationResolution<ScopedNode> {
  const scope = (from && scopes.scopeOf(from)) || scopes.file;
  return resolveDeclarationName(scope, written);
}

/** Every declaration of a program with its canonical key, modules included, in order. */
export function canonicalDeclarations(
  scopes: ProgramScopes
): readonly { readonly key: string; readonly declaration: ScopedNode }[] {
  const out: { key: string; declaration: ScopedNode }[] = [];
  const walk = (scope: DeclarationScope<ScopedNode>): void => {
    for (const name of scope.names()) {
      const entry = scope.own(name)!;
      out.push({
        key: canonicalKey(scope, name),
        declaration: entry.declaration,
      });
      if (entry.module) walk(entry.module);
    }
  };
  walk(scopes.file);
  return out;
}
