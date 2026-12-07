/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl check` and `pcl gen` across an import (ADR-037 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Through the real CLI: an error in an imported file is reported against that
 * file; a structured target carries what the entry imports and re-reads as
 * itself; the prompt target emits the entry's own personas.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

function cli(
  cwd: string,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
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
        done({ code, stdout, stderr });
      }
    );
  });
}

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-cli-import-'));
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  mkdirSync(join(project, 'lib'));
  writeFileSync(
    join(project, 'lib', 'roles.pcl'),
    'export persona Critic { intent: "Find the weak argument" }\n'
  );
  writeFileSync(
    join(project, 'main.pcl'),
    'import { Critic } from "./lib/roles.pcl"\n' +
      'persona Auditor { intent: "Review the diff" }\n' +
      'team Review { members: [Auditor, Critic] }\n'
  );
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe('pcl check and pcl gen with imports', () => {
  it(
    'checks the entry and what it imports',
    async () => {
      const passed = await cli(project, 'check', 'main.pcl');
      expect(passed.code).toBe(0);

      writeFileSync(
        join(project, 'lib', 'roles.pcl'),
        'export persona Critic { intent: "x" }\nteam Broken { members: [Ghost] }\n'
      );
      const failed = await cli(project, 'check', 'main.pcl');
      expect(failed.code).toBe(1);
      // Reported against the imported file, with its own line.
      expect(failed.stderr).toContain('error[E_TYPE_002]');
      expect(failed.stderr).toContain(`${join('lib', 'roles.pcl')}:2:`);
      expect(failed.stderr).toContain('error[E_SEMANTIC_116]');
    },
    TIMEOUT
  );

  it(
    'emits the imported declarations in a structured target, which reads back as itself',
    async () => {
      const first = await cli(project, 'gen', 'main.pcl', '-t', 'yaml');
      expect(first.stderr).toBe('');
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('Critic:');

      writeFileSync(join(project, 'loaded.yaml'), first.stdout);
      const check = await cli(project, 'check', 'loaded.yaml');
      expect(check.code).toBe(0);
      const second = await cli(project, 'gen', 'loaded.yaml', '-t', 'yaml');
      expect(second.stdout).toBe(first.stdout);
    },
    TIMEOUT
  );

  it(
    "emits the entry's own personas in the prompt target, and an imported one by name",
    async () => {
      const own = await cli(project, 'gen', 'main.pcl');
      expect(own.code).toBe(0);
      expect(own.stdout).toContain('Review the diff');
      expect(own.stdout).not.toContain('Find the weak argument');

      const imported = await cli(
        project,
        'gen',
        'main.pcl',
        '--persona',
        'Critic'
      );
      expect(imported.code).toBe(0);
      expect(imported.stdout).toContain('Find the weak argument');
    },
    TIMEOUT
  );
});
