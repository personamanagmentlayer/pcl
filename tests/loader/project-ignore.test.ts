/**
 * The `.gitignore` reading of ADR-066 D3 step 4: gitignore(5) semantics,
 * read in-process (never by running `git`), from the files on the path from
 * the repository root down — each rule checked against what git itself
 * documents.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ignoredByProject, parseIgnore } from '../../src/loader/project-ignore';

let root: string;

function file(path: string, text = 'x'): void {
  const full = join(root, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-ignore-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Whether `rel` is ignored under a root `.gitignore` holding `rules`. */
function ignored(rules: string, rel: string, dirs: string[] = []): boolean {
  file('.gitignore', rules);
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  file(rel);
  return ignoredByProject(root, rel)?.kind === 'ignored';
}

const by = (origin: string) => ({ kind: 'ignored', by: origin });

describe('patterns (gitignore(5))', () => {
  it.each([
    ['a bare name, at any depth', 'notes.md', 'a/b/notes.md', true],
    ['a wildcard', '*.local.md', 'drafts/x.local.md', true],
    ['a wildcard that does not cross /', 'drafts*.md', 'drafts/x.md', false],
    ['a ?', 'note?.md', 'note1.md', true],
    ['a class', 'note[0-9].md', 'note7.md', true],
    ['a negated class', 'note[!0-9].md', 'note7.md', false],
    ['an anchored path', '/top.md', 'sub/top.md', false],
    ['an anchored path at the root', '/top.md', 'top.md', true],
    ['a middle slash anchors', 'docs/private.md', 'x/docs/private.md', false],
    ['a leading **/', '**/secret.md', 'a/b/secret.md', true],
    ['a trailing /**', 'vault/**', 'vault/a/b.md', true],
    ['an inner /**/', 'a/**/z.md', 'a/b/c/z.md', true],
    ['an inner /**/ for zero folders', 'a/**/z.md', 'a/z.md', true],
    ['a comment', '# notes.md', 'notes.md', false],
    ['an escaped #', '\\#notes.md', '#notes.md', true],
    ['trailing spaces dropped', 'notes.md   ', 'notes.md', true],
    ['a dot is literal', 'a.md', 'aXmd', false],
  ])('%s', (_, rules, path, expected) => {
    expect(ignored(rules, path)).toBe(expected);
  });

  it('a trailing / matches a folder only, and everything in it', () => {
    expect(ignored('build/', 'build/out.md')).toBe(true);
    rmSync(join(root, 'build'), { recursive: true });
    // A file named like the folder pattern is not a folder.
    expect(ignored('build/', 'build')).toBe(false);
  });

  it('the last matching rule wins, and ! re-includes', () => {
    expect(ignored('*.md\n!keep.md\n', 'keep.md')).toBe(false);
    expect(ignored('!keep.md\n*.md\n', 'keep.md')).toBe(true);
  });

  it('nothing below an excluded folder can be re-included (git’s rule)', () => {
    expect(ignored('private/\n!private/ok.md\n', 'private/ok.md')).toBe(true);
  });

  it('a deeper .gitignore applies below it, after the shallower one', () => {
    file('.gitignore', '*.md\n');
    file('docs/.gitignore', '!readme.md\n');
    file('docs/readme.md');
    file('docs/other.md');
    expect(ignoredByProject(root, 'docs/readme.md')).toBeNull();
    expect(ignoredByProject(root, 'docs/other.md')).toEqual(by('.gitignore:1'));
  });

  it('names the file and line of the rule that decided', () => {
    file('.gitignore', '# header\n\nsecret.md\n');
    file('secret.md');
    expect(ignoredByProject(root, 'secret.md')).toEqual(by('.gitignore:3'));
  });

  it('reads the repository root above the project root', () => {
    mkdirSync(join(root, '.git'));
    file('.gitignore', 'app/private/\n');
    file('app/pcl.json', '{}');
    file('app/private/p.md');
    expect(ignoredByProject(join(root, 'app'), 'private/p.md')).toEqual(
      by('.gitignore:1')
    );
  });

  it('ignores .git/info/exclude: the verdict is the same on every machine', () => {
    mkdirSync(join(root, '.git', 'info'), { recursive: true });
    writeFileSync(join(root, '.git', 'info', 'exclude'), 'p.md\n');
    file('p.md');
    expect(ignoredByProject(root, 'p.md')).toBeNull();
  });

  it('parses a file into rules with their origin', () => {
    const rules = parseIgnore('a\n\n# c\n!b/\n', '.gitignore');
    expect(
      rules.map((rule) => [rule.origin, rule.negate, rule.dirOnly])
    ).toEqual([
      ['.gitignore:1', false, false],
      ['.gitignore:4', true, true],
    ]);
  });
});

describe('a repository that may not be trusted costs a bounded time (ADR-066 4b)', () => {
  it.each([
    [
      'nested double asterisks',
      `${'**/'.repeat(300)}a`,
      `${'d/'.repeat(30)}b.md`,
    ],
    ['alternating stars', `${'*a'.repeat(400)}b`, `${'a'.repeat(900)}.md`],
    ['a class run', `${'[a-z]*'.repeat(150)}!`, `${'x'.repeat(900)}.md`],
  ])('decides %s quickly, without backtracking', (_, rule, path) => {
    // The file need not exist: the verdict is decided on the path.
    file('.gitignore', `${rule}\n`);
    const started = performance.now();
    const verdict = ignoredByProject(root, path);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(verdict).toBeNull();
  });

  it('refuses, never skips, a line longer than 1 024 characters', () => {
    file('.gitignore', `${'x'.repeat(1_025)}\n`);
    file('p.md');
    expect(ignoredByProject(root, 'p.md')).toMatchObject({ kind: 'refused' });
  });

  it('refuses a .gitignore over 256 KiB', () => {
    file('.gitignore', `${'#'.repeat(1_000)}\n`.repeat(270));
    file('p.md');
    expect(ignoredByProject(root, 'p.md')).toMatchObject({ kind: 'refused' });
  });

  it('refuses more than 10 000 rules on a path', () => {
    file('.gitignore', 'r\n'.repeat(10_001));
    file('p.md');
    expect(ignoredByProject(root, 'p.md')).toMatchObject({ kind: 'refused' });
  });

  it('refuses a path deeper than 64 folders', () => {
    const deep = `${'d/'.repeat(65)}p.md`;
    expect(ignoredByProject(root, deep)).toMatchObject({ kind: 'refused' });
  });

  it('counts a .git file (a worktree) as the repository root, and reads nothing in it', () => {
    writeFileSync(join(root, '.git'), 'gitdir: elsewhere\n');
    file('.gitignore', 'app/private/\n');
    file('app/pcl.json', '{}');
    file('app/private/p.md');
    expect(ignoredByProject(join(root, 'app'), 'private/p.md')).toEqual(
      by('.gitignore:1')
    );
  });
});
