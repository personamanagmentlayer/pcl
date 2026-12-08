/**
 * PCL Language Server — named values (ADR-042 D10)
 *
 * What an editor shows of a constant: on hover its type, the value it folds
 * to (shortened for display) and where it is declared — for a persona
 * constant, its value in the persona under the cursor, redefinitions
 * included; on a template, the text it folds to in that persona. After `${`
 * it offers the constants and enums visible there — a persona's constants
 * first inside its body — and after `${Review::` the module's exports
 * (`moduleMemberCompletions`, ADR-041 D12). Definition, references and rename
 * read the constant sites of `scope-assist`.
 *
 * Values are folded by `compose/named-values` in analysis mode, the fold the
 * analyzer runs: the editor shows what the runtime will read, and a refused
 * site shows nothing rather than a guess.
 */

import {
  CompletionItem,
  CompletionItemKind,
} from 'vscode-languageserver/node.js';

import type * as AST from '../ast';
import { lookupsFromProgram } from '../compose/capability-desugar';
import { analyzeNamedValues, namedValueTrace } from '../compose/named-values';
import { resolveEffectivePersona } from '../compose/persona-inheritance';
import {
  canonicalDeclarations,
  indexProgramScopes,
  type DeclarationScope,
  type ScopedNode,
} from '../compose/scope';
import { expressionToSource } from '../loader/expression-source';
import type { Span } from '../types';
import {
  nameSites,
  personaConstants,
  scopeAtOffset,
  siteAt,
} from './scope-assist';

/** A value shown on hover: long templates are cut, never the page. */
const DISPLAY_LIMIT = 160;

function shown(source: string): string {
  return source.length > DISPLAY_LIMIT
    ? `${source.slice(0, DISPLAY_LIMIT)}…`
    : source;
}

function contains(span: Span, offset: number): boolean {
  return offset >= span.start.offset && offset <= span.end.offset;
}

/** The innermost persona whose body holds `offset`, in `statements`. */
function personaAt(
  statements: readonly AST.Statement[],
  offset: number
): AST.PersonaDeclaration | null {
  for (const statement of statements) {
    if (!contains(statement.span, offset)) continue;
    if (statement.kind === 'PersonaDeclaration') return statement;
    if (statement.kind === 'ModuleDeclaration') {
      return personaAt(statement.body, offset);
    }
    if (statement.kind === 'ExportDeclaration' && statement.declaration) {
      return personaAt([statement.declaration], offset);
    }
  }
  return null;
}

/** The folded program, as the analyzer folds it; null when it cannot be. */
function folded(program: AST.Program): AST.Program | null {
  try {
    return analyzeNamedValues(program).program;
  } catch {
    return null;
  }
}

/**
 * Hover on a constant — its declaration or a read — or inside a template:
 * the value, its type and its origin. Null for anything else.
 */
export function namedValueHover(
  program: AST.Program | undefined,
  offset: number
): string | null {
  if (!program) return null;
  const site = siteAt(program, offset);
  if (site?.declaration.kind === 'ConstDeclaration') {
    return constantHover(program, site.declaration, offset);
  }
  return templateHover(program, offset);
}

function constantHover(
  program: AST.Program,
  declaration: AST.ConstDeclaration,
  offset: number
): string | null {
  const after = folded(program);
  if (after === null) return null;
  const type =
    declaration.type === null ? '' : `: ${typeText(declaration.type)}`;
  const persona = personaAt(program.statements, offset);
  const owner =
    persona !== null &&
    persona.body.members.includes(declaration as AST.PersonaMember)
      ? persona
      : null;
  const within =
    persona !== null &&
    personaConstants(persona, indexProgramScopes(program.statements)).get(
      declaration.id.name
    ) === declaration
      ? persona
      : owner;

  if (within !== null) {
    // A persona constant: its value in the persona under the cursor.
    const target = personaAt(after.statements, within.span.start.offset);
    if (target === null) return null;
    const effective = resolveEffectivePersona(
      target,
      lookupsFromProgram(after)
    );
    const constant = effective.constants.find(
      (entry) => entry.name === declaration.id.name
    );
    if (constant === undefined || constant.value === null) return null;
    const origin =
      constant.from === null
        ? `declared by ${target.id.name}`
        : `declared by ${constant.from}, inherited by ${target.id.name}`;
    return `**const ${declaration.id.name}**${type} \`(persona constant)\`\n\nIn ${target.id.name}: \`${shown(expressionToSource(constant.value))}\` — ${origin}. A descendant may redefine it.`;
  }

  const scopes = indexProgramScopes(program.statements);
  const key = scopes.keyOf(declaration) ?? declaration.id.name;
  const after_ = canonicalDeclarations(
    indexProgramScopes(after.statements)
  ).find((entry) => entry.key === key)?.declaration;
  if (after_?.kind !== 'ConstDeclaration') return null;
  const written = namedValueTrace(after_.value);
  return `**const ${key}**${type}\n\n= \`${shown(expressionToSource(after_.value))}\`${
    written !== undefined && written.uses.length > 0
      ? `\n\nWritten \`${shown(expressionToSource(written.source))}\``
      : ''
  }`;
}

/** Inside a template: the text it folds to where it is written. */
function templateHover(program: AST.Program, offset: number): string | null {
  const after = folded(program);
  if (after === null) return null;
  let found: AST.StringLiteral | null = null;
  const visit = (node: unknown): void => {
    if (found !== null || typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const value = node as { kind?: unknown; span?: Span };
    if (
      value.kind === 'StringLiteral' &&
      value.span !== undefined &&
      contains(value.span, offset)
    ) {
      const trace = namedValueTrace(node);
      if (trace?.source.kind === 'TemplateLiteral') {
        found = node as AST.StringLiteral;
        return;
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') visit(child);
    }
  };
  visit(after.statements);
  if (found === null) return null;
  return `**Template** — folds to:\n\n\`\`\`\n${shown((found as AST.StringLiteral).value)}\n\`\`\``;
}

function typeText(type: AST.TypeNode): string {
  return type.kind === 'TypeReference'
    ? type.typeName.parts.map((part) => part.name).join('::')
    : type.kind;
}

/**
 * After `${` with no name yet, or a partial one: the constants and enums
 * visible from the cursor — a persona's own and inherited constants first
 * inside its body. Null when the cursor is not in a substitution.
 */
export function templateCompletions(
  program: AST.Program | undefined,
  textBeforeCursor: string,
  offset: number
): CompletionItem[] | null {
  if (!program || !/\$\{\s*\w*$/.test(textBeforeCursor)) return null;
  const scopes = indexProgramScopes(program.statements);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  const persona = personaAt(program.statements, offset);
  if (persona !== null) {
    for (const [name, declaration] of personaConstants(persona, scopes)) {
      seen.add(name);
      items.push({
        label: name,
        kind: CompletionItemKind.Constant,
        detail: `persona constant — ${shown(safeSource(declaration.value))}`,
      });
    }
  }
  for (
    let scope: DeclarationScope<ScopedNode> | null = scopeAtOffset(
      scopes,
      program,
      offset
    );
    scope !== null;
    scope = scope.parent
  ) {
    for (const name of scope.names()) {
      if (seen.has(name)) continue;
      const declaration = scope.own(name)!.declaration;
      if (declaration.kind === 'ConstDeclaration') {
        seen.add(name);
        items.push({
          label: name,
          kind: CompletionItemKind.Constant,
          detail: `const — ${shown(safeSource(declaration.value))}`,
        });
      } else if (declaration.kind === 'EnumDeclaration') {
        seen.add(name);
        items.push({
          label: name,
          kind: CompletionItemKind.Enum,
          detail: 'enum — write Name.Member',
        });
      }
    }
  }
  return items;
}

function safeSource(value: AST.Expression): string {
  try {
    return expressionToSource(value);
  } catch {
    return value.kind;
  }
}

/**
 * Every constant site — declaration and read — as a semantic token: a
 * `variable` that is `readonly`, `declaration` where it is declared.
 */
export function constantTokenSites(program: AST.Program): readonly {
  readonly span: Span;
  readonly length: number;
  readonly declares: boolean;
}[] {
  return nameSites(program)
    .filter((site) => site.declaration.kind === 'ConstDeclaration')
    .map((site) => ({
      span: site.span,
      length: site.name.length,
      declares: site.declares,
    }));
}
