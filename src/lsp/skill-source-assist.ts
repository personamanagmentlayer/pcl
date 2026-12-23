/**
 * PCL Language Server — `skill X from "…"` in the editor (ADR-053 D6)
 *
 * Completion after `from "` offers the skills installed in the project
 * (`.claude/skills/<name>/SKILL.md`, where `pcl skill install` writes), from
 * the same function the loader resolves against, so what is offered is what
 * `pcl check` accepts. Hovering a skill read from a SKILL.md — its
 * declaration or a `requires(...)` naming it — shows what the loader read:
 * the file, its description, its tools, and how much text it composes. The
 * program hovered is the one `loadProgramFile` produced for the document,
 * never a second read of the disk.
 */

import {
  CompletionItem,
  CompletionItemKind,
  MarkupKind,
} from 'vscode-languageserver/node.js';

import { join } from 'node:path';
import type * as AST from '../ast';
import { installedSkillNames, skillContextFor } from '../loader/skill-source';
import { isSkillName } from '../types';

/** `skill Name from "par` — the cursor inside the reference string. */
const FROM_STRING = /\bskill\s+[A-Za-z_]\w*\s+from\s+"([a-z0-9-]*)$/;

/**
 * The installed skills, when the text before the cursor ends inside
 * `skill X from "…`; null anywhere else.
 */
export function skillSourceCompletions(
  textBefore: string,
  documentDir: string | null
): CompletionItem[] | null {
  if (!FROM_STRING.test(textBefore)) return null;
  if (documentDir === null) return [];
  return installedSkillNames(documentDir).map((name) => ({
    label: name,
    kind: CompletionItemKind.Module,
    detail: `.claude/skills/${name}/SKILL.md`,
    documentation: {
      kind: MarkupKind.Markdown,
      value:
        'An installed skill. Its text is composed into every persona that `requires` this declaration (ADR-053).',
    },
  }));
}

/** Every `skill X from "…"` of the program, top level and in modules. */
function sourcedSkills(
  statements: readonly AST.Statement[],
  out: AST.SkillDeclaration[] = []
): AST.SkillDeclaration[] {
  for (const statement of statements) {
    const declaration =
      statement.kind === 'ExportDeclaration'
        ? (statement as AST.ExportDeclaration).declaration
        : statement;
    if (!declaration) continue;
    if (declaration.kind === 'ModuleDeclaration') {
      sourcedSkills((declaration as AST.ModuleDeclaration).body, out);
    } else if (
      declaration.kind === 'SkillDeclaration' &&
      (declaration as AST.SkillDeclaration).source !== null
    ) {
      out.push(declaration as AST.SkillDeclaration);
    }
  }
  return out;
}

/**
 * What the loader read for the skill named `word`, as Markdown; null when
 * `word` names no skill read from a SKILL.md. Unresolved, it says so: the
 * reference is refused, and the diagnostic beside it says why.
 */
export function skillSourceHover(
  program: AST.Program | undefined,
  word: string
): string | null {
  if (!program) return null;
  const decl = sourcedSkills(program.statements).find(
    (skill) => skill.id.name === word
  );
  if (!decl || decl.source === null) return null;
  const source = decl.source;
  const lines = [
    `**${word}** \`(skill)\` — from \`"${source.specifier.value}"\``,
    '',
  ];
  if (source.file === null) {
    lines.push(
      'Not read: the reference is refused (see the diagnostic). Nothing of it is composed.'
    );
    return lines.join('\n');
  }
  let description: string | null = null;
  let instructions = '';
  let tools: readonly string[] = [];
  for (const member of decl.body.members) {
    if (
      member.kind === 'PropertyDeclaration' &&
      member.name.name === 'description' &&
      member.initializer?.kind === 'StringLiteral'
    ) {
      description = member.initializer.value;
    } else if (
      member.kind === 'SkillInstructionsDeclaration' &&
      member.instructions.kind === 'StringLiteral'
    ) {
      instructions = member.instructions.value;
    } else if (member.kind === 'SkillToolsDeclaration') {
      tools = member.tools.map((tool) => tool.value);
    }
  }
  const { identity, origin } = identityOf(source.skillProvenance, source.file);
  if (identity !== source.file)
    lines.push(`Composed from \`${identity}\`${origin}`, '');
  lines.push(`Read from \`${source.file}\``, '');
  if (description !== null) lines.push(description, '');
  lines.push(
    `Composes ${instructions.length} characters of instructions into every persona that \`requires(${word})\`.`
  );
  if (tools.length > 0) {
    lines.push(
      '',
      `Tools: ${tools.map((tool) => `\`${tool}\``).join(', ')} — a persona whose tool policy excludes one cannot compose it.`
    );
  }
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
//                  ADR-081 D11 — `skills: [ … ]` references
// ─────────────────────────────────────────────────────────────────────────────

/** `skills: [ a, b, par` — the cursor on a bare item of an open reference list. */
const IN_REFERENCE_LIST = /\bskills\s*:\s*\[(?:[^\]]*[\s,])?([a-z0-9-]*)$/;

/**
 * What a bare item of `skills: [▮` may name, offline (ADR-081 D11): the
 * skills installed in the project, the standard library's, and the
 * references `pcl-lock.json` already pins — never a remote listing: the
 * editor does not touch the network. Null outside such a list.
 */
export function skillReferenceCompletions(
  textBefore: string,
  documentDir: string | null
): CompletionItem[] | null {
  const match = IN_REFERENCE_LIST.exec(textBefore);
  if (match === null) return null;
  // Inside a quoted item the text is a path or a remote reference: no
  // name is completed there.
  const open = textBefore.slice(textBefore.lastIndexOf('[') + 1);
  if ((open.match(/"/g) ?? []).length % 2 === 1) return null;
  if (documentDir === null) return [];
  const context = skillContextFor(join(documentDir, '(completion)'));
  const items = new Map<string, CompletionItem>();
  for (const name of installedSkillNames(documentDir)) {
    items.set(name, {
      label: name,
      kind: CompletionItemKind.Module,
      detail: `.claude/skills/${name}/SKILL.md`,
      documentation: {
        kind: MarkupKind.Markdown,
        value:
          'A skill installed in the project: its SKILL.md is composed into this persona (ADR-081).',
      },
    });
  }
  for (const [name, categories] of context.stdlib()) {
    if (items.has(name) || categories.length !== 1) continue;
    items.set(name, {
      label: name,
      kind: CompletionItemKind.Module,
      detail: `stdlib/${categories[0]}/${name}`,
      documentation: {
        kind: MarkupKind.Markdown,
        value:
          'A standard library skill: its SKILL.md is composed into this persona (ADR-081).',
      },
    });
  }
  for (const [key, pin] of context.lock) {
    if (items.has(key)) continue;
    items.set(key, {
      label: key,
      kind: CompletionItemKind.Reference,
      detail: `${pin.source.replace(/^registry:/, '')} (pinned)`,
      documentation: {
        kind: MarkupKind.Markdown,
        value: `A remote skill pinned in pcl-lock.json (sha256 \`${pin.sha256.slice(0, 12)}…\`).`,
      },
      ...(isSkillName(key) ? {} : { insertText: JSON.stringify(key) }),
    });
  }
  return [...items.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The identity a hover names first (ADR-081 UI/UX condition 1): the file,
 * or — when the file does not say it, as a remote skill's cache
 * `.pcl/skills/<sha256>.md` does not — its `@org/package/name@version`,
 * said to come from the registry and the lock.
 */
function identityOf(
  provenance: string | undefined,
  file: string
): { readonly identity: string; readonly origin: string } {
  return provenance === undefined
    ? { identity: file, origin: '' }
    : { identity: provenance, origin: ' (registry, pinned in pcl-lock.json)' };
}

/**
 * The hover of a `skills: [ … ]` reference under `offset` (ADR-081 D11):
 * the skill it desugared to in the program the loader produced — its
 * provenance, description, tools and digest. Null when no reference is
 * there. A reference that did not resolve was not desugared: its
 * diagnostic says why.
 */
export function skillReferenceHover(
  program: AST.Program | undefined,
  offset: number
): { readonly markdown: string; readonly span: AST.ASTNode['span'] } | null {
  if (!program) return null;
  const decl = sourcedSkills(program.statements).find(
    (skill) =>
      skill.source !== null &&
      skill.span.start.offset <= offset &&
      offset <= skill.span.end.offset &&
      skill.source.span === skill.span &&
      skill.id.span === skill.span
  );
  if (!decl || decl.source === null || decl.source.file === null) return null;
  const source = decl.source;
  const file = decl.source.file;
  let description: string | null = null;
  let tools: readonly string[] = [];
  for (const member of decl.body.members) {
    if (
      member.kind === 'PropertyDeclaration' &&
      member.name.name === 'description' &&
      member.initializer?.kind === 'StringLiteral'
    ) {
      description = member.initializer.value;
    } else if (member.kind === 'SkillToolsDeclaration') {
      tools = member.tools.map((tool) => tool.value);
    }
  }
  // Identity first (ADR-081 UI/UX condition 1): what the skill is —
  // registry, organisation, version — before the file it was read from; the
  // simple surface says at least what the diagnostic says.
  const { identity, origin } = identityOf(source.skillProvenance, file);
  const lines = [
    `**${source.specifier.value}** \`(skill reference)\` — composed from \`${identity}\`${origin}`,
    '',
  ];
  if (description !== null) lines.push(description, '');
  if (identity !== file) lines.push(`Read from \`${file}\``);
  if (source.skillDigest !== undefined) {
    lines.push('', `sha256 \`${source.skillDigest.slice(0, 16)}…\``);
  }
  if (tools.length > 0) {
    lines.push('', `Tools: ${tools.map((tool) => `\`${tool}\``).join(', ')}`);
  }
  return { markdown: lines.join('\n'), span: decl.span };
}
