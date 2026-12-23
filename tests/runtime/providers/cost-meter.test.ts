/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — RuntimeConfig.costRegistry is fed by every provider call
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry backing `GET /api/v1/costs` was fed by no production path: the
 * only caller of `CostTracker.record` was a `ProviderRegistry` the runtime
 * never uses. These tests drive the runtime itself — a persona alone, a team,
 * a workflow, a stream, a declared chain and an ensemble — and read what the
 * host's registry holds afterwards: one record per call that reached a
 * concrete provider, under its own name and model, never twice, never a
 * prompt or an answer.
 */

import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import {
  createRuntime,
  type Message,
  type Runtime,
  type RuntimeConfig,
} from '../../../src/runtime';
import type {
  AIProvider,
  GenerationResponse,
} from '../../../src/runtime/providers';
import {
  registryKey,
  UNRECOGNISED_KEY,
  UNSPECIFIED_MODEL,
} from '../../../src/runtime/providers/cost-meter';
import { CostTrackerRegistry } from '../../../src/runtime/providers/cost-tracker';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { TokenBudget } from '../../../src/runtime/token-budget';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
import { parseAnalysed } from '../../helpers/analysed';

function build(
  program: string,
  config: Partial<RuntimeConfig>,
  defaultProvider?: AIProvider
): Runtime {
  const parsed = parseAnalysed(program);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const runtime = createRuntime(config);
  if (defaultProvider) runtime.setDefaultProvider(defaultProvider);
  runtime.load(parsed.value.program);
  for (const persona of runtime.getAllPersonas()) {
    runtime.activate(persona.getState().name);
  }
  return runtime;
}

function message(content: string): Message {
  return {
    id: 'm1',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

/** A provider answering `text` with fixed usage, named `name`. */
function fixed(
  name: string,
  text: string | null,
  /** null: the provider reports no usage at all. */
  usage: GenerationResponse['usage'] | null = {
    promptTokens: 100,
    completionTokens: 10,
    totalTokens: 110,
  },
  metadata?: Record<string, unknown>
): AIProvider {
  const provider = new MockProvider();
  Object.defineProperty(provider, 'name', { value: name });
  vi.spyOn(provider, 'generateResponse').mockImplementation(async () => {
    if (text === null) throw new Error(`${name} is down`);
    return {
      content: text,
      finishReason: 'stop',
      usage: (usage ?? undefined) as GenerationResponse['usage'],
      ...(metadata ? { metadata } : {}),
    };
  });
  return provider;
}

const SECRET = 'PROMPT-TEXT-THAT-MUST-NOT-LEAK';
const ANSWER = 'ANSWER-TEXT-THAT-MUST-NOT-LEAK';

describe('a persona alone', () => {
  it('records each call under provider, model and persona, with its usage and price', async () => {
    const registry = new CostTrackerRegistry();
    const provider = new ScriptedProvider({
      script: {
        Reviewer: [
          {
            content: ANSWER,
            usage: { promptTokens: 1_200, completionTokens: 300 },
          },
          {
            content: 'second',
            usage: { promptTokens: 1_000, completionTokens: 1_000 },
          },
        ],
      },
    });
    const runtime = build(
      `persona Reviewer { intent: "Review" model: "claude-haiku-4-5" }`,
      { costRegistry: registry },
      provider
    );

    expect((await runtime.send('Reviewer', SECRET)).ok).toBe(true);
    expect((await runtime.send('Reviewer', 'again')).ok).toBe(true);

    const stats = registry.getStats();
    expect(stats.global.requestCount).toBe(2);
    expect(stats.global.totalPromptTokens).toBe(2_200);
    expect(stats.global.totalCompletionTokens).toBe(1_300);
    // claude-haiku-4-5: $1 / M input, $5 / M output.
    expect(stats.global.totalCost).toBeCloseTo(0.0022 + 0.0065, 12);
    expect(stats.global.byModel['claude-haiku-4-5']?.requests).toBe(2);
    expect(stats.global.byPersona['Reviewer']?.requests).toBe(2);
    expect(registry.getProviderCost('scripted')).toBeCloseTo(0.0087, 12);
    expect(registry.getModelCost('claude-haiku-4-5')).toBeCloseTo(0.0087, 12);

    // Counters and names only: neither the prompt nor the answer is kept.
    const everything =
      registry.exportJSON() +
      JSON.stringify(registry.getGlobal().getRecords()) +
      registry.getGlobal().exportCSV();
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(ANSWER);
  });

  it('records nothing without a registry, and refuses a registry that is not one', async () => {
    const provider = fixed('p', 'ok');
    const runtime = build(`persona P { intent: "x" }`, {}, provider);
    expect((await runtime.send('P', 'hi')).ok).toBe(true);

    expect(() =>
      createRuntime({
        costRegistry: {} as unknown as CostTrackerRegistry,
      })
    ).toThrow(WorkflowConfigurationError);
  });

  it('does not record a call whose provider failed — no usage was reported', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona P { intent: "x" }`,
      { costRegistry: registry },
      fixed('down', null)
    );
    expect((await runtime.send('P', 'hi')).ok).toBe(false);
    expect(registry.getStats().global.requestCount).toBe(0);
  });

  it('counts a call answered without usage as unmetered, never as free', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona P { intent: "x" }`,
      { costRegistry: registry },
      fixed('silent', 'ok', null)
    );
    expect((await runtime.send('P', 'hi')).ok).toBe(true);

    const stats = registry.getStats().global;
    expect(stats.requestCount).toBe(1);
    expect(stats.unmeteredRequestCount).toBe(1);
    expect(stats.totalTokens).toBe(0);
    expect(registry.getGlobal().getRecords()[0]!.usageReported).toBe(false);
  });

  it('takes the model the request named, else the one reported, and never stores text as a name', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona Named { intent: "x" model: "mock-1" }
persona Reported { intent: "x" }
persona Echoing { intent: "x" }`,
      { costRegistry: registry }
    );
    runtime
      .getPersona('Named')!
      .setProvider(fixed('p', 'ok', undefined, { model: 'vendor-alias' }));
    runtime
      .getPersona('Reported')!
      .setProvider(fixed('p', 'ok', undefined, { model: 'gpt-4' }));
    runtime
      .getPersona('Echoing')!
      .setProvider(
        fixed('p', 'ok', undefined, { model: `=HYPERLINK("x") ${SECRET}` })
      );

    for (const persona of ['Named', 'Reported', 'Echoing']) {
      const sent = await runtime.send(persona, SECRET);
      expect(sent.ok ? 'ok' : String(sent.error)).toBe('ok');
    }

    const models = Object.keys(registry.getStats().global.byModel).sort();
    expect(models).toEqual(['(unrecognised)', 'gpt-4', 'mock-1'].sort());
    expect(registry.exportJSON()).not.toContain(SECRET);
  });
});

describe('a stream', () => {
  it('records the stream once, on its final chunk', async () => {
    const registry = new CostTrackerRegistry();
    const provider = new ScriptedProvider({
      script: {
        S: [
          {
            content: 'streamed',
            usage: { promptTokens: 40, completionTokens: 2 },
          },
        ],
      },
    });
    const runtime = build(
      `persona S { intent: "x" model: "claude-haiku-4-5" }`,
      { costRegistry: registry },
      provider
    );

    const stream = runtime.getPersona('S')!.processStream(message('hi'));
    for (
      let next = await stream.next();
      next.done !== true;
      next = await stream.next()
    ) {
      if (next.value.done) break;
    }

    const stats = registry.getStats().global;
    expect(stats.requestCount).toBe(1);
    expect(stats.totalTokens).toBe(42);
  });

  it('counts a stream whose provider reports no usage as unmetered', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona S { intent: "x" }`,
      { costRegistry: registry },
      new MockProvider({ responses: ['a b c d e f g h i j k l'] })
    );

    const stream = runtime.getPersona('S')!.processStream(message('hi'));
    for (
      let next = await stream.next();
      next.done !== true;
      next = await stream.next()
    ) {
      if (next.value.done) break;
    }

    const stats = registry.getStats().global;
    expect(stats.requestCount).toBe(1);
    expect(stats.unmeteredRequestCount).toBe(1);
  });
});

describe('a team and a workflow', () => {
  it('records each member call of a team under the member persona', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] }`,
      { costRegistry: registry },
      fixed('p', 'ok')
    );

    expect((await runtime.sendToTeam('T', 'hi')).ok).toBe(true);

    const byPersona = registry.getStats().global.byPersona;
    expect(byPersona['A']?.requests).toBeGreaterThanOrEqual(1);
    expect(byPersona['B']?.requests).toBeGreaterThanOrEqual(1);
    expect(registry.getStats().global.requestCount).toBe(
      (byPersona['A']?.requests ?? 0) + (byPersona['B']?.requests ?? 0)
    );
  });

  it('records each step of a workflow', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: A -> B }`,
      { costRegistry: registry },
      fixed('p', 'ok')
    );

    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(true);

    const byPersona = registry.getStats().global.byPersona;
    expect(byPersona['A']?.requests).toBe(1);
    expect(byPersona['B']?.requests).toBe(1);
    expect(registry.getStats().global.totalTokens).toBe(220);
  });
});

describe('a declared composite', () => {
  it('records the chain member that answered, under its own name — never the chain twice', async () => {
    const registry = new CostTrackerRegistry();
    const runtime = build(
      `persona P { intent: "x" providers { first  second  order: sequential } }`,
      {
        costRegistry: registry,
        providers: new Map([
          ['first', fixed('first', null)],
          ['second', fixed('second', 'ok')],
        ]),
      }
    );

    expect((await runtime.send('P', 'hi')).ok).toBe(true);

    const stats = registry.getStats();
    expect(stats.global.requestCount).toBe(1);
    expect(Object.keys(stats.byProvider)).toEqual(['second']);
  });

  it('records every source of an ensemble, and the budget is charged what they reported', async () => {
    const registry = new CostTrackerRegistry();
    const budget = new TokenBudget({ total: 1_000_000 });
    const runtime = build(
      `persona Gate {
  intent: "approve or reject"
  providers { a: 0.5  b: 0.5  fuse: weighted_vote(approve, reject) }
}`,
      {
        costRegistry: registry,
        sharedBudgets: [budget],
        providers: new Map([
          [
            'a',
            fixed('a', 'approve', {
              promptTokens: 30,
              completionTokens: 1,
              totalTokens: 31,
            }),
          ],
          [
            'b',
            fixed('b', 'approve', {
              promptTokens: 40,
              completionTokens: 2,
              totalTokens: 42,
            }),
          ],
        ]),
      }
    );

    const answer = await runtime.send('Gate', 'decide');
    expect(answer.ok && answer.value.content).toBe('approve');

    const stats = registry.getStats();
    expect(stats.global.requestCount).toBe(2);
    expect(stats.byProvider['a']?.totalTokens).toBe(31);
    expect(stats.byProvider['b']?.totalTokens).toBe(42);
    expect(stats.global.byPersona['Gate']?.requests).toBe(2);
    // The two calls were made: the ensemble reports their sum, where it used
    // to report zero and leave the budget charged nothing.
    expect(budget.spent).toBe(73);
  });
});

describe('one registry shared by several runtimes', () => {
  it('sums what every runtime spent — the HTTP route builds one runtime per request', async () => {
    const registry = new CostTrackerRegistry();
    for (let i = 0; i < 3; i++) {
      const runtime = build(
        `persona P { intent: "x" }`,
        { costRegistry: registry },
        fixed('p', 'ok')
      );
      expect((await runtime.send('P', `caller ${i}`)).ok).toBe(true);
    }
    expect(registry.getStats().global.requestCount).toBe(3);
    expect(registry.getStats().global.totalTokens).toBe(330);
  });
});

describe('registryKey', () => {
  it.each([
    'anthropic',
    'claude-haiku-4-5',
    'anthropic.claude-opus-4-7',
    'models/gemini-1.5-pro',
    'llama3:8b',
    'Review::Judge',
    'Reviewer[lang=fr,tone=dry]',
    'chain(a → b)',
  ])('keeps the identifier %p', (value) => {
    expect(registryKey(value)).toBe(value);
  });

  it.each([
    '',
    ' padded',
    '=HYPERLINK("x")',
    '+1',
    '-1',
    '@SUM(A1)',
    'two\nlines',
    'a"quote',
    'x'.repeat(129),
    42,
    undefined,
  ])('replaces %p', (value) => {
    expect(registryKey(value)).toBe(UNRECOGNISED_KEY);
  });

  it('names an unspecified model as such', () => {
    expect(UNSPECIFIED_MODEL).toBe('(unspecified)');
  });
});
