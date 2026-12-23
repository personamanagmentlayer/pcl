/**
 * Several operating-system processes writing one JSON-file registry at once
 * (ADR-057).
 *
 * `json-file-concurrency.test.ts` runs two instances in one process; this
 * runs real child processes, each with its own event loop and its own copy of
 * the file in memory, which is the situation the lock exists for — a CLI
 * command and a server, or two CLI commands, writing the same registry.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const WRITER = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures/json-lock-writer.ts'
);

function writer(
  file: string,
  prefix: string,
  count: number
): Promise<{ code: number; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, WRITER, file, prefix, String(count)],
      { cwd: ROOT, maxBuffer: 4 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stderr });
      }
    );
  });
}

describe('JSONFileBackend written by several processes', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps every write of three processes creating concurrently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-json-processes-'));
    dirs.push(dir);
    const file = join(dir, 'registry.json');
    const perProcess = 20;

    const runs = await Promise.all(
      ['a', 'b', 'c'].map((prefix) => writer(file, prefix, perProcess))
    );
    for (const run of runs) expect(run.code, run.stderr).toBe(0);

    const stored = JSON.parse(readFileSync(file, 'utf8')) as {
      artifacts: Record<string, { metadata: { name: string } }>;
    };
    const names = Object.values(stored.artifacts)
      .map((a) => a.metadata.name)
      .sort();
    expect(names).toHaveLength(3 * perProcess);
    for (const prefix of ['a', 'b', 'c']) {
      for (let i = 0; i < perProcess; i++) {
        expect(names).toContain(`${prefix}-${i}`);
      }
    }
    // No lock, temporary or stale file is left beside the registry.
    expect(readdirSync(dir)).toEqual(['registry.json']);
  }, 180_000);
});
