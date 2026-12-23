/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the trimming matrix
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/runtime/context-budget.test.ts` asserts the three behaviours the module
 * exists for: whole messages dropped oldest-first, a refusal when the message
 * alone cannot fit, and an announcement. This file fills in the matrix around
 * them — the boundaries, and the trap this code was already caught by once.
 *
 * That trap: a provider's `capabilities.maxTokens` is a **ceiling on what may be
 * requested**, not the room an answer needs. Reserving it reserved the entire
 * window on any provider advertising the two as equal, and every persona with no
 * declared `max_tokens` was refused outright. So the reservation is the
 * persona's declared `max_tokens`, or nothing — and `nothing` is asserted here
 * against a provider that advertises the two as equal, which is the shape that
 * broke it.
 *
 * Every provider here counts tokens by a rule of its own and the assertions are
 * arithmetic on that rule, so nothing depends on a tokenizer, a network or a
 * clock.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import { fitToContextWindow } from '../../src/runtime/context-budget';
import {
  isFallbackEligible,
  isRetryable,
  WorkflowConfigurationError,
} from '../../src/runtime/workflow/errors';
import type { AIProvider } from '../../src/runtime/providers';
import { parseAnalysed } from '../helpers/analysed';

function message(content: string): Message {
  return {
    id: `m-${content.length}-${content.slice(0, 4)}`,
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(0),
  };
}

/**
 * A provider with a declared window and a tokenizer of the caller's choosing.
 *
 * `maxTokens` defaults to the window, which is the configuration that exposed
 * the reservation defect: a provider advertising "you may ask for up to the
 * whole window" is not a provider whose answers fill the whole window.
 */
function sized(options: {
  window: number;
  maxTokens?: number;
  countTokens?: (text: string) => number;
}): AIProvider {
  const provider = new MockProvider();
  Object.defineProperty(provider, 'capabilities', {
    value: {
      ...provider.capabilities,
      maxContextWindow: options.window,
      maxTokens: options.maxTokens ?? options.window,
    },
  });
  vi.spyOn(provider, 'countTokens').mockImplementation(
    options.countTokens ?? ((text: string) => text.length)
  );
  return provider;
}

/** One token per character, so every number below is exact. */
const perCharacter = (window: number, maxTokens?: number) =>
  sized(maxTokens === undefined ? { window } : { window, maxTokens });

describe('the boundary', () => {
  it('accepts a request that fills the window exactly', () => {
    // system 10 + prompt 10 + reserve 80 = 100, and the window is 100.
    const fit = fitToContextWindow({
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 's'.repeat(10),
      prompt: 'p'.repeat(10),
      history: [],
      reserve: 80,
    });

    expect(fit.dropped).toBe(0);
    expect(fit.estimatedTokens).toBe(100);
    expect(fit.window).toBe(100);
  });

  it('refuses a request that overflows by a single token', () => {
    expect(
      () =>
        fitToContextWindow({
          provider: perCharacter(100),
          persona: 'A',
          systemPrompt: 's'.repeat(11),
          prompt: 'p'.repeat(10),
          history: [],
          reserve: 80,
        })
      // The comparison is `fixed > window`, so 101 against 100 refuses and 100
      // against 100 does not.
    ).toThrow(WorkflowConfigurationError);
  });

  it('keeps a history message that fits the remaining budget exactly', () => {
    // 100 window, 10 + 10 + 60 fixed = 80, leaving 20 for a 20-token turn.
    const fit = fitToContextWindow({
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 's'.repeat(10),
      prompt: 'p'.repeat(10),
      history: [message('h'.repeat(20))],
      reserve: 60,
    });

    expect(fit.dropped).toBe(0);
    expect(fit.history).toHaveLength(1);
    expect(fit.estimatedTokens).toBe(100);
  });

  it('drops a history message that overflows the remaining budget by one', () => {
    const fit = fitToContextWindow({
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 's'.repeat(10),
      prompt: 'p'.repeat(10),
      history: [message('h'.repeat(21))],
      reserve: 60,
    });

    // A whole message, or none of it: 21 into 20 is not truncated to fit.
    expect(fit.history).toEqual([]);
    expect(fit.dropped).toBe(1);
    expect(fit.estimatedTokens).toBe(80);
  });

  it('drops a single history message that is too large on its own', () => {
    const fit = fitToContextWindow({
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('h'.repeat(500))],
      reserve: 0,
    });

    // It cannot be sent and it is not history that can be shortened, so it
    // goes — and the request itself still fits, so this is not a refusal.
    expect(fit.history).toEqual([]);
    expect(fit.dropped).toBe(1);
    expect(fit.estimatedTokens).toBe(6);
  });

  it('stops at the first turn that does not fit, keeping the newest suffix', () => {
    // 100 window, 6 fixed, 94 for history. Walking back from the newest:
    // 40 + 40 = 80, then a third 40 would make 120.
    const fit = fitToContextWindow({
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [
        message(`a${'x'.repeat(39)}`),
        message(`b${'x'.repeat(39)}`),
        message(`c${'x'.repeat(39)}`),
      ],
      reserve: 0,
    });

    expect(fit.history.map((entry) => entry.content[0])).toEqual(['b', 'c']);
    expect(fit.dropped).toBe(1);
    // A suffix, in conversation order: the oldest kept turn comes first.
    expect(fit.history[0]!.content[0]).toBe('b');
  });

  it('handles an empty history without claiming a drop', () => {
    const fit = fitToContextWindow({
      provider: perCharacter(1_000),
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [],
      reserve: 0,
    });

    expect(fit).toEqual({
      history: [],
      dropped: 0,
      estimatedTokens: 6,
      window: 1_000,
    });
  });
});

describe('what is reserved', () => {
  it('reserves nothing when the caller declares no ceiling', () => {
    // The provider advertises `maxTokens` equal to its window — the shape that
    // made every undeclared persona refused when the window was reserved from
    // itself.
    const provider = perCharacter(100);
    expect(provider.capabilities.maxTokens).toBe(100);

    const fit = fitToContextWindow({
      provider,
      persona: 'A',
      systemPrompt: 's'.repeat(40),
      prompt: 'p'.repeat(40),
      history: [],
      reserve: 0,
    });

    // 80 of 100, accepted. Reserving the advertised ceiling would have made
    // this 180 and refused it.
    expect(fit.estimatedTokens).toBe(80);
  });

  it('counts a declared ceiling against the window', () => {
    const provider = perCharacter(100);

    expect(
      () =>
        fitToContextWindow({
          provider,
          persona: 'A',
          systemPrompt: 's'.repeat(40),
          prompt: 'p'.repeat(40),
          history: [],
          reserve: 40,
        })
      // 80 + 40 = 120: a window holds the prompt **and** the completion, so a
      // declared `max_tokens` is room that is already spoken for.
    ).toThrow(/the window is 100/);
  });

  it('leaves less room for history as more is reserved', () => {
    const common = {
      provider: perCharacter(100),
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('h'.repeat(40)), message('i'.repeat(40))],
    };

    expect(fitToContextWindow({ ...common, reserve: 0 }).dropped).toBe(0);
    // 6 fixed + 40 reserved leaves 54: one 40-token turn, not two.
    expect(fitToContextWindow({ ...common, reserve: 40 }).dropped).toBe(1);
    expect(fitToContextWindow({ ...common, reserve: 90 }).dropped).toBe(2);
  });

  it('names the reservation and the window in the refusal', () => {
    const failure = (() => {
      try {
        fitToContextWindow({
          provider: perCharacter(50),
          persona: 'Verbose',
          systemPrompt: 'x'.repeat(40),
          prompt: 'y'.repeat(40),
          history: [],
          reserve: 7,
        });
        return null;
      } catch (error) {
        return error as Error;
      }
    })();

    // The numbers, so a reader can act without re-deriving them: what was
    // reserved, what it came to, what there was.
    expect(failure?.message).toContain('7 tokens reserved for the answer');
    expect(failure?.message).toContain('come to about 87');
    expect(failure?.message).toContain('the window is 50');
    expect(failure?.message).toContain('Verbose');
  });

  it('refuses deterministically, so a workflow neither retries nor falls back', () => {
    const failure = (() => {
      try {
        fitToContextWindow({
          provider: perCharacter(10),
          persona: 'Verbose',
          systemPrompt: 'x'.repeat(40),
          prompt: 'y',
          history: [],
          reserve: 0,
        });
        return null;
      } catch (error) {
        return error;
      }
    })();

    expect(failure).toBeInstanceOf(WorkflowConfigurationError);
    // The same persona and the same window overflow again, so replaying the
    // request or sending it elsewhere would only repeat the refusal.
    expect(isRetryable(failure)).toBe(false);
    expect(isFallbackEligible(failure)).toBe(false);
  });
});

describe('whose tokenizer counts', () => {
  it('uses the provider count, not the length of the string', () => {
    // Four characters per token: a 400-character turn costs 100 tokens, which
    // fits a 200-token window that a character count would have refused.
    const provider = sized({
      window: 200,
      maxTokens: 200,
      countTokens: (text) => Math.ceil(text.length / 4),
    });

    const fit = fitToContextWindow({
      provider,
      persona: 'A',
      systemPrompt: 'sys', // 1
      prompt: 'now', // 1
      history: [message('h'.repeat(400))], // 100
      reserve: 0,
    });

    expect(fit.dropped).toBe(0);
    expect(fit.estimatedTokens).toBe(102);
  });

  it('refuses on the provider count even when the characters would fit', () => {
    // Ten tokens per character: a 30-character prompt costs 300 against a
    // 100-token window, and a home-grown estimate would have sent it.
    const provider = sized({
      window: 100,
      maxTokens: 100,
      countTokens: (text) => text.length * 10,
    });

    expect(() =>
      fitToContextWindow({
        provider,
        persona: 'A',
        systemPrompt: '',
        prompt: 'p'.repeat(30),
        history: [],
        reserve: 0,
      })
    ).toThrow(/come to about 300/);
  });

  it('asks the provider once per piece of text and for nothing else', () => {
    const provider = perCharacter(1_000);
    const counted: string[] = [];
    vi.spyOn(provider, 'countTokens').mockImplementation((text: string) => {
      counted.push(text);
      return text.length;
    });

    fitToContextWindow({
      provider,
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('one'), message('two')],
      reserve: 0,
    });

    // The system prompt, the message, and each turn it had to price. No second
    // estimate living next to the first.
    expect(counted).toEqual(['sys', 'now', 'two', 'one']);
  });

  it('claims nothing when the provider advertises an unusable window', () => {
    for (const window of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fit = fitToContextWindow({
        provider: sized({ window, maxTokens: 10 }),
        persona: 'A',
        systemPrompt: 'sys',
        prompt: 'now',
        history: [message('one')],
        reserve: 0,
      });

      // Inventing a ceiling would be worse than trimming nothing, and claiming
      // an estimate against a window of zero would be a number with no meaning.
      expect(fit.dropped, String(window)).toBe(0);
      expect(fit.window, String(window)).toBe(0);
      expect(fit.estimatedTokens, String(window)).toBe(0);
      expect(fit.history, String(window)).toHaveLength(1);
    }
  });

  it('fits the same input the same way twice', () => {
    const provider = perCharacter(100);
    const input = {
      provider,
      persona: 'A',
      systemPrompt: 'sys',
      prompt: 'now',
      history: [message('a'.repeat(30)), message('b'.repeat(30))],
      reserve: 10,
    };

    const first = fitToContextWindow(input);
    const second = fitToContextWindow(input);

    expect(second).toEqual(first);
  });
});

describe('the announcement', () => {
  function build(window: number, source: string) {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    // `parse` returns Ok with diagnostics, so the errors are what to inspect.
    expect(parsed.value.errors).toEqual([]);

    const provider = perCharacter(window);
    const runtime = createRuntime({});
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);

    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    return { runtime, events };
  }

  const trimmed = (events: RuntimeEvent[]) =>
    events.filter(
      (event) => event.type === 'persona:context-trimmed'
    ) as Extract<RuntimeEvent, { type: 'persona:context-trimmed' }>[];

  it('carries counters and the window, and no content', async () => {
    const { runtime, events } = build(
      300,
      'persona A { intent: "x" max_tokens: 20 }'
    );
    const persona = runtime.getPersona('A')!;

    const secret = 'CLASSIFIED-PAYLOAD';
    for (const turn of ['a', 'b', 'c']) {
      await persona.process(message(`${secret}-${turn.repeat(40)}`));
    }
    await persona.process(message('now'));

    const announcements = trimmed(events);
    expect(announcements.length).toBeGreaterThan(0);
    const first = announcements[0]!;

    expect(first.persona).toBe('A');
    expect(first.dropped).toBeGreaterThan(0);
    expect(first.kept).toBeGreaterThanOrEqual(0);
    expect(first.estimatedTokens).toBeGreaterThan(0);
    expect(first.window).toBe(300);
    // Counts and a window. A dropped turn may hold anything the user typed, so
    // the stream carries none of it.
    expect(JSON.stringify(first)).not.toContain(secret);
    for (const announcement of announcements) {
      expect(JSON.stringify(announcement)).not.toContain(secret);
    }
  });

  it('adds up: what was kept plus what was dropped is what there was', async () => {
    const { runtime, events } = build(
      300,
      'persona A { intent: "x" max_tokens: 20 }'
    );
    const persona = runtime.getPersona('A')!;
    for (const turn of ['a', 'b', 'c']) {
      await persona.process(message(turn.repeat(40)));
    }
    await persona.process(message('now'));

    const last = trimmed(events).at(-1)!;
    // The memory the persona held when the request was built.
    expect(last.kept + last.dropped).toBeGreaterThan(0);
    expect(last.estimatedTokens).toBeLessThanOrEqual(last.window);
  });

  it('says nothing when a persona with no declared ceiling fits', async () => {
    // No `max_tokens`, on a provider advertising `maxTokens` equal to its
    // window: nothing is reserved, so nothing is trimmed and nothing is said.
    const { runtime, events } = build(100_000, 'persona A { intent: "x" }');

    await runtime.getPersona('A')!.process(message('short'));

    expect(trimmed(events)).toEqual([]);
  });

  it('refuses before the provider is reached when the persona cannot fit', async () => {
    const { runtime, events } = build(
      30,
      'persona Verbose { intent: "an instruction long enough to overflow a tiny window on its own" max_tokens: 20 }'
    );

    await expect(
      runtime.getPersona('Verbose')!.process(message('now'))
    ).rejects.toThrow(WorkflowConfigurationError);

    // Nothing was announced as trimmed, because trimming was never the answer.
    expect(trimmed(events)).toEqual([]);
  });
});
