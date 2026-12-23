/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a package exposes, and that a manifest runs nothing (ADR-078)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `main`, `personas`, `teams`, `workflows` and `skills` were declared in
 * `PCLPackage` and read by nobody but an extension check; `scripts` was
 * accepted in silence. Through the real CLI: `pcl build` refuses `scripts`
 * and every entry point it cannot find exported (D1, D4), and `pcl registry
 * create` publishes only an entry point of a project that declares any (D5).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 180_000;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(cwd: string, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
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

const SOURCES = {
  'src/review.pcl':
    'persona Helper { intent: "h" }\nexport persona Reviewer { intent: "Review code" }\n',
  'src/panel.pcl':
    'persona A { intent: "a" }\npersona B { intent: "b" }\nexport team Panel {\n  members: [A, B]\n  merge: append\n}\n',
  'src/draft.pcl': 'export persona Draft { intent: "not exposed" }\n',
};

/** A project with the three files and `manifest` merged into its pcl.json. */
function project(manifest: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-entry-'));
  mkdirSync(join(dir, 'src'));
  for (const [path, text] of Object.entries(SOURCES)) {
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0', ...manifest })
  );
  return dir;
}

describe('pcl build and the manifest', () => {
  it(
    'refuses scripts, which PCL never runs',
    async () => {
      const run = await cli(
        project({ scripts: { test: 'vitest run' } }),
        'build'
      );
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        'pcl.json declares "scripts", which PCL never runs: move them to package.json'
      );
    },
    TIMEOUT
  );

  it(
    'refuses a file pattern where a declaration name belongs',
    async () => {
      const run = await cli(project({ personas: ['src/*.pcl'] }), 'build');
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        'Invalid personas entry "src/*.pcl": list the name of an exported persona, not a file or a pattern'
      );
    },
    TIMEOUT
  );

  it(
    'refuses a name it does not build, one of another kind, one not exported, and a main it does not build',
    async () => {
      const run = await cli(
        project({
          main: 'src/missing.pcl',
          personas: ['Ghost', 'Panel', 'Helper'],
        }),
        'build'
      );
      expect(run.code).toBe(1);
      for (const line of [
        'main "src/missing.pcl" is not a file pcl build builds',
        'personas lists "Ghost", which no file pcl build builds declares',
        'personas lists "Panel", which src/panel.pcl declares as a team, not a persona',
        'personas lists "Helper", which src/review.pcl does not export: write export persona Helper',
      ]) {
        expect(run.stderr).toContain(line);
      }
    },
    TIMEOUT
  );

  it(
    'builds when every entry point is an exported declaration of its kind',
    async () => {
      const run = await cli(
        project({
          main: 'src/review.pcl',
          personas: ['Reviewer'],
          teams: ['Panel'],
        }),
        'build'
      );
      expect(run.code, run.stderr).toBe(0);
    },
    TIMEOUT
  );
});

describe('pcl registry create and the entry points', () => {
  const manifest = { main: 'src/review.pcl', teams: ['Panel'] };

  it(
    'refuses to publish a declaration the package does not expose',
    async () => {
      const dir = project(manifest);
      const run = await cli(
        dir,
        'registry',
        'create',
        'src/draft.pcl',
        '--dry-run'
      );
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        'Draft is not an entry point of the package probe: add "Draft" to personas in pcl.json, or publish its main file'
      );
    },
    TIMEOUT
  );

  it(
    'publishes a listed declaration and the main file',
    async () => {
      const dir = project(manifest);
      for (const file of ['src/panel.pcl', 'src/review.pcl']) {
        const run = await cli(dir, 'registry', 'create', file, '--dry-run');
        expect(run.code, run.stderr).toBe(0);
      }
    },
    TIMEOUT
  );

  it(
    'publishes anything from a project that declares no entry point',
    async () => {
      const run = await cli(
        project({}),
        'registry',
        'create',
        'src/draft.pcl',
        '--dry-run'
      );
      expect(run.code, run.stderr).toBe(0);
    },
    TIMEOUT
  );
});
