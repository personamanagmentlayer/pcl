/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `.pcl` skill's SKILL.md frontmatter, carried and never applied
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `frontmatter: { … }` holds the SKILL.md fields a skill declaration has no
 * member for: its version, author, license, compatibility, complexity and
 * conflicts, Claude Code's `model`, `context`, `agent`, `hooks` and
 * `user-invocable`, and free-form `metadata`. It exists so a skill converts
 * between a SKILL.md and a `.pcl` without loss. PCL composes none of it into
 * a prompt and runs none of it: a hook is a command PCL never executes
 * (ADR-013).
 *
 * One reading, four callers: the analyzer (refusals with their span), the
 * document reader (JSON and YAML), the JSON and YAML writers, and
 * `readPclSkill`. The value is plain data: a literal, a list or a mapping of
 * them; a name, a template or an expression is refused, never evaluated.
 *
 * @module @pcl/compose/skill-frontmatter
 */

import type * as AST from '../ast';
import { RESERVED } from '../lexer';
import type { Span } from '../types';

/** Keywords that are values, so never a bare mapping key. */
const VALUE_WORDS: ReadonlySet<string> = new Set([
  'true',
  'false',
  'null',
  'none',
]);

/**
 * A mapping key the parser reads bare: a name, a contextual keyword
 * (`context`, `type`) included, but no reserved word and no value. Every
 * other key is quoted. The `.pcl` writer and the document reader share this
 * rule, so a key comes back from a document spelled as it is written.
 */
export function isBareKey(key: string): boolean {
  return (
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
    !RESERVED.has(key) &&
    !VALUE_WORDS.has(key)
  );
}

/** A plain value as a document carries it. */
export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | readonly FrontmatterValue[]
  | { readonly [key: string]: FrontmatterValue };

export type FrontmatterMapping = { readonly [key: string]: FrontmatterValue };

/** The keys of `frontmatter: { … }`, in the order every writer emits them. */
export const SKILL_FRONTMATTER_KEYS = [
  'name',
  'version',
  'complexity',
  'conflicts',
  'compatibility',
  'author',
  'license',
  'user-invocable',
  'model',
  'context',
  'agent',
  'hooks',
  'metadata',
  'extra',
] as const;

export type SkillFrontmatterKey = (typeof SKILL_FRONTMATTER_KEYS)[number];

/** `complexity:` — the four levels of `SkillComplexity` (src/registry/skill-metadata). */
export const SKILL_COMPLEXITY_LEVELS = [
  'beginner',
  'intermediate',
  'advanced',
  'expert',
] as const;

/** `context:` — the one value Claude Code defines. */
export const SKILL_CONTEXTS = ['fork'] as const;

export interface SkillFrontmatter {
  readonly name?: string;
  readonly version?: string;
  readonly complexity?: (typeof SKILL_COMPLEXITY_LEVELS)[number];
  readonly conflicts?: readonly string[];
  readonly compatibility?: string;
  readonly author?: string;
  readonly license?: string;
  readonly 'user-invocable'?: boolean;
  readonly model?: string;
  readonly context?: (typeof SKILL_CONTEXTS)[number];
  readonly agent?: string;
  readonly hooks?: FrontmatterMapping;
  readonly metadata?: Readonly<Record<string, string>>;
  /**
   * Top-level SKILL.md keys PCL has no name for (Claude Code's
   * `argument-hint`, a vendor's own), as the YAML holds them.
   */
  readonly extra?: FrontmatterMapping;
}

/**
 * Claude Code's frontmatter keys as an Agent Skills `metadata` entry, and
 * `pcl.exact`: the exact value of every field a SKILL.md's own spelling would
 * read back differently (see `skill-loader`'s `losslessDocument`).
 *
 * The Agent Skills specification's extension point is its `metadata` map of
 * string to string, with keys "reasonably unique to avoid accidental
 * conflicts". These keys carry what it has no field for, `hooks` and
 * `pcl.exact` as JSON text.
 */
export const RESERVED_METADATA = {
  model: 'claude-code.model',
  context: 'claude-code.context',
  agent: 'claude-code.agent',
  hooks: 'claude-code.hooks',
  userInvocable: 'claude-code.user-invocable',
  exact: 'pcl.exact',
} as const;

/** `metadata` keys PCL maps onto fields of their own, in every format. */
export const MAPPED_METADATA_KEYS: ReadonlySet<string> = new Set<string>([
  'version',
  'category',
  'complexity',
  'author',
  'license',
  'dependencies',
  'conflicts',
  'compatibility',
  'user_invocable',
  ...Object.values(RESERVED_METADATA),
]);

/** One refusal: what is wrong, where, and how to write it. */
export interface FrontmatterProblem {
  readonly message: string;
  readonly suggestion: string;
  /** The span of the offending key or value, when the reading had one. */
  readonly span: Span | null;
  /** Whether the value has the wrong shape (a type), not the wrong key. */
  readonly kind: 'unknown-key' | 'type';
}

export type FrontmatterReading =
  | { readonly ok: true; readonly value: SkillFrontmatter }
  | { readonly ok: false; readonly problems: readonly FrontmatterProblem[] };

// ─────────────────────────────────────────────────────────────────────────────
//  From the AST
// ─────────────────────────────────────────────────────────────────────────────

type Spanned =
  | { readonly ok: true; readonly value: FrontmatterValue }
  | { readonly ok: false; readonly problems: FrontmatterProblem[] };

const typeProblem = (
  message: string,
  span: Span | null,
  suggestion: string
): FrontmatterProblem => ({ message, span, suggestion, kind: 'type' });

/**
 * An expression as plain data, or why it is not. Only literals, lists and
 * mappings with literal keys are data; a name is never resolved here.
 */
function plainOf(expression: AST.Expression): Spanned {
  switch (expression.kind) {
    case 'StringLiteral':
      return { ok: true, value: (expression as AST.StringLiteral).value };
    case 'NumberLiteral':
      return { ok: true, value: (expression as AST.NumberLiteral).value };
    case 'BooleanLiteral':
      return { ok: true, value: (expression as AST.BooleanLiteral).value };
    case 'NullLiteral':
      return { ok: true, value: null };
    case 'UnaryExpression': {
      const unary = expression as AST.UnaryExpression;
      if (unary.operator === '-' && unary.argument.kind === 'NumberLiteral') {
        return {
          ok: true,
          value: -(unary.argument as AST.NumberLiteral).value,
        };
      }
      break;
    }
    case 'ArrayExpression':
      return listOf(expression as AST.ArrayExpression);
    case 'ObjectExpression':
      return mappingOf(expression as AST.ObjectExpression);
    default:
      break;
  }
  return {
    ok: false,
    problems: [
      typeProblem(
        `frontmatter holds data, and ${expression.kind} is not a literal`,
        expression.span,
        'Write the value itself: a string, a number, true or false, null, a [list] or a { mapping } of them'
      ),
    ],
  };
}

function listOf(list: AST.ArrayExpression): Spanned {
  const values: FrontmatterValue[] = [];
  const problems: FrontmatterProblem[] = [];
  for (const element of list.elements) {
    if (element === null || element.kind === 'SpreadElement') {
      problems.push(
        typeProblem(
          'frontmatter lists hold values, not holes or spreads',
          element?.span ?? list.span,
          'Write each value of the list'
        )
      );
      continue;
    }
    const read = plainOf(element);
    if (read.ok) values.push(read.value);
    else problems.push(...read.problems);
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, value: values };
}

function keyOf(property: AST.ObjectKeyValueProperty): string {
  const key = property.key;
  return key.kind === 'Identifier'
    ? key.name
    : key.kind === 'StringLiteral'
      ? key.value
      : String(key.value);
}

function mappingOf(object: AST.ObjectExpression): Spanned {
  const value: Record<string, FrontmatterValue> = {};
  const problems: FrontmatterProblem[] = [];
  for (const property of object.properties) {
    if (property.kind !== 'ObjectKeyValueProperty') {
      problems.push(
        typeProblem(
          'frontmatter mappings hold key: value entries only',
          property.span,
          'Write key: value, with a name or a "quoted key"'
        )
      );
      continue;
    }
    const key = keyOf(property);
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      problems.push(
        typeProblem(
          `frontmatter declares "${key}" twice in one mapping`,
          property.key.span,
          'Keep one entry per key'
        )
      );
      continue;
    }
    const read = plainOf(property.value);
    if (read.ok) value[key] = read.value;
    else problems.push(...read.problems);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

/** The span of each top-level key of a `frontmatter: { … }` value. */
function keySpans(expression: AST.Expression): Map<string, Span> {
  const spans = new Map<string, Span>();
  if (expression.kind !== 'ObjectExpression') return spans;
  for (const property of (expression as AST.ObjectExpression).properties) {
    if (property.kind === 'ObjectKeyValueProperty') {
      spans.set(keyOf(property), property.key.span);
    }
  }
  return spans;
}

/** `frontmatter: { … }` as written in a `.pcl` skill. */
export function readFrontmatterExpression(
  expression: AST.Expression
): FrontmatterReading {
  const plain = plainOf(expression);
  if (!plain.ok) return { ok: false, problems: plain.problems };
  return readFrontmatter(plain.value, expression.span, keySpans(expression));
}

/** The `frontmatter` property of a skill declaration, or null when it has none. */
export function frontmatterProperty(
  declaration: AST.SkillDeclaration
): AST.PropertyDeclaration | null {
  for (const member of declaration.body.members) {
    if (
      member.kind === 'PropertyDeclaration' &&
      member.name.name === 'frontmatter'
    ) {
      return member;
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
//  From plain data
// ─────────────────────────────────────────────────────────────────────────────

const isMapping = (value: FrontmatterValue): value is FrontmatterMapping =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const TEXT_KEYS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'compatibility',
  'author',
  'license',
  'model',
  'agent',
]);

/**
 * A frontmatter mapping, checked key by key: the vocabulary is closed, and a
 * value of the wrong shape is refused rather than coerced (`"3"` is not 3,
 * `"false"` is not false).
 */
export function readFrontmatter(
  value: FrontmatterValue,
  span: Span | null = null,
  spans: ReadonlyMap<string, Span> = new Map()
): FrontmatterReading {
  if (!isMapping(value)) {
    return {
      ok: false,
      problems: [
        typeProblem(
          'frontmatter must be a mapping',
          span,
          'frontmatter: { license: "MIT", author: "…" }'
        ),
      ],
    };
  }
  const problems: FrontmatterProblem[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const at = spans.get(key) ?? span;
    const problem = checkEntry(key, entry);
    if (problem === null) {
      out[key] = entry;
      continue;
    }
    problems.push({ ...problem, span: at });
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, value: out as SkillFrontmatter };
}

type EntryProblem = Omit<FrontmatterProblem, 'span'>;

const wrongType = (message: string, suggestion: string): EntryProblem => ({
  message,
  suggestion,
  kind: 'type',
});

function checkEntry(key: string, entry: FrontmatterValue): EntryProblem | null {
  if (!(SKILL_FRONTMATTER_KEYS as readonly string[]).includes(key)) {
    return {
      message: `frontmatter declares "${key}", which no SKILL.md field is`,
      suggestion: `frontmatter keys are ${SKILL_FRONTMATTER_KEYS.join(', ')}. Free-form fields go in metadata: { ${JSON.stringify(key)}: "…" }`,
      kind: 'unknown-key',
    };
  }
  if (TEXT_KEYS.has(key)) {
    return typeof entry === 'string'
      ? null
      : wrongType(`frontmatter "${key}" must be a string`, `${key}: "…"`);
  }
  switch (key as SkillFrontmatterKey) {
    case 'complexity':
      return oneOf(key, entry, SKILL_COMPLEXITY_LEVELS);
    case 'context':
      return oneOf(key, entry, SKILL_CONTEXTS);
    case 'user-invocable':
      return typeof entry === 'boolean'
        ? null
        : wrongType(
            'frontmatter "user-invocable" must be true or false',
            '"user-invocable": false'
          );
    case 'conflicts':
      return Array.isArray(entry) &&
        entry.every((item) => typeof item === 'string')
        ? null
        : wrongType(
            'frontmatter "conflicts" must be a list of skill names',
            'conflicts: ["python2-expert"]'
          );
    case 'extra':
      return isMapping(entry) &&
        Object.keys(entry).every(
          (key) => !(SKILL_FRONTMATTER_KEYS as readonly string[]).includes(key)
        )
        ? null
        : wrongType(
            'frontmatter "extra" must be a mapping of the SKILL.md keys PCL has no name for',
            'extra: { "argument-hint": "[file]" } — a key PCL names goes in frontmatter itself'
          );
    case 'hooks':
      return isMapping(entry)
        ? null
        : wrongType(
            'frontmatter "hooks" must be a mapping of event name to hook definitions',
            'hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "…" }] }] }'
          );
    case 'metadata':
      return metadataProblem(entry);
    default:
      return null;
  }
}

function oneOf(
  key: string,
  entry: FrontmatterValue,
  allowed: readonly string[]
): EntryProblem | null {
  return typeof entry === 'string' && allowed.includes(entry)
    ? null
    : wrongType(
        `frontmatter "${key}" is ${JSON.stringify(entry)}, not one of ${allowed.join(', ')}`,
        `${key}: ${JSON.stringify(allowed[0])}`
      );
}

function metadataProblem(entry: FrontmatterValue): EntryProblem | null {
  if (!isMapping(entry)) {
    return wrongType(
      'frontmatter "metadata" must be a mapping of text',
      'metadata: { team: "core" }'
    );
  }
  for (const [key, value] of Object.entries(entry)) {
    if (typeof value !== 'string') {
      return wrongType(
        `frontmatter metadata "${key}" must be a string: Agent Skills metadata maps text to text`,
        `metadata: { ${JSON.stringify(key)}: "${String(value)}" }`
      );
    }
    if (MAPPED_METADATA_KEYS.has(key)) {
      return wrongType(
        `frontmatter metadata "${key}" names a field of its own, and would read back as that field`,
        (SKILL_FRONTMATTER_KEYS as readonly string[]).includes(key)
          ? `Write ${key}: … in frontmatter itself`
          : 'Use another key'
      );
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Back to the AST (the document reader)
// ─────────────────────────────────────────────────────────────────────────────

/** A plain value as the expression the parser builds for it. */
export function expressionOfPlain(
  value: FrontmatterValue,
  span: Span
): AST.Expression {
  if (value === null) return { kind: 'NullLiteral', span };
  if (typeof value === 'string') {
    return { kind: 'StringLiteral', value, raw: JSON.stringify(value), span };
  }
  if (typeof value === 'number') {
    // `-1` is the parser's `-` applied to `1`, and is read back as such.
    const magnitude: AST.NumberLiteral = {
      kind: 'NumberLiteral',
      value: Math.abs(value),
      raw: String(Math.abs(value)),
      span,
    };
    return value < 0 || Object.is(value, -0)
      ? {
          kind: 'UnaryExpression',
          operator: '-',
          argument: magnitude,
          prefix: true,
          span,
        }
      : magnitude;
  }
  if (typeof value === 'boolean')
    return { kind: 'BooleanLiteral', value, span };
  if (Array.isArray(value)) {
    return {
      kind: 'ArrayExpression',
      elements: value.map((item) => expressionOfPlain(item, span)),
      span,
    };
  }
  return {
    kind: 'ObjectExpression',
    properties: Object.entries(value as FrontmatterMapping).map(
      ([key, item]): AST.ObjectKeyValueProperty => ({
        kind: 'ObjectKeyValueProperty',
        key: isBareKey(key)
          ? { kind: 'Identifier', name: key, span }
          : {
              kind: 'StringLiteral',
              value: key,
              raw: JSON.stringify(key),
              span,
            },
        value: expressionOfPlain(item, span),
        span,
      })
    ),
    span,
  };
}
