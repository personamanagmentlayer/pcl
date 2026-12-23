/**
 * `pcl build --watch` rebuilds when a source changes.
 *
 * The option was parsed, documented in `pcl --help` and in
 * docs/BUILD-SYSTEM.md, handed to `buildCommand` — and read by nothing: the
 * command built once and exited. This drives the real command line in a
 * temporary project, changes a source, and reads the rebuilt artefact.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-watch-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(
    join(dir, 'src', 'p.pcl'),
    'persona A {\n  intent: "first"\n}\n'
  );
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({
      name: 'probe',
      version: '1.0.0',
      build: { targets: ['json'] },
    })
  );
  return dir;
}

/** Resolves once `output` has matched `pattern` `count` times. */
function waitFor(
  read: () => string,
  pattern: RegExp,
  count: number
): Promise<void> {
  return new Promise((done, fail) => {
    const started = Date.now();
    const tick = setInterval(() => {
      const seen = read().match(new RegExp(pattern.source, 'g'))?.length ?? 0;
      if (seen >= count) {
        clearInterval(tick);
        done();
      } else if (Date.now() - started > TIMEOUT - 10_000) {
        clearInterval(tick);
        fail(
          new Error(`timed out waiting for ${pattern} x${count}:\n${read()}`)
        );
      }
    }, 100);
  });
}

describe('pcl build --watch', () => {
  it(
    'builds, then rebuilds after a source changes, until stopped',
    async () => {
      const dir = project();
      const child = spawn(
        process.execPath,
        [TSX, CLI, 'build', '--watch', '--no-color'],
        { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let output = '';
      child.stdout.on('data', (chunk) => (output += String(chunk)));
      child.stderr.on('data', (chunk) => (output += String(chunk)));

      try {
        await waitFor(() => output, /Watching /, 1);
        const artefact = join(dir, 'dist', 'p.json');
        expect(readFileSync(artefact, 'utf8')).toContain('first');

        writeFileSync(
          join(dir, 'src', 'p.pcl'),
          'persona A {\n  intent: "second"\n}\n'
        );
        await waitFor(() => output, /Build complete: 1 succeeded, 0 failed/, 2);

        expect(output).toContain('Change detected, rebuilding');
        expect(readFileSync(artefact, 'utf8')).toContain('second');
      } finally {
        child.kill('SIGINT');
      }
    },
    TIMEOUT
  );
});
