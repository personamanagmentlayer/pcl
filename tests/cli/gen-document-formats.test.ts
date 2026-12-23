/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl gen` reads every input format `pcl check` reads
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl gen persona.yaml` failed with `E_PARSE_001 Unexpected token: COLON`
 * while `pcl check persona.yaml` accepted the same file (measured 2026-10-17):
 * `gen` called the PCL parser on every file, where `check`, `run` and `build`
 * call the format-aware `parseSource` (ADR-006). The formats are the four
 * `docs/reference/PERSONA-FORMATS.md` lists: `.pcl`, `.yaml`/`.yml`, `.json`
 * and `.md`.
 *
 * A written document must also read back as itself, through the real CLI: an
 * export that re-imports with a field lost is silent data loss, and it has
 * happened twice. Hence the fixed point gen → check → gen.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 120_000;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: ROOT, maxBuffer: 8 * 1024 * 1024 },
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

const DIR = mkdtempSync(join(tmpdir(), 'pcl-gen-formats-'));

function write(name: string, text: string): string {
  const file = join(DIR, name);
  writeFileSync(file, text, 'utf-8');
  return file;
}

const AUDITOR = `persona Auditor {
  intent: "Audit the claims in a report"
  tone: formal
  temperature: 0.2
  constraints {
    "cite every number"
  }
}
`;

describe('pcl gen — document inputs', () => {
  it.each(['yaml', 'json'] as const)(
    'reaches a %s fixed point: gen, check, gen',
    async (target) => {
      const pcl = write(`auditor-${target}.pcl`, AUDITOR);

      const first = await cli('gen', pcl, '-t', target);
      expect(first.stderr).toBe('');
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('Auditor');

      const document = write(`auditor.${target}`, first.stdout);
      const check = await cli('check', document);
      expect(check.code).toBe(0);

      const second = await cli('gen', document, '-t', target);
      expect(second.stderr).toBe('');
      expect(second.code).toBe(0);
      expect(second.stdout).toBe(first.stdout);
    },
    TIMEOUT
  );

  it(
    'emits the same prompt from a .yaml as from the .pcl it was written from',
    async () => {
      const pcl = write('auditor-prompt.pcl', AUDITOR);
      const yaml = write(
        'auditor-prompt.yaml',
        (await cli('gen', pcl, '-t', 'yaml')).stdout
      );

      const fromPcl = await cli('gen', pcl);
      const fromYaml = await cli('gen', yaml);
      expect(fromYaml.code).toBe(0);
      expect(fromYaml.stdout).toBe(fromPcl.stdout);
    },
    TIMEOUT
  );

  it(
    'reads a Markdown persona: frontmatter plus a body that is the intent',
    async () => {
      const md = write(
        'reviewer.md',
        '---\nname: Reviewer\ntier: deep\n---\n\nYou review diffs for leaked credentials.\n'
      );

      const run = await cli('gen', md, '-t', 'yaml');
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('Reviewer:');
      expect(run.stdout).toContain('You review diffs for leaked credentials.');
    },
    TIMEOUT
  );

  it(
    'refuses an invalid document with the document code, not a PCL syntax error',
    async () => {
      const yaml = write('broken.yaml', 'personas:\n  Auditor: [unclosed\n');

      const run = await cli('gen', yaml);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('E_PARSE_007');
      expect(run.stderr).not.toContain('E_PARSE_001');
    },
    TIMEOUT
  );
});
