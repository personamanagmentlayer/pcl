// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - What confidence each shipped provider stamps (ADR-052)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Against mocked SDKs: no provider API is reachable from this host. These
// prove what each client reads from the response shape its SDK types, and
// what it sends; not that the live API still answers that way. Gemini and
// Cohere have their confidence cases in their own suites (their mocks live
// there).

import OpenAI from 'openai';
import type {
  AIProvider,
  GenerationChunk,
} from '../../../src/runtime/providers';
import {
  aggregateConfidence,
  assertConfidenceCapability,
  confidenceFromLogprobs,
  confidenceFromMeanLogprob,
  confidenceGuaranteed,
  describeConfidence,
  freezeConfidenceOverrides,
  intersectConfidence,
  MEAN_TOKEN_PROBABILITY,
  PROVIDER_ESTIMATE_BASIS,
  resolveConfidence,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
  type ProviderConfidence,
} from '../../../src/runtime/providers/confidence';
import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { AzureOpenAIProvider } from '../../../src/runtime/providers/azure';
import { BedrockProvider } from '../../../src/runtime/providers/bedrock';
import { DeepSeekProvider } from '../../../src/runtime/providers/deepseek';
import { GroqProvider } from '../../../src/runtime/providers/groq';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { OpenAIProvider } from '../../../src/runtime/providers/openai';
import { intersectCapabilities } from '../../../src/runtime/providers/declared-chain';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';

vi.mock('openai', () => {
  const client = vi.fn().mockImplementation(function () {
    return { chat: { completions: { create: vi.fn() } } };
  });
  return { default: client, AzureOpenAI: client };
});

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(function () {
    return { messages: { create: vi.fn(), stream: vi.fn() } };
  }),
}));

vi.mock('ollama', () => ({
  Ollama: vi.fn().mockImplementation(function () {
    return { chat: vi.fn(), list: vi.fn(), pull: vi.fn() };
  }),
}));

const estimate = (provider: string): ProviderConfidence => ({
  value: UNMEASURED_CONFIDENCE_ESTIMATE,
  source: 'estimate',
  basis: PROVIDER_ESTIMATE_BASIS,
  provider,
});

const measured = (provider: string, value: number): ProviderConfidence => ({
  value,
  source: 'measured',
  basis: MEAN_TOKEN_PROBABILITY,
  provider,
});

const createOf = (provider: object) =>
  (provider as { client: { chat: { completions: { create: any } } } }).client
    .chat.completions.create;

/** A chat completion whose tokens carry `logprobs` (or none). */
const completion = (logprobs: number[] | null) => ({
  id: 'c',
  model: 'm',
  choices: [
    {
      message: { role: 'assistant', content: 'ok' },
      finish_reason: 'stop',
      logprobs:
        logprobs === null
          ? null
          : {
              content: logprobs.map((logprob, i) => ({
                token: `t${i}`,
                logprob,
                bytes: null,
                top_logprobs: [],
              })),
            },
    },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
});

function stream(...chunks: unknown[]) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* chunks;
    },
  };
}

async function collect(
  iterable: AsyncIterable<GenerationChunk>
): Promise<GenerationChunk[]> {
  const out: GenerationChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

beforeEach(() => {
  vi.mocked(OpenAI).mockClear();
});

// ─────────────────────────────────────────────────────────────────────────────
// The arithmetic
// ─────────────────────────────────────────────────────────────────────────────

describe('confidence from log-probabilities', () => {
  it('is exp(mean log-probability): the geometric mean token probability', () => {
    expect(confidenceFromLogprobs([Math.log(0.9), Math.log(0.4)])).toBeCloseTo(
      Math.sqrt(0.9 * 0.4),
      12
    );
    expect(confidenceFromLogprobs([0, 0])).toBe(1);
    expect(confidenceFromMeanLogprob(-1)).toBeCloseTo(Math.exp(-1), 12);
  });

  it.each([
    ['empty', []],
    ['a positive value', [-0.1, 0.2]],
    ['NaN', [Number.NaN]],
    ['Infinity', [Number.NEGATIVE_INFINITY]],
  ])('refuses %s as a measurement (null, never a number)', (_label, input) => {
    expect(confidenceFromLogprobs(input as number[])).toBeNull();
  });

  it.each([[0.1], [Number.NaN], ['-1'], [undefined]])(
    'a mean that is not a log-probability (%s) measures nothing',
    (value) => {
      expect(confidenceFromMeanLogprob(value)).toBeNull();
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// The priority rule
// ─────────────────────────────────────────────────────────────────────────────

describe('resolveConfidence: force > measured > fallback > estimate > null', () => {
  const m = measured('openai', 0.8);
  const e = estimate('anthropic');

  it('keeps a measurement when nothing is declared', () => {
    expect(resolveConfidence(m, 'openai', undefined)).toEqual({
      value: 0.8,
      source: 'measured',
      basis: MEAN_TOKEN_PROBABILITY,
    });
  });

  it('keeps an estimate, labelled as one, when nothing is declared', () => {
    expect(resolveConfidence(e, 'anthropic', undefined)).toEqual({
      value: UNMEASURED_CONFIDENCE_ESTIMATE,
      source: 'estimate',
      basis: PROVIDER_ESTIMATE_BASIS,
    });
  });

  it('a fallback override replaces the estimate, never a measurement', () => {
    const overrides = { all: { value: 0.7 } };
    expect(resolveConfidence(e, 'anthropic', overrides)).toMatchObject({
      value: 0.7,
      source: 'override',
    });
    expect(resolveConfidence(m, 'openai', overrides)).toMatchObject({
      value: 0.8,
      source: 'measured',
    });
  });

  it('a force override replaces a measurement as well', () => {
    const overrides = {
      providers: new Map([['openai', { value: 0.3, mode: 'force' as const }]]),
    };
    expect(resolveConfidence(m, 'openai', overrides)).toMatchObject({
      value: 0.3,
      source: 'override',
    });
  });

  it("a provider's own entry wins over all, and is never combined with it", () => {
    const overrides = {
      providers: new Map([['anthropic', { value: 0.6 }]]),
      all: { value: 0.2, mode: 'force' as const },
    };
    expect(resolveConfidence(e, 'anthropic', overrides)?.value).toBe(0.6);
    expect(
      resolveConfidence(estimate('ollama'), 'ollama', overrides)?.value
    ).toBe(0.2);
  });

  it('is looked up by the provider that stamped the answer first (a chain member)', () => {
    const overrides = {
      providers: new Map([
        ['anthropic', { value: 0.65 }],
        ['chain(anthropic, openai)', { value: 0.1 }],
      ]),
    };
    expect(
      resolveConfidence(e, 'chain(anthropic, openai)', overrides)?.value
    ).toBe(0.65);
  });

  it('is null with no stamp and no declaration: never invented', () => {
    expect(resolveConfidence(undefined, 'host', undefined)).toBeNull();
  });

  it('refuses a stamp outside [0, 1] rather than clamping it', () => {
    expect(() =>
      resolveConfidence({ ...m, value: 1.4 }, 'openai', undefined)
    ).toThrow(WorkflowConfigurationError);
    expect(() =>
      resolveConfidence(
        { ...m, source: 'guessed' as 'measured' },
        'openai',
        undefined
      )
    ).toThrow(/neither "measured" nor "estimate"/);
  });

  it('refuses a stamp whose basis or provider is not a bounded string', () => {
    expect(() =>
      resolveConfidence({ ...m, basis: { x: 1 } as never }, 'openai', undefined)
    ).toThrow(/a basis that is not a non-empty string of at most 256/);
    expect(() =>
      resolveConfidence({ ...m, basis: 'b'.repeat(257) }, 'openai', undefined)
    ).toThrow(WorkflowConfigurationError);
    expect(() =>
      resolveConfidence({ ...m, provider: 42 as never }, 'openai', undefined)
    ).toThrow(/Provider "openai" stamped a confidence with a provider name/);
    expect(() => resolveConfidence(null as never, 'openai', undefined)).toThrow(
      WorkflowConfigurationError
    );
    // The bound itself is accepted.
    expect(
      resolveConfidence({ ...m, basis: 'b'.repeat(256) }, 'openai', undefined)
        ?.basis
    ).toHaveLength(256);
  });

  it('an override records what it displaced: a measurement, an estimate, or nothing', () => {
    const force = { all: { value: 0.1, mode: 'force' as const } };
    expect(resolveConfidence(m, 'openai', force)).toEqual({
      value: 0.1,
      source: 'override',
      basis: 'host override (force), replacing a measurement',
      replaced: { source: 'measured', value: 0.8 },
    });
    expect(resolveConfidence(e, 'anthropic', force)).toEqual({
      value: 0.1,
      source: 'override',
      basis: 'host override (force), replacing the provider estimate',
      replaced: { source: 'estimate', value: UNMEASURED_CONFIDENCE_ESTIMATE },
    });
    expect(resolveConfidence(undefined, 'host', force)).toEqual({
      value: 0.1,
      source: 'override',
      basis: 'host override (force), the provider stamped no confidence',
      replaced: { source: 'none', value: null },
    });
    const fallback = { all: { value: 0.7 } };
    expect(resolveConfidence(e, 'anthropic', fallback)?.replaced).toEqual({
      source: 'estimate',
      value: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
    expect(resolveConfidence(undefined, 'host', fallback)?.replaced).toEqual({
      source: 'none',
      value: null,
    });
    // A measurement or an estimate kept as is displaced nothing.
    expect(resolveConfidence(m, 'openai', fallback)).not.toHaveProperty(
      'replaced'
    );
  });
});

describe('freezeConfidenceOverrides', () => {
  it.each([
    [{ all: { value: 1.2 } }, /confidence\.all/],
    [{ all: { value: Number.NaN } }, /\[0, 1\]/],
    [{ all: { value: -3, mode: 'force' } }, /\[0, 1\]/],
    [{ all: null }, /not an object/],
    [
      { providers: new Map([['openai', { value: 0.5, mode: 'always' }]]) },
      /providers\["openai"\].*mode/,
    ],
    [
      { providers: { openai: { value: 0.5 } } },
      /providers is refused.*not a Map/,
    ],
    [{ providers: new Map([[7, { value: 0.5 }]]) }, /not a provider name/],
  ])('refuses %o', (overrides, message) => {
    expect(() => freezeConfidenceOverrides(overrides as never)).toThrow(
      WorkflowConfigurationError
    );
    expect(() => freezeConfidenceOverrides(overrides as never)).toThrow(
      message
    );
  });

  it('accepts well-formed declarations', () => {
    expect(
      freezeConfidenceOverrides({
        all: { value: 0 },
        providers: new Map([['openai', { value: 1, mode: 'force' }]]),
      })
    ).toMatchObject({ all: { value: 0 } });
    expect(freezeConfidenceOverrides(undefined)).toBeUndefined();
  });

  it('returns a copy nothing can change: the host Map, the table and its entries', () => {
    const hostMap = new Map([['openai', { value: 0.4 }]]);
    const frozen = freezeConfidenceOverrides({ providers: hostMap })!;

    // The host edits its own Map afterwards: the copy does not see it.
    hostMap.set('openai', { value: 7, mode: 'force' } as never);
    hostMap.set('mock', { value: 0.9 });
    expect(frozen.providers?.get('openai')).toEqual({ value: 0.4 });
    expect(frozen.providers?.has('mock')).toBe(false);

    // The copy itself has no mutator, and its entries are frozen.
    expect((frozen.providers as unknown as Map<string, unknown>).set).toBe(
      undefined
    );
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.providers)).toBe(true);
    expect(Object.isFrozen(frozen.providers?.get('openai'))).toBe(true);
    expect(() => {
      (frozen.providers!.get('openai') as { value: number }).value = 7;
    }).toThrow(TypeError);
    expect([...frozen.providers!]).toEqual([['openai', { value: 0.4 }]]);
  });
});

describe('every use revalidates a declaration (CWE-367)', () => {
  it('resolveConfidence refuses a NaN, negative or out-of-range override', () => {
    for (const overrides of [
      { all: { value: Number.NaN } },
      { all: { value: -3, mode: 'force' as const } },
      {
        providers: new Map([
          ['openai', { value: 1.5, mode: 'force' as const }],
        ]),
      },
    ]) {
      expect(() => resolveConfidence(undefined, 'openai', overrides)).toThrow(
        WorkflowConfigurationError
      );
      expect(() =>
        resolveConfidence(measured('openai', 0.8), 'openai', overrides)
      ).toThrow(/is refused: its value is not a number in \[0, 1\]/);
    }
  });

  it('confidenceGuaranteed refuses an out-of-range override rather than answering true', () => {
    const provider = {
      name: 'host',
      capabilities: new MockProvider().capabilities,
    } as AIProvider;
    expect(() =>
      confidenceGuaranteed(provider, { all: { value: Number.NaN } })
    ).toThrow(WorkflowConfigurationError);
  });
});

describe('confidenceGuaranteed and composites', () => {
  const host = (confidence?: AIProvider['capabilities']['confidence']) =>
    ({
      name: 'host',
      capabilities: { ...new MockProvider().capabilities, confidence },
    }) as AIProvider;

  it('a provider that declares nothing guarantees nothing, unless the host declares', () => {
    expect(confidenceGuaranteed(host(undefined), undefined)).toBe(false);
    expect(
      confidenceGuaranteed(
        host({ measured: MEAN_TOKEN_PROBABILITY, estimate: null }),
        undefined
      )
    ).toBe(false);
    expect(confidenceGuaranteed(host(undefined), { all: { value: 0.5 } })).toBe(
      true
    );
    expect(
      confidenceGuaranteed(host(undefined), {
        providers: new Map([['host', { value: 0.5 }]]),
      })
    ).toBe(true);
  });

  it('a malformed declared estimate is refused, even under a host override', () => {
    for (const bad of [1.5, -0.1, Number.NaN, 'high', {}]) {
      const provider = host({ measured: null, estimate: bad as never });
      expect(() => confidenceGuaranteed(provider, undefined)).toThrow(
        /declares a confidence estimate that is neither a number in \[0, 1\]/
      );
      expect(() =>
        confidenceGuaranteed(provider, { all: { value: 0.5 } })
      ).toThrow(WorkflowConfigurationError);
      expect(() => assertConfidenceCapability(provider)).toThrow(
        WorkflowConfigurationError
      );
    }
    expect(() =>
      assertConfidenceCapability(host({ measured: 42 as never, estimate: 0.5 }))
    ).toThrow(/measurement basis/);
    // The well-formed declarations pass.
    for (const estimate of [0, 1, 0.5, 'per-member' as const, null]) {
      expect(() =>
        assertConfidenceCapability(host({ measured: null, estimate }))
      ).not.toThrow();
    }
    expect(() => assertConfidenceCapability(host(undefined))).not.toThrow();
  });

  it('a chain estimates only when every member does', () => {
    const anthropic = new AnthropicProvider({ apiKey: 'k' });
    const ollama = new OllamaProvider();
    expect(intersectCapabilities([anthropic, ollama]).confidence).toEqual({
      measured: null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
    expect(
      intersectCapabilities([anthropic, host(undefined)]).confidence
    ).toEqual({ measured: null, estimate: null });
    expect(
      intersectConfidence([
        new MockProvider({ confidenceEstimate: 0.4 }),
        new MockProvider({ confidenceEstimate: 0.6 }),
      ])
    ).toEqual({ measured: null, estimate: 'per-member' });
  });
});

describe('aggregate and display', () => {
  it('a mean labelled aggregate, null when any member has none', () => {
    const a = { value: 0.8, source: 'measured' as const, basis: 'x' };
    const b = { value: 0.4, source: 'estimate' as const, basis: 'y' };
    expect(aggregateConfidence([a, b])).toEqual({
      value: (0.8 + 0.4) / 2,
      source: 'aggregate',
      basis: 'mean of 2 answers (1 measured, 1 estimate)',
    });
    expect(aggregateConfidence([a, null])).toBeNull();
    expect(aggregateConfidence([])).toBeNull();
  });

  it('says where a number comes from, or that there is none', () => {
    expect(
      describeConfidence({ value: 0.834, source: 'measured', basis: '' })
    ).toBe('0.83 (measured)');
    expect(
      describeConfidence({ value: 0.5, source: 'estimate', basis: '' })
    ).toBe('0.50 (estimated, provider default)');
    expect(
      describeConfidence({ value: 0.7, source: 'override', basis: '' })
    ).toBe('0.70 (declared by the host)');
    expect(
      describeConfidence({
        value: 0.1,
        source: 'override',
        basis: '',
        replaced: { source: 'measured', value: 0.934 },
      })
    ).toBe('0.10 (declared by the host, replacing a measured 0.93)');
    expect(describeConfidence(null)).toBe('not available');
  });

  it('stampConfidence: measurement first, then the declared estimate, then nothing', () => {
    expect(
      stampConfidence('p', { measured: null, estimate: 0.5 }, 0.9)
    ).toEqual(measured('p', 0.9));
    expect(
      stampConfidence('p', { measured: null, estimate: 0.5 }, null)
    ).toEqual(estimate('p'));
    expect(
      stampConfidence('p', { measured: null, estimate: 'per-member' }, null)
    ).toBeUndefined();
    expect(stampConfidence('p', undefined, null)).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI-compatible: measured on opt-in
// ─────────────────────────────────────────────────────────────────────────────

describe.each([
  {
    vendor: 'openai',
    make: (logprobs?: boolean) =>
      new OpenAIProvider({
        apiKey: 'k',
        ...(logprobs !== undefined && { logprobs }),
      }),
  },
  {
    vendor: 'deepseek',
    make: (logprobs?: boolean) =>
      new DeepSeekProvider({
        apiKey: 'k',
        ...(logprobs !== undefined && { logprobs }),
      }),
  },
  {
    vendor: 'azure',
    make: (logprobs?: boolean) =>
      new AzureOpenAIProvider({
        apiKey: 'k',
        resourceName: 'res',
        deployment: 'dep',
        ...(logprobs !== undefined && { logprobs }),
      }),
  },
])('$vendor', ({ vendor, make }) => {
  it('does not request logprobs by default, and stamps the estimate', async () => {
    const provider = make();
    createOf(provider).mockResolvedValueOnce(completion([-0.1]));
    const result = await provider.generateResponse({ prompt: 'x' });
    expect(createOf(provider).mock.calls[0][0]).not.toHaveProperty('logprobs');
    expect(result.confidence).toEqual(estimate(vendor));
    expect(provider.capabilities.confidence).toEqual({
      measured: null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
  });

  it('with logprobs: true, requests them and measures each answer', async () => {
    const provider = make(true);
    createOf(provider)
      .mockResolvedValueOnce(completion([-0.01, -0.02]))
      .mockResolvedValueOnce(completion([-1.2, -2.5, -0.7]));
    const sure = await provider.generateResponse({ prompt: 'x' });
    const unsure = await provider.generateResponse({ prompt: 'x' });

    expect(createOf(provider).mock.calls[0][0].logprobs).toBe(true);
    expect(sure.confidence).toEqual(
      measured(vendor, Math.exp((-0.01 - 0.02) / 2))
    );
    expect(unsure.confidence).toEqual(
      measured(vendor, Math.exp((-1.2 - 2.5 - 0.7) / 3))
    );
    expect(sure.confidence!.value).toBeGreaterThan(unsure.confidence!.value);
    expect(provider.capabilities.confidence?.measured).toBe(
      MEAN_TOKEN_PROBABILITY
    );
  });

  it('with logprobs: true, an answer that carries none gets the estimate', async () => {
    const provider = make(true);
    createOf(provider).mockResolvedValueOnce(completion(null));
    const result = await provider.generateResponse({ prompt: 'x' });
    expect(result.confidence).toEqual(estimate(vendor));
  });

  it('with logprobs: true, a stream is measured over every token', async () => {
    const provider = make(true);
    createOf(provider).mockResolvedValueOnce(
      stream(
        {
          choices: [
            {
              delta: { content: 'Bon' },
              finish_reason: null,
              logprobs: { content: [{ token: 'Bon', logprob: -0.2 }] },
            },
          ],
        },
        {
          choices: [
            {
              delta: { content: 'jour' },
              finish_reason: 'stop',
              logprobs: { content: [{ token: 'jour', logprob: -0.4 }] },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        }
      )
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    expect(createOf(provider).mock.calls[0][0].logprobs).toBe(true);
    expect(chunks.at(-1)?.confidence).toEqual(
      measured(vendor, Math.exp((-0.2 - 0.4) / 2))
    );
  });

  it('with logprobs: true, a stream with one chunk missing them is not measured', async () => {
    const provider = make(true);
    createOf(provider).mockResolvedValueOnce(
      stream(
        {
          choices: [
            {
              delta: { content: 'Bon' },
              finish_reason: null,
              logprobs: { content: [{ token: 'Bon', logprob: -0.2 }] },
            },
          ],
        },
        {
          choices: [{ delta: { content: 'jour' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        }
      )
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    expect(chunks.at(-1)?.confidence).toEqual(estimate(vendor));
  });

  it('with logprobs: true, a text chunk whose logprobs list is empty is not measured either', async () => {
    const provider = make(true);
    createOf(provider).mockResolvedValueOnce(
      stream(
        {
          choices: [
            {
              delta: { content: 'Bon' },
              finish_reason: null,
              logprobs: { content: [{ token: 'Bon', logprob: -0.2 }] },
            },
          ],
        },
        {
          choices: [
            {
              delta: { content: 'jour, and a long tail' },
              finish_reason: 'stop',
              logprobs: { content: [] },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 6, total_tokens: 7 },
        }
      )
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    // A mean over "Bon" alone would be a measurement of another answer.
    expect(chunks.at(-1)?.confidence).toEqual(estimate(vendor));
  });
});

describe.each([
  { vendor: 'groq', make: () => new GroqProvider({ apiKey: 'k' }) },
  { vendor: 'mistral', make: () => new MistralProvider({ apiKey: 'k' }) },
])('$vendor never requests logprobs', ({ vendor, make }) => {
  it('stamps the declared estimate and declares no measurement', async () => {
    const provider = make();
    createOf(provider).mockResolvedValueOnce(completion([-0.1]));
    const result = await provider.generateResponse({ prompt: 'x' });
    expect(createOf(provider).mock.calls[0][0]).not.toHaveProperty('logprobs');
    // Returned by the mock, never read: the endpoint is never asked for them.
    expect(result.confidence).toEqual(estimate(vendor));
    expect(provider.capabilities.confidence).toEqual({
      measured: null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// No log-probabilities at all: the declared estimate
// ─────────────────────────────────────────────────────────────────────────────

describe('providers whose API returns no log-probabilities', () => {
  it('Anthropic stamps its estimate on a buffered answer', async () => {
    const provider = new AnthropicProvider({ apiKey: 'k' });
    (provider as any).client.messages.create.mockResolvedValueOnce({
      id: 'm',
      model: 'claude-x',
      content: [{ type: 'text', text: 'hi' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const result = await provider.generateResponse({ prompt: 'x' });
    expect(result.confidence).toEqual(estimate('anthropic'));
    expect(provider.capabilities.confidence).toEqual({
      measured: null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
  });

  it('Ollama stamps its estimate on a buffered answer', async () => {
    const provider = new OllamaProvider();
    (provider as any).client.chat.mockResolvedValueOnce({
      model: 'llama2',
      message: { role: 'assistant', content: 'hi' },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 1,
      eval_count: 1,
    });
    const result = await provider.generateResponse({ prompt: 'x' });
    expect(result.confidence).toEqual(estimate('ollama'));
    expect(provider.capabilities.confidence?.measured).toBeNull();
  });

  it('Bedrock declares an estimate and no measurement', () => {
    const provider = new BedrockProvider({ region: 'us-east-1' });
    expect(provider.capabilities.confidence).toEqual({
      measured: null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    });
  });

  it('Mock stamps its configured estimate, or nothing when it declares none', async () => {
    const declared = await new MockProvider({
      confidenceEstimate: 0.42,
    }).generateResponse({ prompt: 'x' });
    expect(declared.confidence).toMatchObject({
      value: 0.42,
      source: 'estimate',
    });
    const none = new MockProvider({ confidenceEstimate: null });
    expect((await none.generateResponse({ prompt: 'x' })).confidence).toBe(
      undefined
    );
    expect(none.capabilities.confidence).toEqual({
      measured: null,
      estimate: null,
    });
    expect(() => new MockProvider({ confidenceEstimate: 2 })).toThrow(
      /\[0, 1\]/
    );
  });
});
