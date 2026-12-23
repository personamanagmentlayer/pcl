/**
 * `registry list --sort/--order`, `registry search --field` and
 * `registry info --artifact-version` reach the registry.
 *
 * The handlers implemented all three — a sort field and order, the fields a
 * query is matched against, a version of the artefact — and nothing on the
 * command line could set them. `--field` also reached nothing past the
 * handler: the registry's fallback search ignored it.
 *
 * Each test runs the real command line in a temporary project (a `pcl.json`
 * marks it) whose local configuration names a JSON-file registry. The home
 * directory is left alone: pointed elsewhere, the real one became an ordinary
 * ancestor and its `~/.pcl` was taken for a project.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { ArtifactType } from '../../../src/registry/interfaces';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

interface Run {
  code: number;
  out: string;
}

function cli(dir: string, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: dir, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, out: `${stdout}${stderr}` });
      }
    );
  });
}

/** A configured JSON-file registry holding alpha, beta and gamma. */
async function registry(): Promise<{
  dir: string;
  ids: Record<string, string>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-query-'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  const file = join(dir, 'registry.json');
  const init = await cli(
    dir,
    'registry',
    'init',
    '--backend',
    'json-file',
    '--db',
    file,
    '--scope',
    'local'
  );
  expect(init.code, init.out).toBe(0);

  const backend = new JSONFileBackend({ filePath: file });
  await backend.connect();
  const ids: Record<string, string> = {};
  for (const [name, description] of [
    ['gamma', 'Pairs well with beta'],
    ['alpha', 'The first one'],
    ['beta', 'The second one'],
  ] as const) {
    const created = await backend.create({
      type: ArtifactType.PERSONA,
      metadata: { name, version: '1.0.0', tags: [], description },
      source: `persona ${name} { intent: "x" }`,
      stats: { downloads: 0, stars: 0, views: 0 },
      // Published: search covers published artifacts only (ADR-074).
      published: true,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    ids[name] = created.value.id;
  }
  await backend.disconnect();
  return { dir, ids };
}

const order = (out: string, names: readonly string[]): number[] =>
  names.map((name) => out.indexOf(name));

describe('registry query options reach the registry', () => {
  it(
    'list sorts by the field and in the order asked',
    async () => {
      const { dir } = await registry();

      const ascending = await cli(
        dir,
        'registry',
        'list',
        '--sort',
        'name',
        '--order',
        'asc'
      );
      expect(ascending.code, ascending.out).toBe(0);
      const [a, b, c] = order(ascending.out, ['alpha', 'beta', 'gamma']);
      expect(a).toBeGreaterThan(-1);
      expect(a).toBeLessThan(b!);
      expect(b).toBeLessThan(c!);

      const descending = await cli(
        dir,
        'registry',
        'list',
        '--sort',
        'name',
        '--order',
        'desc'
      );
      const [a2, b2, c2] = order(descending.out, ['alpha', 'beta', 'gamma']);
      expect(c2).toBeLessThan(b2!);
      expect(b2).toBeLessThan(a2!);
    },
    TIMEOUT
  );

  it(
    'search matches only the fields named by --field',
    async () => {
      const { dir } = await registry();

      // "beta" is gamma's description and beta's name.
      const everywhere = await cli(dir, 'registry', 'search', 'beta');
      expect(everywhere.code, everywhere.out).toBe(0);
      expect(everywhere.out).toContain('gamma');

      const byName = await cli(
        dir,
        'registry',
        'search',
        'beta',
        '--field',
        'name'
      );
      expect(byName.code, byName.out).toBe(0);
      expect(byName.out).toContain('beta');
      expect(byName.out).not.toContain('gamma');
    },
    TIMEOUT
  );

  it(
    'info looks up the version given by --artifact-version',
    async () => {
      const { dir, ids } = await registry();

      const missing = await cli(
        dir,
        'registry',
        'info',
        ids.alpha!,
        '--artifact-version',
        '9.9.9'
      );
      expect(missing.code).toBe(1);
      expect(missing.out).toContain('Version not found: 9.9.9');

      // `--version` is pcl's own, and stands alone.
      const global = await cli(
        dir,
        'registry',
        'info',
        ids.alpha!,
        '--version',
        '1.0.0'
      );
      expect(global.code).toBe(2);
      expect(global.out).toContain('--artifact-version');
    },
    TIMEOUT
  );
});
