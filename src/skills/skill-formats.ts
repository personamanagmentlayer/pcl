/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — writing a skill in each of its three document formats
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl skill export --format` named three formats and wrote one: the option was
 * printed back as "Format: agentskills" over a Claude Code SKILL.md. Each
 * format now has its writer, and each writer says what it cannot carry rather
 * than dropping it:
 *
 * - `claude-code` — a SKILL.md with Claude Code's frontmatter; PCL's own
 *   fields in a trailing comment (`toSkillMd`). Carries everything.
 * - `agentskills` — a SKILL.md held to the Agent Skills specification: only
 *   `name`, `description`, `license`, `compatibility`, `metadata` and
 *   `allowed-tools` (space-delimited) at the top; PCL's fields go in the
 *   `metadata` map. Claude Code's `model`, `context`, `agent` and a
 *   `user-invocable: false` have no spelling there.
 * - `pcl` — a `skill` declaration, with only the members a reader consumes
 *   (`description`, `instructions`, `category`, `tools`, `dependencies`,
 *   `examples`). A `.pcl` skill has no spelling for a version, a complexity,
 *   conflicts, an author, a license, a compatibility, Claude Code's settings
 *   or free-form metadata.
 *
 * `readPclSkill` is the inverse of the `pcl` writer, so a `.pcl` skill can be
 * exported to either SKILL.md format too.
 *
 * @module @pcl/skills/skill-formats
 */

import type * as AST from '../ast';
import { unfoldedNamedValue } from '../ast';
import { programAsLoaded } from '../compose/loaded-program';
import { KEYWORDS, RESERVED } from '../lexer';
import { parse } from '../parser';
import { analyze } from '../semantic';
import {
  agentSkillsProblems,
  extraMetadata,
  frontmatter,
  markdownBody,
  toSkillMd,
  type PCLSkill,
} from './skill-loader';

export const SKILL_FORMATS = ['claude-code', 'agentskills', 'pcl'] as const;
export type SkillFormat = (typeof SKILL_FORMATS)[number];

export interface WrittenSkill {
  readonly text: string;
  /** The file extension the format is read back from. */
  readonly extension: '.md' | '.pcl';
  /** The fields of the skill this format has no spelling for. */
  readonly omitted: readonly string[];
}

/** One skill, in the format asked for. Throws when the skill cannot be written in it. */
export function writeSkill(skill: PCLSkill, format: SkillFormat): WrittenSkill {
  switch (format) {
    case 'claude-code':
      return { text: toSkillMd(skill), extension: '.md', omitted: [] };
    case 'agentskills':
      return toAgentSkillsMd(skill);
    case 'pcl':
      return toPclSkill(skill);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Agent Skills
// ─────────────────────────────────────────────────────────────────────────────

export function toAgentSkillsMd(skill: PCLSkill): WrittenSkill {
  const problems = agentSkillsProblems(skill);
  if (problems.length > 0) {
    throw new Error(
      `Not a valid Agent Skills skill:\n  - ${problems.join('\n  - ')}`
    );
  }

  const metadata: Record<string, string> = {
    ...(skill.version ? { version: skill.version } : {}),
    ...(skill.category ? { category: skill.category } : {}),
    ...(skill.complexity ? { complexity: skill.complexity } : {}),
    ...(skill.metadata?.author ? { author: skill.metadata.author } : {}),
    ...(skill.dependencies?.length
      ? { dependencies: skill.dependencies.join(', ') }
      : {}),
    ...(skill.conflicts?.length
      ? { conflicts: skill.conflicts.join(', ') }
      : {}),
    ...extraMetadata(skill),
  };
  const fields: Record<string, unknown> = {
    name: skill.name,
    description: skill.description,
    ...(skill.metadata?.license ? { license: skill.metadata.license } : {}),
    ...(skill.compatibility ? { compatibility: skill.compatibility } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(skill.tools?.length ? { 'allowed-tools': skill.tools.join(' ') } : {}),
  };

  const omitted = [
    ...(skill.config?.model ? ['model'] : []),
    ...(skill.config?.context ? ['context'] : []),
    ...(skill.config?.agent ? ['agent'] : []),
    ...(skill.metadata?.user_invocable === false ? ['user-invocable'] : []),
  ];
  return {
    text: `${frontmatter(fields)}\n\n${markdownBody(skill)}`,
    extension: '.md',
    omitted,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  .pcl
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A skill name as a PCL identifier: `python-expert` is `python_expert`. The
 * mapping is reversed on reading, so a name written with hyphens comes back
 * with them; a name that already holds an underscore would not, and is
 * refused rather than renamed.
 */
function identifierOf(name: string): string {
  if (name.includes('_')) {
    throw new Error(
      `The skill name "${name}" holds an underscore: its .pcl identifier would read back as a different name`
    );
  }
  const identifier = name.replace(/-/g, '_');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(
      `The skill name "${name}" is not a PCL identifier once its hyphens become underscores`
    );
  }
  if (KEYWORDS.has(identifier) || RESERVED.has(identifier)) {
    throw new Error(`The skill name "${name}" is a PCL keyword`);
  }
  return identifier;
}

/** A PCL string literal holding `text` exactly: the lexer reads JSON's escapes. */
const literal = (text: string): string => JSON.stringify(text);

export function toPclSkill(skill: PCLSkill): WrittenSkill {
  const lines = [`skill ${identifierOf(skill.name)} {`];
  lines.push(`  description: ${literal(skill.description)}`);
  lines.push(`  instructions: ${literal(skill.instructions)}`);
  if (skill.category) lines.push(`  category: ${literal(skill.category)}`);
  if (skill.tools?.length) {
    lines.push(`  tools: [${skill.tools.map(literal).join(', ')}]`);
  }
  if (skill.dependencies?.length) {
    lines.push(
      `  dependencies: [${skill.dependencies.map(literal).join(', ')}]`
    );
  }
  if (skill.examples?.length) {
    lines.push('  examples: [');
    for (const example of skill.examples) {
      lines.push(
        `    { description: ${literal(example.description)}, code: ${literal(example.code)} },`
      );
    }
    lines.push('  ]');
  }
  lines.push('}', '');

  const omitted = [
    ...(skill.version ? ['version'] : []),
    ...(skill.complexity ? ['complexity'] : []),
    ...(skill.conflicts?.length ? ['conflicts'] : []),
    ...(skill.compatibility ? ['compatibility'] : []),
    ...(skill.metadata?.author ? ['author'] : []),
    ...(skill.metadata?.license ? ['license'] : []),
    ...(skill.metadata?.user_invocable === false ? ['user-invocable'] : []),
    ...(skill.config?.model ? ['model'] : []),
    ...(skill.config?.context ? ['context'] : []),
    ...(skill.config?.agent ? ['agent'] : []),
    ...Object.keys(extraMetadata(skill)).map((key) => `metadata.${key}`),
  ];
  return { text: lines.join('\n'), extension: '.pcl', omitted };
}

export interface ReadSkill {
  readonly skill: PCLSkill;
  /** Members of the declaration a SKILL.md has no field for. */
  readonly omitted: readonly string[];
}

/**
 * The one `skill` a `.pcl` file declares, as a `PCLSkill`. The file must parse
 * and analyse clean: a skill read from a file `pcl check` refuses is not
 * exported.
 */
export function readPclSkill(source: string, origin: string): ReadSkill {
  const parsed = parse(source, { source: origin });
  if (!parsed.ok || parsed.value.errors.length > 0) {
    const errors = parsed.ok ? parsed.value.errors : parsed.error;
    throw new Error(
      `${origin} does not parse:\n  ${errors.map((e) => e.message).join('\n  ')}`
    );
  }
  // `analyze()` returns ok:true with diagnostics: they are read, not `ok`.
  const analysed = analyze(parsed.value.program);
  const refusals = analysed.ok ? analysed.value.errors : analysed.error;
  if (refusals.length > 0) {
    throw new Error(
      `${origin} does not check:\n  ${refusals.map((e) => `${e.code} ${e.message}`).join('\n  ')}`
    );
  }

  // Folded (ADR-042): a SKILL.md carries the text a template names, never
  // the template, and a constant read by `description:` is its value.
  const skills = programAsLoaded(parsed.value.program).statements.filter(
    (statement): statement is AST.SkillDeclaration =>
      statement.kind === 'SkillDeclaration'
  );
  if (skills.length !== 1) {
    throw new Error(
      `${origin} declares ${skills.length} skills; a skill is exported from a file that declares exactly one`
    );
  }
  return skillOf(skills[0]!, origin);
}

/** A member of a skill declaration, as a field of `PCLSkill`; `false` when it has none. */
function readMember(member: AST.SkillMember, into: Partial<PCLSkill>): boolean {
  switch (member.kind) {
    case 'SkillInstructionsDeclaration':
      if (member.instructions.kind === 'TemplateLiteral') {
        throw unfoldedNamedValue('a skill instruction template');
      }
      into.instructions = member.instructions.value;
      return true;
    case 'SkillCategoryDeclaration':
      into.category = member.category.value;
      return true;
    case 'SkillToolsDeclaration':
      into.tools = member.tools.map((tool) => tool.value);
      return true;
    case 'SkillDependenciesDeclaration':
      into.dependencies = member.dependencies.map((d) => d.value);
      return true;
    case 'SkillExamplesDeclaration':
      into.examples = member.examples.map((example) => ({
        description: example.description.value,
        code: example.code.value,
      }));
      return true;
    case 'PropertyDeclaration':
      if (
        member.name.name === 'description' &&
        member.initializer?.kind === 'StringLiteral'
      ) {
        into.description = (member.initializer as AST.StringLiteral).value;
        return true;
      }
      return false;
    default:
      return false;
  }
}

function memberName(member: AST.SkillMember): string {
  switch (member.kind) {
    case 'SkillItemsDeclaration':
      return 'items';
    case 'ConstraintBlock':
      return 'constraints';
    case 'PersonaVerifyDeclaration':
      return 'verify';
    case 'PropertyDeclaration':
      return member.name.name;
    default:
      return member.kind;
  }
}

function skillOf(declaration: AST.SkillDeclaration, origin: string): ReadSkill {
  const name = declaration.id.name;
  const fields: Partial<PCLSkill> = {};
  const omitted: string[] = [];
  for (const member of declaration.body.members) {
    if (!readMember(member, fields)) omitted.push(memberName(member));
  }
  if (fields.description === undefined) {
    throw new Error(
      `skill ${name} in ${origin} has no description, which every SKILL.md requires: add description: "…"`
    );
  }
  if (fields.instructions === undefined) {
    throw new Error(
      `skill ${name} in ${origin} has no instructions: add instructions: "…"`
    );
  }
  return {
    skill: {
      ...fields,
      name: name.replace(/_/g, '-'),
      description: fields.description,
      instructions: fields.instructions,
    },
    omitted,
  };
}

/** A skill file of either kind: a SKILL.md, or a `.pcl` declaring one skill. */
export async function loadSkillDocument(path: string): Promise<ReadSkill> {
  const { readFile } = await import('fs/promises');
  if (path.endsWith('.pcl')) {
    return readPclSkill(await readFile(path, 'utf-8'), path);
  }
  const { loadSkillFromFile } = await import('./skill-loader');
  return { skill: await loadSkillFromFile(path), omitted: [] };
}
