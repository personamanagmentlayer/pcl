/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Document reader: YAML, JSON and Markdown frontmatter
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reader for three formats (ADR-006 D2). JSON is a subset of YAML 1.2, so
 * `.json` needs no second parser and gets the same diagnostics; Markdown is
 * frontmatter plus a body, the contract `SKILL.md` already uses.
 *
 * What comes out is a **spanned value tree**: every scalar, every key and every
 * collection carries the line and column it was written at. Without that,
 * `pcl check` would regress to "something is wrong in this file" for three of
 * its four input formats, which is not a diagnostic.
 *
 * The file may be hostile, so the threat model of ADR-006 D7 is enforced here
 * rather than downstream: no anchors or aliases at all, no custom tags, no
 * prototype-polluting keys, bounded depth and size. Each is a refusal with a
 * position, never a silent repair.
 *
 * @module @pcl/loader/document
 */

import {
  LineCounter,
  parseDocument,
  isAlias,
  isMap,
  isSeq,
  isScalar,
} from 'yaml';
import type { Node as YamlNode } from 'yaml';
import type { PCLError, Span } from '../types';
import { ErrorCode } from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              BOUNDS (ADR-006 D7)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * A document larger than this is refused unread. A persona manifest is a
 * configuration file; the full `aral.persona.v1` template is about 20 KiB, so
 * this leaves two orders of magnitude of headroom and still bounds the work.
 */
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

/**
 * Maximum nesting. The deepest path the standard's own template reaches is 6
 * (`governance.lifecycle.transitions[].requires[]`); 32 is generous and keeps
 * the recursive walk off the stack limit, where the failure would be a crash
 * instead of a diagnostic.
 */
export const MAX_DOCUMENT_DEPTH = 32;

/**
 * Anchors and aliases are **refused outright**, not bounded.
 *
 * Bounding expansion (`maxAliasCount`) is the usual answer to the "billion
 * laughs" amplification, and it only applies when a document is materialised
 * with `toJS()`. This reader walks the nodes instead, so nothing is ever
 * expanded — and a persona definition has no use for an alias that is worth the
 * amplification surface. Refusing is both stronger and simpler to state.
 */
export const ALIASES_SUPPORTED = false;

/** Keys that would poison an object prototype if this tree were ever spread. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE VALUE TREE
// ═══════════════════════════════════════════════════════════════════════════════

export type DocScalar = string | number | boolean | null;

export interface DocScalarValue {
  readonly kind: 'scalar';
  readonly value: DocScalar;
  readonly span: Span;
}

export interface DocEntry {
  readonly key: string;
  readonly keySpan: Span;
  readonly value: DocValue;
}

export interface DocMap {
  readonly kind: 'map';
  readonly entries: readonly DocEntry[];
  readonly span: Span;
}

export interface DocSeq {
  readonly kind: 'seq';
  readonly items: readonly DocValue[];
  readonly span: Span;
}

export type DocValue = DocScalarValue | DocMap | DocSeq;

/** Looks one key up in a map, or undefined. Keys are unique by construction. */
export function field(map: DocMap, key: string): DocValue | undefined {
  return map.entries.find((entry) => entry.key === key)?.value;
}

/** The entry, when the key span is needed to point a diagnostic at the name. */
export function entry(map: DocMap, key: string): DocEntry | undefined {
  return map.entries.find((item) => item.key === key);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              FORMATS
// ═══════════════════════════════════════════════════════════════════════════════

export type DocumentFormat = 'yaml' | 'json' | 'markdown';

/** Extensions each format claims, lowercase and without the dot. */
export const FORMAT_EXTENSIONS: ReadonlyMap<string, DocumentFormat> = new Map([
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['json', 'json'],
  ['md', 'markdown'],
  ['markdown', 'markdown'],
]);

export interface DocumentResult {
  readonly root: DocMap | null;
  /** Markdown body below the frontmatter, trimmed; null for other formats. */
  readonly body: string | null;
  readonly errors: readonly PCLError[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              READING
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Reads a source file into a spanned value tree.
 *
 * Returns the errors rather than throwing: a caller collects them exactly as it
 * collects the PCL parser's, so a malformed YAML file and a malformed `.pcl`
 * file reach the user through the same channel.
 */
export function readDocument(
  source: string,
  format: DocumentFormat,
  file?: string
): DocumentResult {
  const errors: PCLError[] = [];

  if (Buffer.byteLength(source, 'utf8') > MAX_DOCUMENT_BYTES) {
    return {
      root: null,
      body: null,
      errors: [
        {
          code: ErrorCode.PARSE_DOCUMENT_TOO_LARGE,
          message: `Document exceeds ${MAX_DOCUMENT_BYTES} bytes and was not read.\nA persona definition is a configuration file; a file this size is almost certainly not one`,
          span: originSpan(file),
        },
      ],
    };
  }

  let text = source;
  let body: string | null = null;
  let lineOffset = 0;

  if (format === 'markdown') {
    const split = splitFrontmatter(source, file);
    if (split.error) return { root: null, body: null, errors: [split.error] };
    text = split.frontmatter;
    body = split.body;
    lineOffset = split.lineOffset;
  }

  // An empty frontmatter is a map with no entries, not a failure: the body may
  // still carry the intent, and the builder decides whether that is enough.
  if (text.trim() === '') {
    return {
      root: { kind: 'map', entries: [], span: originSpan(file) },
      body,
      errors: [],
    };
  }

  // JSON is read for its spans by the YAML parser, but it is **held to JSON's
  // grammar first**. YAML is a superset, so `{ "name": }` and a trailing comma
  // are valid YAML flow syntax: without this check a `.json` file would quietly
  // accept what no other JSON tool would, and an export could stop being JSON
  // without anything saying so.
  if (format === 'json') {
    const invalid = jsonSyntaxError(source, file);
    if (invalid) return { root: null, body: null, errors: [invalid] };
  }

  const lineCounter = new LineCounter();
  const doc = parseDocument(text, {
    lineCounter,
    // Core schema only: no custom tag is resolvable, so no document can name a
    // type for the reader to construct (ADR-006 D7).
    schema: 'core',
    customTags: [],
    version: '1.2',
  });

  const position = (offset: number): { line: number; column: number } => {
    const at = lineCounter.linePos(offset);
    return { line: at.line + lineOffset, column: at.col };
  };

  for (const error of doc.errors) {
    errors.push({
      code: ErrorCode.PARSE_DOCUMENT_INVALID,
      message: `${formatLabel(format)} could not be read: ${error.message}`,
      span: spanOf(error.pos, position, file),
    });
  }
  // A warning here is an unresolved tag or a duplicate key — both are the
  // document meaning something other than it appears to. Refused, not carried.
  for (const warning of doc.warnings) {
    errors.push({
      code: ErrorCode.PARSE_DOCUMENT_INVALID,
      message: `${formatLabel(format)} is not accepted: ${warning.message}`,
      span: spanOf(warning.pos, position, file),
    });
  }
  if (errors.length > 0) return { root: null, body, errors };

  const contents = doc.contents;
  if (contents === null || contents === undefined) {
    return {
      root: { kind: 'map', entries: [], span: originSpan(file) },
      body,
      errors: [],
    };
  }

  if (!isMap(contents)) {
    return {
      root: null,
      body,
      errors: [
        {
          code: ErrorCode.PARSE_DOCUMENT_INVALID,
          message: `A persona document must be a mapping at the top level, not ${describe(contents)}`,
          span: nodeSpan(contents, position, file),
        },
      ],
    };
  }

  const root = convert(contents, position, file, 0, errors);
  if (errors.length > 0 || root === null || root.kind !== 'map') {
    return { root: null, body, errors };
  }
  return { root, body, errors: [] };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONVERSION
// ═══════════════════════════════════════════════════════════════════════════════

type Positioner = (offset: number) => { line: number; column: number };

function convert(
  node: unknown,
  position: Positioner,
  file: string | undefined,
  depth: number,
  errors: PCLError[]
): DocValue | null {
  if (depth > MAX_DOCUMENT_DEPTH) {
    errors.push({
      code: ErrorCode.PARSE_DOCUMENT_TOO_DEEP,
      message: `Document nests deeper than ${MAX_DOCUMENT_DEPTH} levels`,
      span: nodeSpan(node, position, file),
    });
    return null;
  }

  if (isMap(node)) {
    const entries: DocEntry[] = [];
    const seen = new Set<string>();

    for (const pair of node.items) {
      const keyNode = pair.key;
      if (!isScalar(keyNode) || typeof keyNode.value !== 'string') {
        errors.push({
          code: ErrorCode.PARSE_DOCUMENT_INVALID,
          message: 'A key must be a plain string',
          span: nodeSpan(keyNode, position, file),
        });
        continue;
      }
      const key = keyNode.value;

      if (FORBIDDEN_KEYS.has(key)) {
        // Never reachable as a property here — the tree is maps and arrays, not
        // object literals — but a key that could poison a prototype downstream
        // is refused at the door rather than trusted to stay harmless.
        errors.push({
          code: ErrorCode.PARSE_DOCUMENT_INVALID,
          message: `"${key}" cannot be used as a key`,
          span: nodeSpan(keyNode, position, file),
        });
        continue;
      }
      if (seen.has(key)) {
        errors.push({
          code: ErrorCode.PARSE_DOCUMENT_INVALID,
          message: `Duplicate key "${key}"`,
          span: nodeSpan(keyNode, position, file),
        });
        continue;
      }
      seen.add(key);

      const value = convert(pair.value, position, file, depth + 1, errors);
      if (value === null) continue;

      entries.push({
        key,
        keySpan: nodeSpan(keyNode, position, file),
        value,
      });
    }

    return { kind: 'map', entries, span: nodeSpan(node, position, file) };
  }

  if (isSeq(node)) {
    const items: DocValue[] = [];
    for (const item of node.items) {
      const value = convert(item, position, file, depth + 1, errors);
      if (value !== null) items.push(value);
    }
    return { kind: 'seq', items, span: nodeSpan(node, position, file) };
  }

  if (isScalar(node)) {
    const value = node.value;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      return { kind: 'scalar', value, span: nodeSpan(node, position, file) };
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return { kind: 'scalar', value, span: nodeSpan(node, position, file) };
    }
    errors.push({
      code: ErrorCode.PARSE_DOCUMENT_INVALID,
      message: `Unsupported value ${describe(node)}`,
      span: nodeSpan(node, position, file),
    });
    return null;
  }

  if (isAlias(node)) {
    // Never expanded, so the amplification a bound would have to cap cannot
    // occur at all (ADR-006 D7).
    errors.push({
      code: ErrorCode.PARSE_DOCUMENT_INVALID,
      message: `Anchors and aliases are not supported in a persona document (found *${node.source}).\nWrite the value out, or share it through a skill both personas list`,
      span: nodeSpan(node, position, file),
    });
    return null;
  }

  // A node type the core schema does not produce. Refused rather than coerced.
  errors.push({
    code: ErrorCode.PARSE_DOCUMENT_INVALID,
    message: 'Unsupported document node',
    span: nodeSpan(node, position, file),
  });
  return null;
}

/**
 * `JSON.parse`'s verdict on a `.json` file, as a diagnostic with a position.
 *
 * V8 reports an offset in the message; it is mapped back to a line and a column
 * so a JSON error points at the same precision a YAML one does.
 */
function jsonSyntaxError(source: string, file?: string): PCLError | null {
  try {
    JSON.parse(source);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const at = /position (\d+)/.exec(message);
    const offset = at ? Number(at[1]) : null;

    return {
      code: ErrorCode.PARSE_DOCUMENT_INVALID,
      message: `JSON could not be read: ${message}`,
      span:
        offset === null ? originSpan(file) : offsetSpan(source, offset, file),
    };
  }
}

/** Line and column of a byte offset in a source, for a parser that gives none. */
function offsetSpan(source: string, offset: number, file?: string): Span {
  const clamped = Math.max(0, Math.min(offset, source.length));
  const before = source.slice(0, clamped);
  const line = before.split('\n').length;
  const column = clamped - (before.lastIndexOf('\n') + 1) + 1;
  const position = { line, column, offset: clamped };

  return {
    start: position,
    end: position,
    ...(file ? { source: file } : {}),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              FRONTMATTER
// ═══════════════════════════════════════════════════════════════════════════════

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

interface FrontmatterSplit {
  readonly frontmatter: string;
  readonly body: string;
  /** Lines the frontmatter starts below the top of the file. */
  readonly lineOffset: number;
  readonly error?: PCLError;
}

/**
 * Splits `--- … ---` frontmatter from the Markdown body.
 *
 * A Markdown persona with no frontmatter is refused: the body alone carries an
 * intent and nothing else, so the file would define a persona with no name —
 * which is not a persona, and guessing one from the filename would make the
 * meaning of a file depend on what it is called.
 */
export function splitFrontmatter(
  source: string,
  file?: string
): FrontmatterSplit {
  const match = FRONTMATTER.exec(source);
  if (!match) {
    return {
      frontmatter: '',
      body: '',
      lineOffset: 0,
      error: {
        code: ErrorCode.PARSE_MISSING_FRONTMATTER,
        message:
          'A Markdown persona must start with YAML frontmatter.\nWrite the structured fields between two "---" lines, and the intent below them',
        span: originSpan(file),
      },
    };
  }

  return {
    frontmatter: match[1],
    body: source.slice(match[0].length).trim(),
    // The opening `---` is line 1, so the frontmatter's own line 1 is the
    // file's line 2. Without this every Markdown diagnostic is off by one.
    lineOffset: 1,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SPANS
// ═══════════════════════════════════════════════════════════════════════════════

function nodeSpan(
  node: unknown,
  position: Positioner,
  file: string | undefined
): Span {
  const range = (node as YamlNode | null)?.range;
  if (!range) return originSpan(file);
  return spanOf([range[0], range[1]], position, file);
}

function spanOf(
  range: readonly [number, number] | undefined,
  position: Positioner,
  file: string | undefined
): Span {
  if (!range) return originSpan(file);
  const start = position(range[0]);
  const end = position(range[1]);
  return {
    start: { line: start.line, column: start.column, offset: range[0] },
    end: { line: end.line, column: end.column, offset: range[1] },
    ...(file ? { source: file } : {}),
  };
}

function originSpan(file: string | undefined): Span {
  return {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 1, offset: 0 },
    ...(file ? { source: file } : {}),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function formatLabel(format: DocumentFormat): string {
  return format === 'json'
    ? 'JSON'
    : format === 'markdown'
      ? 'The Markdown frontmatter'
      : 'YAML';
}

function describe(node: unknown): string {
  if (isSeq(node)) return 'a list';
  if (isMap(node)) return 'a mapping';
  if (isScalar(node)) {
    const value = node.value;
    if (value === null) return 'null';
    if (typeof value === 'bigint') return 'an integer too large to represent';
    return `a ${typeof value}`;
  }
  return 'an unsupported node';
}

// =============================================================================
//                      DOCUMENT-ONLY KEY SPELLINGS
// =============================================================================

/**
 * Where the PCL `constraints { }` block goes in a document that **also** carries
 * the ARAL `constraints:` section, and likewise for `capabilities: [...]`
 * beside the `capabilities:` section.
 *
 * Document-only spellings, used only when the collision occurs. A persona that
 * declares one of the two keeps the plain key, which is why no document that
 * round-tripped before this existed changes shape. Neither name is an ARAL
 * section nor a `.pcl` member, so neither can collide in turn.
 */
export const CONSTRAINT_BLOCK_KEY = 'constraints_block';
export const CAPABILITY_LIST_KEY = 'capabilities_list';

/**
 * Where a persona's `name:` **property** goes in a document.
 *
 * `name` already means the persona's *identity* in a document — the key it sits
 * under in a program, the `name:` field in a standalone one — while `name:` on
 * a `.pcl` persona is a separate property, the display name the registry
 * publishes, and it may contain spaces. One key cannot be both, and conflating
 * them broke in both directions:
 *
 *   - in a program document the inner `name` was discarded and replaced by the
 *     key, so `persona SimpleAssistant { name: "Simple Assistant" }` came back
 *     with its published name silently rewritten to `SimpleAssistant`;
 *   - in a standalone document the property **overwrote** the identity, giving
 *     `name: Simple Assistant`, which re-read as `E_PARSE_012 "Simple
 *     Assistant" cannot be a persona name` and produced no persona at all.
 *
 * So the identity keeps `name` and the property is written here, in both
 * document shapes, under one rule.
 */
export const DISPLAY_NAME_KEY = 'display_name';

/**
 * Where a persona document carries a property a plain value cannot: one an
 * interface declares (`score: Int` asked for by `implements Scored`), or one
 * whose value or type has no plain spelling — an enum member, an expression, a
 * type annotation. Each entry is the property's PCL source after the colon
 * (`score: "Int = 3"`, `channel: "Channel.Email"`), read back through the
 * parser exactly as an interface's property type is. Neither an ARAL section
 * nor a native key, so it cannot collide with one.
 */
export const PROPERTY_SOURCE_KEY = 'properties';
