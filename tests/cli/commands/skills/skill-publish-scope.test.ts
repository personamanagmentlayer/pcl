/**
 * `pcl skill publish` and organisation ownership (ADR-079), through the real
 * command line over a JSON-file registry: the dependency-confusion fix.
 *
 * - no scope is refused, before anything is read;
 * - a scope whose organisation belongs to another account is refused, naming
 *   the organisation check;
 * - a first publish under an organisation nobody holds claims it for the
 *   publisher (the CLI's principal, `local:<os user>`), a second one under it
 *   succeeds, and another account is refused there.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSONFileBackend } from '../../../../src/registry/backends/json-file';
import { ArtifactType } from '../../../../src/registry/interfaces';
import { RegistryManager } from '../../../../src/registry/manager';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

interface Run {
  readonly code: number;
  readonly out: string;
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
        done({ code, out: stdout + stderr });
      }
    );
  });
}

function skillFile(dir: string, version: string): void {
  writeFileSync(
    join(dir, 'some-skill.md'),
    [
      '---',
      'name: some-skill',
      'description: A skill published under a scope',
      `version: ${version}`,
      '---',
      '',
      '# Some Skill',
      '',
      'Body.',
      '',
    ].join('\n')
  );
}

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-scope-'));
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
  expect(init.code, init.out).toBe(0);
  return dir;
}

async function store(dir: string): Promise<JSONFileBackend> {
  const backend = new JSONFileBackend({
    filePath: join(dir, 'registry.json'),
  });
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  return backend;
}

describe('pcl skill publish under an organisation', () => {
  it(
    'refuses no scope and a foreign organisation, claims its own, publishes again, and keeps others out',
    async () => {
      const dir = await project();
      skillFile(dir, '1.0.0');

      // @acme already belongs to another account.
      const before = await store(dir);
      const acme = await before.claimOrg('acme', 'user_acme_owner');
      expect(acme.ok).toBe(true);
      await before.disconnect();

      const unscoped = await cli(dir, 'skill', 'publish', 'some-skill.md');
      expect(unscoped.code).toBe(1);
      expect(unscoped.out).toContain('no scope');
      expect(unscoped.out).not.toContain('published successfully');

      const foreign = await cli(
        dir,
        'skill',
        'publish',
        'some-skill.md',
        '--package',
        '@acme/tools',
        '--public'
      );
      expect(foreign.code).toBe(1);
      expect(foreign.out).toContain('@acme is not yours');
      expect(foreign.out).toContain('is not a member of organisation @acme');

      const malformed = await cli(
        dir,
        'skill',
        'publish',
        'some-skill.md',
        '--package',
        '@Mine/kit'
      );
      expect(malformed.code).toBe(1);
      expect(malformed.out).toContain('is not a scope');

      const first = await cli(
        dir,
        'skill',
        'publish',
        'some-skill.md',
        '--package',
        '@mine/kit',
        '--public'
      );
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain('Name: @mine/kit/some-skill');
      expect(first.out).toContain(
        'pcl skill install @mine/kit/some-skill@1.0.0'
      );

      skillFile(dir, '1.1.0');
      const second = await cli(
        dir,
        'skill',
        'publish',
        'some-skill.md',
        '--package',
        '@mine/kit',
        '--public'
      );
      expect(second.code, second.out).toBe(0);
      expect(second.out).toContain(
        'Adding version 1.1.0 to @mine/kit/some-skill'
      );

      const after = await store(dir);
      const mine = await after.readOrg('mine');
      expect(mine.ok && mine.value?.members).toEqual([
        `local:${userInfo().username}`,
      ]);
      const stillAcme = await after.readOrg('acme');
      expect(stillAcme.ok && stillAcme.value?.members).toEqual([
        'user_acme_owner',
      ]);

      // A third account, through the registry the HTTP server would serve.
      const third = new RegistryManager({
        backend: after,
        principal: { id: 'user_third' },
      });
      const squatted = await third.create({
        type: ArtifactType.SKILL,
        metadata: { name: '@mine/kit/squatted', version: '1.0.0', tags: [] },
        source: '---\nname: squatted\n---\nBody',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      expect(!squatted.ok && squatted.error.code).toBe('FORBIDDEN');
      await after.disconnect();
    },
    TIMEOUT
  );
});
