/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI - Run Command Tests
 * `pcl run` compiles a file and executes a workflow with a provider from the
 * environment, verifiers from a host configuration, and meaningful exit codes.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseTierModels,
  RUN_EXIT,
  runCommand,
  selectProvider,
  type RunDependencies,
} from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import type { AIProvider, GenerationRequest } from '../../../src/runtime';

const PERSONAS = `
persona Writer { intent: "Write" }
persona Critic { intent: "Critique" }
persona Formatter {
  intent: "Format"
  tier: fast
}
`;

describe('pcl run', () => {
  let dir: string;
  let stdout: string[];
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-run-'));
    stdout = [];
    stderr = [];
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    // Compiler diagnostics are printed directly to the console.
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(' '));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: string): string => {
    const file = join(dir, name);
    writeFileSync(file, content);
    return file;
  };

  const deps = (
    script: Script,
    overrides: Partial<RunDependencies> = {}
  ): RunDependencies & { provider: ScriptedProvider; created: unknown[] } => {
    const provider = new ScriptedProvider({ script });
    const created: unknown[] = [];
    return {
      env: { ANTHROPIC_API_KEY: 'test-key' },
      cwd: dir,
      createProvider: (name, config) => {
        created.push({ name, ...config });
        return provider;
      },
      signal: new AbortController().signal,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      provider,
      created,
      ...overrides,
    };
  };

  const DRAFT = `${PERSONAS}workflow Draft {\n  steps: Writer -> Critic\n}\n`;

  it('runs the only workflow, prints its output on stdout and progress on stderr', async () => {
    const file = write('draft.pcl', DRAFT);
    const d = deps({
      Writer: [{ content: 'draft' }],
      Critic: [{ content: 'approved' }],
    });

    expect(await runCommand(file, { input: 'write a haiku' }, d)).toBe(
      RUN_EXIT.OK
    );

    expect(stdout).toEqual(['approved']);
    expect(stderr.join('\n')).toContain('Workflow "Draft" completed');
    expect(d.provider.requests[0].prompt).toBe('write a haiku');
    expect(d.created).toEqual([
      { name: 'anthropic', apiKey: 'test-key', model: undefined },
    ]);
  });

  it('prints a JSON result without progress', async () => {
    const file = write('draft.pcl', DRAFT);
    const d = deps({
      Writer: [{ content: 'draft' }],
      Critic: [{ content: 'approved' }],
    });

    expect(await runCommand(file, { json: true }, d)).toBe(RUN_EXIT.OK);

    const result = JSON.parse(stdout.join('\n'));
    expect(result).toMatchObject({
      workflow: 'Draft',
      status: 'completed',
      output: 'approved',
      errorCode: null,
      runId: expect.stringMatching(/^run-/),
    });
    expect(result.tokens.total).toBeGreaterThan(0);
    expect(stderr).toEqual([]);
  });

  it('requires --workflow when the file declares several workflows', async () => {
    const file = write(
      'many.pcl',
      `${DRAFT}workflow Review {\n  steps: Critic\n}\n`
    );

    expect(await runCommand(file, {}, deps({}))).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain(
      'choose one with --workflow (Draft, Review)'
    );

    stderr.length = 0;
    expect(await runCommand(file, { workflow: 'Ghost' }, deps({}))).toBe(
      RUN_EXIT.USAGE
    );
    expect(stderr.join('\n')).toContain(
      'Workflow "Ghost" is not declared; available: Draft, Review'
    );

    const d = deps({ Critic: [{ content: 'reviewed' }] });
    expect(await runCommand(file, { workflow: 'Review' }, d)).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['reviewed']);
  });

  it('refuses a file without workflows', async () => {
    const file = write('personas.pcl', PERSONAS);
    expect(await runCommand(file, {}, deps({}))).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('declares no workflow');
  });

  it('fails on compile errors without calling a provider', async () => {
    const file = write(
      'broken.pcl',
      `${PERSONAS}workflow W {\n  steps: Writer <-> Critic\n}\n`
    );
    const d = deps({});

    expect(await runCommand(file, {}, d)).toBe(RUN_EXIT.FAILED);
    expect(stderr.join('\n')).toContain('E_SEMANTIC_011');
    expect(d.created).toEqual([]);
  });

  it('fails on warnings with --strict', async () => {
    const file = write(
      'warn.pcl',
      `persona Writer {\n  intent: "Write"\n  temperature: 0.1 + 0.1\n}\nworkflow W {\n  steps: Writer\n}\n`
    );
    expect(await runCommand(file, { strict: true }, deps({}))).toBe(
      RUN_EXIT.FAILED
    );
    expect(stderr.join('\n')).toContain('E_SEMANTIC_021');
  });

  it('--strict does not fail on E_SEMANTIC_168 (composing a standard-library skill)', async () => {
    write('pcl.json', JSON.stringify({ name: 'p', version: '1.0.0' }));
    const file = write(
      'stdlib-skill.pcl',
      'skill X from "python-expert"\n' +
        'persona Writer requires(X) { intent: "w" }\n' +
        'workflow W { steps: Writer }\n'
    );

    const code = await runCommand(
      file,
      { strict: true },
      deps({ Writer: [{ content: 'ok' }] })
    );

    expect(stderr.join('\n')).toContain('warning[E_SEMANTIC_168]');
    expect(code).toBe(RUN_EXIT.OK);
  });

  /**
   * One diagnostic, rendered once.
   *
   * `run` passed `sourceCode` to `analyze`, which made the analyzer build a
   * source excerpt *into the diagnostic's message* — and the CLI renderer then
   * rendered the span again. Every warning came out twice, in two different
   * layouts, while `pcl check` (which never passed `sourceCode`) printed it
   * once. Asserting `toContain('E_SEMANTIC_021')` could not see it: the code
   * header came from the CLI and appeared once either way. What doubled was
   * the location line and its caret gutter, so that is what is counted.
   */
  it('renders a diagnostic once, not once per renderer', async () => {
    const file = write(
      'once.pcl',
      `persona Writer {\n  intent: "Write"\n  temperature: 0.1 + 0.1\n}\nworkflow W {\n  steps: Writer\n}\n`
    );

    await runCommand(file, {}, deps({ Writer: [{ content: 'ok' }] }));

    const out = stderr.join('\n');
    expect(out).toContain('E_SEMANTIC_021');
    expect(out.match(/once\.pcl:\d+:\d+/g) ?? []).toHaveLength(1);

    // Marker *lines*, not caret characters: the CLI draws one caret per column
    // of the span, so a single diagnostic legitimately prints `^^^^^^^^^^`.
    // Both renderers emitted exactly one such line, which is why counting
    // lines separates them and counting carets does not.
    const markerLines = out
      .split('\n')
      .filter((line) => /^\s*\|\s+\^+\s*$/.test(line));
    expect(markerLines).toHaveLength(1);
  });

  it('reads the provider key from the environment only', async () => {
    const file = write('draft.pcl', DRAFT);

    const none = deps({}, { env: {} });
    expect(await runCommand(file, {}, none)).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain(
      'set ANTHROPIC_API_KEY or OPENAI_API_KEY'
    );
    expect(none.created).toEqual([]);

    const openai = deps(
      { Writer: [{ content: 'd' }], Critic: [{ content: 'ok' }] },
      { env: { OPENAI_API_KEY: 'sk-openai' } }
    );
    expect(await runCommand(file, { model: 'gpt-5' }, openai)).toBe(
      RUN_EXIT.OK
    );
    expect(openai.created).toEqual([
      { name: 'openai', apiKey: 'sk-openai', model: 'gpt-5' },
    ]);
  });

  it('validates the provider selection', () => {
    expect(() => selectProvider('openai', { ANTHROPIC_API_KEY: 'k' })).toThrow(
      'requires the OPENAI_API_KEY environment variable'
    );
    expect(() => selectProvider('watsonx', {})).toThrow('Unknown provider');
    expect(() => selectProvider('mistral', {})).toThrow(
      'requires the MISTRAL_API_KEY environment variable'
    );
    expect(
      selectProvider(undefined, { ANTHROPIC_API_KEY: ' ', OPENAI_API_KEY: 'k' })
    ).toBe('openai');
  });

  it('maps tiers to models', async () => {
    const file = write(
      'tier.pcl',
      `${PERSONAS}workflow Pretty {\n  steps: Formatter\n}\n`
    );
    const d = deps({ Formatter: [{ content: 'formatted' }] });

    expect(
      await runCommand(file, { tiers: ['fast=claude-haiku-4-5'] }, d)
    ).toBe(RUN_EXIT.OK);
    expect(d.provider.requests[0].model).toBe('claude-haiku-4-5');
  });

  it('reports an unmapped tier as a configuration error', async () => {
    const file = write(
      'tier.pcl',
      `${PERSONAS}workflow Pretty {\n  steps: Formatter\n}\n`
    );
    expect(
      await runCommand(file, {}, deps({ Formatter: [{ content: 'x' }] }))
    ).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain("tier 'fast'");
  });

  it.each([['fast'], ['turbo=model'], ['fast=']])(
    'rejects the tier mapping %s',
    (mapping) => {
      expect(() => parseTierModels([mapping])).toThrow();
    }
  );

  it('rejects a duplicate tier mapping', () => {
    expect(() => parseTierModels(['fast=a', 'fast=b'])).toThrow(
      'mapped more than once'
    );
  });

  it('fails a run whose model calls fail', async () => {
    const file = write('draft.pcl', DRAFT);
    const d = deps({ Writer: [{ error: 'overloaded' }] });

    expect(await runCommand(file, {}, d)).toBe(RUN_EXIT.FAILED);
    expect(stdout).toEqual([]);
    expect(stderr.join('\n')).toContain(
      '✗ Workflow "Draft" failed (PROVIDER_INVOCATION)'
    );
  });

  it('reads the input from a file and refuses conflicting input options', async () => {
    const file = write('draft.pcl', DRAFT);
    write('task.txt', 'from a file');
    const d = deps({ Writer: [{ content: 'd' }], Critic: [{ content: 'ok' }] });

    expect(await runCommand(file, { inputFile: 'task.txt' }, d)).toBe(
      RUN_EXIT.OK
    );
    expect(d.provider.requests[0].prompt).toBe('from a file');

    expect(
      await runCommand(file, { input: 'a', inputFile: 'task.txt' }, deps({}))
    ).toBe(RUN_EXIT.USAGE);
    expect(await runCommand(file, { inputFile: 'missing.txt' }, deps({}))).toBe(
      RUN_EXIT.USAGE
    );
  });

  it('refuses a missing file or workspace', async () => {
    expect(await runCommand(join(dir, 'missing.pcl'), {}, deps({}))).toBe(
      RUN_EXIT.USAGE
    );
    const file = write('draft.pcl', DRAFT);
    expect(await runCommand(file, { workspace: 'nope' }, deps({}))).toBe(
      RUN_EXIT.USAGE
    );
  });

  describe('verifiers', () => {
    const GATED = `${PERSONAS}workflow Gated {\n  gates { tests: "node.check" }\n  steps: Writer -> gate(tests) -> Critic\n}\n`;

    const config = (exitCode: number, extra: Record<string, unknown> = {}) =>
      write(
        'verifiers.json',
        JSON.stringify({
          verifiers: [
            {
              id: 'node.check',
              type: 'process',
              command: process.execPath,
              args: ['-e', `process.exit(${exitCode})`],
              timeoutMs: 20_000,
              ...extra,
            },
          ],
        })
      );

    it('runs gates with verifiers from the configuration file', async () => {
      const file = write('gated.pcl', GATED);
      const d = deps({
        Writer: [{ content: 'patch' }],
        Critic: [{ content: 'approved' }],
      });

      expect(await runCommand(file, { verifiers: [config(0)] }, d)).toBe(
        RUN_EXIT.OK
      );
      expect(stdout).toEqual(['approved']);
      expect(stderr.join('\n')).toContain('Gate "tests" (node.check) pass');
    }, 30_000);

    it('fails the run when a gate fails', async () => {
      const file = write('gated.pcl', GATED);
      const d = deps({ Writer: [{ content: 'patch' }] });

      expect(await runCommand(file, { verifiers: [config(3)] }, d)).toBe(
        RUN_EXIT.FAILED
      );
      expect(stderr.join('\n')).toContain('(GATE_FAILED)');
    }, 30_000);

    it('refuses a run whose verifier is not configured', async () => {
      const file = write('gated.pcl', GATED);
      const d = deps({ Writer: [{ content: 'patch' }] });

      expect(await runCommand(file, {}, d)).toBe(RUN_EXIT.USAGE);
      expect(stderr.join('\n')).toContain('"node.check"');
      expect(d.provider.requests).toEqual([]);
    });

    it.each([
      ['an unknown key', { shell: true }],
      ['a batch file command', { command: 'npm.cmd' }],
    ])('rejects a configuration with %s', async (_, extra) => {
      const file = write('gated.pcl', GATED);
      expect(
        await runCommand(file, { verifiers: [config(0, extra)] }, deps({}))
      ).toBe(RUN_EXIT.USAGE);
      expect(stderr.join('\n')).toContain('Invalid verifier configuration');
    });
  });

  describe('builtin verifiers (--verifiers <id>=builtin[:<args>])', () => {
    const GATED_SECRETS = `${PERSONAS}workflow Gated {\n  gates { secrets: "output.no-secrets" }\n  steps: Writer -> gate(secrets) -> Critic\n}\n`;
    const GATED_TOOLS = `${PERSONAS}workflow Gated {\n  gates { tools: "output.tool-allowlist" }\n  steps: Writer -> gate(tools)\n}\n`;

    it('registers output.no-secrets with no configuration file', async () => {
      const file = write('gated-secrets.pcl', GATED_SECRETS);
      const d = deps({
        Writer: [{ content: 'clean output' }],
        Critic: [{ content: 'approved' }],
      });

      expect(
        await runCommand(file, { verifiers: ['output.no-secrets=builtin'] }, d)
      ).toBe(RUN_EXIT.OK);
      expect(stdout).toEqual(['approved']);
    }, 30_000);

    it('fails the gate when the output carries a credential shape', async () => {
      const file = write('gated-secrets.pcl', GATED_SECRETS);
      const d = deps({
        Writer: [
          { content: 'sk-ant-abcdefghijklmnopqrstuvwxyz0123456789ABCD' },
        ],
      });

      expect(
        await runCommand(file, { verifiers: ['output.no-secrets=builtin'] }, d)
      ).toBe(RUN_EXIT.FAILED);
      expect(stderr.join('\n')).toContain('(GATE_FAILED)');
    }, 30_000);

    it('rejects output.no-secrets=builtin given an argument', async () => {
      const file = write('gated-secrets.pcl', GATED_SECRETS);
      expect(
        await runCommand(
          file,
          { verifiers: ['output.no-secrets=builtin:x'] },
          deps({})
        )
      ).toBe(RUN_EXIT.USAGE);
      expect(stderr.join('\n')).toContain('takes no arguments');
    });

    it('registers output.tool-allowlist from a bare comma list (the allowlist)', async () => {
      const file = write('gated-tools.pcl', GATED_TOOLS);
      const d = deps({ Writer: [{ content: '[[tool:ReadFile]] done' }] });

      expect(
        await runCommand(
          file,
          { verifiers: ['output.tool-allowlist=builtin:ReadFile,WriteFile'] },
          d
        )
      ).toBe(RUN_EXIT.OK);
    }, 30_000);

    it('fails output.tool-allowlist when the output announces a denied tool', async () => {
      const file = write('gated-tools.pcl', GATED_TOOLS);
      const d = deps({ Writer: [{ content: '[[tool:Deploy]] done' }] });

      expect(
        await runCommand(
          file,
          {
            verifiers: [
              'output.tool-allowlist=builtin:allow=ReadFile;deny=Deploy',
            ],
          },
          d
        )
      ).toBe(RUN_EXIT.FAILED);
      expect(stderr.join('\n')).toContain('(GATE_FAILED)');
    }, 30_000);

    it('rejects an unknown builtin id', async () => {
      const file = write('gated-secrets.pcl', GATED_SECRETS);
      expect(
        await runCommand(
          file,
          { verifiers: ['typescript.test=builtin'] },
          deps({})
        )
      ).toBe(RUN_EXIT.USAGE);
      expect(stderr.join('\n')).toContain('is not a builtin verifier');
    });

    it('merges a builtin verifier with a JSON-configured one, across repeats', async () => {
      const GATED_BOTH = `${PERSONAS}workflow Gated {\n  gates { secrets: "output.no-secrets"\n    tests: "node.check" }\n  steps: Writer -> gate(secrets, tests) -> Critic\n}\n`;
      const file = write('gated-both.pcl', GATED_BOTH);
      const configFile = write(
        'verifiers.json',
        JSON.stringify({
          verifiers: [
            {
              id: 'node.check',
              type: 'process',
              command: process.execPath,
              args: ['-e', 'process.exit(0)'],
            },
          ],
        })
      );
      const d = deps({
        Writer: [{ content: 'clean output' }],
        Critic: [{ content: 'approved' }],
      });

      expect(
        await runCommand(
          file,
          { verifiers: ['output.no-secrets=builtin', configFile] },
          d
        )
      ).toBe(RUN_EXIT.OK);
    }, 30_000);

    it('refuses two sources that register the same verifier id', async () => {
      const file = write('gated-secrets.pcl', GATED_SECRETS);
      const configFile = write(
        'verifiers-conflict.json',
        JSON.stringify({
          verifiers: [
            {
              id: 'output.no-secrets',
              type: 'process',
              command: process.execPath,
              args: ['-e', 'process.exit(0)'],
            },
          ],
        })
      );

      expect(
        await runCommand(
          file,
          { verifiers: ['output.no-secrets=builtin', configFile] },
          deps({})
        )
      ).toBe(RUN_EXIT.USAGE);
      expect(stderr.join('\n')).toContain('already registered');
    });
  });

  it('exits with 130 when cancelled', async () => {
    const file = write('draft.pcl', DRAFT);
    const controller = new AbortController();
    const slow: AIProvider = {
      name: 'slow',
      capabilities: {
        streaming: false,
        toolCalling: false,
        vision: false,
        maxTokens: 1,
        // A realistic window: this double exists to hang until it is aborted,
        // and 1 was a don't-care. Since `buildRequest` fits a request to the
        // provider's advertised window, a 1-token window is refused before the
        // timeout can fire — correctly, but it would test the wrong thing.
        maxContextWindow: 200_000,
        models: [],
      },
      countTokens: () => 1,
      generateResponse: (request: GenerationRequest) =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new Error('aborted'))
          );
        }),
      async *streamResponse() {
        yield { content: '', done: true };
      },
    };
    setTimeout(() => controller.abort(), 20);

    const code = await runCommand(
      file,
      { json: true },
      {
        ...deps({}),
        createProvider: () => slow,
        signal: controller.signal,
      }
    );

    expect(code).toBe(RUN_EXIT.CANCELLED);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      status: 'cancelled',
      errorCode: 'WORKFLOW_CANCELLED',
    });
  });

  it('keeps relative process verifier directories relative to the configuration', async () => {
    mkdirSync(join(dir, 'tools'));
    const file = write(
      'gated.pcl',
      `${PERSONAS}workflow Gated {\n  gates { tests: "node.check" }\n  steps: gate(tests)\n}\n`
    );
    const configFile = write(
      'verifiers.json',
      JSON.stringify({
        verifiers: [
          {
            id: 'node.check',
            type: 'process',
            command: process.execPath,
            args: [
              '-e',
              "process.exit(require('path').basename(process.cwd()) === 'tools' ? 0 : 1)",
            ],
            cwd: 'tools',
          },
        ],
      })
    );

    expect(
      await runCommand(file, { verifiers: [configFile], input: 'x' }, deps({}))
    ).toBe(RUN_EXIT.OK);
  }, 30_000);
});
