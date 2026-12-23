/**
 * `pcl registry org show|set` through the real command line (ADR-079): the
 * administrator's hand on who publishes under an `@org/` scope.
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

function cli(
  dir: string,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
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

describe('pcl registry org', () => {
  it(
    'gives an organisation members, shows them, and refuses what is malformed',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-org-'));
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
      expect(init.code, init.stderr).toBe(0);

      const unclaimed = await cli(dir, 'registry', 'org', 'show', '@acme');
      expect(unclaimed.code).toBe(1);
      expect(unclaimed.stderr).toContain('@acme is not claimed');

      const set = await cli(
        dir,
        'registry',
        'org',
        'set',
        '@acme',
        'user_ada',
        'user_bob'
      );
      expect(set.code, set.stderr).toBe(0);
      expect(set.stdout).toContain('@acme has 2 member(s): user_ada, user_bob');

      const shown = await cli(
        dir,
        'registry',
        'org',
        'show',
        'acme',
        '--format',
        'json'
      );
      expect(shown.code, shown.stderr).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({
        name: '@acme',
        members: ['user_ada', 'user_bob'],
      });

      const noMember = await cli(dir, 'registry', 'org', 'set', '@acme');
      expect(noMember.code).not.toBe(0);
      expect(noMember.stderr).toContain('No member specified');
      const repeated = await cli(
        dir,
        'registry',
        'org',
        'set',
        '@acme',
        'user_ada',
        'user_ada'
      );
      expect(repeated.code).toBe(1);
      expect(repeated.stderr).toContain('lists each member once');
      const badName = await cli(dir, 'registry', 'org', 'set', '@Acme', 'x');
      expect(badName.code).toBe(1);
      expect(badName.stderr).toContain('is not an organisation name');
      const unknown = await cli(dir, 'registry', 'org', 'drop', '@acme');
      expect(unknown.code).not.toBe(0);
      expect(unknown.stderr).toContain('Unknown organisation action "drop"');
    },
    TIMEOUT
  );
});
