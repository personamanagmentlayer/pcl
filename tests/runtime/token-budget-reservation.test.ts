/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — token budgets are reserved, shared and charged on every path
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Four defects this file pins down, each with a test that failed before the
 * fix:
 *
 * - **TOCTOU (ADR-049 B3/G1, P1).** The budget was *checked* before the
 *   provider call and *recorded* after it. N concurrent calls all passed the
 *   check before the first recorded: up to N× the budget. The worst case is
 *   now reserved at the moment it is judged.
 * - **Shared counters.** `RuntimeConfig.sharedBudgets` are judged and
 *   charged with the runtime's own budget, all or none.
 * - **The incremental stream (P2)** reached the provider with no check and
 *   no charge at all.
 * - **A provider that reports no usage (P3)** left the budget untouched: it
 *   is now charged its reserved worst case (ADR-049 B5 e), never less.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRuntime, type Message } from '../../src/runtime';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { TokenBudget, TokenBudgetError } from '../../src/runtime/token-budget';
import { WorkflowCancelledError } from '../../src/runtime/workflow/errors';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = 'persona A { intent: "x" max_tokens: 100 }';

function message(content: string): Message {
  return {
    id: `m-${content}`,
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

/**
 * A provider that answers after `delayMs` — long enough for every concurrent
 * call to be in flight at once — reporting `tokens` of usage (or none).
 */
function slow(
  delayMs: number,
  tokens: number | null
): MockProvider & { calls: () => number; requests: GenerationRequest[] } {
  let calls = 0;
  const requests: GenerationRequest[] = [];
  const provider = new MockProvider();
  vi.spyOn(provider, 'generateResponse').mockImplementation(
    async (request: GenerationRequest) => {
      calls++;
      requests.push(request);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return {
        content: 'ok answer',
        finishReason: 'stop',
        ...(tokens === null
          ? {}
          : {
              usage: {
                promptTokens: tokens - 1,
                completionTokens: 1,
                totalTokens: tokens,
              },
            }),
      } as GenerationResponse;
    }
  );
  return Object.assign(provider, { calls: () => calls, requests });
}

function runtimeWith(
  provider: AIProvider,
  config: Parameters<typeof createRuntime>[0] = {}
) {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  const runtime = createRuntime(config);
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return runtime;
}

/** The worst case of the first call: what the runtime reserves for it. */
function firstWorstCase(): number {
  const provider = new MockProvider();
  const persona = runtimeWith(provider).getPersona('A')!;
  const system = (
    persona as unknown as { buildSystemPrompt(): string }
  ).buildSystemPrompt();
  return provider.countTokens(`${system}\nq`) + 100;
}

describe('a reservation closes the check-then-spend race (P1, B3/G1)', () => {
  it('lets exactly one of N concurrent calls through a budget that holds one worst case', async () => {
    const worst = firstWorstCase();
    const provider = slow(30, 10);
    // Room for one worst case and a half: never for two.
    const runtime = runtimeWith(provider, {
      tokenBudget: { total: Math.floor(worst * 1.5) },
    });
    const persona = runtime.getPersona('A')!;

    const settled = await Promise.allSettled(
      Array.from({ length: 6 }, () => persona.process(message('q')))
    );

    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const refused = settled.filter(
      (s) =>
        s.status === 'rejected' &&
        (s as PromiseRejectedResult).reason instanceof TokenBudgetError
    );
    expect(fulfilled).toHaveLength(1);
    expect(refused).toHaveLength(5);
    // The refusal happened before the provider: one call reached it.
    expect(provider.calls()).toBe(1);
  });

  it('settles on the cost reported, not on the worst case, once the call returns', async () => {
    const provider = slow(0, 7);
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });

    await runtime.getPersona('A')!.process(message('q'));

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    expect(tracker.spent).toBe(7);
    expect(tracker.spentBy('A')).toBe(7);
  });

  it('keeps the worst case charged when the provider failed after being reached', async () => {
    const provider = new MockProvider();
    vi.spyOn(provider, 'generateResponse').mockRejectedValue(
      new Error('upstream 500')
    );
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });

    await expect(
      runtime.getPersona('A')!.process(message('q'))
    ).rejects.toThrow();

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    // Whether the vendor billed is unknown: assuming it did not is the
    // direction that lets spend escape the budget.
    expect(tracker.spent).toBe(firstWorstCase());
  });

  it('releases the reservation of a call cancelled before the provider was reached', async () => {
    const provider = slow(0, 10);
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });
    const controller = new AbortController();
    controller.abort();

    await expect(
      runtime
        .getPersona('A')!
        .process(message('q'), { signal: controller.signal })
    ).rejects.toBeInstanceOf(WorkflowCancelledError);

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    expect(tracker.spent).toBe(0);
    expect(provider.calls()).toBe(0);
  });
});

describe('sharedBudgets: one counter for several runtimes', () => {
  it('lets one call through across two runtimes whose shared total holds one worst case', async () => {
    const worst = firstWorstCase();
    const shared = new TokenBudget({ total: Math.floor(worst * 1.5) });
    const first = slow(30, 10);
    const second = slow(30, 10);
    const a = runtimeWith(first, { sharedBudgets: [shared] });
    const b = runtimeWith(second, { sharedBudgets: [shared] });

    const settled = await Promise.allSettled([
      a.getPersona('A')!.process(message('q')),
      b.getPersona('A')!.process(message('q')),
      a.getPersona('A')!.process(message('q')),
      b.getPersona('A')!.process(message('q')),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(first.calls() + second.calls()).toBe(1);
    const refusal = settled.find((s) => s.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(String(refusal?.reason)).toContain('shared runtime token budget');
    // The shared counter holds the settled cost of the one call.
    expect(shared.spent).toBe(10);
  });

  it('reserves on every counter or on none', () => {
    const parent = new TokenBudget({ total: 100 });
    const child = new TokenBudget({ total: 1_000 }, [parent]);

    const refused = child.reserve('A', 150);

    expect(refused.ok).toBe(false);
    expect(child.spent).toBe(0);
    expect(parent.spent).toBe(0);

    const taken = child.reserve('A', 60);
    if (!taken.ok) throw new Error('expected the reservation to fit');
    expect(parent.spent).toBe(60);
    taken.reservation.settle(20);
    taken.reservation.release(); // one-shot: no effect after settle
    expect(parent.spent).toBe(20);
    expect(child.spent).toBe(20);
  });

  it('counts a diamond parent once', () => {
    const root = new TokenBudget({ total: 1_000 });
    const child = new TokenBudget({}, [root, root]);
    const taken = child.reserve('A', 10);
    if (!taken.ok) throw new Error('expected the reservation to fit');
    expect(root.spent).toBe(10);
    expect(child.enforced).toBe(true);
  });

  it('refuses a worst case that is not a finite number', () => {
    expect(() => new TokenBudget({ total: 10 }).reserve('A', NaN)).toThrow(
      RangeError
    );
  });
});

describe('the incremental stream takes budget (P2)', () => {
  /** A provider that streams two chunks and reports `tokens` (or none). */
  function streaming(tokens: number | null) {
    const provider = new MockProvider();
    let calls = 0;
    vi.spyOn(provider, 'streamResponse').mockImplementation(
      async function* (): AsyncIterable<GenerationChunk> {
        calls++;
        yield { content: 'part ', done: false };
        yield {
          content: 'two',
          done: true,
          finishReason: 'stop',
          ...(tokens === null
            ? {}
            : {
                usage: {
                  promptTokens: tokens - 1,
                  completionTokens: 1,
                  totalTokens: tokens,
                },
              }),
        };
      }
    );
    return Object.assign(provider, { calls: () => calls });
  }

  async function drain(
    iterator: AsyncIterator<{ chunk: string; done: boolean }>
  ): Promise<void> {
    for (
      let next = await iterator.next();
      !next.done;
      next = await iterator.next()
    ) {
      // drained
    }
  }

  it('is refused before the provider when its worst case does not fit', async () => {
    const provider = streaming(5);
    const runtime = runtimeWith(provider, {
      tokenBudget: { perInvocation: 20 },
    });

    await expect(
      drain(runtime.getPersona('A')!.processStream(message('q')))
    ).rejects.toBeInstanceOf(TokenBudgetError);
    expect(provider.calls()).toBe(0);
  });

  it('is charged what it cost', async () => {
    const provider = streaming(9);
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });

    await drain(runtime.getPersona('A')!.processStream(message('q')));

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    expect(provider.calls()).toBe(1);
    expect(tracker.spent).toBe(9);
  });

  it('keeps the worst case charged when its consumer abandons it', async () => {
    const provider = streaming(9);
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });
    const iterator = runtime.getPersona('A')!.processStream(message('q'));

    await iterator.next();
    await iterator.return?.();

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    expect(tracker.spent).toBe(firstWorstCase());
  });
});

describe('a provider that reports no usage is still charged (P3)', () => {
  // ADR-049 B5 (e): the reserved worst case, never less. The estimate of what
  // was sent and received is below it, and charging it would credit the
  // caller with spend nobody measured.
  it('a provider without usage is charged its reserved worst case', async () => {
    const provider = slow(0, null);
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });

    await runtime.getPersona('A')!.process(message('q'));

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    const sent = provider.requests[0]!;
    const estimate =
      provider.countTokens(`${sent.systemPrompt ?? ''}\n${sent.prompt}`) +
      provider.countTokens('ok answer');
    expect(tracker.spent).toBe(firstWorstCase());
    expect(tracker.spent).toBeGreaterThan(estimate);
  });

  it('charges the incremental stream its reserved worst case too', async () => {
    const provider = new MockProvider();
    vi.spyOn(provider, 'streamResponse').mockImplementation(
      async function* (): AsyncIterable<GenerationChunk> {
        yield { content: 'part ', done: false };
        yield { content: 'two', done: true, finishReason: 'stop' };
      }
    );
    const runtime = runtimeWith(provider, { tokenBudget: { total: 100_000 } });
    const iterator = runtime.getPersona('A')!.processStream(message('q'));
    for (
      let next = await iterator.next();
      !next.done;
      next = await iterator.next()
    ) {
      // drained
    }

    const tracker = (runtime as unknown as { tokenBudgetTracker: TokenBudget })
      .tokenBudgetTracker;
    expect(tracker.spent).toBe(firstWorstCase());
  });
});

describe('a windowed, labelled budget (ADR-049 B5 f)', () => {
  it('stops counting a settled charge once it leaves the window', () => {
    let now = 1_000;
    const budget = new TokenBudget({ total: 100 }, [], {
      windowMs: 60_000,
      now: () => now,
      label: 'caller',
    });

    const first = budget.reserve('A', 80);
    if (!first.ok) throw new Error('expected the first reservation to fit');
    first.reservation.settle(80);
    const refused = budget.reserve('A', 30);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.refusal.label).toBe('caller');

    now += 60_001;
    expect(budget.spent).toBe(0);
    expect(budget.reserve('A', 30).ok).toBe(true);
  });

  it('keeps a reservation in flight counted, however old', () => {
    let now = 0;
    const budget = new TokenBudget({ total: 100 }, [], {
      windowMs: 10,
      now: () => now,
    });
    const held = budget.reserve('A', 90);
    if (!held.ok) throw new Error('expected the reservation to fit');
    now += 1_000;
    expect(budget.spent).toBe(90);
    expect(budget.reserve('A', 20).ok).toBe(false);
  });

  it('reports its limits as configured, and refuses a window that is not positive', () => {
    const budget = new TokenBudget({ total: 10, perInvocation: 5 });
    expect(budget.limits).toEqual({ total: 10, perInvocation: 5 });
    expect(Object.isFrozen(budget.limits)).toBe(true);
    expect(() => new TokenBudget({}, [], { windowMs: 0 })).toThrow(RangeError);
    expect(() => new TokenBudget({}, [], { label: ' ' })).toThrow(RangeError);
  });
});
