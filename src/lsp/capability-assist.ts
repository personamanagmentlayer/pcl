/**
 * PCL Language Server — what a `fn` inherits (ADR-040)
 *
 * An override carries no marker: a persona's `fn search` replaces the
 * `search` it inherits because the names agree and the shapes do. The editor
 * says so where the author is looking — hovering the name shows what it
 * overrides — and, inside an implementer, offers each inherited signature
 * verbatim, since a redefinition must restate it exactly (E_SEMANTIC_130).
 *
 * Both read the same desugar and the same resolution the analyzer, the
 * runtime and the targets use; nothing here decides anything of its own.
 */

import type * as AST from '../ast';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../compose/capability-desugar';
import {
  canonicalType,
  implementationKey,
} from '../compose/capability-identity';
import {
  resolveEffectivePersona,
  type EffectiveCapability,
} from '../compose/persona-inheritance';
import { CAPABILITY_IMPLEMENTATION_DIR } from '../types';

/**
 * The program as the runtime knows it, with its lookups: the document and
 * what it imports when the editor loaded it as a file, else the document
 * alone, rewritten here.
 */
function loaded(ast: AST.Program, program: AST.Program | undefined) {
  const rewritten =
    program ??
    desugarCapabilities(ast, undefined, lookupsFromProgram(ast)).program;
  return { lookups: lookupsFromProgram(rewritten) };
}

/** The top-level declaration of `kind` whose span holds `offset`, or null. */
function enclosing<T extends AST.Statement>(
  statements: readonly AST.Statement[],
  kind: T['kind'],
  offset: number
): T | null {
  for (const statement of statements) {
    const inner =
      statement.kind === 'ExportDeclaration'
        ? ((statement as AST.ExportDeclaration).declaration ?? statement)
        : statement;
    if (inner.kind === 'ModuleDeclaration') {
      const found = enclosing<T>(
        (inner as AST.ModuleDeclaration).body,
        kind,
        offset
      );
      if (found) return found;
      continue;
    }
    if (
      inner.kind === kind &&
      inner.span.start.offset <= offset &&
      offset <= inner.span.end.offset
    ) {
      return inner as T;
    }
  }
  return null;
}

/** The rewritten form of a persona of the source, by its name. */
function rewrittenOf(
  persona: AST.PersonaDeclaration,
  lookups: ReturnType<typeof lookupsFromProgram>
): AST.PersonaDeclaration | null {
  return lookups.persona(persona.id.name, persona);
}

/** `fn search(q: String) -> { hits: Array<String> }`, as PCL source. */
export function signatureSource(decl: AST.CapabilityDeclaration): string {
  const fields = (shape: AST.CapabilityShape | null): string =>
    (shape?.fields ?? [])
      .map(
        (field) =>
          `${field.name.name}${field.optional ? '?' : ''}: ${canonicalType(field.type)}`
      )
      .join(', ');
  return `fn ${decl.id.name}(${fields(decl.input)}) -> { ${fields(decl.output)} }`;
}

/** Where a key is implemented in the project. */
function fileOf(key: string): string {
  return `${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.ts`;
}

/**
 * Hover text for the name of a `fn` at `offset`: what it overrides, or what
 * an interface's `fn` provides — null for any other word.
 */
export function capabilityHover(
  ast: AST.Program,
  program: AST.Program | undefined,
  word: string,
  offset: number
): string | null {
  const persona = enclosing<AST.PersonaDeclaration>(
    ast.statements,
    'PersonaDeclaration',
    offset
  );
  if (persona) {
    const declares = persona.body.members.some(
      (member) =>
        member.kind === 'MethodDeclaration' &&
        (member as AST.MethodDeclaration).name.name === word
    );
    if (!declares) return null;
    const { lookups } = loaded(ast, program);
    const rewritten = rewrittenOf(persona, lookups);
    if (!rewritten) return null;
    const entry = resolveEffectivePersona(rewritten, lookups).capabilities.find(
      (capability) => capability.tool === word
    );
    if (!entry) return null;
    return overrideText(entry);
  }

  const iface = enclosing<AST.InterfaceDeclaration>(
    ast.statements,
    'InterfaceDeclaration',
    offset
  );
  if (!iface) return null;
  const declares = iface.members.some(
    (member) => member.kind === 'MethodDeclaration' && member.name.name === word
  );
  if (!declares) return null;
  const key = `${iface.id.name}::${word}`;
  return (
    `**${word}** — provided by interface ${iface.id.name} to every implementer, as \`${key}\`\n\n` +
    `Implemented in \`${fileOf(key)}\`. An implementer may redefine it with exactly this signature; its own then runs instead.`
  );
}

function overrideText(entry: EffectiveCapability): string {
  if (entry.redefines) {
    return (
      `**${entry.tool}** — overrides ${entry.replaces.map((key) => `\`${key}\``).join(', ')}\n\n` +
      `Its implementation is \`${entry.key}\`, in \`${fileOf(entry.key)}\`; the inherited one no longer runs for this persona. The signature must stay the inherited one (E_SEMANTIC_130).`
    );
  }
  return `**${entry.tool}** — \`${entry.key}\`, implemented in \`${fileOf(entry.key)}\``;
}

/**
 * Inside a persona body: each capability it inherits, as the `fn` that would
 * redefine it — verbatim, since a redefinition keeps the signature.
 */
export function inheritedFnCompletions(
  ast: AST.Program,
  program: AST.Program | undefined,
  offset: number
): readonly {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
}[] {
  const persona = enclosing<AST.PersonaDeclaration>(
    ast.statements,
    'PersonaDeclaration',
    offset
  );
  if (!persona) return [];
  const { lookups } = loaded(ast, program);
  const rewritten = rewrittenOf(persona, lookups);
  if (!rewritten) return [];
  return resolveEffectivePersona(rewritten, lookups)
    .capabilities.filter(
      (capability) =>
        capability.from.kind !== 'own' && capability.declaration !== null
    )
    .map((capability) => ({
      label: `fn ${capability.tool}`,
      insertText: signatureSource(capability.declaration!),
      detail: `redefine ${implementationKey(capability.declaration!)} (from ${capability.from.kind} ${capability.from.name})`,
    }));
}
