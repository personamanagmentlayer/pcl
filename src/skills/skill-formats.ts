/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — writing a skill in each of its three document formats, without loss
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each format has its writer and its reader, and a skill written in one and
 * read back is the skill it was (`tests/skills/skill-formats.test.ts`):
 *
 * - `claude-code` — a SKILL.md with Claude Code's frontmatter; PCL's own
 *   fields in a trailing `<!-- PCL Metadata -->` comment (`toSkillMd`).
 * - `agentskills` — a SKILL.md held to the Agent Skills specification: only
 *   `name`, `description`, `license`, `compatibility`, `metadata` and
 *   `allowed-tools` (space-delimited) at the top. Everything else goes in the
 *   specification's extension point, the `metadata` map: PCL's fields under
 *   their own names, Claude Code's `model`, `context`, `agent`, `hooks` and a
 *   `user-invocable: false` under `claude-code.*` keys.
 * - `pcl` — a `skill` declaration: its members, and every SKILL.md field a
 *   member does not hold in `frontmatter: { … }` (`compose/skill-frontmatter`).
 *
 * What a SKILL.md's own spelling cannot read back exactly — whitespace around
 * the instructions, a `.pcl` skill's `items`, `constraints { }` and
 * `verify { }` — is restored from `pcl.exact` (`losslessDocument`). A skill no
 * format can hold is refused with the reason, never written with a field
 * missing: an Agent Skills name outside the specification's rule, an example
 * holding a fence inside the instructions that read it.
 *
 * @module @pcl/skills/skill-formats
 */

import type * as AST from '../ast';
import { unfoldedNamedValue } from '../ast';
import { programAsLoaded } from '../compose/loaded-program';
import {
  frontmatterProperty,
  isBareKey,
  readFrontmatterExpression,
  RESERVED_METADATA,
  SKILL_FRONTMATTER_KEYS,
  type FrontmatterValue,
  type SkillFrontmatter,
} from '../compose/skill-frontmatter';
import { KEYWORDS, RESERVED } from '../lexer';
import { parse } from '../parser';
import { analyze } from '../semantic';
import {
  agentSkillsProblems,
  extraMetadata,
  frontmatter,
  losslessDocument,
  markdownBody,
  parseSkillMd,
  toSkillMd,
  type PCLSkill,
  type SkillComplexityLevel,
} from './skill-loader';

export const SKILL_FORMATS = ['claude-code', 'agentskills', 'pcl'] as const;
export type SkillFormat = (typeof SKILL_FORMATS)[number];

export interface WrittenSkill {
  readonly text: string;
  /** The file extension the format is read back from. */
  readonly extension: '.md' | '.pcl';
}

/** One skill, in the format asked for. Throws when the skill cannot be written in it. */
export function writeSkill(skill: PCLSkill, format: SkillFormat): WrittenSkill {
  switch (format) {
    case 'claude-code':
      return { text: toSkillMd(skill), extension: '.md' };
    case 'agentskills':
      return toAgentSkillsMd(skill);
    case 'pcl':
      return toPclSkill(skill);
  }
}

/** A document of a format, read back as the skill it holds. */
export function readSkill(
  text: string,
  format: SkillFormat,
  origin: string
): PCLSkill {
  return format === 'pcl' ? readPclSkill(text, origin) : parseSkillMd(text);
}

/** The format a file is read as: a `.pcl` is a declaration, anything else a SKILL.md. */
export function formatOfPath(path: string): 'pcl' | 'skill-md' {
  return path.toLowerCase().endsWith('.pcl') ? 'pcl' : 'skill-md';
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
  return {
    text: losslessDocument(
      skill,
      (exact) => agentSkillsText(skill, exact),
      parseSkillMd
    ),
    extension: '.md',
  };
}

function agentSkillsText(skill: PCLSkill, exact: string | undefined): string {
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
    ...claudeCodeMetadata(skill),
    ...extraMetadata(skill),
    ...(exact !== undefined ? { [RESERVED_METADATA.exact]: exact } : {}),
  };
  const fields: Record<string, unknown> = {
    name: skill.name,
    description: skill.description,
    ...(skill.metadata?.license ? { license: skill.metadata.license } : {}),
    ...(skill.compatibility ? { compatibility: skill.compatibility } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(skill.tools?.length ? { 'allowed-tools': skill.tools.join(' ') } : {}),
  };
  return `${frontmatter(fields)}\n\n${markdownBody(skill)}`;
}

/**
 * Claude Code's settings in the Agent Skills extension point, the `metadata`
 * map (`RESERVED_METADATA`). `user-invocable` is written only when false:
 * true is what a reader assumes when it is absent.
 */
function claudeCodeMetadata(skill: PCLSkill): Record<string, string> {
  const config = skill.config ?? {};
  return {
    ...(config.model ? { [RESERVED_METADATA.model]: config.model } : {}),
    ...(config.context ? { [RESERVED_METADATA.context]: config.context } : {}),
    ...(config.agent ? { [RESERVED_METADATA.agent]: config.agent } : {}),
    ...(config.hooks
      ? { [RESERVED_METADATA.hooks]: JSON.stringify(config.hooks) }
      : {}),
    ...(skill.metadata?.user_invocable === false
      ? { [RESERVED_METADATA.userInvocable]: 'false' }
      : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  .pcl
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A skill name as a PCL identifier: `python-expert` is `python_expert`, and
 * reading reverses it. A name that mapping cannot carry back — one holding an
 * underscore, a space, a leading digit, or a keyword — is written as an
 * identifier of its own and kept exactly in `frontmatter: { name: … }`.
 */
/** A name a declaration may take: an identifier that is no keyword. */
const isIdentifier = (text: string): boolean =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(text) &&
  !KEYWORDS.has(text) &&
  !RESERVED.has(text);

function identifierOf(name: string): { identifier: string; exact: boolean } {
  const mapped = name.replace(/-/g, '_');
  if (!name.includes('_') && isIdentifier(mapped)) {
    return { identifier: mapped, exact: true };
  }
  let identifier = name.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(identifier)) identifier = `skill_${identifier}`;
  if (!isIdentifier(identifier)) identifier = `${identifier}_skill`;
  return { identifier, exact: false };
}

/** A PCL string literal holding `text` exactly: the lexer reads JSON's escapes. */
const literal = (text: string): string => JSON.stringify(text);

/** A frontmatter key as PCL writes it: a name, or quoted when it is not one. */
const keyOf = (key: string): string => (isBareKey(key) ? key : literal(key));

/** A plain value as PCL data, nested mappings indented under `indent`. */
function pclValue(value: FrontmatterValue, indent: string): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return literal(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `${value} has no PCL spelling: frontmatter numbers are finite`
      );
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => pclValue(item, indent)).join(', ')}]`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return '{}';
  const inner = `${indent}  `;
  return `{\n${entries
    .map(([key, item]) => `${inner}${keyOf(key)}: ${pclValue(item, inner)}`)
    .join('\n')}\n${indent}}`;
}

/** The SKILL.md fields of a skill that no member of a `.pcl` skill holds. */
function frontmatterOf(skill: PCLSkill, exactName: boolean): SkillFrontmatter {
  const config = skill.config ?? {};
  const extra = extraMetadata(skill);
  for (const [key, value] of Object.entries(skill.metadata ?? {})) {
    if (key in extra && typeof value !== 'string') {
      throw new Error(
        `metadata "${key}" is not text, and Agent Skills metadata maps text to text`
      );
    }
  }
  const out: Record<string, unknown> = {
    name: exactName ? undefined : skill.name,
    version: skill.version,
    complexity: skill.complexity,
    conflicts: skill.conflicts,
    compatibility: skill.compatibility,
    author: skill.metadata?.author,
    license: skill.metadata?.license,
    'user-invocable':
      skill.metadata?.user_invocable === false ? false : undefined,
    model: config.model,
    context: config.context,
    agent: config.agent,
    hooks: config.hooks,
    metadata: Object.keys(extra).length > 0 ? extra : undefined,
    extra: skill.extraFrontmatter,
  };
  return Object.fromEntries(
    SKILL_FRONTMATTER_KEYS.filter((key) => out[key] !== undefined).map(
      (key) => [key, out[key]]
    )
  ) as SkillFrontmatter;
}

export function toPclSkill(skill: PCLSkill): WrittenSkill {
  const { identifier, exact } = identifierOf(skill.name);
  const lines = [`skill ${identifier} {`];
  lines.push(`  description: ${literal(skill.description)}`);
  lines.push(`  instructions: ${literal(skill.instructions)}`);
  if (skill.category !== undefined) {
    lines.push(`  category: ${literal(skill.category)}`);
  }
  if (skill.tools !== undefined) {
    lines.push(`  tools: [${skill.tools.map(literal).join(', ')}]`);
  }
  if (skill.dependencies !== undefined) {
    lines.push(
      `  dependencies: [${skill.dependencies.map(literal).join(', ')}]`
    );
  }
  if (skill.examples !== undefined) {
    lines.push('  examples: [');
    for (const example of skill.examples) {
      lines.push(
        `    { description: ${literal(example.description)}, code: ${literal(example.code)} },`
      );
    }
    lines.push('  ]');
  }
  for (const member of skill.pclMembers ?? []) lines.push(`  ${member}`);
  const fields = frontmatterOf(skill, exact);
  if (Object.keys(fields).length > 0) {
    lines.push(`  frontmatter: ${pclValue(fields as FrontmatterValue, '  ')}`);
  }
  lines.push('}', '');
  return { text: lines.join('\n'), extension: '.pcl' };
}

/**
 * The one `skill` a `.pcl` file declares, as a `PCLSkill`. The file must parse
 * and analyse clean: a skill read from a file `pcl check` refuses is not
 * exported.
 */
export function readPclSkill(source: string, origin: string): PCLSkill {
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
  const skill = skillOf(skills[0]!, origin, source);
  if (skill.pclMembers !== undefined) {
    standsAlone(skill, origin);
  }
  return skill;
}

/**
 * A skill's `items`, `constraints { }` and `verify { }` travel as their PCL
 * source. Read back into a file that holds the skill alone, they must still
 * check: a constraint naming a contract the original file declares beside the
 * skill would not, and is refused here rather than exported broken.
 */
function standsAlone(skill: PCLSkill, origin: string): void {
  const alone = toPclSkill(skill).text;
  const parsed = parse(alone, { source: origin });
  const analysed = parsed.ok ? analyze(parsed.value.program) : null;
  const errors = [
    ...(parsed.ok ? parsed.value.errors : parsed.error),
    ...(analysed?.ok ? analysed.value.errors : (analysed?.error ?? [])),
  ];
  if (errors.length > 0) {
    throw new Error(
      `skill ${skill.name} in ${origin} reads declarations beside it, and a SKILL.md carries the skill alone:\n  ${errors
        .map((e) => e.message.split('\n')[0])
        .join('\n  ')}`
    );
  }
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
      return member.name.name === 'frontmatter';
    default:
      return false;
  }
}

/** The SKILL.md fields `frontmatter: { … }` holds, onto a skill. */
function applyFrontmatter(
  declaration: AST.SkillDeclaration,
  skill: PCLSkill,
  origin: string
): void {
  const property = frontmatterProperty(declaration);
  skill.metadata = { user_invocable: true };
  if (property?.initializer === null || property === null) return;
  const reading = readFrontmatterExpression(property.initializer);
  if (!reading.ok) {
    throw new Error(
      `skill ${declaration.id.name} in ${origin}: ${reading.problems.map((p) => p.message).join('; ')}`
    );
  }
  const fields = reading.value;
  if (fields.name !== undefined) skill.name = fields.name;
  if (fields.version !== undefined) skill.version = fields.version;
  if (fields.complexity !== undefined) {
    skill.complexity = fields.complexity as SkillComplexityLevel;
  }
  if (fields.conflicts !== undefined) skill.conflicts = [...fields.conflicts];
  if (fields.extra !== undefined) {
    skill.extraFrontmatter = { ...fields.extra };
  }
  if (fields.compatibility !== undefined) {
    skill.compatibility = fields.compatibility;
  }
  skill.metadata = {
    user_invocable: fields['user-invocable'] ?? true,
    ...(fields.author !== undefined ? { author: fields.author } : {}),
    ...(fields.license !== undefined ? { license: fields.license } : {}),
    ...fields.metadata,
  };
  const { model, context, agent, hooks } = fields;
  if (model || context || agent || hooks) {
    skill.config = {
      model,
      context,
      agent,
      ...(hooks !== undefined ? { hooks } : {}),
    };
  }
}

function skillOf(
  declaration: AST.SkillDeclaration,
  origin: string,
  source: string
): PCLSkill {
  const name = declaration.id.name;
  const fields: Partial<PCLSkill> = {};
  const pclMembers: string[] = [];
  for (const member of declaration.body.members) {
    if (readMember(member, fields)) continue;
    // `items`, `constraints { }`, `verify { }`: no SKILL.md field holds them,
    // so they travel as the source that declared them.
    pclMembers.push(
      source.slice(member.span.start.offset, member.span.end.offset)
    );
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
  const skill: PCLSkill = {
    ...fields,
    name: name.replace(/_/g, '-'),
    description: fields.description,
    instructions: fields.instructions,
    ...(pclMembers.length > 0 ? { pclMembers } : {}),
  };
  applyFrontmatter(declaration, skill, origin);
  return skill;
}

/** A skill file of either kind: a SKILL.md, or a `.pcl` declaring one skill. */
export async function loadSkillDocument(path: string): Promise<PCLSkill> {
  const { readFile } = await import('fs/promises');
  const text = await readFile(path, 'utf-8');
  return formatOfPath(path) === 'pcl'
    ? readPclSkill(text, path)
    : parseSkillMd(text);
}
