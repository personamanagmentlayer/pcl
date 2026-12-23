/**
 * `pcl registry yank` through the real command line (ADR-065), over a
 * JSON-file registry in a temporary project.
 *
 * A yank withdraws a published version from new installs and from default
 * listings, keeps it readable (`info` shows it, marked), and `--unyank`
 * withdraws the yank.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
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
        done({ code, stdout, stderr });
      }
    );
  });
}

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-yank-'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  const init = await cli(
    dir,
    'registry',
    'init',
    '--backend',
    'json-file',
    '--db',
    'registry.json',
    '--scope',
    'local'
  );
  expect(init.code, init.stdout + init.stderr).toBe(0);
  writeFileSync(
    join(dir, 'analyst.pcl'),
    'persona Analyst {\n  version: "1.0.0"\n  slug: "analyst"\n  intent: "first"\n}\n'
  );
  const created = await cli(
    dir,
    'registry',
    'create',
    'analyst.pcl',
    '--publish'
  );
  expect(created.code, created.stderr).toBe(0);
  return dir;
}

const listed = (run: Run): string[] =>
  (JSON.parse(run.stdout) as { metadata: { slug: string } }[]).map(
    (a) => a.metadata.slug
  );

describe('pcl registry yank', () => {
  it(
    'yanks with a reason, hides from list and search by default, shows in info, and unyanks',
    async () => {
      const dir = await project();

      const yanked = await cli(
        dir,
        'registry',
        'yank',
        'analyst@1.0.0',
        '--reason',
        'breaks its gate'
      );
      expect(yanked.code, yanked.stderr).toBe(0);
      expect(yanked.stdout).toContain('Yanked Analyst@1.0.0: breaks its gate');

      const list = await cli(dir, 'registry', 'list', '--format', 'json');
      expect(list.code, list.stderr).toBe(0);
      expect(listed(list)).toEqual([]);
      const listAll = await cli(
        dir,
        'registry',
        'list',
        '--include-yanked',
        '--format',
        'json'
      );
      expect(listed(listAll)).toEqual(['analyst']);

      const search = await cli(
        dir,
        'registry',
        'search',
        'Analyst',
        '--format',
        'json'
      );
      expect(JSON.parse(search.stdout)).toEqual([]);
      const searchAll = await cli(
        dir,
        'registry',
        'search',
        'Analyst',
        '--include-yanked',
        '--format',
        'json'
      );
      expect(JSON.parse(searchAll.stdout)).toHaveLength(1);

      const info = await cli(
        dir,
        'registry',
        'info',
        'analyst',
        '--format',
        'json'
      );
      expect(JSON.parse(info.stdout).versions[0]).toMatchObject({
        version: '1.0.0',
        yanked: true,
        yankReason: 'breaks its gate',
      });

      const restored = await cli(
        dir,
        'registry',
        'yank',
        'analyst@1.0.0',
        '--unyank'
      );
      expect(restored.code, restored.stderr).toBe(0);
      expect(restored.stdout).toContain('Analyst@1.0.0 is installable again');
      const back = await cli(dir, 'registry', 'list', '--format', 'json');
      expect(listed(back)).toEqual(['analyst']);
    },
    TIMEOUT
  );

  it(
    'refuses a reference with no version, a version not recorded, and --reason with --unyank',
    async () => {
      const dir = await project();

      const noVersion = await cli(dir, 'registry', 'yank', 'analyst');
      expect(noVersion.code).toBe(1);
      expect(noVersion.stderr).toContain('names no version');

      const absent = await cli(dir, 'registry', 'yank', 'analyst@9.9.9');
      expect(absent.code).toBe(1);
      expect(absent.stderr).toContain('is not recorded');

      const both = await cli(
        dir,
        'registry',
        'yank',
        'analyst@1.0.0',
        '--unyank',
        '--reason',
        'x'
      );
      expect(both.code).toBe(1);
      expect(both.stderr).toContain('--reason goes with a yank');
    },
    TIMEOUT
  );
});
