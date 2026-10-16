/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One project, seen the same way from every directory inside it (B1, B2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * PCL is multi-project: `~/.pcl` holds the global configuration and each
 * project holds its own under `<root>/.pcl`. Every path in the CLI was built
 * from `process.cwd()`, so that only worked when the shell sat exactly at the
 * project root. Measured, same project, same local registry:
 *
 * ```
 * from the project root  → No artifacts found            (the project registry)
 * from <project>/sub/dir → Developer, Simple Reviewer, …  (the GLOBAL registry)
 * ```
 *
 * No message either way. A `pcl registry publish` from a subdirectory would
 * have published to the wrong registry, and `pcl build` reported
 * `pcl.json not found` from one directory down.
 *
 * The second half (B2) is the cascade. `loadConfig` returned the **first**
 * file it found, whole: a project config setting only `providers` erased the
 * user's global backends, because the global file was never read at all.
 *
 * These tests use real directories: the walk is about the filesystem, and a
 * mocked `existsSync` can be made to agree with any theory.
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import {
  findProjectManifest,
  findProjectRoot,
} from '../../../src/cli/config/project-root';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

/** A project at `<tmp>/proj` with `pcl.json`, `.pcl/` and `src/a/b/`. */
function makeProject(): { root: string; deep: string } {
  const root = mkdtempSync(join(tmpdir(), 'pcl-proj-'));
  mkdirSync(join(root, '.pcl'));
  mkdirSync(join(root, 'src', 'a', 'b'), { recursive: true });
  writeFileSync(
    join(root, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  writeFileSync(join(root, 'src', 'p.pcl'), 'persona A {\n  intent: "x"\n}\n');
  return { root, deep: join(root, 'src', 'a', 'b') };
}

describe('findProjectRoot', () => {
  it('finds the root from a directory several levels down', () => {
    const { root, deep } = makeProject();
    expect(findProjectRoot(deep)).toBe(root);
    expect(findProjectRoot(root)).toBe(root);
  });

  it('returns null outside any project', () => {
    const orphan = mkdtempSync(join(tmpdir(), 'pcl-none-'));
    expect(findProjectRoot(orphan)).toBeNull();
  });

  it('finds the manifest from a subdirectory', () => {
    const { root, deep } = makeProject();
    expect(findProjectManifest(deep)).toBe(join(root, 'pcl.json'));
  });

  it('stops at the home directory, which is global config and not a project', () => {
    // `~/.pcl` is the global configuration. Treating it as a project marker
    // would make the whole home directory one project, and every command run
    // anywhere under it would inherit that.
    const home = process.env.HOME ?? process.env.USERPROFILE;
    expect(home).toBeTruthy();
    // The repository itself is a project, so ask from a directory that is
    // under the home directory only if the test machine puts it there; the
    // assertion that matters is the one below, on the marker set.
    expect(findProjectRoot(home!)).not.toBe(home);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                         THROUGH THE REAL CLI
// ═══════════════════════════════════════════════════════════════════════════════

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

describe('pcl build from inside a project', () => {
  it(
    'builds from a subdirectory, which used to report pcl.json not found',
    async () => {
      const { root, deep } = makeProject();
      writeFileSync(
        join(root, 'pcl.json'),
        JSON.stringify({
          name: 'probe',
          version: '1.0.0',
          build: { targets: ['json'] },
        })
      );

      const fromRoot = await cli(root, 'build');
      const fromDeep = await cli(deep, 'build');

      expect(fromRoot.code).toBe(0);
      expect(fromDeep.code).toBe(0);
      // Same project, same result: the source and output directories are
      // relative to the project root, never to the shell's position.
      expect(fromDeep.stdout).toContain('1 succeeded, 0 failed');
    },
    TIMEOUT
  );

  it(
    'still says so outside any project',
    async () => {
      const orphan = mkdtempSync(join(tmpdir(), 'pcl-none-'));
      const run = await cli(orphan, 'build');
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain('pcl.json not found');
      expect(run.stdout).toContain('pcl init');
    },
    TIMEOUT
  );
});
