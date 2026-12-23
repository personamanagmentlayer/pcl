/**
 * PCL Language Server — completion and hover for `enum`s
 *
 * After `Channel.` or `Review::Channel.` the editor offers the enum's members,
 * each with the value it denotes; hovering an enum shows its declaration, and
 * hovering a member the literal it is — what `compose/named-values` writes in
 * its place for the targets and the runtime.
 *
 * The enum is the one the analyzer would read where the cursor is, resolved by
 * `compose/scope` from the innermost module holding it (ADR-041 A8): a bare
 * name walks up the enclosing scopes and never descends into a module, a path
 * goes through exported modules. Matching the name anywhere in the file
 * offered the members of an enum the analyzer refuses, and of two `Channel`s
 * in two modules, whichever came first.
 */

import {
  CompletionItem,
  CompletionItemKind,
} from 'vscode-languageserver/node.js';

import type * as AST from '../ast';
import { enumMemberValue, literalSetSource } from '../ast';
import {
  indexProgramScopes,
  lookupBareEnum,
  resolveEnumPath,
  type ScopedNode,
} from '../compose/scope';
import { scopeAtOffset } from './scope-assist';

const isEnum = (declaration: ScopedNode): boolean =>
  declaration.kind === 'EnumDeclaration';

/** A name or a path, `Channel` or `Review::Channel`, as written. */
const NAME_OR_PATH = '((?:[A-Za-z_]\\w*::)*[A-Za-z_]\\w*)';

/** The enum `written` names from `offset`, by the analyzer's rule. */
function findEnum(
  program: AST.Program | undefined,
  written: string,
  offset: number
): AST.EnumDeclaration | null {
  if (!program) return null;
  const scopes = indexProgramScopes(program.statements);
  const from = scopeAtOffset(scopes, program, offset);
  const parts = written.split('::');
  if (parts.length === 1) {
    return lookupBareEnum(from, written, isEnum) as AST.EnumDeclaration | null;
  }
  const resolved = resolveEnumPath(from, parts, isEnum);
  return resolved.ok ? (resolved.enum as AST.EnumDeclaration) : null;
}

function valueSource(member: AST.EnumMember): string {
  const value = enumMemberValue(member);
  return value === null ? '(not a literal)' : literalSetSource([value]);
}

/** `enum Channel { Email, Sms = "text" }`, as the reader wrote it. */
function declarationSource(decl: AST.EnumDeclaration): string {
  const members = decl.members.map((member) =>
    member.initializer === null
      ? member.name.name
      : `${member.name.name} = ${valueSource(member)}`
  );
  return `enum ${decl.id.name} { ${members.join(', ')} }`;
}

/**
 * The members of the enum named right before the cursor's `.`, or null when
 * the text before the cursor is not `Enum.` or `Module::Enum.` (optionally
 * with a partial member). `offset` is the cursor's, in the document.
 */
export function enumMemberCompletions(
  program: AST.Program | undefined,
  textBeforeCursor: string,
  offset: number
): CompletionItem[] | null {
  const match = new RegExp(`(?:^|[^\\w.:])${NAME_OR_PATH}\\.\\w*$`).exec(
    textBeforeCursor
  );
  if (!match) return null;
  const written = match[1]!;
  const decl = findEnum(program, written, offset);
  if (decl === null) return null;
  return decl.members.map((member) => ({
    label: member.name.name,
    kind: CompletionItemKind.EnumMember,
    detail: `${written}.${member.name.name} = ${valueSource(member)}`,
    // `completionItem/resolve` recomputes the full declaration shown in
    // `enumHover` from these two values (ADR-041 A8's rule needs `offset` to
    // pick the right scope), rather than carrying the markdown for every
    // member of every visible enum on every keystroke.
    data: { kind: 'enum-member', written, offset },
  }));
}

/**
 * Hover for an enum name or an `Enum.Member` reference, or null. `before` is
 * the line's text up to the hovered word; `offset` the word's, in the document.
 */
export function enumHover(
  program: AST.Program | undefined,
  word: string,
  before: string,
  offset: number
): string | null {
  const qualifier = new RegExp(`${NAME_OR_PATH}\\.$`).exec(before);
  if (qualifier) {
    const written = qualifier[1]!;
    const decl = findEnum(program, written, offset);
    const member = decl?.members.find((m) => m.name.name === word);
    if (decl && member) {
      return (
        `**${written}.${word}** \`(enum member)\`\n\n` +
        `Value: \`${valueSource(member)}\``
      );
    }
    return null;
  }
  const modules = /((?:[A-Za-z_]\w*::)+)$/.exec(before);
  const written = modules ? `${modules[1]!}${word}` : word;
  const decl = findEnum(program, written, offset);
  if (decl === null) return null;
  return (
    `**${written}** \`(enum)\`\n\n` +
    '```pcl\n' +
    `${declarationSource(decl)}\n` +
    '```\n\n' +
    `Admits: \`${decl.members.map(valueSource).join(' | ')}\``
  );
}
