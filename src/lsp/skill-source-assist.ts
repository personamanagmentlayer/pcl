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

import type * as AST from '../ast';
import { installedSkillNames } from '../loader/skill-source';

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
