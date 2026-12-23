#!/usr/bin/env node
/**
 * Generates docs/INDEX.md from the files that actually exist under docs/.
 *
 * `INDEX.md` claimed to be "generated from the files that exist", and
 * nothing in the repository ever generated it: it was edited by hand (or
 * written once and never touched again), so it drifted the same way the
 * 213-broken-link version it replaced did — `docs/registry/TEST-RESULTS.md`
 * was deleted and the index still linked it, and two guides
 * (`guides/AUDIT-LOG.md`, `guides/EXECUTE-ROUTE.md`) existed and were linked
 * from other pages but never appeared in the index itself.
 *
 * Run with `--check` (used by `npm run docs:verify`) to fail instead of
 * writing, when the generated content differs from what's on disk.
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'docs');
const INDEX_PATH = join(DOCS, 'INDEX.md');

function resolve(...parts) {
  return join(...parts);
}

/** Every `.md` file under `docs/`, excluding the index itself. */
function markdownFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...markdownFiles(full));
    } else if (entry.name.endsWith('.md') && full !== INDEX_PATH) {
      out.push(full);
    }
  }
  return out;
}

/** Strips the markdown emphasis/code markers a one-line summary should not carry. */
function stripMarkdown(text) {
  return text
    // A link's target is relative to the page it came from, not to INDEX.md:
    // keep its text, drop the target, or the index carries a dead link.
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/_([^_]*)_/g, '$1')
    .trim();
}

/** A horizontal rule: `---`, `***` or `___`, alone on its line. */
const HORIZONTAL_RULE = /^(-{3,}|\*{3,}|_{3,})$/;

/** A byline's field name — "**Version:** 1.0.0", "> Status: Implemented", … */
const METADATA_KEY =
  /^(version|status|audience|applies to|last updated|last review\w*|last verified\w*|verified against)\b\s*:/i;

/** A TOC entry: "1. [Overview](#overview)" or "- [X](#x)" — a link, not a sentence. */
const TOC_ENTRY = /^([\d]+\.|[-*])?\s*\[[^\]]+\]\(#[^)]*\)\s*$/;

/**
 * True for a *paragraph's first line* that documents the document rather
 * than describing it: a field:value byline (`**Version:** 1.0.0`), or two
 * or more bold spans whose surrounding plain text has no real words (a
 * badge row like `**X** · **Y:** 2026-10-16`, as opposed to a sentence that
 * merely bolds a few terms, like `written in **`.pcl`**, **`.yaml`** or`).
 */
function looksLikeMetadataLine(line) {
  const boldSpans = line.match(/\*\*[^*]*\*\*/g) ?? [];
  if (boldSpans.length >= 2) {
    const outside = line.replace(/\*\*[^*]*\*\*/g, ' ');
    const realWords = outside.match(/[A-Za-z]{2,}/g) ?? [];
    if (realWords.length === 0) return true;
  }
  const unwrapped = stripMarkdown(line);
  return METADATA_KEY.test(unwrapped);
}

/**
 * The title (first `# heading`) and a one-line description for `file`.
 *
 * The description is the first line of the first real prose *paragraph*
 * found after the title. Code fences, horizontal rules, subheadings, TOC
 * entries and metadata bylines are skipped a whole paragraph at a time —
 * skipping only a byline's first line left its wrapped continuation (e.g.
 * `**Applies to:** signatures written by \`pcl sign\`…\ninheritance
 * (ADR-040), i.e. …`) to be read as if it were the start of the next,
 * unrelated paragraph. Different guides in this tree put their one-paragraph
 * summary in different places — some before their first subheading, some
 * after an "## Overview" — so a subheading does not stop the scan either. A
 * file with no such paragraph within a reasonable distance gets no
 * description, rather than one pulled from an unrelated section.
 */
function describe(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);

  let title = relative(DOCS, file).replace(/\\/g, '/');
  let titleLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const match = /^#\s+(.+?)\s*$/.exec(lines[i]);
    if (match) {
      title = match[1];
      titleLine = i;
      break;
    }
  }

  const SCAN_LIMIT = 80;
  let description = '';
  let inFence = false;
  let i = titleLine + 1;
  let scanned = 0;
  while (i < lines.length && scanned < SCAN_LIMIT) {
    const raw = lines[i].trim();

    if (raw.startsWith('```')) {
      inFence = !inFence;
      i++;
      scanned++;
      continue;
    }
    if (inFence || raw === '' || HORIZONTAL_RULE.test(raw) || raw.startsWith('#')) {
      i++;
      scanned++;
      continue;
    }

    // A one-level blockquote marker, stripped before the prose checks below.
    const firstLine = raw.startsWith('>') ? raw.slice(1).trim() : raw;

    if (TOC_ENTRY.test(firstLine) || looksLikeMetadataLine(firstLine)) {
      // Skip this whole paragraph: every contiguous non-blank line that
      // follows, so a wrapped continuation is never read as a new one.
      while (i < lines.length && lines[i].trim() !== '') {
        i++;
        scanned++;
      }
      continue;
    }

    description = stripMarkdown(firstLine);
    break;
  }

  return { title, description };
}

/** Section heading for a file's directory, relative to `docs/`. */
const SECTION_NAMES = {
  '.': 'Top level',
  reference: 'Reference — the language itself',
  guides: 'Guides',
  api: 'API',
  skills: 'Skills',
  quickref: 'Quick reference',
  mcp: 'MCP integration',
  providers: 'Providers',
  'examples/skills/python-expert': 'Documentation examples',
};

function sectionFor(file) {
  const rel = relative(DOCS, dirname(file)).replace(/\\/g, '/') || '.';
  return SECTION_NAMES[rel] ?? rel;
}

/** Sort order for known sections; anything else sorts after, alphabetically. */
const SECTION_ORDER = [
  'Top level',
  'Reference — the language itself',
  'Guides',
  'API',
  'Skills',
  'Quick reference',
  'MCP integration',
  'Providers',
  'Documentation examples',
];

function sectionRank(name) {
  const index = SECTION_ORDER.indexOf(name);
  return index === -1 ? SECTION_ORDER.length : index;
}

function buildIndex(date) {
  const files = markdownFiles(DOCS)
    .filter((file) => file !== join(DOCS, 'README.md'))
    .sort();

  const sections = new Map();
  for (const file of files) {
    const section = sectionFor(file);
    const entries = sections.get(section) ?? [];
    entries.push(file);
    sections.set(section, entries);
  }

  const sortedSections = [...sections.keys()].sort(
    (a, b) => sectionRank(a) - sectionRank(b) || a.localeCompare(b)
  );

  const lines = [
    '# Documentation index',
    '',
    'Every page under `docs/`, grouped by directory and sorted by title. For a',
    'reading order — what to read first, and which page answers which task — start',
    'with **[README.md](README.md)**.',
    '',
    `Generated by \`node scripts/generate-docs-index.mjs\`. Last rebuilt: ${date}.`,
    'Do not edit it by hand: `npm run docs:verify` and',
    '`tests/docs/index-is-generated.test.ts` fail when it no longer matches the files',
    'that exist.',
    '',
  ];

  for (const section of sortedSections) {
    lines.push(`## ${section}`, '');
    const entries = sections
      .get(section)
      .map((file) => ({ file, ...describe(file) }))
      .sort((a, b) => a.title.localeCompare(b.title));

    for (const { file, title, description } of entries) {
      const relPath = relative(DOCS, file).replace(/\\/g, '/');
      const suffix = description ? ` — ${description}` : '';
      lines.push(`- **[${title}](${relPath})**${suffix}`);
    }
    lines.push('');
  }

  // Single trailing newline, no trailing blank line.
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

const today = new Date().toISOString().slice(0, 10);

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(INDEX_PATH, 'utf8');
  } catch {
    // Treated as a mismatch below.
  }
  // Regenerated with the committed file's own date, not today's: otherwise
  // this check would fail every day the index was not regenerated purely
  // because the date rolled over, with no actual content drift.
  const committedDate = /Last rebuilt: (\d{4}-\d{2}-\d{2})/.exec(current)?.[1] ?? today;
  const expected = buildIndex(committedDate);
  if (current !== expected) {
    console.error(
      'docs/INDEX.md is out of date. Run `node scripts/generate-docs-index.mjs` and commit the result.'
    );
    process.exit(1);
  }
  console.log('docs/INDEX.md is up to date.');
  process.exit(0);
}

writeFileSync(INDEX_PATH, buildIndex(today), 'utf8');
console.log(`Wrote ${INDEX_PATH}`);
