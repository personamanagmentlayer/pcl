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
import {
  desugarCapabilities,
  lookupsFromProgram,
} from './capability-desugar';
import { assertNoRefusedForms } from './refused-forms';

/**
 * Every `export <declaration>` replaced by the declaration, modules included.
 *
 * `export { A, B }` carries no declaration — it names ones already made — so it
 * leaves: there is nothing in it to load. A wrapper around something that is
 * not a declaration (`export f(1)`) never reaches here: the analyzer refuses it
 * (E_SEMANTIC_063), and it is dropped rather than loaded as a statement.
 */
export function unwrapExports(program: AST.Program): AST.Program {
  const statements = unwrap(program.statements);
  return statements === program.statements
    ? program
    : { ...program, statements };
}

function unwrap(
  statements: readonly AST.Statement[]
): readonly AST.Statement[] {
  let changed = false;
  const out: AST.Statement[] = [];
  for (const statement of statements) {
    if (statement.kind === 'ExportDeclaration') {
      changed = true;
      const inner = (statement as AST.ExportDeclaration).declaration;
      if (inner && isDeclaration(inner)) out.push(...unwrap([inner]));
      continue;
    }
    if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      const body = unwrap(module.body);
      if (body !== module.body) {
        changed = true;
        out.push({ ...module, body });
        continue;
      }
    }
    out.push(statement);
  }
  return changed ? out : statements;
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
    'ImportDeclaration',
    'ExportDeclaration',
    'ModuleDeclaration',
    'CapabilityDeclaration',
    'RouterDeclaration',
  ]
);

function isDeclaration(statement: AST.Statement): boolean {
  return DECLARATION_KINDS.has(statement.kind);
}

/**
 * The program a runtime loads and a target emits: `fn` rewritten into
 * capabilities (ADR-026 D2), `export` unwrapped (ADR-035).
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
export function programAsLoaded(program: AST.Program): AST.Program {
  assertNoRefusedForms(program, 'Code generation');
  // One program: what a persona inherits is declared in it (ADR-040).
  return unwrapExports(
    desugarCapabilities(program, undefined, lookupsFromProgram(program))
      .program
  );
}
