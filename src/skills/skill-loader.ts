/**
 * Skill Loader - Import/Export Claude Code SKILL.md format
 *
 * Provides bidirectional conversion between:
 * - Claude Code SKILL.md (YAML frontmatter + Markdown)
 * - PCL internal skill representation
 */

import { parse as parseYAML, stringify as stringifyYAML } from 'yaml';

/**
 * How demanding a skill is, as `complexity:` in a SKILL.md frontmatter.
 *
 * Spelled identically to `SkillComplexity` in src/registry/skill-metadata, so
 * `pcl skill publish` can carry the document's value into the artifact metadata
 * that `pcl skill search --complexity` filters on. Declared here rather than
 * imported to keep the loader free of a registry dependency.
 */
export type SkillComplexityLevel =
  | 'beginner'
  | 'intermediate'
  | 'advanced'
  | 'expert';

/**
 * Skill metadata from YAML frontmatter
 * Supports both Claude Code and Agent Skills specifications
 */
export interface SkillMetadata {
  // Required fields (both specs)
  name: string;
  description: string;

  // Agent Skills spec
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  'allowed-tools'?: string | string[]; // Space-delimited or array

  // Claude Code specific
  model?: string;
  context?: 'fork';
  agent?: string;
  hooks?: Record<string, string>;
  'user-invocable'?: boolean;

  // PCL specific
  dependencies?: string | string[]; // Comma-delimited or array
  conflicts?: string | string[]; // Comma-delimited or array
  version?: string;
  category?: string;
  /**
   * One of the four levels of `SkillComplexity` (src/registry/skill-metadata).
   * The same four are what the LSP completes for this frontmatter field and
   * what `pcl skill create --complexity` writes; this union said
   * `low | medium | high`, a fifth vocabulary nothing produced or consumed.
   */
  complexity?: SkillComplexityLevel;
}

/**
 * PCL Skill representation
 */
export interface PCLSkill {
  name: string;
  version?: string;
  description: string;
  /** Agent Skills `compatibility`: the environment the skill needs. */
  compatibility?: string;
  category?: string;
  instructions: string;
  examples?: Array<{
    description: string;
    code: string;
  }>;
  tools?: string[];
  dependencies?: string[];
  complexity?: SkillComplexityLevel;
  conflicts?: string[];
  metadata?: {
    author?: string;
    license?: string;
    user_invocable?: boolean;
    [key: string]: any;
  };
  config?: {
    model?: string;
    context?: 'fork';
    agent?: string;
    [key: string]: any;
  };
}

/**
 * Parse a Claude Code SKILL.md file
 */
/**
 * Normalize a frontmatter value that may be a YAML list or a comma-delimited
 * string into a string array. Returns undefined when empty, so optional fields
 * stay absent rather than becoming empty arrays.
 */
function parseStringList(
  value: string | string[] | undefined
): string[] | undefined {
  if (!value) {
    return undefined;
  }

  const raw = typeof value === 'string' ? value.split(',') : value;
  const parsed = raw.map((item) => String(item).trim()).filter(Boolean);

  return parsed.length > 0 ? parsed : undefined;
}

/**
 * The tools of an `allowed-tools` string. Claude Code separates them with
 * commas, the Agent Skills specification with spaces, and a tool pattern may
 * carry either inside its parentheses (`Bash(git add:*)`): a separator counts
 * only outside them. Splitting on commas alone read the Agent Skills form
 * `Read Grep` as one tool named "Read Grep".
 */
export function splitAllowedTools(value: string): string[] {
  const tools: string[] = [];
  let current = '';
  let depth = 0;
  for (const char of value) {
    if (char === '(') depth++;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === ',' || /\s/.test(char))) {
      if (current.trim() !== '') tools.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim() !== '') tools.push(current.trim());
  return tools;
}

/** The trailing block `toSkillMd` writes, with the `---` rule before it. */
const PCL_METADATA_BLOCK =
  /(?:\r?\n)*(?:---[ \t]*\r?\n(?:\r?\n)*)?<!--\s*PCL Metadata\s*([\s\S]*?)-->\s*$/;

/**
 * Read back the "<!-- PCL Metadata ... -->" block that toSkillMd appends.
 */
function parsePclMetadataComment(markdownBody: string): Record<string, string> {
  const block = markdownBody.match(PCL_METADATA_BLOCK);
  if (!block) {
    return {};
  }

  const fields: Record<string, string> = {};
  for (const line of block[1].split(/\r?\n/)) {
    const entry = line.match(/^\s*([A-Za-z_][\w.-]*)\s*:\s*(.+?)\s*$/);
    if (entry) {
      fields[entry[1]] = entry[2];
    }
  }

  return fields;
}

/** `metadata` keys PCL maps onto its own fields, in either document format. */
const MAPPED_METADATA = new Set([
  'version',
  'category',
  'complexity',
  'author',
  'license',
  'dependencies',
  'conflicts',
  'compatibility',
]);

/** Fields of `PCLSkill.metadata` that are not a free-form metadata entry. */
const RESERVED_SKILL_METADATA = new Set([
  'author',
  'license',
  'user_invocable',
]);

/** The free-form metadata entries of a skill: what neither format maps. */
export function extraMetadata(skill: PCLSkill): Record<string, string> {
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(skill.metadata ?? {})) {
    if (RESERVED_SKILL_METADATA.has(key) || value === undefined) continue;
    extra[key] = String(value);
  }
  return extra;
}

/**
 * The YAML frontmatter of a SKILL.md, from a mapping. Serialised by the YAML
 * library rather than by hand: `description: Use when: reviewing` written raw
 * is not YAML, and a description that read back differently was the result.
 */
export function frontmatter(fields: Record<string, unknown>): string {
  return `---\n${stringifyYAML(fields, { lineWidth: 0 }).trimEnd()}\n---`;
}

export function parseSkillMd(content: string): PCLSkill {
  // Split frontmatter and markdown body
  // Accept both LF and CRLF: SKILL.md files checked out on Windows (or with
  // core.autocrlf=true) end their lines with \r\n, and an LF-only pattern
  // would reject every one of them.
  const frontmatterMatch = content.match(
    /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/
  );

  if (!frontmatterMatch) {
    throw new Error('Invalid SKILL.md format: missing YAML frontmatter');
  }

  const [, frontmatterStr, markdownBody] = frontmatterMatch;

  // Parse YAML frontmatter
  const metadata = parseYAML(frontmatterStr) as SkillMetadata;

  if (!metadata.name || !metadata.description) {
    throw new Error('SKILL.md must have name and description fields');
  }

  const allowed = metadata['allowed-tools'];
  const tools =
    allowed === undefined || allowed === null
      ? undefined
      : typeof allowed === 'string'
        ? splitAllowedTools(allowed)
        : allowed.map(String);

  // PCL extension fields, from three places, first found wins: the
  // frontmatter itself, the Agent Skills `metadata:` map, and the trailing
  // "<!-- PCL Metadata -->" block toSkillMd writes for Claude Code.
  const trailing = parsePclMetadataComment(markdownBody);
  const mapped: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata.metadata ?? {})) {
    mapped[key] = String(value);
  }
  const pick = (key: string): string | undefined => {
    const own = (metadata as unknown as Record<string, unknown>)[key];
    if (own !== undefined && own !== null && typeof own !== 'object') {
      return String(own);
    }
    return mapped[key] ?? trailing[key];
  };
  const listOf = (key: string): string[] | undefined => {
    const own = (metadata as unknown as Record<string, unknown>)[key];
    return Array.isArray(own)
      ? parseStringList(own.map(String))
      : parseStringList(pick(key));
  };

  const extras: Record<string, string> = {};
  for (const [key, value] of Object.entries(mapped)) {
    if (!MAPPED_METADATA.has(key)) extras[key] = value;
  }
  for (const [key, value] of Object.entries(trailing)) {
    if (key.startsWith('metadata.'))
      extras[key.slice('metadata.'.length)] ??= value;
  }

  // The trailing block is PCL's own record, not instructions for a model.
  const body = markdownBody.replace(PCL_METADATA_BLOCK, '');
  const examples = extractExamples(body);
  const author = pick('author');
  const license = pick('license');
  const version = pick('version');
  const category = pick('category');
  const complexity = pick('complexity') as SkillComplexityLevel | undefined;
  const compatibility = pick('compatibility');

  const skill: PCLSkill = {
    name: metadata.name,
    description: metadata.description,
    instructions: body.trim(),
    examples,
    tools,
    dependencies: listOf('dependencies'),
    conflicts: listOf('conflicts'),
    ...(version !== undefined ? { version } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(complexity !== undefined ? { complexity } : {}),
    ...(compatibility !== undefined ? { compatibility } : {}),
    metadata: {
      user_invocable: metadata['user-invocable'] ?? true,
      ...(author !== undefined ? { author } : {}),
      ...(license !== undefined ? { license } : {}),
      ...extras,
    },
  };

  // Add config if model/context specified
  if (metadata.model || metadata.context || metadata.agent) {
    skill.config = {
      model: metadata.model,
      context: metadata.context,
      agent: metadata.agent,
    };
  }

  return skill;
}

/**
 * Convert PCL skill to Claude Code SKILL.md format
 */
export function toSkillMd(skill: PCLSkill): string {
  const fields: Record<string, unknown> = {
    name: skill.name,
    description: skill.description,
  };
  if (skill.tools && skill.tools.length > 0) {
    fields['allowed-tools'] = skill.tools;
  }
  if (skill.config?.model) fields.model = skill.config.model;
  if (skill.config?.context) fields.context = skill.config.context;
  if (skill.config?.agent) fields.agent = skill.config.agent;
  if (skill.metadata?.user_invocable !== undefined) {
    fields['user-invocable'] = skill.metadata.user_invocable;
  }

  // PCL's own fields, which Claude Code's frontmatter has no key for, go in a
  // trailing comment that `parseSkillMd` reads back.
  const comment: [string, string | undefined][] = [
    ['version', skill.version],
    ['category', skill.category],
    ['complexity', skill.complexity],
    ['compatibility', skill.compatibility],
    ['author', skill.metadata?.author],
    ['license', skill.metadata?.license],
    ['dependencies', skill.dependencies?.join(', ') || undefined],
    ['conflicts', skill.conflicts?.join(', ') || undefined],
    ...Object.entries(extraMetadata(skill)).map(
      ([key, value]): [string, string] => [`metadata.${key}`, value]
    ),
  ];
  const lines = comment
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${commentValue(key, value)}`);

  return [
    frontmatter(fields),
    '',
    markdownBody(skill),
    ...(lines.length > 0
      ? ['---', '', '<!-- PCL Metadata', ...lines, '-->']
      : []),
  ].join('\n');
}

/** A value of the trailing comment: one line, and never its end marker. */
function commentValue(key: string, value: string): string {
  if (/[\r\n]/.test(value) || value.includes('-->')) {
    throw new Error(
      `${key} holds a line break or "-->", which the SKILL.md metadata comment cannot carry`
    );
  }
  return value;
}

/**
 * The body of a SKILL.md: the instructions, then the examples they do not
 * already contain. `parseSkillMd` reads examples out of the body without
 * removing them from the instructions, so appending every example again made
 * each import-then-export grow the file by one copy of its examples.
 */
export function markdownBody(skill: PCLSkill): string {
  const missing = (skill.examples ?? []).filter(
    (example) => !skill.instructions.includes(example.code)
  );
  if (missing.length === 0) return `${skill.instructions}\n`;

  const parts = [skill.instructions, '', '## Examples', ''];
  for (const example of missing) {
    if (/[\r\n]/.test(example.description)) {
      throw new Error(
        `Example "${example.description.split(/\r?\n/)[0]}" has a line break in its description, which a heading cannot carry`
      );
    }
    if (/^```/m.test(example.code)) {
      throw new Error(
        `Example "${example.description}" contains a \`\`\` fence, which would end its own code block`
      );
    }
    parts.push(
      `### ${example.description}`,
      '',
      '```',
      example.code,
      '```',
      ''
    );
  }
  return parts.join('\n');
}

/** The Agent Skills name rule: lowercase words joined by single hyphens, at most 64. */
const AGENT_SKILLS_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * What keeps a skill from being a valid Agent Skills document, one sentence
 * each. `pcl skill validate --spec agentskills` reports the same list.
 */
export function agentSkillsProblems(skill: PCLSkill): string[] {
  const problems: string[] = [];
  if (!skill.name) {
    problems.push('Missing required field: name');
  } else if (skill.name.length > 64 || !AGENT_SKILLS_NAME.test(skill.name)) {
    problems.push(
      `Invalid skill name: "${skill.name}". Agent Skills names are lowercase letters and digits joined by single hyphens, at most 64 characters`
    );
  }
  if (!skill.description) {
    problems.push('Missing required field: description');
  } else if (skill.description.length > 1024) {
    problems.push(
      `The description is ${skill.description.length} characters; Agent Skills allows 1024`
    );
  }
  if (skill.compatibility !== undefined && skill.compatibility.length > 500) {
    problems.push(
      `compatibility is ${skill.compatibility.length} characters; Agent Skills allows 500`
    );
  }
  for (const tool of skill.tools ?? []) {
    if (/[\s,]/.test(tool.replace(/\([^)]*\)/g, ''))) {
      problems.push(
        `The tool "${tool}" holds a space or a comma outside parentheses, which the space-delimited allowed-tools cannot carry`
      );
    }
  }
  return problems;
}

/**
 * Extract code examples from markdown
 *
 * CRLF-tolerant, like `parseSkillMd`'s frontmatter split. An LF-only pattern
 * found 7 examples across the 201 shipped skills because 192 of those files are
 * checked out with `\r\n`: every `### heading` + fenced block in them was
 * invisible, so `pcl skill info` listed no examples and the Agent Skills check
 * warned "No examples provided" for skills full of them (measured 2026-10-10).
 * The heading is `[^\r\n]+?` rather than `.+?` so it cannot swallow the `\r`.
 */
function extractExamples(
  markdown: string
): Array<{ description: string; code: string }> | undefined {
  const examples: Array<{ description: string; code: string }> = [];

  // Match ### headings followed by code blocks
  const pattern =
    /###[ \t]+([^\r\n]+?)\r?\n\r?\n```(?:\w+)?\r?\n([\s\S]+?)\r?\n```/g;
  let match;

  while ((match = pattern.exec(markdown)) !== null) {
    examples.push({
      description: match[1].trim(),
      code: match[2].trim(),
    });
  }

  return examples.length > 0 ? examples : undefined;
}

/**
 * Load skill from file path
 */
export async function loadSkillFromFile(filePath: string): Promise<PCLSkill> {
  const fs = await import('fs/promises');
  const content = await fs.readFile(filePath, 'utf-8');

  if (filePath.endsWith('.md')) {
    return parseSkillMd(content);
  } else {
    throw new Error('Unsupported skill format. Use .md for Claude Code format');
  }
}

/**
 * Save skill to file
 */
export async function saveSkillToFile(
  skill: PCLSkill,
  filePath: string
): Promise<void> {
  const fs = await import('fs/promises');
  const content = toSkillMd(skill);
  await fs.writeFile(filePath, content, 'utf-8');
}
