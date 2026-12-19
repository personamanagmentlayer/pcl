/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `-o <path>` creates the directories it names
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl gen app.pcl -o out/x.ts` failed with ENOENT when `out/` did not exist,
 * and so did `pcl parse -o` and `pcl fmt -o`. Each now creates the parent
 * directories, as `mkdir -p` would, through the real CLI.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

function cli(...args: string[]): Promise<{ code: number; output: string }> {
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
        done({ code, output: stdout + stderr });
      }
    );
  });
}

const SOURCE = `persona Reviewer {
  intent: "review pull requests"
}
`;

function project(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-output-dirs-'));
  const file = join(dir, 'app.pcl');
  writeFileSync(file, SOURCE, 'utf-8');
  return { dir, file };
}

describe('-o into a directory that does not exist yet', () => {
  it.each([
    ['gen', ['--target', 'typescript'], 'x.ts', 'Reviewer'],
    ['parse', [], 'ast.txt', 'Reviewer'],
    ['fmt', [], 'app.pcl', 'persona Reviewer'],
  ])(
    'pcl %s writes the file, creating its parents',
    async (command, extra, name, expected) => {
      const { dir, file } = project();
      const out = join(dir, 'nested', 'deeper', name);
      expect(existsSync(dirname(out))).toBe(false);
      const run = await cli(command, file, ...extra, '-o', out);
      expect(run.output).not.toContain('ENOENT');
      expect(run.code).toBe(0);
      expect(readFileSync(out, 'utf-8')).toContain(expected);
    },
    TIMEOUT
  );

  it.each([
    ['compile', 'b.json', '"code-review"'],
    ['optimize', 'd.md', 'name: code-review'],
  ])(
    'pcl skill %s writes the file, creating its parents',
    async (command, name, expected) => {
      const { dir } = project();
      const skill = join(dir, 'SKILL.md');
      writeFileSync(
        skill,
        '---\nname: code-review\ndescription: Review pull requests for correctness.\n---\n\nCheck every error path first.\n',
        'utf-8'
      );
      const out = join(dir, 'nested', command, name);
      const run = await cli('skill', command, skill, '-o', out);
      expect(run.output).not.toContain('ENOENT');
      expect(run.code).toBe(0);
      expect(readFileSync(out, 'utf-8')).toContain(expected);
    },
    TIMEOUT
  );
});
