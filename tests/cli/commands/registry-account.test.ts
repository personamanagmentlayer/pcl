/**
 * `pcl registry account list|delete` through the real command line
 * (ADR-065), over a JSON-file registry in a temporary project: the store an
 * HTTP server serving that backend authenticates against.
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

/** A project whose registry holds ada (owning one draft) and bob. */
async function project(): Promise<{ dir: string; draftId: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-account-'));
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

  // Written as the HTTP server writes them: same backend, same file.
  const backend = new JSONFileBackend({
    filePath: join(dir, 'registry.json'),
  });
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  for (const [id, username] of [
    ['user_ada', 'ada'],
    ['user_bob', 'bob'],
  ]) {
    const created = await backend.createAccount({
      id,
      username,
      email: `${username}@example.test`,
      passwordHash: HASH,
      roles: ['user'],
    });
    if (!created.ok) throw new Error(created.error.message);
  }
  const draft = await backend.create({
    type: ArtifactType.PERSONA,
    metadata: {
      name: 'Ada Draft',
      slug: 'ada-draft',
      version: '1.0.0',
      tags: [],
    },
    source: 'persona AdaDraft {}',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    access: { owner: 'user_ada', editors: [], viewers: [] },
  });
  if (!draft.ok) throw new Error(draft.error.message);
  await backend.disconnect();
  return { dir, draftId: draft.value.id };
}

describe('pcl registry account', () => {
  it(
    'lists accounts without a password hash, and erases one only with a target for what it owns',
    async () => {
      const { dir, draftId } = await project();

      const list = await cli(
        dir,
        'registry',
        'account',
        'list',
        '--format',
        'json'
      );
      expect(list.code, list.stderr).toBe(0);
      const accounts = JSON.parse(list.stdout) as Record<string, unknown>[];
      expect(accounts.map((a) => a.username)).toEqual(['ada', 'bob']);
      expect(list.stdout).not.toContain('passwordHash');
      expect(list.stdout).not.toContain(HASH);

      const refused = await cli(
        dir,
        'registry',
        'account',
        'delete',
        'user_ada',
        '--force'
      );
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('owns 1 artifact');

      const deleted = await cli(
        dir,
        'registry',
        'account',
        'delete',
        'user_ada',
        '--reassign-to',
        'user_bob',
        '--force'
      );
      expect(deleted.code, deleted.stderr).toBe(0);
      expect(deleted.stdout).toContain('Deleted account user_ada');
      expect(deleted.stdout).toContain('1 artifact(s) reassigned to user_bob');

      const after = await cli(
        dir,
        'registry',
        'account',
        'list',
        '--format',
        'json'
      );
      expect(
        (JSON.parse(after.stdout) as { username: string }[]).map(
          (a) => a.username
        )
      ).toEqual(['bob']);
      const info = await cli(
        dir,
        'registry',
        'info',
        draftId,
        '--format',
        'json'
      );
      expect(JSON.parse(info.stdout).access.owner).toBe('user_bob');
    },
    TIMEOUT
  );

  it(
    'refuses an unknown action, a missing id and options of the other action',
    async () => {
      const { dir } = await project();
      const unknown = await cli(dir, 'registry', 'account', 'purge');
      expect(unknown.code).not.toBe(0);
      expect(unknown.stderr).toContain('Unknown account action "purge"');
      const noId = await cli(dir, 'registry', 'account', 'delete');
      expect(noId.code).not.toBe(0);
      expect(noId.stderr).toContain('No account id specified');
      const mixed = await cli(
        dir,
        'registry',
        'account',
        'list',
        '--reassign-to',
        'user_bob'
      );
      expect(mixed.code).not.toBe(0);
      expect(mixed.stderr).toContain(
        '--reassign-to and --force go with account delete'
      );
    },
    TIMEOUT
  );
});
