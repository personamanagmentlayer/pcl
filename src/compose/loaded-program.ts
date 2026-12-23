/**
 * The program as every consumer after the analyzer loads it (ADR-026, ADR-035).
 *
 * Two spellings exist only for the author: `fn` (a capability declared in
 * function shape) and `export` (a visibility). The analyzer reads both — it
 * reports on `fn` and validates what a module exports — and nothing after it
 * should have to: the runtime, the five targets, hot reload, `pcl sign` and the
 * command families all want "the declarations this file makes".
 *
 * Before this, each consumer walked `program.statements` for the kind it
 * wanted, and none looked inside an `ExportDeclaration`. Measured on
 * 2026-10-17: `export persona P` and `export capability C` passed `pcl check`,
 * the runtime loaded neither, and the JSON target emitted an empty document.
 * One function, so the next consumer cannot forget the wrapper either.
 *
 * Pure and idempotent: a program with no `fn` and no `export` is returned as
 * given, and a second pass changes nothing.
 *
 * @module pcl/compose/loaded-program
 */

import type * as AST from '../ast';
import { desugarCapabilities, lookupsFromProgram } from './capability-desugar';
import { resolveNamedValues } from './named-values';
import { assertNoRefusedForms } from './refused-forms';
import { declaredName, hasPub } from './scope';
import { derivedProgram } from './analysed';

/**
 * Every `export <declaration>` replaced by the declaration, modules included.
 *
 * At the top level, `export { A, B }` carries no declaration — it names ones
 * already made — so it leaves: a loaded program has no importer (ADR-035).
 * Inside a module, visibility is read after the analyzer — by the runtime and
 * the targets resolving `Review::Critic` (ADR-041 D4) — so each module body
 * ends in **one** canonical `export { … }` listing, in declaration order, the
 * names the module exports however they were written (`export <declaration>`,
 * `export { … }`, `pub`); none when it exports nothing (D9).
 *
 * A wrapper around something that is not a declaration (`export f(1)`) never
 * reaches here: the analyzer refuses it (E_SEMANTIC_063), and it is dropped
 * rather than loaded as a statement.
 */
export function unwrapExports(program: AST.Program): AST.Program {
  const statements = unwrap(program.statements, false);
  // Wrappers removed, nothing added: the analysis saw every declaration.
  return statements === program.statements
    ? program
    : derivedProgram(program, statements);
}

function unwrap(
  statements: readonly AST.Statement[],
  inModule: boolean
): readonly AST.Statement[] {
  let changed = false;
  const out: AST.Statement[] = [];
  const exported = new Set<string>();
  for (const statement of statements) {
    if (statement.kind === 'ExportDeclaration') {
      changed = true;
      const wrapper = statement as AST.ExportDeclaration;
      for (const specifier of wrapper.specifiers) {
        exported.add(specifier.local.name);
      }
      const inner = wrapper.declaration;
      if (inner && isDeclaration(inner)) {
        const name = declaredName(inner);
        if (name !== null) exported.add(name);
        out.push(...unwrap([inner], inModule));
      }
      continue;
    }
    if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      const body = unwrap(module.body, true);
      if (body !== module.body) {
        changed = true;
        out.push({ ...module, body });
        continue;
      }
    }
    const name = declaredName(statement);
    if (name !== null && hasPub(statement)) exported.add(name);
    out.push(statement);
  }
  if (!inModule) return changed ? out : statements;

  // The names in declaration order; one listed that the module does not
  // declare is the analyzer's E_TYPE_002 and is not carried forward, and an
  // owned capability key (`Critic::search`) is no name a path reaches.
  const order = out
    .map(declaredName)
    .filter(
      (name): name is string =>
        name !== null && !name.includes('::') && exported.has(name)
    );
  if (!changed && order.length === 0) return statements;
  if (isCanonical(statements, out, order)) return statements;
  if (order.length > 0) out.push(canonicalExport(order, out));
  return out;
}

/** True when `statements` already is `kept` followed by `export { …order }`. */
function isCanonical(
  statements: readonly AST.Statement[],
  kept: readonly AST.Statement[],
  order: readonly string[]
): boolean {
  if (statements.length !== kept.length + 1) return false;
  if (!kept.every((statement, index) => statements[index] === statement)) {
    return false;
  }
  const last = statements[statements.length - 1] as AST.ExportDeclaration;
  return (
    last.kind === 'ExportDeclaration' &&
    last.declaration === null &&
    last.specifiers.length === order.length &&
    last.specifiers.every((specifier, index) => {
      const local = specifier.local.name;
      return local === order[index] && specifier.exported.name === local;
    })
  );
}

/** `export { A, B }` with no declaration: the loaded form of a module's visibility. */
function canonicalExport(
  names: readonly string[],
  body: readonly AST.Statement[]
): AST.ExportDeclaration {
  const span = body[body.length - 1]!.span;
  return {
    kind: 'ExportDeclaration',
    declaration: null,
    specifiers: names.map((name) => {
      const id: AST.Identifier = { kind: 'Identifier', name, span };
      return { kind: 'ExportSpecifier', local: id, exported: id, span };
    }),
    source: null,
    default: false,
    span,
  };
}

/** The statement kinds a file declares — what an `export` can carry. */
const DECLARATION_KINDS: ReadonlySet<string> = new Set<AST.Declaration['kind']>(
  [
    'PersonaDeclaration',
    'TeamDeclaration',
    'WorkflowDeclaration',
    'SkillDeclaration',
    'TypeDeclaration',
    'InterfaceDeclaration',
    'EnumDeclaration',
    'FunctionDeclaration',
    'VariableDeclaration',
    'ConstDeclaration',
    'ImportDeclaration',
    'ExportDeclaration',
    'ModuleDeclaration',
    'CapabilityDeclaration',
    'RouterDeclaration',
    'ExperimentDeclaration',
    'StateMachineDeclaration',
  ]
);

function isDeclaration(statement: AST.Statement): boolean {
  return DECLARATION_KINDS.has(statement.kind);
}

/**
 * The program as its author declared it, normalised: `fn` rewritten into
 * capabilities (ADR-026 D2) and `export` unwrapped (ADR-035) — with every
 * named value **as written** (ADR-042 D8). What the JSON and YAML targets
 * write: the relation "this value comes from that constant" is data, and a
 * document that no longer carried it would describe another program.
 *
 * The rewrite's refusals are not returned: they are the analyzer's to report,
 * and `Runtime.load` asks `desugarCapabilities` itself where it must fail
 * closed on a program nobody analysed.
 *
 * Throws on a form ADR-039 refuses (a decorator, a type parameter outside a
 * `type` alias, a nested persona, `#Name`, `skills { @lib::x }`): every target
 * reads its program through here, and emitting one with the form silently
 * dropped is the defect the refusal exists to end.
 */
export function programAsDeclared(program: AST.Program): AST.Program {
  // Memoized by identity, the AST being immutable: two consumers of one
  // program — a target and its generation context — then hold the same
  // declaration objects, which is what resolving a name from where its
  // declaration sits looks them up by (ADR-041 D4).
  const known = DECLARED.get(program);
  if (known) return known;
  assertNoRefusedForms(program, 'Code generation');
  // One program: what a persona inherits is declared in it (ADR-040).
  const declared = unwrapExports(
    desugarCapabilities(program, undefined, lookupsFromProgram(program)).program
  );
  DECLARED.set(program, declared);
  DECLARED.set(declared, declared);
  return declared;
}

/**
 * The program a runtime loads and a target emits: {@link programAsDeclared},
 * then every constant, constant path, template and enum member replaced by
 * its literal (`resolveNamedValues`, ADR-042 D5). The runtime, the prompt,
 * TypeScript and Markdown targets read it, so the compiled prompt and the
 * executed one carry the same folded text.
 *
 * Throws, its code in the message, on a named value the analyzer refuses: a
 * cycle, a value beyond `NAMED_VALUE_LIMITS`, a name that names nothing.
 */
export function programAsLoaded(program: AST.Program): AST.Program {
  const known = LOADED.get(program);
  if (known) return known;
  const loaded = resolveNamedValues(programAsDeclared(program));
  LOADED.set(program, loaded);
  LOADED.set(loaded, loaded);
  return loaded;
}

const DECLARED = new WeakMap<AST.Program, AST.Program>();
const LOADED = new WeakMap<AST.Program, AST.Program>();
