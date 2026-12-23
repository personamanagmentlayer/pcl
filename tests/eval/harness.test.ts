/**
 * Evaluation harness: deterministic outcomes, metrics and suite loading.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EvalSuiteError,
  loadEvalSuite,
  parseEvalSuite,
  runEvalCase,
  runEvalSuite,
  type EvalCase,
} from '../../src/eval';

const SOURCE = `
persona Writer {
  intent: "Write"
  tier: fast
  prompt_cache: true
}
persona Critic { intent: "Critique" }

workflow Draft {
  steps: Writer -> Critic -> Writer
}
`;

const baseCase = (overrides: Partial<EvalCase> = {}): EvalCase => ({
  name: 'draft',
  source: SOURCE,
  workflow: 'Draft',
  input: 'Write a haiku about gates',
  script: {
    Writer: [{ content: 'first draft' }, { content: 'final draft' }],
    Critic: [{ content: 'tighten line two' }],
  },
  tierModels: { fast: 'claude-haiku-4-5' },
  pricing: { scripted: { input: 1, output: 2 } },
  expect: {
    status: 'completed',
    output: { equals: 'final draft' },
    invocations: 3,
  },
  ...overrides,
});

describe('runEvalCase', () => {
  it('measures outcome, invocations, tokens with cache and cost', async () => {
    const result = await runEvalCase(baseCase());

    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.metrics.invocationsByPersona).toEqual({
      Critic: 1,
      Writer: 2,
    });
    expect(result.metrics.tokens.cacheWrite).toBeGreaterThan(0);
    expect(result.metrics.tokens.cacheRead).toBe(
      result.metrics.tokens.cacheWrite
    );
    expect(result.metrics.costUsd).toBeGreaterThan(0);
    expect(result.metrics.unpricedModels).toEqual([]);
  });

  it('is reproducible', async () => {
    const [a, b] = await Promise.all([
      runEvalCase(baseCase()),
      runEvalCase(baseCase()),
    ]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('orders a report’s keys by code unit, whatever the machine’s locale (ADR-067 C13)', async () => {
    const result = await runEvalCase({
      name: 'order',
      source: `
persona alpha { intent: "Write" }
persona Beta { intent: "Critique" }
workflow Draft { steps: alpha -> Beta }
`,
      workflow: 'Draft',
      input: 'x',
      script: { alpha: [{ content: 'a' }], Beta: [{ content: 'b' }] },
      expect: { status: 'completed' },
    });

    // Under en-GB `localeCompare` put `alpha` first; code units put `Beta`
    // (0x42) before `alpha` (0x61) on every machine.
    expect(Object.keys(result.metrics.invocationsByPersona)).toEqual([
      'Beta',
      'alpha',
    ]);
  });

  it('reports unmet expectations', async () => {
    const result = await runEvalCase(
      baseCase({
        expect: {
          status: 'failed',
          output: { contains: 'poem' },
          invocations: 2,
          maxTotalTokens: 1,
          eventCounts: { 'workflow:retry': 1 },
        },
      })
    );

    expect(result.passed).toBe(false);
    expect(result.failures).toEqual([
      'status: expected failed, got completed',
      'output: expected to contain "poem", got "final draft"',
      'invocations: expected 2, got 3',
      expect.stringMatching(/^tokens: expected at most 1, got \d+$/),
      'events: expected 1 × workflow:retry, got 0',
    ]);
  });

  it('reports the cost as unknown when a model has no pricing', async () => {
    const result = await runEvalCase(
      baseCase({ pricing: undefined, expect: { maxCostUsd: 1 } })
    );
    expect(result.metrics.costUsd).toBeNull();
    expect(result.metrics.unpricedModels).toEqual(['scripted']);
    expect(result.failures).toEqual([
      'cost: unknown (no pricing for scripted)',
    ]);
  });

  it('prices cached and uncached tokens differently', async () => {
    const cached = await runEvalCase(
      baseCase({
        pricing: {
          scripted: { input: 3, output: 0, cacheRead: 0.3, cacheWrite: 3.75 },
        },
        expect: {},
      })
    );
    const uncached = await runEvalCase(
      baseCase({
        simulatePromptCache: false,
        pricing: { scripted: { input: 3, output: 0 } },
        expect: {},
      })
    );
    expect(cached.metrics.tokens.total).toBe(uncached.metrics.tokens.total);
    expect(cached.metrics.costUsd).not.toBe(uncached.metrics.costUsd);
  });

  it('fails the case on compile errors without running it', async () => {
    const result = await runEvalCase(
      baseCase({ source: 'workflow Draft { steps: Ghost }' })
    );
    expect(result.passed).toBe(false);
    expect(result.metrics.status).toBe('invalid');
    expect(result.failures[0]).toContain('Unknown persona: Ghost');
  });

  it('counts retries without waiting for their delays', async () => {
    const started = Date.now();
    const result = await runEvalCase(
      baseCase({
        source: SOURCE.replace(
          'steps:',
          'retry: { count: 3, delay: 1h, maxDelay: 2h }\n  steps:'
        ),
        script: {
          Writer: [
            { error: 'overloaded' },
            { content: 'first draft' },
            { content: 'final draft' },
          ],
          Critic: [{ content: 'ok' }],
        },
        expect: { status: 'completed' },
      })
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.metrics.retries).toBe(1);
    expect(result.metrics.retryDelayMs).toBeGreaterThan(0);
  });
});

describe('evaluation suites', () => {
  it('runs the example suite', async () => {
    const suite = await loadEvalSuite(
      resolve(__dirname, '../../examples/eval/suite.json')
    );
    const report = await runEvalSuite(suite);

    expect(report.cases.flatMap((c) => c.failures)).toEqual([]);
    expect(report.passed).toBe(report.total);
    expect(report.total).toBe(4);
  });

  describe('loading', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'pcl-eval-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const suiteWith = (entry: Record<string, unknown>) => ({
      name: 's',
      cases: [
        {
          name: 'c',
          workflow: 'W',
          input: '',
          script: {},
          expect: {},
          ...entry,
        },
      ],
    });

    it('rejects unknown keys so a typo cannot disable an expectation', async () => {
      await expect(
        parseEvalSuite(
          suiteWith({ source: 'x', expect: { statuss: 'completed' } }),
          dir
        )
      ).rejects.toThrow(EvalSuiteError);
    });

    it('requires exactly one of file or source', async () => {
      await expect(parseEvalSuite(suiteWith({}), dir)).rejects.toThrow(
        /exactly one/
      );
      await expect(
        parseEvalSuite(suiteWith({ source: 'x', file: 'a.pcl' }), dir)
      ).rejects.toThrow(/exactly one/);
    });

    it.each(['../outside.pcl', '/etc/passwd', 'C:\\Windows\\win.ini'])(
      'refuses the case file %s',
      async (file) => {
        await writeFile(join(tmpdir(), 'outside.pcl'), 'persona X {}');
        await expect(parseEvalSuite(suiteWith({ file }), dir)).rejects.toThrow(
          EvalSuiteError
        );
      }
    );

    it('reads case files inside the suite directory', async () => {
      await writeFile(
        join(dir, 'w.pcl'),
        'persona P { intent: "x" }\nworkflow W { steps: P }'
      );
      const suite = await parseEvalSuite(suiteWith({ file: 'w.pcl' }), dir);
      expect(suite.cases[0].source).toContain('workflow W');
      expect(suite.cases[0].sourceName).toBe('w.pcl');
    });
  });
});
