/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — fitting a request inside the provider's context window
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona bounds its history by a **count of messages** (`context` size: 2 /
 * 10 / 100 / 1000) and a model's window is measured in **tokens**. The two are
 * unrelated, so a persona at `standard` with a hundred long turns built a
 * request the provider rejects — arriving as a `ProviderInvocationError`, which
 * the taxonomy calls retryable, so a workflow replayed the same oversized
 * request.
 *
 * Three behaviours are asserted, and each is a silent failure avoided:
 * whole messages dropped oldest-first (never a half sentence passed off as
 * context), a refusal when the message alone cannot fit (no request sent that
 * cannot succeed), and an **announcement** — a context quietly rewritten is the
 * defect the trimming exists to prevent, not to introduce.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import { fitToContextWindow } from '../../src/runtime/context-budget';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { parseAnalysed } from '../helpers/analysed';

function message(content: string, from: string | null = null): Message {
  return {
    id: `m-${content.slice(0, 6)}`,
    from,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

/**
 * A provider with a declared window and a one-token-per-character tokenizer.
 *
 * One token per character keeps the arithmetic of every assertion readable:
 * a window of 200 and a 40-character message are exact, not approximate.
 */
function sized(
  window: number,
  maxTokens = 50
): AIProvider & { seen: () => GenerationRequest | null } {
  let last: GenerationRequest | null = null;
  const provider = new MockProvider();
  Object.defineProperty(provider, 'capabilities', {
    value: {
      ...provider.capabilities,
      maxContextWindow: window,
      maxTokens,
    },
  });
  vi.spyOn(provider, 'countTokens').mockImplementation(
    (text: string) => text.length
  );
  vi.spyOn(provider, 'generateResponse').mockImplementation(
    async (request: GenerationRequest) => {
      last = request;
      return {
        content: 'ok',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      } satisfies GenerationResponse;
    }
  );
  return Object.assign(provider, { seen: () => last });
}

describe('the pure fit', () => {
  const provider = sized(1_000);

  it('keeps everything when it fits', () => {
    const fit = fitToContextWindow({
      provider,
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('one'), message('two')],
      reserve: 10,
    });

    expect(fit.dropped).toBe(0);
    expect(fit.history).toHaveLength(2);
  });

  it('drops the oldest turns first, and only whole messages', () => {
    // Window 60, reserve 10, system 3 + prompt 3 → 44 left for history.
    const small = sized(60);
    const fit = fitToContextWindow({
      provider: small,
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [
        message('a'.repeat(30)),
        message('b'.repeat(30)),
        message('c'.repeat(30)),
      ],
      reserve: 10,
    });

    // Only one 30-character turn fits in 44, and it is the newest.
    expect(fit.history.map((entry) => entry.content[0])).toEqual(['c']);
    expect(fit.dropped).toBe(2);
    // Whole messages: nothing was cut in half and passed off as context.
    expect(fit.history[0]!.content).toHaveLength(30);
  });

  it('refuses when the message alone cannot fit, naming the numbers', () => {
    // No amount of trimming helps: none of this is history.
    expect(() =>
      fitToContextWindow({
        provider: sized(50),
        persona: 'Verbose',
        systemPrompt: 'x'.repeat(40),
        prompt: 'y'.repeat(40),
        history: [],
        reserve: 10,
      })
    ).toThrow(/cannot fit inside its provider's context window/);
  });

  it('says that trimming the history would not have helped', () => {
    const failure = (() => {
      try {
        fitToContextWindow({
          provider: sized(50),
          persona: 'Verbose',
          systemPrompt: 'x'.repeat(40),
          prompt: 'y'.repeat(40),
          history: [message('old')],
          reserve: 10,
        });
        return null;
      } catch (error) {
        return error as Error;
      }
    })();

    expect(failure?.message).toContain('none of this is history');
  });

  it('claims nothing when the provider advertises no window', () => {
    const unknown = sized(0);
    const fit = fitToContextWindow({
      provider: unknown,
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('one')],
      reserve: 10,
    });

    // Inventing a ceiling would be worse than trimming nothing.
    expect(fit.dropped).toBe(0);
    expect(fit.window).toBe(0);
  });
});

describe('through a persona', () => {
  function build(
    window: number,
    source = 'persona A { intent: "x" max_tokens: 20 }'
  ) {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const provider = sized(window);
    const runtime = createRuntime({});
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);
    return { runtime, provider };
  }

  // The window is 300 because PCL's own system prompt for this persona is
  // already ~208 characters — and with one token per character, a smaller
  // window is refused outright rather than trimmed. The code was right and the
  // first draft of this test was wrong.
  it('sends only the turns that fit', async () => {
    const { runtime, provider } = build(300);
    const persona = runtime.getPersona('A')!;

    // Three long turns go into memory, then a fourth message is sent.
    for (const turn of ['a', 'b', 'c']) {
      await persona.process(message(turn.repeat(40)));
    }
    await persona.process(message('now'));

    const sent = provider.seen()!;
    // The request carries fewer turns than memory holds: memory is bounded by
    // count, the request by tokens.
    expect(sent.history!.length).toBeLessThan(
      persona.getState().memory.shortTerm.length
    );
  });

  it('announces what it dropped, without the content', async () => {
    const { runtime } = build(300);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });

    const persona = runtime.getPersona('A')!;
    for (const turn of ['a', 'b', 'c']) {
      await persona.process(message(turn.repeat(40)));
    }
    await persona.process(message('now'));

    const trimmed = events.filter(
      (event) => event.type === 'persona:context-trimmed'
    );
    expect(trimmed.length).toBeGreaterThan(0);
    const first = trimmed[0] as Extract<
      RuntimeEvent,
      { type: 'persona:context-trimmed' }
    >;
    expect(first.dropped).toBeGreaterThan(0);
    expect(first.window).toBe(300);
    // Counts and a window, never a message: the stream carries no content.
    expect(JSON.stringify(first)).not.toContain('aaaa');
  });

  it('says nothing when nothing was dropped', async () => {
    const { runtime } = build(100_000);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });

    await runtime.getPersona('A')!.process(message('short'));

    expect(
      events.filter((event) => event.type === 'persona:context-trimmed')
    ).toEqual([]);
  });

  it('fails the send when the persona cannot fit at all', async () => {
    const { runtime } = build(
      30,
      'persona Verbose { intent: "an instruction long enough to overflow a tiny window on its own" max_tokens: 20 }'
    );

    await expect(
      runtime.getPersona('Verbose')!.process(message('now'))
    ).rejects.toThrow(/cannot fit inside its provider's context window/);
  });

  it('is a configuration failure, so a workflow does not retry it', async () => {
    const { isRetryable, isFallbackEligible } =
      await import('../../src/runtime/workflow/errors');
    const { runtime } = build(
      30,
      'persona Verbose { intent: "an instruction long enough to overflow a tiny window on its own" max_tokens: 20 }'
    );

    const failure = await runtime
      .getPersona('Verbose')!
      .process(message('now'))
      .then(() => null)
      .catch((error: unknown) => error);

    // Deterministic: the same persona and the same window overflow again.
    expect(isRetryable(failure)).toBe(false);
    expect(isFallbackEligible(failure)).toBe(false);
  });
});
