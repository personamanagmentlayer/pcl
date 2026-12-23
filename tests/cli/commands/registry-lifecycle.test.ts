/**
 * The registry commands end to end, through the real command line, over a
 * JSON-file registry in a temporary project.
 *
 * What each case pins down was measured broken before:
 *
 * - `--format json|yaml` printed status lines on stdout before the document,
 *   so the output did not parse;
 * - `create --publish` displayed "Published: No" after publishing;
 * - no version was ever recorded, so `--artifact-version` found nothing;
 * - `list` showed soft-deleted artefacts unmarked, and a purge by slug of a
 *   soft-deleted artefact answered "not found";
 * - nothing restored a soft-deleted artefact;
 * - an unreadable registry file was reported as "Backend not connected";
 * - `create` published files `pcl check` refuses.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 180_000;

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

function persona(version: string, intent: string): string {
  return `persona Analyst {
  version: "${version}"
  slug: "analyst"
  intent: "${intent}"
}
`;
}

async function project(): Promise<{ dir: string; file: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-life-'));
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
    'registry.json',
    '--scope',
    'local'
  );
  expect(init.code, init.stdout + init.stderr).toBe(0);
  return { dir, file };
}

describe('registry lifecycle through the CLI', () => {
  it(
    'records versions, displays what was published, and keeps json output parseable',
    async () => {
      const { dir } = await project();
      writeFileSync(join(dir, 'v1.pcl'), persona('1.0.0', 'first'));
      writeFileSync(join(dir, 'v2.pcl'), persona('2.0.0', 'second'));

      const created = await cli(
        dir,
        'registry',
        'create',
        'v1.pcl',
        '--publish'
      );
      expect(created.code, created.stderr).toBe(0);
      expect(created.stdout).toMatch(/Published:\s*Yes/);

      const bumpedWithout = await cli(dir, 'registry', 'create', 'v2.pcl');
      expect(bumpedWithout.code).toBe(1);
      expect(bumpedWithout.stderr).toContain('Rerun with --publish');

      const bumped = await cli(
        dir,
        'registry',
        'create',
        'v2.pcl',
        '--publish'
      );
      expect(bumped.code, bumped.stderr).toBe(0);

      const info = await cli(
        dir,
        'registry',
        'info',
        'analyst',
        '--format',
        'json'
      );
      expect(info.code, info.stderr).toBe(0);
      const document = JSON.parse(info.stdout) as {
        metadata: { version: string };
        published: boolean;
        versions: { version: string }[];
      };
      expect(document.metadata.version).toBe('2.0.0');
      expect(document.published).toBe(true);
      expect(document.versions.map((v) => v.version)).toEqual([
        '2.0.0',
        '1.0.0',
      ]);

      const old = await cli(
        dir,
        'registry',
        'info',
        'analyst',
        '--artifact-version',
        '1.0.0',
        '--format',
        'json'
      );
      expect(old.code, old.stderr).toBe(0);
      expect(JSON.parse(old.stdout).source).toContain('first');

      const listed = await cli(dir, 'registry', 'list', '--format', 'json');
      expect(listed.code, listed.stderr).toBe(0);
      expect(JSON.parse(listed.stdout)).toHaveLength(1);

      const yaml = await cli(dir, 'registry', 'list', '--format', 'yaml');
      expect(yaml.code, yaml.stderr).toBe(0);
      expect(yaml.stdout.trimStart().startsWith('-')).toBe(true);

      const searched = await cli(
        dir,
        'registry',
        'search',
        'analyst',
        '--format',
        'json'
      );
      expect(searched.code, searched.stderr).toBe(0);
      expect(JSON.parse(searched.stdout)).toHaveLength(1);
    },
    TIMEOUT
  );

  it(
    'marks, restores and purges a soft-deleted artefact by its slug',
    async () => {
      const { dir } = await project();
      writeFileSync(join(dir, 'a.pcl'), persona('1.0.0', 'x'));
      expect((await cli(dir, 'registry', 'create', 'a.pcl')).code).toBe(0);

      expect(
        (await cli(dir, 'registry', 'delete', 'analyst', '--force')).code
      ).toBe(0);

      const live = await cli(dir, 'registry', 'list', '--format', 'json');
      expect(JSON.parse(live.stdout || '[]')).toEqual([]);
      const all = await cli(dir, 'registry', 'list', '--include-deleted');
      expect(all.code, all.stderr).toBe(0);
      expect(all.stdout).toContain('deleted');

      const restored = await cli(dir, 'registry', 'restore', 'analyst');
      expect(restored.code, restored.stderr).toBe(0);
      const back = await cli(dir, 'registry', 'list', '--format', 'json');
      expect(JSON.parse(back.stdout)).toHaveLength(1);

      expect(
        (await cli(dir, 'registry', 'delete', 'analyst', '--force')).code
      ).toBe(0);
      const purged = await cli(
        dir,
        'registry',
        'delete',
        'analyst',
        '--purge',
        '--force'
      );
      expect(purged.code, purged.stderr).toBe(0);
      expect(purged.stdout).toContain('Permanently deleted');
      const none = await cli(
        dir,
        'registry',
        'list',
        '--include-deleted',
        '--format',
        'json'
      );
      expect(JSON.parse(none.stdout || '[]')).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'refuses to create from a file pcl check refuses, and leaves the registry empty',
    async () => {
      const { dir, file } = await project();
      writeFileSync(
        join(dir, 'bad.pcl'),
        'team Reviewers {\n  members: [Nobody]\n}\n'
      );
      const refused = await cli(dir, 'registry', 'create', 'bad.pcl');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('does not pass pcl check');
      expect(JSON.parse(readFileSync(file, 'utf8')).artifacts).toEqual({});
    },
    TIMEOUT
  );

  // ADR-081 R7.1: a backend that does not connect is reported with a fixed
  // message naming it — never what its driver said, which can carry a
  // connection string or a path.
  it(
    'refuses an unreadable registry file with a fixed message, and nothing of the driver',
    async () => {
      const { dir, file } = await project();
      writeFileSync(file, '{ "artifacts": ');
      const listed = await cli(dir, 'registry', 'list');
      expect(listed.code).toBe(1);
      expect(listed.stderr).toContain('is unreachable: it did not connect');
      expect(listed.stderr).not.toContain('Failed to connect to JSON file');
      expect(listed.stderr).not.toContain(file);
      expect(listed.stderr).not.toContain('Backend not connected');
    },
    TIMEOUT
  );

  it(
    'exports the configured registry and imports it into another file',
    async () => {
      const { dir } = await project();
      writeFileSync(join(dir, 'a.pcl'), persona('1.0.0', 'x'));
      expect(
        (await cli(dir, 'registry', 'create', 'a.pcl', '--publish')).code
      ).toBe(0);

      const exported = await cli(
        dir,
        'registry',
        'export',
        'out.json',
        '--include-versions'
      );
      expect(exported.code, exported.stderr).toBe(0);

      const imported = await cli(
        dir,
        'registry',
        'import',
        'out.json',
        '--db',
        'copy.json'
      );
      expect(imported.code, imported.stderr + imported.stdout).toBe(0);
      const copy = JSON.parse(readFileSync(join(dir, 'copy.json'), 'utf8'));
      const ids = Object.keys(copy.artifacts);
      expect(ids).toHaveLength(1);
      expect(
        copy.versions[ids[0]!].map((v: { version: string }) => v.version)
      ).toEqual(['1.0.0']);
    },
    TIMEOUT
  );
});
