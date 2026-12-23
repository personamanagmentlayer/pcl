/**
 * Skill Loader - Import/Export Claude Code SKILL.md format
 *
 * Provides bidirectional conversion between:
 * - Claude Code SKILL.md (YAML frontmatter + Markdown)
 * - PCL internal skill representation
 */

import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import { parse as parseYAML, stringify as stringifyYAML } from 'yaml';
import {
  MAPPED_METADATA_KEYS,
  RESERVED_METADATA,
} from '../compose/skill-frontmatter';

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

/** A SKILL.md `hooks:` mapping, kept as the YAML read it. */
export type SkillHooks = Readonly<Record<string, unknown>>;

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
  /**
   * Claude Code hook configuration: event name → matcher groups. Carried
   * through import and export unchanged; PCL runs nothing a skill document
   * carries (ADR-013), so a hook here is never executed by PCL.
   */
  hooks?: SkillHooks;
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
    /** Carried, never run — see `SkillMetadata.hooks`. */
    hooks?: SkillHooks;
    [key: string]: any;
  };
  /**
   * The members of a `.pcl` skill no SKILL.md field holds — `items`,
   * `constraints { }`, `verify { }` — each as its PCL source. A SKILL.md
   * carries them in `pcl.exact`; nothing composes them from there.
   */
  pclMembers?: string[];
  /**
   * Top-level frontmatter keys PCL has no field for — Claude Code's
   * `argument-hint` or `disable-model-invocation`, a vendor's own — kept as
   * the YAML read them, so a SKILL.md read and written again keeps them.
   * Carried, never applied.
   */
  extraFrontmatter?: Record<string, unknown>;
}

/** The top-level frontmatter keys `parseSkillMd` reads into a field of its own. */
const KNOWN_FRONTMATTER: ReadonlySet<string> = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
  'model',
  'context',
  'agent',
  'hooks',
  'user-invocable',
  'dependencies',
  'conflicts',
  'version',
  'category',
  'complexity',
  'author',
]);

/** The frontmatter keys of a mapping that PCL has no field for. */
function extraFrontmatterOf(
  fields: Record<string, unknown>
): Record<string, unknown> | undefined {
  const extra = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !KNOWN_FRONTMATTER.has(key))
  );
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/**
 * The `hooks:` of a frontmatter: a mapping or nothing. Anything else is not a
 * Claude Code hook configuration, and carrying it would export a document
 * Claude Code refuses — so it is refused here, at import.
 */
function hooksOf(value: unknown): SkillHooks | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      'SKILL.md "hooks" must be a mapping of event name to hook definitions'
    );
  }
  return Object.keys(value).length > 0 ? (value as SkillHooks) : undefined;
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
      fields[entry[1]] = decodeCommentValue(entry[1], entry[2]);
    }
  }

  return fields;
}

/**
 * A value of the trailing comment. Written as itself when a line holds it
 * exactly — one line, no surrounding space, no `-->`, not opening with a
 * quote — and as a JSON string otherwise, `>` escaped so the comment cannot
 * end inside it. A value read back that opens with a quote is that JSON.
 */
function encodeCommentValue(value: string): string {
  const plain =
    value !== '' &&
    !/[\r\n]/.test(value) &&
    value === value.trim() &&
    !value.includes('-->') &&
    !value.startsWith('"');
  return plain ? value : JSON.stringify(value).replace(/>/g, '\\u003e');
}

function decodeCommentValue(key: string, raw: string): string {
  if (!raw.startsWith('"')) return raw;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'string') return value;
  } catch {
    // reported below
  }
  throw new Error(
    `SKILL.md PCL Metadata "${key}" opens with a quote and is not a JSON string`
  );
}

/** `hooks` written as an Agent Skills metadata value, read back. */
function hooksFromMetadata(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `SKILL.md metadata "${RESERVED_METADATA.hooks}" is not JSON: it holds Claude Code hooks written as JSON text`
    );
  }
}

/**
 * `user-invocable` as a boolean: a YAML boolean in the frontmatter, the text
 * "true" or "false" in a metadata map, whose values are strings.
 */
function booleanOf(
  key: string,
  value: unknown,
  text: boolean
): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean' && !text) return value;
  if (text && value === 'true') return true;
  if (text && value === 'false') return false;
  throw new Error(
    `SKILL.md "${key}" must be ${text ? 'the text "true" or "false"' : 'true or false'}`
  );
}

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
    if (MAPPED_METADATA_KEYS.has(key)) {
      throw new Error(
        `metadata "${key}" names a field of its own: it would read back as that field, not as metadata`
      );
    }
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
    if (!MAPPED_METADATA_KEYS.has(key)) extras[key] = value;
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
  const userInvocable =
    booleanOf('user-invocable', metadata['user-invocable'], false) ??
    booleanOf(
      RESERVED_METADATA.userInvocable,
      mapped[RESERVED_METADATA.userInvocable],
      true
    );
  const model = metadata.model ?? mapped[RESERVED_METADATA.model];
  const context = (metadata.context ?? mapped[RESERVED_METADATA.context]) as
    | 'fork'
    | undefined;
  const agent = metadata.agent ?? mapped[RESERVED_METADATA.agent];

  const extraFrontmatter = extraFrontmatterOf(
    metadata as unknown as Record<string, unknown>
  );
  const skill: PCLSkill = {
    ...(extraFrontmatter !== undefined ? { extraFrontmatter } : {}),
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
      user_invocable: userInvocable ?? true,
      ...(author !== undefined ? { author } : {}),
      ...(license !== undefined ? { license } : {}),
      ...extras,
    },
  };

  const hooks = hooksOf(
    metadata.hooks ?? hooksFromMetadata(mapped[RESERVED_METADATA.hooks])
  );
  if (model || context || agent || hooks) {
    skill.config = {
      model,
      context,
      agent,
      ...(hooks !== undefined ? { hooks } : {}),
    };
  }

  const exact =
    mapped[RESERVED_METADATA.exact] ?? trailing[RESERVED_METADATA.exact];
  if (exact !== undefined) applyExact(skill, exact);

  return skill;
}

/**
 * Convert PCL skill to Claude Code SKILL.md format
 */
export function toSkillMd(skill: PCLSkill): string {
  return losslessDocument(
    skill,
    (exact) => claudeCodeText(skill, exact),
    parseSkillMd
  );
}

function claudeCodeText(skill: PCLSkill, exact: string | undefined): string {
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
  if (skill.config?.hooks) fields.hooks = skill.config.hooks;
  if (skill.metadata?.user_invocable !== undefined) {
    fields['user-invocable'] = skill.metadata.user_invocable;
  }
  for (const [key, value] of Object.entries(skill.extraFrontmatter ?? {})) {
    if (KNOWN_FRONTMATTER.has(key)) {
      throw new Error(
        `extraFrontmatter "${key}" is a field of its own: it would read back as that field`
      );
    }
    fields[key] = value;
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
    [RESERVED_METADATA.exact, exact],
  ];
  const lines = comment
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${encodeCommentValue(value)}`);

  return [
    frontmatter(fields),
    '',
    markdownBody(skill),
    ...(lines.length > 0
      ? ['---', '', '<!-- PCL Metadata', ...lines, '-->']
      : []),
  ].join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
//  Lossless: what a SKILL.md's own spelling reads back differently
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The fields of `PCLSkill` a SKILL.md could read back differently from how
 * they were written: whitespace around the instructions (the body is read
 * trimmed), examples whose text the body normalises, a list member holding
 * the comma a list is split on, a member of a `.pcl` skill a SKILL.md has no
 * field for (`pclMembers`)…
 */
const EXACT_FIELDS = [
  'name',
  'version',
  'description',
  'compatibility',
  'category',
  'examples',
  'tools',
  'dependencies',
  'complexity',
  'conflicts',
  'metadata',
  'config',
  'pclMembers',
  'extraFrontmatter',
] as const satisfies readonly (keyof PCLSkill)[];

type ExactField = (typeof EXACT_FIELDS)[number];

/** A correction: the read-back value it applies to, by digest, and the value. */
interface Correction {
  /** Digest of the value as the SKILL.md's own spelling reads it. */
  readonly read: string;
  /** The exact value; absent when the field is absent. */
  readonly value?: unknown;
}

/** The instructions, as the body read back plus the whitespace it lost. */
interface InstructionsCorrection {
  readonly read: string;
  /** How much of the body read back is the instructions; the rest was appended. */
  readonly keep: number;
  readonly lead: string;
  readonly trail: string;
}

interface Exact {
  readonly instructions?: InstructionsCorrection | Correction;
  readonly fields?: Partial<Record<ExactField, Correction>>;
}

/** Plain data, `undefined` dropped: what two readings are compared on. */
function canonical(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(canonical(value))
    .digest('hex')
    .slice(0, 16);
}

/** `user-invocable` defaults to true: a skill that does not say it, says it. */
function comparable(skill: PCLSkill, field: ExactField): unknown {
  const value = skill[field];
  if (field !== 'metadata' || value === undefined) return value;
  const { user_invocable, ...rest } = value as NonNullable<
    PCLSkill['metadata']
  >;
  const normalised =
    user_invocable === false ? { ...rest, user_invocable } : rest;
  return Object.keys(normalised).length > 0 ? normalised : undefined;
}

/**
 * A SKILL.md that reads back as exactly `skill`.
 *
 * Written once in the format's own spelling and read back; every field that
 * did not come back as it was written is recorded under `pcl.exact` — a
 * digest of what the format reads, and the exact value — and the document is
 * written again with it. A correction applies only while the field still
 * reads back as the digest says: once someone edits the field in the
 * SKILL.md, the edit wins. The result is read back and compared once more; a
 * skill that still does not survive is refused, never written lossy.
 */
export function losslessDocument(
  skill: PCLSkill,
  write: (exact: string | undefined) => string,
  read: (text: string) => PCLSkill
): string {
  const plain = write(undefined);
  const back = read(plain);
  const exact = exactOf(skill, back);
  if (exact === null) return plain;

  const text = write(JSON.stringify(exact));
  const lost = skillDifferences(read(text), skill);
  if (lost.length > 0) {
    throw new Error(
      `${lost.join(', ')} of skill "${skill.name}" cannot be written to a SKILL.md and read back unchanged`
    );
  }
  return text;
}

/**
 * The fields two skills differ in, empty when they are the same skill: the
 * comparison `pcl skill convert`, `sync` and `export --validate` hold a
 * conversion to. A skill that does not say `user-invocable` says true.
 */
export function skillDifferences(a: PCLSkill, b: PCLSkill): string[] {
  return [
    ...(a.instructions === b.instructions ? [] : ['instructions']),
    ...EXACT_FIELDS.filter(
      (field) =>
        canonical(comparable(a, field)) !== canonical(comparable(b, field))
    ),
  ];
}

function exactOf(skill: PCLSkill, back: PCLSkill): Exact | null {
  const fields: Partial<Record<ExactField, Correction>> = {};
  for (const field of EXACT_FIELDS) {
    const wanted = comparable(skill, field);
    if (canonical(comparable(back, field)) === canonical(wanted)) continue;
    fields[field] = {
      read: digest(back[field]),
      ...(skill[field] !== undefined ? { value: skill[field] } : {}),
    };
  }
  const instructions =
    back.instructions === skill.instructions
      ? undefined
      : instructionsCorrection(skill.instructions, back.instructions);
  if (instructions === undefined && Object.keys(fields).length === 0) {
    return null;
  }
  return {
    ...(instructions !== undefined ? { instructions } : {}),
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
  };
}

/**
 * The instructions as the trimmed body plus what trimming and the appended
 * `## Examples` cost them — or, when the body does not open with them, the
 * text itself.
 */
function instructionsCorrection(
  wanted: string,
  back: string
): InstructionsCorrection | Correction {
  const core = wanted.trim();
  if (core !== '' && back.startsWith(core)) {
    return {
      read: digest(back),
      keep: core.length,
      lead: wanted.slice(0, wanted.length - wanted.trimStart().length),
      trail: wanted.slice(wanted.trimEnd().length),
    };
  }
  return { read: digest(back), value: wanted };
}

/** Applies `pcl.exact` to a skill read from a SKILL.md's own spelling. */
function applyExact(skill: PCLSkill, text: string): void {
  let exact: Exact;
  try {
    exact = JSON.parse(text) as Exact;
  } catch {
    throw new Error(`SKILL.md "${RESERVED_METADATA.exact}" is not JSON`);
  }
  if (exact === null || typeof exact !== 'object' || Array.isArray(exact)) {
    throw new Error(`SKILL.md "${RESERVED_METADATA.exact}" is not a mapping`);
  }
  const record = skill as unknown as Record<string, unknown>;
  for (const [field, correction] of Object.entries(exact.fields ?? {})) {
    if (!(EXACT_FIELDS as readonly string[]).includes(field)) {
      throw new Error(
        `SKILL.md "${RESERVED_METADATA.exact}" corrects "${field}", which is not a skill field`
      );
    }
    if (correction.read !== digest(record[field])) continue;
    if ('value' in correction) record[field] = correction.value;
    else delete record[field];
  }
  const instructions = exact.instructions;
  if (
    instructions === undefined ||
    instructions.read !== digest(skill.instructions)
  ) {
    return;
  }
  skill.instructions =
    'keep' in instructions
      ? `${instructions.lead}${skill.instructions.slice(0, instructions.keep)}${instructions.trail}`
      : String(instructions.value);
}

/**
 * The body of a SKILL.md: the instructions, then the examples they do not
 * already contain. `parseSkillMd` reads examples out of the body without
 * removing them from the instructions, so appending every example again made
 * each import-then-export grow the file by one copy of its examples.
 *
 * An appended example's heading is its description on one line, and its fence
 * is longer than any run of backticks in its code (CommonMark), so no code can
 * close its own block; what that changes is restored by `pcl.exact`.
 */
export function markdownBody(skill: PCLSkill): string {
  const missing = (skill.examples ?? []).filter(
    (example) => !skill.instructions.includes(example.code)
  );
  if (missing.length === 0) return `${skill.instructions}\n`;

  const parts = [skill.instructions, '', '## Examples', ''];
  for (const example of missing) {
    const fence = '`'.repeat(
      Math.max(
        3,
        ...[...example.code.matchAll(/`+/g)].map((m) => m[0].length + 1)
      )
    );
    parts.push(
      `### ${example.description.replace(/\s+/g, ' ').trim()}`,
      '',
      fence,
      example.code,
      fence,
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
  if (skill.compatibility === '') {
    problems.push(
      'compatibility is empty; Agent Skills allows 1 to 500 characters, or no compatibility at all'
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
 * Where an Agent Skills skill may live: a file named `SKILL.md`, in a
 * directory named as the skill ("must match the parent directory name").
 * Separators of both kinds are read, so a Windows path is judged the same.
 */
export function agentSkillsPathProblems(path: string, name: string): string[] {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  const file = parts.at(-1) ?? '';
  const directory = parts.at(-2) ?? '';
  const problems: string[] = [];
  if (file !== 'SKILL.md') {
    problems.push(
      `Agent Skills reads a skill from <name>/SKILL.md, and this file is named "${file}"`
    );
  }
  if (directory !== name) {
    problems.push(
      `The skill "${name}" is in a directory named "${directory}": Agent Skills requires the directory to be named as the skill`
    );
  }
  return problems;
}

/** CommonMark, as Claude Code and Agent Skills render a SKILL.md. */
const COMMONMARK = new MarkdownIt('commonmark');

/** A line, its terminator kept; `\r\n`, `\n` and a lone `\r` each end one, as CommonMark counts. */
const LINE = /(?<=\r\n|\n|\r(?!\n))/;

/**
 * The examples of a SKILL.md body: each `### heading` whose next block is a
 * fenced code block — `\`\`\`` or `~~~`, any info string, with or without
 * blank lines between them (CommonMark).
 *
 * Read by a CommonMark parser, not a pattern. The pattern this replaces
 * required exactly one blank line between heading and fence, so a skill
 * written `### Title` then the fence on the next line — the shipped
 * `python-expert` — had every example dropped in silence; it also matched a
 * `###` inside a code block and a `#### heading`.
 *
 * The code is cut from the body's own lines, line endings kept, so it stays a
 * substring of the instructions (`toSkillMd` relies on that to not write an
 * example twice); only blank lines before it and trailing space are removed.
 */
function extractExamples(
  markdown: string
): Array<{ description: string; code: string }> | undefined {
  const tokens = COMMONMARK.parse(markdown, {});
  const lines = markdown.split(LINE);
  const examples: Array<{ description: string; code: string }> = [];

  for (let i = 0; i + 3 < tokens.length; i++) {
    const heading = tokens[i]!;
    const fence = tokens[i + 3]!;
    if (
      heading.type !== 'heading_open' ||
      heading.tag !== 'h3' ||
      heading.level !== 0 ||
      fence.type !== 'fence' ||
      fence.level !== 0 ||
      fence.map === null
    ) {
      continue;
    }
    const description = tokens[i + 1]!.content.trim();
    const code = fencedCode(lines, fence.map, fence.markup);
    if (description !== '' && code !== '') examples.push({ description, code });
  }

  return examples.length > 0 ? examples : undefined;
}

/** The lines inside a fence, without its opening and (when present) closing line. */
function fencedCode(
  lines: readonly string[],
  [start, end]: [number, number],
  markup: string
): string {
  const closing = new RegExp(
    `^ {0,3}${markup[0] === '~' ? '~' : '`'}{${markup.length},}[ \\t]*(?:\\r\\n|\\n|\\r)?$`
  );
  const last =
    end - 1 > start && closing.test(lines[end - 1] ?? '') ? end - 1 : end;
  return lines
    .slice(start + 1, last)
    .join('')
    .replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/, '')
    .trimEnd();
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
