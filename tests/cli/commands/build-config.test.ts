/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.json` build keys do something, or the build refuses them (A7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl init` wrote a `build` block into every new project whose keys were read
 * by nobody. Proved by mutation: a build with `minify: true` and one with
 * `minify: false` produced **byte-identical** output.
 *
 * The cause under `strict` and `skipTypeCheck` was larger than a missing
 * passthrough: **`pcl build` never analysed the program.** It parsed and
 * generated, so it shipped artefacts from a file `pcl check` would have
 * refused — and there was no type check for those two keys to configure.
 *
 * What each key does now:
 *
 *  - `minify`      → reaches the JSON emitter, which has honoured it all along
 *  - `strict`      → warnings fail the build
 *  - `skipTypeCheck` → skips analysis, and says so out loud
 *  - `bundle`, `sourcemap` → **refused**. Nothing implements them, and an
 *    option that silently does nothing is the defect this file exists for.
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function build(cwd: string): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, 'build', '--no-color'],
      { cwd, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stdout, stderr });
      }
    );
  });
}

/** A project directory with one source file and the given build config. */
function project(buildConfig: object, source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-build-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'p.pcl'), source);
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({
      name: 'probe',
      version: '1.0.0',
      build: { targets: ['json'], ...buildConfig },
    })
  );
  return dir;
}

const CLEAN = 'persona A {\n  intent: "x"\n}\n';
/**
 * A temperature that is not a literal warns (E_SEMANTIC_021: not applied);
 * the team is a hard error (ADR-024). (`model:` warned here until it was
 * refused — E_SEMANTIC_138.)
 */
// A one-source providers { } block: E_SEMANTIC_057, a warning. (A value a
// setting would drop, `temperature: 0.1 + 0.1`, is an error since ADR-048.)
const WARNS = 'persona A {\n  intent: "x"\n  providers { anthropic }\n}\n';
const FAILS = `${WARNS}team T { members: [A] merge: weighted }\n`;

describe('build.minify', () => {
  it(
    'changes the output, which is what it never used to do',
    async () => {
      const off = project({ minify: false }, CLEAN);
      const on = project({ minify: true }, CLEAN);

      expect((await build(off)).code).toBe(0);
      expect((await build(on)).code).toBe(0);

      const plain = readFileSync(join(off, 'dist', 'p.json'), 'utf8');
      const minified = readFileSync(join(on, 'dist', 'p.json'), 'utf8');

      expect(minified.length).toBeLessThan(plain.length);
      // Same artefact, different spelling: minifying may not lose anything.
      expect(JSON.parse(minified)).toEqual(JSON.parse(plain));
      expect(minified).not.toContain('\n');
    },
    TIMEOUT
  );
});

describe('the default include', () => {
  it(
    'builds a .markdown persona, as pcl check reads one',
    async () => {
      const dir = project({}, CLEAN);
      writeFileSync(
        join(dir, 'src', 'notes.markdown'),
        '---\nname: Notes\n---\n\nYou keep meeting notes.\n'
      );
      const run = await build(dir);
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('Found 2 file(s) to build');
      // A document source keeps its extension in the artefact name, as
      // `auditor.yaml` builds `auditor.yaml.json`.
      const built = JSON.parse(
        readFileSync(join(dir, 'dist', 'notes.markdown.json'), 'utf8')
      ) as unknown;
      expect(JSON.stringify(built)).toContain('You keep meeting notes.');
    },
    TIMEOUT
  );
});

describe('semantic analysis during a build', () => {
  it(
    'refuses a file the analyzer refuses',
    async () => {
      const run = await build(project({}, FAILS));
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain('merges by weight and declares no weights');
      expect(run.stdout).toContain('0 succeeded, 1 failed');
    },
    TIMEOUT
  );

  it(
    'builds a file that only warns, and prints the warning',
    async () => {
      const run = await build(project({}, WARNS));
      expect(run.code).toBe(0);
      expect(run.stderr).toContain('providers { } block with one source');
    },
    TIMEOUT
  );

  it(
    'fails on a warning under strict',
    async () => {
      const run = await build(project({ strict: true }, WARNS));
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain('under strict');
    },
    TIMEOUT
  );

  it(
    'does not fail under strict on E_SEMANTIC_168 alone (a standard-library skill)',
    async () => {
      const run = await build(
        project(
          { strict: true },
          'skill X from "python-expert"\npersona A requires(X) { intent: "x" }\n'
        )
      );
      expect(run.stderr).toContain(
        'frontmatter PCL has no name for, carried and not applied'
      );
      expect(run.code).toBe(0);
    },
    TIMEOUT
  );

  it(
    'skips analysis under skipTypeCheck, and says so',
    async () => {
      const run = await build(project({ skipTypeCheck: true }, FAILS));
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('skipTypeCheck');
      expect(run.stderr).not.toContain('declares no weights');
    },
    TIMEOUT
  );
});

describe('the keys nothing implements', () => {
  it.each(['bundle', 'sourcemap'])(
    'refuses %s rather than ignoring it',
    async (key) => {
      const run = await build(project({ [key]: true }, CLEAN));
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain(
        `pcl.json enables ${key}, which this version does not implement`
      );
    },
    TIMEOUT
  );

  it.each(['bundle', 'sourcemap'])(
    'leaves %s: false alone — only an enabled lie is a lie',
    async (key) => {
      expect((await build(project({ [key]: false }, CLEAN))).code).toBe(0);
    },
    TIMEOUT
  );
});
