// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Teams rank on a real confidence, or refuse (ADR-052)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Until ADR-052 every answer carried the constant 0.9, so `merge: majority`
// always tied and picked by order, `merge: weighted` picked the heaviest
// member, and `merge: compare` printed a number nobody produced. Every case
// below runs the real path — `createRuntime`, `load`, `sendToTeam` — with a
// `ScriptedProvider` whose turns carry token log-probabilities, measured by
// the same function a real provider uses.

import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { runEvalCase } from '../../../src/eval';
import { createRuntime, type RuntimeConfig } from '../../../src/runtime';
import { MockProvider } from '../../../src/runtime/providers/mock';
import {
  MEAN_TOKEN_PROBABILITY,
  PROVIDER_ESTIMATE_BASIS,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from '../../../src/runtime/providers/confidence';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
import { describeRuntimeEvent } from '../../../src/runtime/events/summary';
import type { AIProvider } from '../../../src/runtime/providers';
import type { Script } from '../../../src/eval/scripted-provider';
import { parseAnalysed } from '../../helpers/analysed';

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function boot(
  source: string,
  provider: AIProvider,
  config: Partial<RuntimeConfig> = {}
) {
  const runtime = createRuntime(config);
  runtime.setDefaultProvider(provider);
  runtime.load(program(source));
  for (const persona of ['A', 'B', 'C']) {
    if (runtime.getPersona(persona)) runtime.activate(persona);
  }
  return runtime;
}

async function ask(runtime: ReturnType<typeof createRuntime>, team: string) {
  const result = await runtime.sendToTeam(team, 'the question');
  if (!result.ok) throw result.error;
  return result.value;
}

const PERSONAS = `
persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
`;

/** A fallback declaration, so a scripted provider may rank: measurements win. */
const SCRIPTED_FALLBACK: Partial<RuntimeConfig> = {
  confidence: { providers: new Map([['scripted', { value: 0.5 }]]) },
};

// ─────────────────────────────────────────────────────────────────────────────
// (a) a measured confidence, variable
// ─────────────────────────────────────────────────────────────────────────────

describe('(a) a provider with log-probabilities produces a measured, variable confidence', () => {
  it('two answers of the same persona carry two different measured values', async () => {
    const provider = new ScriptedProvider({
      script: {
        A: [
          { content: 'sure', logprobs: [-0.01, -0.03] },
          { content: 'unsure', logprobs: [-1.4, -2.2, -0.9] },
        ],
      },
    });
    const runtime = boot(PERSONAS, provider);
    const persona = runtime.getPersona('A')!;
    const message = (content: string) => ({
      id: content,
      from: 'host',
      to: 'A',
      content,
      metadata: {},
      timestamp: new Date(),
    });

    const sure = await persona.process(message('q1'));
    const unsure = await persona.process(message('q2'));

    expect(sure.confidence).toEqual({
      value: Math.exp((-0.01 - 0.03) / 2),
      source: 'measured',
      basis: MEAN_TOKEN_PROBABILITY,
    });
    expect(unsure.confidence).toEqual({
      value: Math.exp((-1.4 - 2.2 - 0.9) / 3),
      source: 'measured',
      basis: MEAN_TOKEN_PROBABILITY,
    });
    expect(sure.confidence!.value).not.toBe(unsure.confidence!.value);
    expect(sure.confidence!.value).not.toBe(0.9);
  });

  it('a scripted turn whose logprobs are not log-probabilities fails the call', async () => {
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'x', logprobs: [0.3] }] },
    });
    await expect(
      provider.generateResponse({ prompt: 'q', metadata: { persona: 'A' } })
    ).rejects.toThrow(/finite numbers <= 0/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (b) no log-probabilities: the provider's declared estimate
// ─────────────────────────────────────────────────────────────────────────────

describe('(b) a provider without log-probabilities uses its declared estimate', () => {
  it('labelled as an estimate, at the documented value', async () => {
    const runtime = boot(PERSONAS, new MockProvider({ responses: ['hi'] }));
    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence).toEqual({
      value: UNMEASURED_CONFIDENCE_ESTIMATE,
      source: 'estimate',
      basis: PROVIDER_ESTIMATE_BASIS,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (c) a host declaration prevails
// ─────────────────────────────────────────────────────────────────────────────

describe('(c) a value the host declares prevails', () => {
  it('fallback: over the provider estimate', async () => {
    const runtime = boot(PERSONAS, new MockProvider(), {
      confidence: { providers: new Map([['mock', { value: 0.72 }]]) },
    });
    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence).toMatchObject({
      value: 0.72,
      source: 'override',
    });
  });

  it('fallback: never over a measurement', async () => {
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'x', logprobs: [-0.2] }] },
    });
    const runtime = boot(PERSONAS, provider, SCRIPTED_FALLBACK);
    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence).toMatchObject({
      value: Math.exp(-0.2),
      source: 'measured',
    });
  });

  it('force: over a measurement as well', async () => {
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'x', logprobs: [-0.2] }] },
    });
    const runtime = boot(PERSONAS, provider, {
      confidence: {
        providers: new Map([['scripted', { value: 0.11, mode: 'force' }]]),
      },
    });
    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence).toMatchObject({
      value: 0.11,
      source: 'override',
    });
  });

  it('the provider entry wins over all', async () => {
    const runtime = boot(PERSONAS, new MockProvider(), {
      confidence: {
        providers: new Map([['mock', { value: 0.3 }]]),
        all: { value: 0.9, mode: 'force' },
      },
    });
    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence?.value).toBe(0.3);
  });

  it('a malformed declaration is refused when the runtime is created', () => {
    expect(() =>
      createRuntime({ confidence: { all: { value: 1.5 } } })
    ).toThrow(WorkflowConfigurationError);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A declaration is checked where it is used, not only where it was handed over
// ─────────────────────────────────────────────────────────────────────────────

describe('a declaration cannot be changed or bypassed after the check (CWE-367)', () => {
  it("the host's Map edited after createRuntime changes nothing", async () => {
    const declared = new Map<string, { value: number; mode?: 'force' }>([
      ['mock', { value: 0.7 }],
    ]);
    const runtime = boot(PERSONAS, new MockProvider({ responses: ['x'] }), {
      confidence: { providers: declared },
    });
    declared.set('mock', { value: 7, mode: 'force' });
    declared.get('mock')!.value = -3;

    const result = await runtime.send('A', 'q');
    if (!result.ok) throw result.error;
    expect(result.value.confidence).toMatchObject({
      value: 0.7,
      source: 'override',
    });
  });

  it.each([
    ['-3 in force', { all: { value: -3, mode: 'force' as const } }],
    ['NaN', { all: { value: Number.NaN } }],
    ['7 for one provider', { providers: new Map([['mock', { value: 7 }]]) }],
  ])(
    'PersonaInstance.setConfidenceOverrides refuses %s, and the persona keeps no declaration',
    async (_label, overrides) => {
      const runtime = boot(PERSONAS, new MockProvider({ responses: ['x'] }));
      expect(() =>
        runtime.getPersona('A')!.setConfidenceOverrides(overrides)
      ).toThrow(WorkflowConfigurationError);
      const result = await runtime.send('A', 'q');
      if (!result.ok) throw result.error;
      expect(result.value.confidence).toMatchObject({ source: 'estimate' });
    }
  );

  it('a provider declaring an estimate of 1.5 is refused on attach, before any call', () => {
    const provider = new MockProvider({ responses: ['x'] });
    Object.defineProperty(provider, 'capabilities', {
      value: {
        ...provider.capabilities,
        confidence: { measured: null, estimate: 1.5 },
      },
    });
    const generate = vi.spyOn(provider, 'generateResponse');
    expect(() => createRuntime().setDefaultProvider(provider)).toThrow(
      /declares a confidence estimate that is neither a number in \[0, 1\]/
    );
    const loaded = createRuntime();
    loaded.load(program(PERSONAS));
    expect(() => loaded.setPersonaProvider('A', provider)).toThrow(
      WorkflowConfigurationError
    );
    // Refused whole: no persona was given the provider.
    expect(loaded.getPersona('A')!.getProvider()).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('an estimate turned to 1.5 after attach is refused when a ranking team loads', () => {
    const provider = new MockProvider({ responses: ['x'] });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    Object.defineProperty(provider, 'capabilities', {
      value: {
        ...provider.capabilities,
        confidence: { measured: null, estimate: 1.5 },
      },
    });
    expect(() =>
      runtime.load(
        program(`${PERSONAS}team T { members: [A, B] merge: majority }`)
      )
    ).toThrow(/declares a confidence estimate that is neither/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A force declaration leaves a trace, and the audit summary counts origins
// ─────────────────────────────────────────────────────────────────────────────

describe('a force declaration is never silent about what it replaced', () => {
  it('the response records the measurement it overruled, and compare shows it', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: compare }`,
      new ScriptedProvider({
        script: {
          A: [
            { content: 'alone', logprobs: [-0.1] },
            { content: 'from A', logprobs: [-0.1] },
          ],
          B: [{ content: 'from B', logprobs: [-0.1] }],
        },
      }),
      { confidence: { all: { value: 0.2, mode: 'force' } } }
    );
    const answer = await runtime.send('A', 'q');
    if (!answer.ok) throw answer.error;
    expect(answer.value.confidence).toEqual({
      value: 0.2,
      source: 'override',
      basis: 'host override (force), replacing a measurement',
      replaced: { source: 'measured', value: Math.exp(-0.1) },
    });
    const merged = await ask(runtime, 'T');
    expect(merged.content).toContain(
      `_confidence: 0.20 (declared by the host, replacing a measured ${Math.exp(-0.1).toFixed(2)})_`
    );
  });

  it.each(['majority', 'weighted'] as const)(
    'the %s team:merge summary names the winner and counts each origin, never content',
    async (mode) => {
      const team =
        mode === 'majority'
          ? `${PERSONAS}team T { members: [A, B, C] merge: majority }`
          : `${PERSONAS}team T { members: [A, B, C] merge: weighted weights { A: 1 B: 1 C: 1 } }`;
      const runtime = boot(
        team,
        new ScriptedProvider({
          script: {
            A: [{ content: 'secret A', logprobs: [-1.5] }],
            B: [{ content: 'secret B', logprobs: [-0.05] }],
            C: [{ content: 'secret C' }],
          },
        }),
        {
          confidence: {
            providers: new Map([['scripted', { value: 0.5 }]]),
          },
        }
      );
      const summaries: ReturnType<typeof describeRuntimeEvent>[] = [];
      runtime.on((event) => {
        if (event.type === 'team:merge') {
          summaries.push(describeRuntimeEvent(event));
        }
      });
      expect((await ask(runtime, 'T')).content).toBe('secret B');

      expect(summaries).toHaveLength(1);
      const data = summaries[0]!.data;
      expect(data).toMatchObject({
        mergeMode: mode,
        responses: 3,
        winner: runtime.getPersona('B')!.getState().id,
        confidenceSources: {
          measured: 2,
          estimate: 0,
          override: 1,
          aggregate: 0,
          none: 0,
          forcedOverMeasurement: 0,
        },
      });
      expect(JSON.stringify(summaries[0])).not.toContain('secret');
    }
  );

  it('the summary counts a force that overruled a measurement', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: majority }`,
      new ScriptedProvider({
        script: {
          A: [{ content: 'a', logprobs: [-3] }],
          B: [{ content: 'b', logprobs: [-0.01] }],
        },
      }),
      { confidence: { all: { value: 0.5, mode: 'force' } } }
    );
    const summaries: ReturnType<typeof describeRuntimeEvent>[] = [];
    runtime.on((event) => {
      if (event.type === 'team:merge') {
        summaries.push(describeRuntimeEvent(event));
      }
    });
    await ask(runtime, 'T');
    expect(summaries[0]!.data).toMatchObject({
      confidenceSources: { measured: 0, override: 2, forcedOverMeasurement: 2 },
    });
  });

  it('a mode that does not rank on confidence carries no winner nor counts', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: vote }`,
      new ScriptedProvider({
        script: { A: [{ content: 'same' }], B: [{ content: 'same' }] },
      })
    );
    const summaries: ReturnType<typeof describeRuntimeEvent>[] = [];
    runtime.on((event) => {
      if (event.type === 'team:merge') {
        summaries.push(describeRuntimeEvent(event));
      }
    });
    await ask(runtime, 'T');
    expect(summaries[0]!.data).not.toHaveProperty('winner');
    expect(summaries[0]!.data).not.toHaveProperty('confidenceSources');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (d) majority and weighted choose by confidence
// ─────────────────────────────────────────────────────────────────────────────

describe('(d) majority and weighted choose by the confidence, not by position', () => {
  const answers = (a: number[], b: number[], c: number[]): Script => ({
    A: [{ content: 'from A', logprobs: a }],
    B: [{ content: 'from B', logprobs: b }],
    C: [{ content: 'from C', logprobs: c }],
  });

  it('majority picks the most confident member, wherever it is listed', async () => {
    const team = `${PERSONAS}team T { members: [A, B, C] merge: majority }`;

    const middle = boot(
      team,
      new ScriptedProvider({ script: answers([-1.5], [-0.05], [-0.9]) }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(middle, 'T')).content).toBe('from B');

    // The same team, the confidences moved: the answer moves with them.
    const last = boot(
      team,
      new ScriptedProvider({ script: answers([-1.5], [-0.9], [-0.05]) }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(last, 'T')).content).toBe('from C');
  });

  it('majority over a declared conflict order: confidence first, the order only on a tie', async () => {
    const team = `${PERSONAS}team T { members: [A, B, C] merge: majority conflict: A > B > C }`;
    const ranked = boot(
      team,
      new ScriptedProvider({ script: answers([-2], [-1], [-0.1]) }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(ranked, 'T')).content).toBe('from C');

    const tied = boot(
      team,
      new ScriptedProvider({ script: answers([-0.3], [-0.3], [-0.3]) }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(tied, 'T')).content).toBe('from A');
  });

  it('weighted multiplies weight by confidence: a lighter, far surer member wins', async () => {
    const team = `${PERSONAS}team T {
      members: [A, B]
      merge: weighted
      weights { A: 0.8  B: 0.4 }
    }`;
    // A: 0.8 × e^-2 ≈ 0.108; B: 0.4 × e^-0.05 ≈ 0.380.
    const surer = boot(
      team,
      new ScriptedProvider({
        script: {
          A: [{ content: 'from A', logprobs: [-2] }],
          B: [{ content: 'from B', logprobs: [-0.05] }],
        },
      }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(surer, 'T')).content).toBe('from B');

    // Equal confidence: the weight decides.
    const equal = boot(
      team,
      new ScriptedProvider({
        script: {
          A: [{ content: 'from A', logprobs: [-0.2] }],
          B: [{ content: 'from B', logprobs: [-0.2] }],
        },
      }),
      SCRIPTED_FALLBACK
    );
    expect((await ask(equal, 'T')).content).toBe('from A');
  });

  it('a host force declaration ranks the team instead of the measurement', async () => {
    const team = `${PERSONAS}team T { members: [A, B] merge: majority }`;
    const forced = boot(
      team,
      new ScriptedProvider({
        script: {
          A: [{ content: 'from A', logprobs: [-3] }],
          B: [{ content: 'from B', logprobs: [-0.01] }],
        },
      }),
      {
        confidence: {
          providers: new Map([['scripted', { value: 0.5, mode: 'force' }]]),
        },
      }
    );
    // Forced equal: the measurement is ignored and declaration order decides.
    expect((await ask(forced, 'T')).content).toBe('from A');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// (e) no source at all: refused, never invented
// ─────────────────────────────────────────────────────────────────────────────

describe('(e) a member with no source of confidence is refused', () => {
  const MAJORITY = `${PERSONAS}team T { members: [A, B] merge: majority }`;
  const WEIGHTED = `${PERSONAS}team T { members: [A, B] merge: weighted weights { A: 0.5 B: 0.5 } }`;

  it.each([
    ['majority', MAJORITY],
    ['weighted', WEIGHTED],
  ])(
    '%s: the load refuses, naming the member and its provider',
    (_mode, source) => {
      // Scripted logprobs are not a guarantee: a tool call or a turn without
      // them would leave nothing to rank.
      const provider = new ScriptedProvider({
        script: { A: [{ content: 'a', logprobs: [-0.1] }] },
      });
      const runtime = createRuntime();
      runtime.setDefaultProvider(provider);
      expect(() => runtime.load(program(source))).toThrow(
        WorkflowConfigurationError
      );
      expect(() => {
        const again = createRuntime();
        again.setDefaultProvider(provider);
        again.load(program(source));
      }).toThrow(/"A" \(provider "scripted"\), "B" \(provider "scripted"\)/);
      expect(provider.requests).toEqual([]);
    }
  );

  it('a provider declaring no estimate is refused the same way', () => {
    const runtime = createRuntime();
    runtime.setDefaultProvider(new MockProvider({ confidenceEstimate: null }));
    expect(() => runtime.load(program(MAJORITY))).toThrow(
      /ranks members by confidence/
    );
  });

  it('attached after the load: refused before any member is called', async () => {
    const runtime = createRuntime();
    runtime.load(program(MAJORITY));
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'a' }], B: [{ content: 'b' }] },
    });
    runtime.setDefaultProvider(provider);
    runtime.activate('A');
    runtime.activate('B');

    const result = await runtime.sendToTeam('T', 'q');
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBeInstanceOf(
      WorkflowConfigurationError
    );
    expect(provider.requests).toEqual([]);
  });

  it('a mode that does not rank on confidence is not refused', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: vote }`,
      new ScriptedProvider({
        script: { A: [{ content: 'same' }], B: [{ content: 'same' }] },
      })
    );
    expect((await ask(runtime, 'T')).content).toBe('same');
  });

  it('the same team loads once the host declares a value', async () => {
    const runtime = boot(
      MAJORITY,
      new ScriptedProvider({
        script: { A: [{ content: 'a' }], B: [{ content: 'b' }] },
      }),
      { confidence: { all: { value: 0.5 } } }
    );
    expect((await ask(runtime, 'T')).content).toBe('a');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// compare says where each number comes from
// ─────────────────────────────────────────────────────────────────────────────

describe('merge: compare shows each confidence with its origin', () => {
  it('measured, host-declared and not available, never a constant', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: compare }`,
      new ScriptedProvider({
        script: {
          A: [{ content: 'from A', logprobs: [-0.1] }],
          B: [{ content: 'from B' }],
        },
      })
    );
    const merged = await ask(runtime, 'T');
    expect(merged.content).toContain(
      `_confidence: ${Math.exp(-0.1).toFixed(2)} (measured)_`
    );
    expect(merged.content).toContain('_confidence: not available_');
    // The team's own confidence is a mean only when every member has one.
    expect(merged.confidence).toBeNull();
  });

  it('an estimate is labelled as one', async () => {
    const runtime = boot(
      `${PERSONAS}team T { members: [A, B] merge: compare }`,
      new MockProvider({ responses: ['x'] })
    );
    const merged = await ask(runtime, 'T');
    expect(merged.content).toContain(
      '_confidence: 0.50 (estimated, provider default)_'
    );
    expect(merged.confidence).toMatchObject({
      value: 0.5,
      source: 'aggregate',
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// pcl eval replays it
// ─────────────────────────────────────────────────────────────────────────────

describe('an evaluation replays a confidence-ranked team', () => {
  const SOURCE = `${PERSONAS}team T { members: [A, B] merge: majority }
workflow W { steps: T }`;

  it('with scripted logprobs and a declared fallback, the surer member wins', async () => {
    const result = await runEvalCase({
      name: 'majority',
      source: SOURCE,
      workflow: 'W',
      input: 'q',
      script: {
        A: [{ content: 'from A', logprobs: [-1.2] }],
        B: [{ content: 'from B', logprobs: [-0.1] }],
      },
      confidence: { providers: { scripted: { value: 0.5 } } },
      expect: { status: 'completed', output: { equals: 'from B' } },
    });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('without a declaration, the replay is refused rather than ranked on nothing', async () => {
    const result = await runEvalCase({
      name: 'majority',
      source: SOURCE,
      workflow: 'W',
      input: 'q',
      script: {
        A: [{ content: 'from A', logprobs: [-1.2] }],
        B: [{ content: 'from B', logprobs: [-0.1] }],
      },
      expect: { status: 'completed' },
    });
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toMatch(/ranks members by confidence/);
  });
});
