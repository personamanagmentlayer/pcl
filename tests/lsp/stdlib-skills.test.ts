/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Skill completion and navigation over the standard library layout
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `skill-completions.ts` and `skill-navigation.ts` both add `<docDir>/stdlib`
 * to their search path and scan it with the shared `findSkillFiles()`, whose
 * depth is capped at 2 and which ignores `references`, `scripts`, `assets` and
 * `catalog`. That is exactly the shape the standard library has — a skill lives
 * at `stdlib/<category>/<name>/SKILL.md` — and nothing asserted it: the
 * existing tests build `stdlib/skills/skill.md`, a flat file one level down,
 * which the scan would find even if the depth cap were 1.
 *
 * So this file asserts the layout that ships, three ways:
 *
 *   - a synthetic library in a temp directory, where every path is known;
 *   - the repository's own `stdlib`, against an independent walk of it rather
 *     than against a count typed here;
 *   - determinism, because two scans of the same tree must agree and the
 *     providers sort for that reason.
 *
 * `src/skills/skill-discovery.ts` is not edited here: another agent owns it.
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

import { URI } from 'vscode-uri';

import { SkillCompletionProvider } from '../../src/lsp/skill-completions';
import { SkillNavigationProvider } from '../../src/lsp/skill-navigation';
import { findSkillFiles } from '../../src/skills/skill-discovery';

/** A minimal SKILL.md the loader accepts. */
function skillMd(name: string, description: string): string {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'category: testing',
    '---',
    '',
    `# ${name}`,
    '',
    description,
    '',
  ].join('\n');
}

/** Every `SKILL.md` under a root, found by an independent recursive walk. */
async function walkForSkillFiles(root: string): Promise<string[]> {
  const found: string[] = [];

  async function visit(dir: string, depth: number): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (entry === 'SKILL.md') {
        found.push(full);
        continue;
      }
      if (entry.endsWith('.md') || entry.startsWith('.')) continue;
      if (
        ['references', 'scripts', 'assets', 'catalog', 'node_modules'].includes(
          entry
        )
      ) {
        continue;
      }
      if (depth >= 2) continue;
      try {
        await visit(full, depth + 1);
      } catch {
        /* not a directory */
      }
    }
  }

  await visit(root, 0);
  return found.sort();
}

describe('the standard library layout', () => {
  let workspace: string;
  let documentPath: string;
  let completions: SkillCompletionProvider;
  let navigation: SkillNavigationProvider;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'pcl-lsp-stdlib-'));

    // stdlib/<category>/<name>/SKILL.md — the shipped shape.
    for (const [category, name] of [
      ['api', 'fastapi-expert'],
      ['api', 'graphql-expert'],
      ['cloud', 'terraform-expert'],
    ]) {
      const dir = join(workspace, 'stdlib', category, name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'SKILL.md'),
        skillMd(name, `Expert guidance for ${name}`),
        'utf-8'
      );
    }

    // Supporting material that must never be offered as a skill. `references`
    // is in the scan's ignore list; the bare `.md` is not an entry point below
    // the top level; and `catalog` is a generated index, not a skill.
    const references = join(
      workspace,
      'stdlib',
      'api',
      'fastapi-expert',
      'references'
    );
    await mkdir(references, { recursive: true });
    await writeFile(
      join(references, 'SKILL.md'),
      skillMd('reference-trap', 'Must never be offered'),
      'utf-8'
    );
    await writeFile(
      join(workspace, 'stdlib', 'api', 'fastapi-expert', 'NOTES.md'),
      skillMd('notes-trap', 'Must never be offered'),
      'utf-8'
    );
    const catalog = join(workspace, 'stdlib', 'catalog');
    await mkdir(catalog, { recursive: true });
    await writeFile(
      join(catalog, 'SKILL.md'),
      skillMd('catalog-trap', 'Must never be offered'),
      'utf-8'
    );

    documentPath = join(workspace, 'persona.pcl');
    await writeFile(documentPath, 'persona P { intent: "x" }\n', 'utf-8');

    completions = new SkillCompletionProvider();
    navigation = new SkillNavigationProvider();
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  beforeEach(() => {
    // The provider caches per directory on a 5-second clock. Clearing makes
    // each assertion independent of how long the previous one took.
    completions.clearAllCaches();
  });

  it('finds every skill of the <category>/<name>/SKILL.md layout', async () => {
    const offered = await completions.getSkillIncludeCompletions(documentPath);

    expect(offered.map((item) => item.label).sort()).toEqual([
      'fastapi-expert',
      'graphql-expert',
      'terraform-expert',
    ]);
  });

  it('offers nothing from references/, catalog/ or a bare .md beside a skill', async () => {
    const labels = (
      await completions.getSkillIncludeCompletions(documentPath)
    ).map((item) => item.label);

    // Named individually rather than counted: a count would still pass if one
    // trap were swapped for another.
    expect(labels).not.toContain('reference-trap');
    expect(labels).not.toContain('notes-trap');
    expect(labels).not.toContain('catalog-trap');
  });

  it('navigates to the SKILL.md of the named skill, not a sibling', async () => {
    const location = await navigation.gotoSkillDefinition(
      'graphql-expert',
      documentPath
    );

    expect(location).not.toBeNull();
    const expected = join(
      workspace,
      'stdlib',
      'api',
      'graphql-expert',
      'SKILL.md'
    );
    // The exact URI the provider must produce, so a drive-letter or escaping
    // change in the conversion is a failure rather than a near-miss.
    expect(location!.uri).toBe(URI.file(expected).toString());
    expect(location!.range).toEqual({
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    });
  });

  it('navigates nowhere for a skill that only exists under references/', async () => {
    // Fail closed: an entry point the scan excludes must not become reachable
    // through navigation either.
    await expect(
      navigation.gotoSkillDefinition('reference-trap', documentPath)
    ).resolves.toBeNull();
    await expect(
      navigation.gotoSkillDefinition('catalog-trap', documentPath)
    ).resolves.toBeNull();
    await expect(
      navigation.gotoSkillDefinition('does-not-exist', documentPath)
    ).resolves.toBeNull();
  });

  it('gives the same answer twice, in the same order', async () => {
    const first = (
      await completions.getSkillIncludeCompletions(documentPath)
    ).map((item) => item.label);
    completions.clearAllCaches();
    const second = (
      await completions.getSkillIncludeCompletions(documentPath)
    ).map((item) => item.label);

    expect(second).toEqual(first);
    // And the scan under it is sorted, which is where the order comes from.
    const scanned = await findSkillFiles(join(workspace, 'stdlib'));
    expect(scanned).toEqual([...scanned].sort());
  });

  it('filters by prefix without changing what is reachable', async () => {
    const all = await completions.getSkillIncludeCompletions(documentPath);
    const filtered = await completions.getSkillIncludeCompletions(
      documentPath,
      'graph'
    );

    expect(filtered.map((item) => item.label)).toEqual(['graphql-expert']);
    expect(filtered.length).toBeLessThan(all.length);
  });

  it('answers an empty list for a document in a directory with no library', async () => {
    const bare = await mkdtemp(join(tmpdir(), 'pcl-lsp-bare-'));
    try {
      const offered = await completions.getSkillIncludeCompletions(
        join(bare, 'persona.pcl')
      );
      // A missing search directory is not an error: an editor opening a file
      // outside a workspace must still get an answer.
      expect(offered).toEqual([]);
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });
});

describe('the repository’s own standard library', () => {
  const stdlib = resolve(__dirname, '..', '..', 'stdlib');
  let scanned: string[];
  let walked: string[];

  beforeAll(async () => {
    // 201 skill directories: scanned once and reused, so the suite measures
    // the scan's result rather than the disk three times.
    scanned = await findSkillFiles(stdlib);
    walked = await walkForSkillFiles(stdlib);
  }, 60000);

  it('is scanned in full, with nothing missed and nothing invented', async () => {
    // Compared against an independent walk, never against a number typed
    // here: a hardcoded count is a measurement without its date.
    const entryPoints = scanned
      .filter((file) => file.endsWith(`${sep}SKILL.md`))
      .sort();
    expect(entryPoints).toEqual(walked);
    expect(entryPoints.length).toBeGreaterThan(100);
  });

  it('offers no file from an ignored directory', () => {
    for (const file of scanned) {
      const segments = file.split(sep);
      for (const ignored of ['references', 'scripts', 'assets', 'catalog']) {
        expect(
          segments,
          `${file} comes from an ignored directory`
        ).not.toContain(ignored);
      }
    }
  });

  it('is scanned deterministically', async () => {
    const again = await findSkillFiles(stdlib);

    expect(again).toEqual(scanned);
    expect(scanned).toEqual([...scanned].sort());
  }, 60000);
});
