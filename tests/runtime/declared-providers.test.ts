/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — a persona that declares its providers (ADR-011, ROADMAP 10.2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A declared fallback chain is an `AIProvider` like any other, which is the
 * whole design: `PersonaInstance` is untouched, there is one invocation path
 * rather than two, and the contract, the streaming mode and the cost tracking
 * keep working because nothing below knows a chain is there.
 *
 * So the assertions here are about what a persona *does*: which provider
 * answered, what happens when one fails, what the capabilities of a chain are,
 * and what the runtime says about a provider the host never registered. The
 * modes with no executor yet refuse by name — a declaration the runtime ignored
 * would be the defect this language is built against.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { createRuntime, type Message, type Runtime } from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import type {
  AIProvider,
  GenerationChunk,
  GenerationResponse,
} from '../../src/runtime/providers';

function answer(content: string): GenerationResponse {
  return {
    content,
    finishReason: 'stop',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  };
}

/**
 * A provider that answers with its own name, or fails.
 *
 * `capabilities` can be narrowed per provider, which is how the intersection is
 * observed: a chain must not claim a capability only some members have.
 */
function source(
  name: string,
  options: {
    fails?: boolean;
    streaming?: boolean;
    maxTokens?: number;
    chunks?: readonly string[];
  } = {}
): AIProvider & { calls: () => number } {
  let calls = 0;
  const provider = new MockProvider();

  Object.defineProperty(provider, 'name', { value: name });
  Object.defineProperty(provider, 'capabilities', {
    value: {
      ...provider.capabilities,
      streaming: options.streaming ?? true,
      maxTokens: options.maxTokens ?? 4096,
    },
  });

  vi.spyOn(provider, 'generateResponse').mockImplementation(async () => {
    calls++;
    if (options.fails) throw new Error(`${name} is down`);
    return answer(name);
  });

  vi.spyOn(provider, 'streamResponse').mockImplementation(
    // eslint-disable-next-line require-yield
    async function* (): AsyncGenerator<GenerationChunk> {
      calls++;
      if (options.fails) throw new Error(`${name} is down`);
      for (const chunk of options.chunks ?? [name]) {
        yield { content: chunk, done: false };
      }
      yield { content: '', done: true, finishReason: 'stop' };
    }
  );

  return Object.assign(provider, { calls: () => calls });
}

/** A message to hand straight to `PersonaInstance.process`. */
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

function runtimeWith(
  source_: string,
  providers: Record<string, AIProvider>
): Runtime {
  const parsed = parse(source_);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);

  const runtime = createRuntime({
    providers: new Map(Object.entries(providers)),
  });
  runtime.load(parsed.value.program);
  return runtime;
}

describe('a declared fallback chain answers', () => {
  it('uses the first source when it works', async () => {
    const first = source('anthropic');
    const second = source('openai');
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      { anthropic: first, openai: second }
    );

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));

    expect(response.content).toBe('anthropic');
    expect(second.calls()).toBe(0);
  });

  it('falls through to the next source when the first fails', async () => {
    const first = source('anthropic', { fails: true });
    const second = source('openai');
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      { anthropic: first, openai: second }
    );

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));

    expect(response.content).toBe('openai');
    expect(first.calls()).toBe(1);
  });

  it('retries one source before moving on, when the file says so', async () => {
    let attempts = 0;
    const flaky = new MockProvider();
    Object.defineProperty(flaky, 'name', { value: 'anthropic' });
    vi.spyOn(flaky, 'generateResponse').mockImplementation(async () => {
      attempts++;
      if (attempts < 3) throw new Error('transient');
      return answer('anthropic');
    });
    const second = source('openai');

    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai  retries: 2 } }',
      { anthropic: flaky, openai: second }
    );

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));

    expect(response.content).toBe('anthropic');
    expect(attempts).toBe(3);
    expect(second.calls()).toBe(0);
  });

  it('fails the send when every source fails', async () => {
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      {
        anthropic: source('anthropic', { fails: true }),
        openai: source('openai', { fails: true }),
      }
    );

    await expect(
      runtime.getPersona('A')!.process(message('review this'))
    ).rejects.toThrow(/fallback chain exhausted/);
  });

  it('streams from the source that answered', async () => {
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      {
        anthropic: source('anthropic', { fails: true }),
        openai: source('openai', { chunks: ['one', 'two'] }),
      }
    );

    const chunks: string[] = [];
    const stream = runtime.getPersona('A')!.processStream(message('review'));
    for (
      let next = await stream.next();
      !next.done;
      next = await stream.next()
    ) {
      if (next.value.chunk) chunks.push(next.value.chunk);
    }

    expect(chunks).toEqual(['one', 'two']);
  });
});

describe('what a chain claims it can do', () => {
  it('intersects the capabilities instead of taking the first source’s', () => {
    // A chain may answer from any member, so claiming a capability only some of
    // them have is a promise it cannot keep on the attempt that matters — the
    // one after a failure. Narrowing is the only safe direction (ADR-010 D5).
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { rich, poor } }',
      {
        rich: source('rich', { streaming: true, maxTokens: 8192 }),
        poor: source('poor', { streaming: false, maxTokens: 1024 }),
      }
    );

    const provider = runtime.getPersona('A')!.getProvider();

    expect(provider?.capabilities.streaming).toBe(false);
    expect(provider?.capabilities.maxTokens).toBe(1024);
  });

  it('names itself after the chain it runs', () => {
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      { anthropic: source('anthropic'), openai: source('openai') }
    );

    expect(runtime.getPersona('A')!.getProvider()?.name).toBe(
      'chain(anthropic → openai)'
    );
  });
});

describe('what the host owns, and what the file owns', () => {
  it('refuses a provider the host never registered, naming the registered ones', () => {
    const parsed = parse(
      'persona A { intent: "a" providers { anthropic, ghost } }'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({
      providers: new Map([['anthropic', source('anthropic')]]),
    });

    // Fail-closed at load, the half of ADR-011 D2 the analyzer cannot do: the
    // file declares the policy, the host owns the clients.
    expect(() => runtime.load(parsed.value.program)).toThrow(
      /"ghost", which the host has not registered.*Registered providers: anthropic/s
    );
  });

  it('says how to register them when the host registered none', () => {
    const parsed = parse('persona A { intent: "a" providers { anthropic } }');
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({});

    expect(() => runtime.load(parsed.value.program)).toThrow(
      /No provider is registered: pass them as createRuntime/
    );
  });

  it('lets an explicit per-persona provider win over the declared chain', async () => {
    // A host sets one deliberately and at run time; the file's chain is the
    // default policy, not an override of the host.
    const runtime = runtimeWith(
      'persona A { intent: "a" providers { anthropic, openai } }',
      { anthropic: source('anthropic'), openai: source('openai') }
    );
    runtime.setPersonaProvider('A', source('pinned'));

    const reloaded = parse(
      'persona A { intent: "a" providers { anthropic, openai } }'
    );
    if (!reloaded.ok) throw new Error('parse() is expected to return Ok');
    runtime.load(reloaded.value.program);

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));
    expect(response.content).toBe('pinned');
  });
});

describe('the modes with no executor refuse by name', () => {
  it.each([
    [
      'an ensemble with a judge',
      `persona Arbiter { intent: "j" }
persona A { intent: "a" providers { anthropic: 0.5  openai: 0.5  fuse: judge(Arbiter) } }`,
      /ensemble judged by a persona \(ROADMAP 10\.5\)/,
    ],
    [
      'an ensemble with a vote',
      'persona A { intent: "a" providers { anthropic: 0.5  openai: 0.5  fuse: weighted_vote(yes, no) } }',
      /ensemble decided by weighted_vote \(ROADMAP 10\.5\)/,
    ],
  ])('refuses %s, saying what is missing', (_label, program, expected) => {
    const parsed = parse(program);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({
      providers: new Map([
        ['anthropic', source('anthropic')],
        ['openai', source('openai')],
      ]),
    });

    // Refused rather than ignored: a key that reads as a feature and acts on
    // nothing is the defect this language is built against.
    expect(() => runtime.load(parsed.value.program)).toThrow(expected);
  });
});

/**
 * Routing picks one source per request by a deterministic rule, so a run of one
 * file is reproducible — the property the whole governed-execution design rests
 * on, and the reason a weighted traffic split was refused in ADR-011.
 */
describe('a declared route chooses one source', () => {
  function routed(
    program: string,
    providers: Record<string, AIProvider>,
    metrics: Record<
      string,
      { costPer1M?: number; qualityRank?: number; latencyMs?: number }
    >
  ): Runtime {
    const parsed = parse(program);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((error) => error.message)).toEqual([]);

    const runtime = createRuntime({
      providers: new Map(Object.entries(providers)),
      providerMetrics: new Map(Object.entries(metrics)),
    });
    runtime.load(parsed.value.program);
    return runtime;
  }

  const SOURCES = { cheap: source('cheap'), dear: source('dear') };

  it('routes by cost to the cheaper source', async () => {
    const runtime = routed(
      'persona A { intent: "a" providers { dear, cheap  route: cost } }',
      SOURCES,
      { cheap: { costPer1M: 3 }, dear: { costPer1M: 75 } }
    );

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));

    // Declared dear-first on purpose: declaration order must lose, or the rule
    // is doing nothing.
    expect(response.content).toBe('cheap');
  });

  it('routes by quality and by latency off the same table', async () => {
    const byQuality = routed(
      'persona A { intent: "a" providers { cheap, dear  route: quality } }',
      SOURCES,
      { cheap: { qualityRank: 5 }, dear: { qualityRank: 1 } }
    );
    const byLatency = routed(
      'persona A { intent: "a" providers { dear, cheap  route: latency } }',
      SOURCES,
      { cheap: { latencyMs: 900 }, dear: { latencyMs: 120 } }
    );

    expect(
      (await byQuality.getPersona('A')!.process(message('x'))).content
    ).toBe('dear');
    expect(
      (await byLatency.getPersona('A')!.process(message('x'))).content
    ).toBe('dear');
  });

  it('is deterministic: the same file and table give the same source twice', async () => {
    const runtime = routed(
      'persona A { intent: "a" providers { dear, cheap  route: cost } }',
      SOURCES,
      { cheap: { costPer1M: 3 }, dear: { costPer1M: 75 } }
    );
    const persona = runtime.getPersona('A')!;

    const first = await persona.process(message('one'));
    const second = await persona.process(message('two'));

    expect([first.content, second.content]).toEqual(['cheap', 'cheap']);
  });

  it('breaks a tie on declaration order', async () => {
    const runtime = routed(
      'persona A { intent: "a" providers { dear, cheap  route: cost } }',
      SOURCES,
      { cheap: { costPer1M: 10 }, dear: { costPer1M: 10 } }
    );

    expect((await runtime.getPersona('A')!.process(message('x'))).content).toBe(
      'dear'
    );
  });

  it('records the decision, so a reader can check it', async () => {
    const runtime = routed(
      'persona A { intent: "a" providers { dear, cheap  route: cost } }',
      SOURCES,
      { cheap: { costPer1M: 3 }, dear: { costPer1M: 75 } }
    );
    await runtime.getPersona('A')!.process(message('x'));

    const provider = runtime.getPersona('A')!.getProvider() as unknown as {
      outcome: () => {
        route: string;
        provider: string;
        score: number;
        considered: { provider: string; score: number }[];
      } | null;
    };

    expect(provider.outcome()).toEqual({
      route: 'cost',
      provider: 'cheap',
      score: 3,
      // Every candidate and its score, in declaration order: a decision whose
      // inputs are not visible cannot be argued with.
      considered: [
        { provider: 'dear', score: 75 },
        { provider: 'cheap', score: 3 },
      ],
    });
  });

  it('refuses at load when the host supplied no metric for a candidate', () => {
    // A provider with no metric is not a provider whose metric is zero, and a
    // rule that skipped it would route by "whoever happens to have data".
    const parsed = parse(
      'persona A { intent: "a" providers { dear, cheap  route: cost } }'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({
      providers: new Map(Object.entries(SOURCES)),
      providerMetrics: new Map([['cheap', { costPer1M: 3 }]]),
    });

    expect(() => runtime.load(parsed.value.program)).toThrow(
      /routes by cost, and the host supplied no costPer1M.*"dear"/s
    );
  });

  it('refuses when the metric supplied is the wrong one for the rule', () => {
    const parsed = parse(
      'persona A { intent: "a" providers { cheap  route: latency } }'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({
      providers: new Map([['cheap', SOURCES.cheap]]),
      providerMetrics: new Map([['cheap', { costPer1M: 3 }]]),
    });

    expect(() => runtime.load(parsed.value.program)).toThrow(/no latencyMs/);
  });

  it('intersects the capabilities of every candidate', () => {
    const runtime = routed(
      'persona A { intent: "a" providers { rich, poor  route: cost } }',
      {
        rich: source('rich', { streaming: true, maxTokens: 8192 }),
        poor: source('poor', { streaming: false, maxTokens: 1024 }),
      },
      { rich: { costPer1M: 1 }, poor: { costPer1M: 2 } }
    );

    const provider = runtime.getPersona('A')!.getProvider();

    // The rule may pick either, so a capability only one of them has is not one
    // this provider can promise.
    expect(provider?.capabilities.streaming).toBe(false);
    expect(provider?.capabilities.maxTokens).toBe(1024);
    expect(provider?.name).toBe('route:cost(rich, poor)');
  });
});
