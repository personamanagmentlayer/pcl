/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — asking what a command does may not run it, and an export says
 *           what it leaves behind
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two defects of the same family, both measured against the real CLI.
 *
 * **A2.** `--help` was read only when no command followed it, so
 * `pcl check --help` fell through to the dispatcher with `--help` already
 * consumed and no file. The harmless half was `Error: No file specified`. The
 * dangerous half was `init`, `build` and `install`, which need no file:
 * `pcl init --help` **wrote `pcl.json` and `src/index.pcl` into the current
 * directory**, with no confirmation and no backup. It happened to this
 * repository during a session.
 *
 * **A6.** `PERSONA-FORMATS.md` promised that members with no document
 * spelling are "reported rather than dropped quietly", and
 * `unwritableMembers` was written to do it — but no CLI path ever called it.
 * A `fn` in a persona passed `✓`, vanished from the generated YAML, and the
 * re-import passed `✓` again. These tests are what makes the sentence true.
 */

import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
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
        done({ code, stdout, stderr });
      }
    );
  });
}

function emptyDir(): string {
  return mkdtempSync(join(tmpdir(), 'pcl-cli-'));
}

// ═══════════════════════════════════════════════════════════════════════════════
//                        --help ANSWERS, AND TOUCHES NOTHING
// ═══════════════════════════════════════════════════════════════════════════════

describe('pcl <command> --help', () => {
  it.each(['init', 'build', 'install'])(
    'writes no file for %s, the three commands that need none',
    async (command) => {
      const dir = emptyDir();
      const run = await cli(dir, command, '--help');

      expect(run.code).toBe(0);
      expect(run.stdout).toContain(`Usage: pcl ${command}`);
      // The assertion that matters: asking a tool what it does may never
      // change the disk.
      expect(readdirSync(dir)).toEqual([]);
    },
    TIMEOUT
  );

  it.each([
    ['check', 'Usage: pcl check <file>'],
    ['gen', 'Usage: pcl gen <file>'],
    ['registry', 'Usage: pcl registry <subcommand>'],
    ['skill', 'Usage: pcl skill <subcommand>'],
  ])(
    'prints help for %s instead of a usage error',
    async (command, expected) => {
      const run = await cli(emptyDir(), command, '--help');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain(expected);
      expect(run.stderr).not.toContain('No file specified');
    },
    TIMEOUT
  );

  it(
    'falls back to the general help for an unknown command, and still runs nothing',
    async () => {
      const dir = emptyDir();
      const run = await cli(dir, 'nosuchcommand', '--help');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('Usage: pcl <command>');
      expect(run.stderr).not.toContain('Unknown command');
      expect(readdirSync(dir)).toEqual([]);
    },
    TIMEOUT
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      A DOCUMENT EXPORT NAMES WHAT IT DROPS
// ═══════════════════════════════════════════════════════════════════════════════

describe('pcl gen -t prompt --prompt-style', () => {
  const PERSONA = `persona Assistant {
  intent: "help users"
}
`;

  function withPersona(): string {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-cli-'));
    writeFileSync(join(dir, 'p.pcl'), PERSONA);
    return dir;
  }

  it.each([
    ['claude', '<persona>'],
    ['openai', '# Assistant'],
    ['gemini', 'Context: You are Assistant'],
    ['generic', 'PERSONA CONFIGURATION'],
  ])(
    'renders the %s dialect',
    async (style, marker) => {
      // These four renderings have existed in the library since the prompt
      // target did; the CLI had no flag for them, and the documentation
      // advertised `--provider`, which `gen` never read.
      const run = await cli(
        withPersona(),
        'gen',
        'p.pcl',
        '-t',
        'prompt',
        '--prompt-style',
        style
      );
      expect(run.code).toBe(0);
      expect(run.stdout).toContain(marker);
    },
    TIMEOUT
  );

  it(
    'refuses an unknown style rather than falling back to generic',
    async () => {
      const run = await cli(
        withPersona(),
        'gen',
        'p.pcl',
        '-t',
        'prompt',
        '--prompt-style',
        'bogus'
      );
      // A usage error, refused by the command line before the file is read.
      expect(run.code).toBe(2);
      expect(run.stderr).toContain(
        'does not accept "bogus" for --prompt-style'
      );
      expect(run.stderr).toContain('generic, claude, openai, gemini');
    },
    TIMEOUT
  );
});

describe('pcl gen to a document target', () => {
  // A property the document schema has no key for is still unwritable. (A
  // `fn` was the example once — it is a capability now, carried by every
  // document target — and then a nested persona, which no longer compiles:
  // E_SEMANTIC_126, see the test below.)
  // A property something reads, with a value no document can spell: a
  // template. (An unknown property no longer compiles — E_SEMANTIC_138 — so it
  // can no longer be the example of a loss.)
  // A template has a document spelling since ADR-042 (D8): it is written,
  // not reported. An operator in a workflow property still has none.
  const WITH_METHOD = `const who = "everyone"
persona Assistant {
  intent: "help"
  description: \`for \${who}\`
}
workflow Release {
  version: 1 + 2
  steps: Assistant
}
`;

  function withSource(source: string): string {
    const dir = emptyDir();
    writeFileSync(join(dir, 'p.pcl'), source);
    return dir;
  }

  it.each([
    ['yaml', 'YAML'],
    ['json', 'JSON'],
  ])(
    'reports a member %s has no spelling for',
    async (target, label) => {
      const run = await cli(
        withSource(WITH_METHOD),
        'gen',
        'p.pcl',
        '-t',
        target
      );

      expect(run.code).toBe(0);
      expect(run.stderr).toContain(
        'workflow Release declares property version'
      );
      expect(run.stderr).toContain(`${label} has no spelling for`);
      // The template travels as itself (ADR-042 D8), never reported as lost.
      expect(run.stderr).not.toContain('property description');
      expect(run.stdout).toContain('${who}');
      // On stderr, never stdout: the output is piped into files and tools.
      expect(run.stdout).not.toContain('warning');
    },
    TIMEOUT
  );

  it(
    'refuses a nested persona rather than exporting the outer one without it (E_SEMANTIC_126)',
    async () => {
      // It used to export with a "nested persona Helper" warning: the export
      // was honest, but the source compiled clean and `Helper` existed nowhere
      // — not in the runtime, not in any target. It no longer compiles.
      const run = await cli(
        withSource(
          'persona Assistant {\n  intent: "help"\n  persona Helper {\n    intent: "assist"\n  }\n}\n'
        ),
        'gen',
        'p.pcl',
        '-t',
        'yaml'
      );
      expect(run.code).toBe(1);
      expect(run.stderr + run.stdout).toContain('E_SEMANTIC_126');
      expect(run.stderr + run.stdout).toContain(
        'a persona cannot be declared inside another persona'
      );
      expect(run.stdout).not.toContain('Assistant:');
    },
    TIMEOUT
  );

  it(
    'carries a fn as a capability and its grant, without a warning',
    async () => {
      const dir = withSource(
        'persona Assistant {\n  intent: "help"\n  fn assist(input: String) -> { out: String }\n}\n'
      );
      writeFileSync(join(dir, 'pcl.json'), '{"name":"p","version":"1.0.0"}');
      mkdirSync(join(dir, 'capabilities'));
      writeFileSync(
        join(dir, 'capabilities', 'assist.mjs'),
        'export default async () => ({ out: "x" });\n'
      );

      const run = await cli(dir, 'gen', 'p.pcl', '-t', 'yaml');
      expect(run.code).toBe(0);
      expect(run.stderr).not.toContain('warning');
      expect(run.stdout).toContain('capabilities:\n      - assist');
      expect(run.stdout).toContain(
        '  assist:\n    spelling: fn\n    owner: Assistant\n    input:\n      input: String'
      );
    },
    TIMEOUT
  );

  it(
    'says nothing when the export really is lossless',
    async () => {
      const run = await cli(
        withSource('persona Assistant {\n  intent: "help"\n  tier: fast\n}\n'),
        'gen',
        'p.pcl',
        '-t',
        'yaml'
      );
      expect(run.code).toBe(0);
      expect(run.stderr).not.toContain('warning');
    },
    TIMEOUT
  );
});
