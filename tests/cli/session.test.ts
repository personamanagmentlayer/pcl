/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl <command>` and `pcl repl` (ADR-007 D2, ROADMAP 7.12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Both surfaces are thin wrappers over `Runtime.execute`, and these tests hold
 * them to that: what they add is an exit code and a line of output, and nothing
 * else. The REPL is driven by writing to its stdin, because a REPL nobody has
 * ever run from the outside is a REPL nobody knows works.
 */

import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const PROGRAM = `
persona Auditor { intent: "review a diff" }
persona Critic { intent: "argue the other side" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}
`;

let workspace: string;
let program: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-cli-session-'));
  program = join(workspace, 'team.pcl');
  writeFileSync(program, PROGRAM, 'utf8');
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

/** Runs the CLI and returns its output and exit code, never throwing. */
async function cli(
  ...args: string[]
): Promise<{ output: string; code: number }> {
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      [TSX, CLI, ...args],
      {
        cwd: workspace,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          // A session must not pick up a real key from the environment of
          // whoever runs the suite.
          ANTHROPIC_API_KEY: '',
          OPENAI_API_KEY: '',
          NO_COLOR: '1',
        },
      }
    );
    return { output: `${stdout}${stderr}`, code: 0 };
  } catch (error) {
    const failure = error as {
      stdout?: string;
      stderr?: string;
      code?: number;
    };
    return {
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
      code: failure.code ?? 1,
    };
  }
}

/** Feeds `lines` to `pcl repl` and returns everything it printed. */
function repl(lines: readonly string[], ...args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [TSX, CLI, 'repl', ...args], {
      cwd: workspace,
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        OPENAI_API_KEY: '',
        NO_COLOR: '1',
      },
    });

    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', fail);
    child.on('close', () => done(output));

    for (const line of lines) child.stdin.write(`${line}\n`);
    child.stdin.end();
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              pcl <command>
// ═══════════════════════════════════════════════════════════════════════════════

describe('pcl cmd', () => {
  it('runs a command against a loaded program', async () => {
    const { output, code } = await cli(
      'cmd',
      '/persona status',
      '--file',
      program
    );

    expect(code).toBe(0);
    expect(output).toContain('2 persona(s)');
  }, 60_000);

  it('exits non-zero when the command is refused', async () => {
    const { output, code } = await cli(
      'cmd',
      '/persona +Nobody',
      '--file',
      program
    );

    // A script branches on the exit code rather than grepping the output.
    expect(code).toBe(1);
    expect(output).toContain('Unknown persona: Nobody');
  }, 60_000);

  it('exits 2 when the line does not parse', async () => {
    const { output, code } = await cli('cmd', '/persona frobnicate');

    expect(code).toBe(2);
    expect(output).toContain('Unknown command');
  }, 60_000);

  it('answers --json with the whole result', async () => {
    const { output, code } = await cli(
      'cmd',
      '/persona status',
      '--file',
      program,
      '--json'
    );

    expect(code).toBe(0);
    const parsed: unknown = JSON.parse(output);
    expect(parsed).toMatchObject({ ok: true, changed: false });
  }, 60_000);

  it('refuses a program that does not check, before any command runs', async () => {
    const broken = join(workspace, 'broken.pcl');
    writeFileSync(broken, 'workflow W { steps: Nobody }\n', 'utf8');

    const { output, code } = await cli(
      'cmd',
      '/persona status',
      '--file',
      broken
    );

    expect(code).toBe(2);
    expect(output).not.toContain('persona(s)');
  }, 60_000);

  it('accepts a command as the first argument', async () => {
    // ADR-007 D2 calls this surface `pcl <command>`, and an operator types the
    // command, not a wrapper word.
    const { output, code } = await cli('/persona', 'status', '--file', program);

    expect(code).toBe(0);
    expect(output).toContain('2 persona(s)');
  }, 60_000);
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              pcl repl
// ═══════════════════════════════════════════════════════════════════════════════

describe('pcl repl', () => {
  it('executes commands and marks what changed', async () => {
    const output = await repl(
      ['/persona +Auditor', '/persona +Auditor', '.exit'],
      '--file',
      'team.pcl'
    );

    expect(output).toContain('± activated Auditor');
    // A command that changed nothing must not look like one that did.
    expect(output).toContain('= Auditor was already active');
  }, 60_000);

  it('loads PCL source typed at the prompt', async () => {
    const output = await repl([
      'persona Solo { intent: "work alone" }',
      '/persona status',
      '.exit',
    ]);

    expect(output).toContain('✓ loaded');
    expect(output).toContain('1 persona(s)');
  }, 60_000);

  it('refuses source that does not check, instead of loading it', async () => {
    const output = await repl([
      'workflow W { steps: Nobody }',
      '/persona status',
      '.exit',
    ]);

    expect(output).toContain('✗');
    expect(output).toContain('0 persona(s)');
  }, 60_000);

  it('reports a refusal without ending the session', async () => {
    const output = await repl(
      ['/persona +Nobody', '/persona status', '.exit'],
      '--file',
      'team.pcl'
    );

    expect(output).toContain('✗ Unknown persona: Nobody');
    expect(output).toContain('2 persona(s)');
  }, 60_000);

  it('has a help that names the command language', async () => {
    const output = await repl(['.help', '.exit']);

    expect(output).toContain('/persona help');
    expect(output).toContain('.load');
  }, 60_000);

  it('starts without a provider, and says what is loaded', async () => {
    // Refusing to start a session because no API key is set would make the
    // whole command language unavailable for want of something most of it does
    // not need.
    const output = await repl(['.exit'], '--file', 'team.pcl');

    expect(output).toContain('2 persona(s) loaded');
  }, 60_000);
});
