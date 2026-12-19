/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `.examples` (REPL)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Lists the persona source files shipped as examples, so a REPL session can be
 * told what exists before typing `.load`. Before this module existed, `.examples`
 * had no handler at all: the REPL read it as PCL source, parsed zero statements
 * from it, and printed "✓ loaded" — a silent no-op that looked like success.
 *
 * Two trees are checked, in order: `examples/` (this repository, cloned for
 * development) and `docs/examples/` (what `package.json`'s `files` field
 * actually ships to an installed package). Neither is assumed; the first one
 * that exists on disk is used.
 *
 * `.pcl`, `.yaml` and `.yml` are listed unconditionally — not the full
 * `SOURCE_EXTENSIONS` set `formatOf` reads. `.json` is excluded: both
 * `examples/showcase/pcl.json` and `examples/eval/suite.json` have that
 * extension and are a project manifest and an eval suite, not persona
 * documents, and `formatOf` cannot tell them apart from a persona written in
 * JSON. `.md`/`.markdown` is listed **conditionally**: most of the `.md`
 * files under `examples/` (`GETTING_STARTED.md`, `README.md`, …) are prose,
 * but `examples/personas/reviewer.md` is a real persona-markdown document
 * (ADR-006) — excluding the extension outright hid it from `.examples`
 * entirely. {@link looksLikePersonaMarkdown} is the heuristic that tells the
 * two apart: a persona-markdown document's very first line is the YAML
 * frontmatter delimiter `---`, which no prose README begins with.
 *
 * @module @pcl/cli/commands/examples
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSource } from '../../loader';
import {
  primaryDeclaration,
  declaredDescription,
} from '../utils/primary-declaration';

/** Listed unconditionally. `.md`/`.markdown` is listed too, but only for a
 * file {@link looksLikePersonaMarkdown} accepts. */
const LISTED_EXTENSIONS = ['.pcl', '.yaml', '.yml'];

/** Listed when {@link looksLikePersonaMarkdown} accepts the file. */
const CONDITIONAL_EXTENSIONS = ['.md', '.markdown'];

/** Directories never walked into. */
const SKIPPED_DIRECTORIES = new Set(['compiled', 'node_modules', '.git']);

export interface ExampleEntry {
  /** Path to `.load`, relative to the current working directory. */
  readonly path: string;
  readonly description: string;
}

export interface ExamplesListing {
  /** The directory actually found and walked. */
  readonly dir: string;
  readonly entries: readonly ExampleEntry[];
}

/**
 * `src/cli/commands/examples.ts` and `dist/cli/commands/examples.js` both sit
 * three levels below the package root, same as `readVersion` in `index.ts`.
 */
function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The first of `examples/`, `docs/examples/` that exists, or null. */
function findExamplesDir(): string | null {
  for (const candidate of ['examples', 'docs/examples']) {
    const dir = resolve(packageRoot(), candidate);
    if (isDirectory(dir)) return dir;
  }
  return null;
}

/**
 * A persona-markdown document's first line is the frontmatter delimiter
 * `---` (ADR-006): `name:`, `tone:`, `skills:` and the rest follow as YAML
 * until the matching closing `---`, then the body. A prose file — a guide,
 * a README — starts with a heading or a sentence, never that delimiter.
 */
function looksLikePersonaMarkdown(file: string): boolean {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim();
  return firstLine === '---';
}

function hasListedExtension(path: string): boolean {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return false;
  const extension = path.slice(dot).toLowerCase();
  if (LISTED_EXTENSIONS.includes(extension)) return true;
  return (
    CONDITIONAL_EXTENSIONS.includes(extension) && looksLikePersonaMarkdown(path)
  );
}

function walk(dir: string, into: string[]): void {
  let children;
  try {
    children = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of children) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name))
        walk(join(dir, entry.name), into);
      continue;
    }
    const full = join(dir, entry.name);
    if (hasListedExtension(full)) into.push(full);
  }
}

/** A divider line of repeated box-drawing or ASCII characters, not prose. */
function isDivider(line: string): boolean {
  return /^[=─━█═╔╗╚╝║╦╩╬☰#*-]{3,}$/.test(line);
}

/**
 * The file's own `description:`, read from the declaration it is about —
 * its persona (or, absent one, its team, workflow or skill) — never from a
 * capability or helper skill the declaration merely composes.
 *
 * Returns `undefined` when the file does not parse (several files under
 * `examples/` are deliberately unparseable, to teach a refusal) or declares
 * no such description, so the caller can fall back to the older, looser,
 * text-scanning heuristic.
 */
function describeStructurally(file: string, text: string): string | undefined {
  const parsed = parseSource(text, { file });
  if (!parsed.ok || parsed.value.errors.length > 0) return undefined;
  const declaration = primaryDeclaration(parsed.value.program);
  if (!declaration) return undefined;
  return declaredDescription(declaration);
}

/**
 * A one-line description for an example file: the `description:` field of
 * the declaration it is about when it declares one, otherwise the first
 * non-empty comment line in the first 40 lines of the file.
 *
 * Reading `description:` by regexing the raw text used to grab the
 * **first** occurrence in the file — a `capability` or helper `skill`
 * declared before the persona it supports has its own `description:`, and
 * that is what showed, not the persona's.
 */
function describe(file: string): string {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return '(unreadable)';
  }

  const structural = describeStructurally(file, text);
  if (structural !== undefined && structural.length > 0) return structural;

  for (const rawLine of text.split(/\r?\n/).slice(0, 40)) {
    const stripped = rawLine
      .trim()
      .replace(/^\/\*\*?/, '')
      .replace(/\*\/$/, '')
      .replace(/^\*+/, '')
      .replace(/^\/\/+/, '')
      .replace(/^#+/, '')
      .trim();
    if (stripped.length === 0 || isDivider(stripped)) continue;
    return stripped;
  }
  return '(no description)';
}

/**
 * The example persona files available to `.load`, under whichever of
 * `examples/` or `docs/examples/` exists. Returns null when neither does —
 * the caller says so, rather than printing an empty list that looks like
 * "no examples ship with PCL" when the real story is "this directory layout
 * was not found".
 */
export function listExamples(cwd: string): ExamplesListing | null {
  const dir = findExamplesDir();
  if (dir === null) return null;

  const files: string[] = [];
  walk(dir, files);
  files.sort();

  return {
    dir,
    entries: files.map((file) => ({
      path: relative(cwd, file),
      description: describe(file),
    })),
  };
}
