/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * The packaging contract: every advertised entry point is one the build emits
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `package.json` promises things in three places — `exports`, `bin` and
 * `files` — and the `build` script decides what actually exists. Nothing tied
 * the two together, and they drifted until **seven of the thirteen declared
 * subpaths did not resolve at all**: `@pcl/sdk/parser`, `/semantic`,
 * `/runtime`, `/codegen`, `/ast`, `/lexer` and `/types` each failed with
 * `ERR_MODULE_NOT_FOUND` from a real `npm install` of this package, because
 * the entries that produce them lived only in a second script, `build:all`,
 * that the published artefact never came from. `dist/parser/`, `dist/runtime/`
 * and `dist/semantic/` existed and were empty.
 *
 * It was worse than one broken artefact. `release.yml` built with `build:all`
 * and packed that as the GitHub tarball, while `npm publish` fired
 * `prepublishOnly` → `build` with `--clean` and overwrote it. One tag shipped
 * two different packages: the npm one missing the seven compiler phases, the
 * GitHub one missing `lsp/server`, `http/server`, `providers`, `eval`,
 * `observability`, `verifiers` and `transactions` — and the `pcl-lsp` binary
 * with them, since `post-build-lsp.mjs` runs only in `build`.
 *
 * Two entry lists that must stay equal to one `exports` map is the mechanism
 * that produced this, so `build:all` is gone and this test is what replaces
 * the convention. It is the packaging analogue of
 * `tests/public-surface.test.ts`: that one guards what the source declares,
 * this one guards what the package delivers.
 *
 * These assertions read `package.json` only — they never require `dist/` to be
 * present, so the suite stays runnable on a clean checkout. What they prove is
 * that every promise has a *producer* in the build command; whether that
 * command last ran is a CI concern, asserted in `tests/build/`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');

interface PackageJson {
  readonly name: string;
  readonly exports: Record<string, { import: string; types: string }>;
  readonly bin: Record<string, string>;
  readonly files: readonly string[];
  readonly scripts: Record<string, string>;
}

const pkg: PackageJson = JSON.parse(
  readFileSync(join(ROOT, 'package.json'), 'utf-8')
);

/**
 * The source files `npm run build` passes to tsup.
 *
 * Read out of the script rather than duplicated here: a list repeated in a
 * test is a third place to forget, which is the defect this file exists to
 * prevent.
 */
const buildEntries = (): string[] =>
  pkg.scripts.build.match(/src\/[^\s]+\.ts/g) ?? [];

/**
 * tsup names an output after the entry's path below `src/`, so
 * `src/parser/index.ts` becomes `dist/parser/index.js`. Mapping forward from
 * the entries and comparing sets is what makes a missing entry fail here
 * instead of failing on a user's machine.
 */
const outputsOf = (entries: readonly string[]): Set<string> => {
  const outputs = new Set<string>();
  for (const entry of entries) {
    const stem = entry.replace(/^src\//, '').replace(/\.ts$/, '');
    outputs.add(`./dist/${stem}.js`);
    outputs.add(`./dist/${stem}.d.ts`);
  }
  return outputs;
};

describe('the packaging contract', () => {
  const entries = buildEntries();
  const produced = outputsOf(entries);

  it('declares a build script with entries', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it('produces every file the exports map advertises', () => {
    const unproduced: string[] = [];

    for (const [subpath, target] of Object.entries(pkg.exports)) {
      if (!produced.has(target.import)) {
        unproduced.push(`${subpath} -> ${target.import}`);
      }
      if (!produced.has(target.types)) {
        unproduced.push(`${subpath} -> ${target.types} (types)`);
      }
    }

    // Named, not counted: the failure has to say which subpath a consumer's
    // import would break on.
    expect(unproduced).toEqual([]);
  });

  it('produces every file the bin map advertises', () => {
    const unproduced = Object.entries(pkg.bin)
      .filter(([, target]) => !produced.has(target))
      .map(([command, target]) => `${command} -> ${target}`);

    expect(unproduced).toEqual([]);
  });

  it('ships the directories the exports and bin targets live in', () => {
    // Every target is under `dist/`, which `files` must carry or `npm pack`
    // leaves the whole package empty of code.
    expect(pkg.files).toContain('dist');
  });

  /**
   * One build command, so there is nothing to keep in sync.
   *
   * `build:all` was a second tsup entry list. It held the seven compiler-phase
   * entries the exports map needed and `build` lacked, and lacked the seven
   * `build` had — and `release.yml` used it for the GitHub tarball while npm
   * got the other. Any new "build every entry" script recreates exactly that.
   */
  it('keeps a single release build command', () => {
    const releaseScripts = Object.keys(pkg.scripts).filter(
      (name) => name === 'build' || name.startsWith('build:')
    );

    // `build:watch` is a dev convenience and never produces a published
    // artefact, so it is the one sibling allowed.
    expect(releaseScripts.sort()).toEqual(['build', 'build:watch']);
  });

  it('is the script the release workflow actually runs', () => {
    const workflow = readFileSync(
      join(ROOT, '.github/workflows/release.yml'),
      'utf-8'
    );

    expect(workflow).not.toMatch(/npm run build:all/);
    expect(workflow).toMatch(/npm run build\b/);
  });
});
