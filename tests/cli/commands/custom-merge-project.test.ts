/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: custom(Name)` in a real project, from `pcl check` to `pcl run`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-028 reuses ADR-026's machinery rather than adding a second one: the same
 * folder, the same resolver, the same loaders, the same handler map. This suite
 * holds the seams on a real directory — the analyzer asks the project (D3),
 * `pcl run` loads exactly the strategy the file names and calls the author's
 * module or process with the answers (D4), and `pcl eval` checks the file
 * exists and never runs it (D11).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Program } from '../../../src/ast';
import { declaredMergeStrategyNames } from '../../../src/capabilities';
import { checkCommand } from '../../../src/cli/commands/check';
import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { openProjectCapabilities } from '../../../src/cli/utils/project-capabilities';
import { runEvalCase } from '../../../src/eval/harness';
import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import { parse } from '../../../src/parser';

const SOURCE = `persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
team Panel {
  members: [Analyst, Critic]
  merge: custom(Synthesize)
}
workflow Review {
  steps: Panel
}
`;

const SCRIPT: Script = {
  Analyst: [{ content: 'analysis' }],
  Critic: [{ content: 'critique' }],
};

/** A strategy module that records its calls, and its import, in `marker`. */
const MODULE = (marker: string) => `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(marker)}, 'imported\\n');
export default async function synthesize(input, context) {
  appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ input, caller: context.persona }) + '\\n');
  return {
    content: input.responses.map((r) => r.member + ': ' + r.content).join(' | '),
    attribution: input.responses.map((r) => r.member),
  };
}
`;

/** The same strategy as a process speaking ADR-026 D6's stdio protocol. */
const SCRIPT_FILE = `
let raw = '';
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(raw);
  const input = request.arguments;
  process.stdout.write(JSON.stringify({
    ok: true,
    result: {
      content: 'process merged ' + input.responses.length + ' for ' + request.persona,
      attribution: [input.responses[0].member],
    },
  }));
});
`;

describe('a custom merge in a project', () => {
  let project: string;
  let marker: string;
  let stderr: string[];
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-merge-'));
    marker = join(project, 'calls.log');
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({ name: 'review', version: '1.0.0' })
    );
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'review.pcl'), SOURCE);
    stderr = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.join(' '));
    });
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(project, { recursive: true, force: true });
  });

  const implement = (): void => {
    mkdirSync(join(project, 'capabilities'), { recursive: true });
    writeFileSync(
      join(project, 'capabilities', 'Synthesize.mjs'),
      MODULE(marker)
    );
  };

  const implementAsProcess = (): void => {
    mkdirSync(join(project, 'capabilities', 'bin'), { recursive: true });
    writeFileSync(
      join(project, 'capabilities', 'bin', 'synthesize.cjs'),
      SCRIPT_FILE
    );
    writeFileSync(
      join(project, 'capabilities', 'Synthesize.cap.json'),
      JSON.stringify({ run: [process.execPath, 'bin/synthesize.cjs'] })
    );
  };

  const calls = (): string[] =>
    existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];

  const run = async () => {
    const provider = new ScriptedProvider({ script: SCRIPT });
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCommand(
      join(project, 'src', 'review.pcl'),
      { input: 'review this' },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: project,
        createProvider: () => provider,
        signal: new AbortController().signal,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      }
    );
    return { code, out, err, provider };
  };

  describe('pcl check (D3)', () => {
    it('fails with E_SEMANTIC_080 naming the files to create', () => {
      expect(checkCommand(join(project, 'src', 'review.pcl'))).toBe(1);
      const text = stderr.join('\n');
      expect(text).toContain('E_SEMANTIC_080');
      expect(text).toContain(join(project, 'capabilities', 'Synthesize.ts'));
    });

    it('passes once the project implements it, without importing it', () => {
      implement();
      expect(checkCommand(join(project, 'src', 'review.pcl'))).toBe(0);
      expect(calls()).toEqual([]);
    });
  });

  describe('pcl run (D4)', () => {
    it("calls the project's module with the answers, in declaration order", async () => {
      implement();
      const { code, out, err } = await run();

      expect(code).toBe(RUN_EXIT.OK);
      expect(out).toEqual(['Analyst: analysis | Critic: critique']);
      // The audit line names the strategy and the outcome, never an answer.
      expect(
        err.some((line) =>
          /merge strategy "Synthesize": merged \(2 responses/.test(line)
        )
      ).toBe(true);
      expect(err.join(' ')).not.toContain('analysis');

      const [imported, call, ...rest] = calls();
      expect(imported).toBe('imported');
      expect(rest).toEqual([]);
      const recorded = JSON.parse(call!);
      expect(recorded.caller).toBe('Panel');
      expect(recorded.input).toEqual({
        team: 'Panel',
        strategy: 'Synthesize',
        responses: [
          {
            member: 'Analyst',
            content: 'analysis',
            // A scripted provider stamps nothing: null, never a number
            // nobody produced (ADR-052).
            confidence: null,
            confidenceSource: null,
          },
          {
            member: 'Critic',
            content: 'critique',
            // A scripted provider stamps nothing: null, never a number
            // nobody produced (ADR-052).
            confidence: null,
            confidenceSource: null,
          },
        ],
        absent: [],
      });
    });

    it('runs a strategy written as a process, through the stdio protocol', async () => {
      implementAsProcess();
      const { code, out } = await run();
      expect(code).toBe(RUN_EXIT.OK);
      expect(out).toEqual(['process merged 2 for Panel']);
    });

    it('stops before any model call when the strategy is missing', async () => {
      const { code, provider } = await run();
      expect(code).toBe(RUN_EXIT.FAILED);
      expect(provider.requests).toEqual([]);
      expect(stderr.join('\n')).toContain('E_SEMANTIC_080');
    });

    it('fails the run when the strategy returns something else than the contract', async () => {
      mkdirSync(join(project, 'capabilities'));
      writeFileSync(
        join(project, 'capabilities', 'Synthesize.mjs'),
        'export default async () => ({ content: "x", attribution: ["Nobody"] });\n'
      );
      const { code, out } = await run();
      expect(code).not.toBe(RUN_EXIT.OK);
      // No answer at all rather than another mode's answer.
      expect(out).toEqual([]);
    });
  });

  describe('what pcl run loads', () => {
    const programOf = (source: string): Program => {
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse');
      return parsed.value.program;
    };

    it('names the strategies a program uses, inside modules too', () => {
      expect(
        declaredMergeStrategyNames(
          programOf(
            `${SOURCE}module M {\n persona X { intent: "x" }\n team U { members: [X] merge: custom(Other) }\n}\n`
          )
        )
      ).toEqual(['Other', 'Synthesize']);
    });

    it('loads the strategy and nothing nobody named', async () => {
      implement();
      writeFileSync(
        join(project, 'capabilities', 'Unused.mjs'),
        `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(marker)}, 'unused imported\\n');\nexport default async () => ({});\n`
      );
      const opened = await openProjectCapabilities({
        from: join(project, 'src'),
        program: programOf(SOURCE),
        log: () => {},
      });
      expect(
        'capabilities' in opened && [...opened.capabilities.keys()]
      ).toEqual(['Synthesize']);
      expect(calls()).toEqual(['imported']);
    });
  });

  describe('pcl eval (D11)', () => {
    const evalCase = (projectDir?: string) => ({
      name: 'review',
      source: SOURCE,
      sourceName: 'review.pcl',
      ...(projectDir ? { projectDir } : {}),
      workflow: 'Review',
      input: 'review this',
      script: SCRIPT,
      capabilities: {
        Synthesize: [
          { result: { content: 'scripted merge', attribution: ['Critic'] } },
        ],
      },
      expect: {
        status: 'completed' as const,
        output: { equals: 'scripted merge' },
        eventCounts: { 'team:custom-merge': 1 },
      },
    });

    it('replays the scripted result and never imports the module', async () => {
      implement();
      const result = await runEvalCase(evalCase(join(project, 'src')));
      expect(result.failures).toEqual([]);
      expect(result.passed).toBe(true);
      expect(calls()).toEqual([]);
    });

    it('is reproducible', async () => {
      implement();
      const [a, b] = await Promise.all([
        runEvalCase(evalCase(join(project, 'src'))),
        runEvalCase(evalCase(join(project, 'src'))),
      ]);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    });

    it('fails a replay whose scripted merge is not the contract', async () => {
      implement();
      const result = await runEvalCase({
        ...evalCase(join(project, 'src')),
        capabilities: {
          Synthesize: [{ result: { content: 'x', attribution: [] } }],
        },
        expect: { status: 'failed' as const, errorCode: 'TEAM_MERGE' },
      });
      expect(result.failures).toEqual([]);
      expect(result.passed).toBe(true);
    });

    it('is invalid when the project does not implement it', async () => {
      const result = await runEvalCase(evalCase(join(project, 'src')));
      expect(result.passed).toBe(false);
      expect(result.failures.join('\n')).toContain(
        '"Synthesize" has no implementation in this project'
      );
    });
  });
});
