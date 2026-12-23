/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — token budgets (OWASP LLM04, unbounded consumption)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The security model claimed "token budgets ✅" and there were none: a persona
 * could be invoked until the account ran dry, and the language bounded
 * iteration and ensemble fan-out without bounding the one resource those
 * multiply.
 *
 * The assertion that makes this a guard rather than a report is the first one:
 * the call is refused **before** the provider is reached. A budget that noticed
 * the overrun afterwards would be an alert, and this project's own rule is that
 * a log which triggers nothing protects nothing.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRuntime, type Message } from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import { TokenBudget } from '../../src/runtime/token-budget';
import type {
  AIProvider,
  GenerationResponse,
} from '../../src/runtime/providers';
import { parseAnalysed } from '../helpers/analysed';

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

/** A provider that always reports the same spend, and counts its calls. */
function spender(tokens: number): AIProvider & { calls: () => number } {
  let calls = 0;
  const provider = new MockProvider();
  vi.spyOn(provider, 'generateResponse').mockImplementation(async () => {
    calls++;
    return {
      content: 'ok',
      finishReason: 'stop',
      usage: {
        promptTokens: Math.floor(tokens / 2),
        completionTokens: Math.ceil(tokens / 2),
        totalTokens: tokens,
      },
    } satisfies GenerationResponse;
  });
  return Object.assign(provider, { calls: () => calls });
}

function build(
  tokenBudget: Record<string, number>,
  provider: AIProvider,
  source = 'persona A { intent: "x" max_tokens: 100 }'
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  const runtime = createRuntime({ tokenBudget });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return runtime;
}

describe('a budget refuses before the provider is called', () => {
  it('refuses an invocation whose worst case exceeds the per-call budget', async () => {
    const provider = spender(10);
    const runtime = build({ perInvocation: 50 }, provider);

    // max_tokens is 100, so the worst case already exceeds 50 before a single
    // token is spent. The point is the next assertion: the provider was never
    // reached.
    await expect(
      runtime.getPersona('A')!.process(message('review this'))
    ).rejects.toThrow(/would exceed the invocation token budget/);
    expect(provider.calls()).toBe(0);
  });

  it('lets a call through when its worst case fits', async () => {
    const provider = spender(10);
    const runtime = build({ perInvocation: 5_000 }, provider);

    const response = await runtime
      .getPersona('A')!
      .process(message('review this'));

    expect(response.content).toBe('ok');
    expect(provider.calls()).toBe(1);
  });

  it('stops a persona once its own budget is spent', async () => {
    const provider = spender(400);
    const runtime = build({ perPersona: 900 }, provider);
    const persona = runtime.getPersona('A')!;

    await persona.process(message('one'));
    await persona.process(message('two'));

    // 800 spent of 900, and the next call could cost up to 100 plus the prompt:
    // the third is refused on its worst case rather than after the fact, which
    // is why the budget is 900 and not 1000 — at 1000 the third call still fits
    // and the fourth does not.
    await expect(persona.process(message('three'))).rejects.toThrow(
      /would exceed the persona token budget/
    );
    expect(provider.calls()).toBe(2);
  });

  it('counts every persona against a runtime-wide budget', async () => {
    const provider = spender(400);
    const parsed = parseAnalysed(
      `persona A { intent: "a" max_tokens: 50 }
persona B { intent: "b" max_tokens: 50 }`
    );
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const runtime = createRuntime({ tokenBudget: { total: 850 } });
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);

    await runtime.getPersona('A')!.process(message('one'));
    await runtime.getPersona('B')!.process(message('two'));

    // One counter, not one per persona: B's spend counts against A's next call.
    await expect(
      runtime.getPersona('A')!.process(message('three'))
    ).rejects.toThrow(/would exceed the runtime token budget/);
  });

  it('says what it refused with, so the numbers can be acted on', async () => {
    const runtime = build({ perInvocation: 50 }, spender(10));

    const failure = await runtime
      .getPersona('A')!
      .process(message('x'))
      .then(() => null)
      .catch((error: unknown) => error as Error);

    expect(failure).toBeInstanceOf(Error);
    // The per-call ceiling: nothing already spent counts toward it, so the
    // message says what one call could cost and names the ceiling for what it
    // is, rather than reporting a meaningless "0 already spent".
    expect(failure!.message).toContain('one provider call could cost up to');
    expect(failure!.message).toContain('per-call ceiling');
    expect(failure!.message).toContain('the budget is 50');
    expect(failure!.message).toContain('lower max_tokens');
  });

  it('says what a cumulative budget already holds when it refuses', async () => {
    const runtime = build({ total: 50 }, spender(10));

    const failure = await runtime
      .getPersona('A')!
      .process(message('x'))
      .then(() => null)
      .catch((error: unknown) => error as Error);

    expect(failure!.message).toContain('0 already spent or reserved');
    expect(failure!.message).toContain('the budget is 50');
  });

  it('is a configuration failure, so a workflow does not retry it', async () => {
    const { isRetryable, isFallbackEligible } =
      await import('../../src/runtime/workflow/errors');
    const runtime = build({ perInvocation: 50 }, spender(10));

    const failure = await runtime
      .getPersona('A')!
      .process(message('x'))
      .catch((error: unknown) => error);

    // Deterministic: the same call with the same spend is refused again, so
    // retrying would burn the budget faster and falling back would spend from
    // the same one.
    expect(isRetryable(failure)).toBe(false);
    expect(isFallbackEligible(failure)).toBe(false);
  });
});

describe('with no budget, which is the default', () => {
  it('does not cap anything', async () => {
    const provider = spender(10_000);
    const runtime = build({}, provider);
    const persona = runtime.getPersona('A')!;

    for (let call = 0; call < 5; call++) {
      await persona.process(message(`call ${call}`));
    }

    // The honest limit, asserted rather than only documented: a runtime with no
    // budget has no cap, which is what the language shipped with.
    expect(provider.calls()).toBe(5);
  });
});

describe('the tracker itself', () => {
  it('refuses a budget that is not a positive number', () => {
    // 0 reads as "no spend allowed" to one reader and "uncapped" to another,
    // and the difference is the whole feature.
    expect(() => new TokenBudget({ total: 0 })).toThrow(RangeError);
    expect(() => new TokenBudget({ perPersona: -1 })).toThrow(RangeError);
    expect(() => new TokenBudget({ perInvocation: NaN })).toThrow(RangeError);
  });

  it('is not enforced when nothing is set', () => {
    expect(new TokenBudget({}).enforced).toBe(false);
    expect(new TokenBudget({ total: 1 }).enforced).toBe(true);
  });

  it('charges a settled reservation per persona and in total', () => {
    const budget = new TokenBudget({ total: 1_000 });

    for (const persona of ['A', 'B']) {
      const reserved = budget.reserve(persona, 50);
      if (!reserved.ok) throw new Error('expected the reservation to fit');
      reserved.reservation.settle(10);
    }

    expect(budget.spentBy('A')).toBe(10);
    expect(budget.spent).toBe(20);

    budget.reset();
    expect(budget.spent).toBe(0);
  });
});
