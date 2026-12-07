/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — a workflow export says what it leaves behind
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The workflow writers skipped every property — `version` and `description`,
 * which the registry reads, included — without a word. Literal properties are
 * now written (see `tests/loader/workflow-round-trip.test.ts`); one with no
 * document spelling is named on stderr by `pcl gen`, as a persona's are,
 * against the real CLI.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

function gen(cwd: string, target: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (done) => {
      execFile(
        process.execPath,
        [TSX, CLI, 'gen', 'w.pcl', '-t', target, '--no-color'],
        { cwd, maxBuffer: 8 * 1024 * 1024 },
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
    }
  );
}

describe('pcl gen on a workflow', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-wf-export-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['yaml', 'YAML'],
    ['json', 'JSON'],
  ])(
    'names a property %s has no spelling for, on stderr, and writes the rest',
    async (target, label) => {
      writeFileSync(
        join(dir, 'w.pcl'),
        'persona A { intent: "a" }\nworkflow W {\n  version: "1.0.0"\n  license: String = \"MIT\"\n  steps: A\n}\n'
      );
      const run = await gen(dir, target);
      expect(run.code).toBe(0);
      expect(run.stderr).toContain(
        `workflow W declares property license, which ${label} has no spelling for`
      );
      expect(run.stdout).not.toContain('warning');
      expect(run.stdout).toContain('1.0.0');
      expect(run.stdout).not.toContain('MIT');
    },
    TIMEOUT
  );

  it(
    'says nothing when every property is written',
    async () => {
      writeFileSync(
        join(dir, 'w.pcl'),
        'persona A { intent: "a" }\nworkflow W {\n  version: "1.0.0"\n  steps: A\n}\n'
      );
      const run = await gen(dir, 'yaml');
      expect(run.code).toBe(0);
      expect(run.stderr).not.toContain('warning');
    },
    TIMEOUT
  );
});
