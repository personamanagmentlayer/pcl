/**
 * `pcl registry audit` reaches its command through the real argv dispatch: a
 * change made by the CLI is listed, and the subcommand never falls through to
 * the registry's `default:` branch (import).
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;
const HASH = '$2b$12$abcdefghijklmnopqrstuuWjQ0hD1jGx7a7d2n6Ff5Pq4k3J2';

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
  const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-audit-'));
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
  const backend = new JSONFileBackend({ filePath: join(dir, 'registry.json') });
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  const created = await backend.createAccount({
    id: 'user_bob',
    username: 'bob',
    email: 'bob@example.test',
    passwordHash: HASH,
    roles: ['user'],
  });
  if (!created.ok) throw new Error(created.error.message);
  await backend.disconnect();
  return dir;
}

describe('pcl registry audit (dispatch)', () => {
  it(
    'lists the deletion the CLI just made, and refuses list-only filters on purge',
    async () => {
      const dir = await project();

      const deleted = await cli(
        dir,
        'registry',
        'account',
        'delete',
        'user_bob',
        '--force'
      );
      expect(deleted.code, deleted.stderr).toBe(0);

      const list = await cli(
        dir,
        'registry',
        'audit',
        'list',
        '--action',
        'account.delete',
        '--format',
        'json'
      );
      expect(list.code, list.stderr).toBe(0);
      const entries = JSON.parse(list.stdout) as Record<string, unknown>[];
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((e) => e.action === 'account.delete')).toBe(true);
      expect(list.stdout).not.toContain(HASH);
      expect(list.stdout).not.toContain('bob@example.test');

      const refused = await cli(
        dir,
        'registry',
        'audit',
        'purge',
        '--artifact',
        'x'
      );
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain(
        '--artifact goes with audit list, not audit purge'
      );
    },
    TIMEOUT
  );
});
