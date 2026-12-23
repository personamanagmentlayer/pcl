/**
 * `pcl registry export` and `pcl registry import` move a JSON-file registry
 * through a file, with the options the help names.
 *
 * Both sub-commands handed `resolve()` an `undefined` registry path, because
 * nothing on the command line set it: they failed on every invocation, and
 * `--compress`, `--merge` and the others the help showed in its examples were
 * never read either. The registry file is now `--db`, or the configured
 * JSON-file backend.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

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
        done({ code, out: `${stdout}${stderr}` });
      }
    );
  });
}

async function registryWithOnePersona(file: string): Promise<void> {
  const backend = new JSONFileBackend({ filePath: file });
  await backend.connect();
  await backend.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'Auditor', version: '1.0.0', tags: [] },
    source: 'persona Auditor { intent: "audit" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  });
  await backend.disconnect();
}

async function names(file: string): Promise<string[]> {
  const backend = new JSONFileBackend({ filePath: file });
  await backend.connect();
  const found = await backend.find({});
  await backend.disconnect();
  if (!found.ok) throw new Error(found.error.message);
  return found.value.map((artifact) => artifact.metadata.name);
}

describe('pcl registry export / import', () => {
  it(
    'exports a JSON-file registry named by --db, and imports it into another',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-io-'));
      await registryWithOnePersona(join(dir, 'source.json'));

      const exported = await cli(
        dir,
        'registry',
        'export',
        'backup.json',
        '--db',
        'source.json',
        '--pretty'
      );
      expect(exported.code, exported.out).toBe(0);
      const backup = readFileSync(join(dir, 'backup.json'), 'utf8');
      expect(backup).toContain('Auditor');
      expect(backup).toContain('\n  '); // --pretty reached the writer

      const imported = await cli(
        dir,
        'registry',
        'import',
        'backup.json',
        '--db',
        'target.json'
      );
      expect(imported.code, imported.out).toBe(0);
      expect(await names(join(dir, 'target.json'))).toEqual(['Auditor']);
    },
    TIMEOUT
  );

  it(
    'compresses with --compress and reads it back with --compressed',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-io-'));
      await registryWithOnePersona(join(dir, 'source.json'));

      const exported = await cli(
        dir,
        'registry',
        'export',
        'backup.gz',
        '--db',
        'source.json',
        '--compress'
      );
      expect(exported.code, exported.out).toBe(0);
      const raw = readFileSync(join(dir, 'backup.gz'));
      expect(gunzipSync(raw).toString('utf8')).toContain('Auditor');

      const imported = await cli(
        dir,
        'registry',
        'import',
        'backup.gz',
        '--db',
        'target.json',
        '--compressed'
      );
      expect(imported.code, imported.out).toBe(0);
      expect(await names(join(dir, 'target.json'))).toEqual(['Auditor']);
    },
    TIMEOUT
  );

  it(
    'refuses --db with --backend, before touching any file',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-io-'));
      const run = await cli(
        dir,
        'registry',
        'export',
        'backup.json',
        '--db',
        'source.json',
        '--backend',
        'default'
      );
      expect(run.code).toBe(2);
      expect(run.out).toContain(
        '--db and --backend both name the registry file'
      );
      expect(existsSync(join(dir, 'backup.json'))).toBe(false);
    },
    TIMEOUT
  );
});
