/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an enum on the wire is its member's NAME (ADR-043 D7, F-U4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-043 D7 (user decision of 2026-12-08) promised that a workflow input
 * typed by an enum names the member, and cited tests and functions as proof.
 * Measured on 2026-12-19: six of the seven functions and every test it cited
 * did not exist, and the engine checked the member's VALUE. These are the
 * tests it should have had, through every entry a run is started by — each
 * refusal naming the enum, never the value, never the members.
 *
 * The enum below gives one member a value different from its name, so a
 * value and a name can never be confused: `Audit` is `"a line-by-line audit"`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEvalCase } from '../../src/eval/harness';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { compile } from '../../src/index';
import { createRuntime } from '../../src/runtime';
import { executeEntry } from '../../src/runtime/entry-execution';

const RIGOR =
  'enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }\n';

/** A persona whose variant the input's member chooses, and a condition on it. */
const SOURCE = `${RIGOR}persona Reviewer {
  param rigor: Rigor = Rigor.Quick
  intent: \`Review with \${rigor}\`
}
persona Archivist { intent: "file it" }
workflow Review {
  input: { code: String, rigor: Rigor }
  steps: Reviewer(rigor: input.rigor) >>> (if input.rigor == Rigor.Audit then Archivist else Archivist)
}
`;

function loaded() {
  const compiled = compile(SOURCE);
  if (!compiled.ok) {
    throw new Error(
      compiled.error.map((e) => `${e.code} ${e.message}`).join('\n')
    );
  }
  const provider = new ScriptedProvider({
    script: { '*': [{ content: 'reviewed' }, { content: 'filed' }] },
  });
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  runtime.load(compiled.value.program);
  return { runtime, provider };
}

interface Refused {
  readonly error: { readonly code: string; readonly message: string };
}

function expectNamesTheEnumOnly(message: string): void {
  expect(message).toContain('"input.rigor" is not a member of Rigor');
  // Never the value sent, never the members.
  expect(message).not.toContain('line-by-line');
  expect(message).not.toContain('Quick');
  expect(message).not.toContain('Audit');
}

describe('runWorkflow', () => {
  it('runs the variant the member name chooses, and the condition holds on the name', async () => {
    const { runtime, provider } = loaded();
    const run = (await runtime.runWorkflow('Review', {
      code: 'x',
      rigor: 'Audit',
    })) as unknown as { error?: unknown };
    expect(run.error).toBeUndefined();
    // The variant the name chose: its system prompt states the member's
    // value, which is text (ADR-042).
    expect(provider.requests[0]!.systemPrompt).toContain(
      'Review with a line-by-line audit'
    );
    expect(provider.requests.map((request) => request.persona)).toEqual([
      expect.stringContaining('Reviewer'),
      'Archivist',
    ]);
  });

  it('refuses the value, naming the enum — never the value, never the members', async () => {
    const { runtime, provider } = loaded();
    const refused = (await runtime.runWorkflow('Review', {
      code: 'x',
      rigor: 'a line-by-line audit',
    })) as unknown as Refused;
    expect(refused.error.code).toBe('WORKFLOW_INPUT_REFUSED');
    expectNamesTheEnumOnly(refused.error.message);
    expect(provider.requests).toEqual([]);
  });

  it('nothing is coerced: a member name in another case is no member', async () => {
    const { runtime } = loaded();
    const refused = (await runtime.runWorkflow('Review', {
      code: 'x',
      rigor: 'audit',
    })) as unknown as Refused;
    expect(refused.error.code).toBe('WORKFLOW_INPUT_REFUSED');
  });
});

describe('executeEntry — what POST /execute and the MCP workflow_run tool call', () => {
  it('runs on a member name, and refuses a value before any model call', async () => {
    const { runtime, provider } = loaded();
    const ran = await executeEntry(runtime, {
      kind: 'workflow',
      name: 'Review',
      input: { code: 'x', rigor: 'Quick' },
    });
    expect(ran.ok).toBe(true);
    const before = provider.requests.length;

    const refused = await executeEntry(runtime, {
      kind: 'workflow',
      name: 'Review',
      input: { code: 'x', rigor: 'a quick pass' },
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).not.toContain('a quick pass');
    expect(provider.requests.length).toBe(before);
  });
});

describe('pcl eval — a case runs the production path', () => {
  it('a case with the member name completes; one with the value is refused', async () => {
    const base = {
      source: SOURCE,
      workflow: 'Review',
      script: { '*': [{ content: 'reviewed' }, { content: 'filed' }] },
    };
    const named = await runEvalCase({
      ...base,
      name: 'by name',
      input: { code: 'x', rigor: 'Audit' },
      expect: { status: 'completed' },
    });
    expect(named.failures).toEqual([]);
    const valued = await runEvalCase({
      ...base,
      name: 'by value',
      input: { code: 'x', rigor: 'a line-by-line audit' },
      expect: { status: 'failed', errorCode: 'WORKFLOW_INPUT_REFUSED' },
    });
    expect(valued.failures).toEqual([]);
    expect(valued.metrics.invocations).toBe(0);
  });
});

describe('pcl run --input', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const CLI = resolve(ROOT, 'src/cli/index.ts');
  const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

  function run(input: string): Promise<{ code: number; output: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-enum-wire-'));
    const file = join(dir, 'review.pcl');
    writeFileSync(file, SOURCE, 'utf8');
    return new Promise((done) => {
      execFile(
        process.execPath,
        [
          TSX,
          CLI,
          'run',
          file,
          '--workflow',
          'Review',
          '--input',
          input,
          '--no-color',
        ],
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

  it('reads an object input as JSON, and refuses a value in it, naming the enum only', async () => {
    // The text was handed to the runtime as a string until 2026-12-19: a
    // workflow taking an object could not be run from the command line.
    const refused = await run(
      JSON.stringify({ code: 'x', rigor: 'a quick pass' })
    );
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain('"input.rigor" is not a member of Rigor');
    expect(refused.output).not.toContain('a quick pass');
  }, 120_000);

  it('refuses a text that is not JSON for a workflow that takes an object', async () => {
    const refused = await run('not json');
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      'takes input { code: String, rigor: Rigor }: --input and --input-file are read as JSON for it'
    );
  }, 120_000);
});
