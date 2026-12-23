/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — two limits for a send that makes several provider calls
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A declared ensemble calls every source; a declared chain may call every
 * member `retries + 1` times. The budget used to reserve the worst case of
 * **one** call for such a send, so a total meant to hold one ensemble of three
 * let three of them in flight at once.
 *
 * The two limits are now distinct, and this file pins both down:
 *
 * - `perInvocation` is the **per-call ceiling**: each provider call is judged
 *   alone, never the sum — and it is judged before anything cumulative, so a
 *   call it refuses takes nothing from any total.
 * - `perPersona` / `total` are **cumulative**: a send reserves the sum of the
 *   worst cases of every call it may make — ×N for an ensemble, ×(retries+1)
 *   ×members for a chain — before the first call, and settles on the calls
 *   actually made.
 *
 * Every member here counts a fixed number of prompt tokens and the persona
 * declares `max_tokens: 2000`, so one call's worst case is exactly
 * `promptTokens + 2000`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime, type Message, type Runtime } from '../../src/runtime';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import {
  TokenBudget,
  TokenBudgetError,
  type TokenBudgetConfig,
} from '../../src/runtime/token-budget';
import { parseAnalysed } from '../helpers/analysed';

const USAGE = { promptTokens: 100, completionTokens: 50, totalTokens: 150 };

/**
 * A scripted source whose token count is fixed, so its worst case is known,
 * and which may answer after a delay so concurrent sends overlap.
 */
class Member extends ScriptedProvider {
  calls = 0;

  constructor(
    name: string,
    turns: readonly { content?: string; error?: string; usage?: object }[],
    private readonly promptTokens = 0,
    private readonly delayMs = 0
  ) {
    super({ name, script: { '*': turns } });
  }

  override countTokens(): number {
    return this.promptTokens;
  }

  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.calls++;
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    return super.generateResponse(request);
  }
}

function approving(count: number) {
  return Array.from({ length: count }, () => ({
    content: 'approve',
    usage: USAGE,
  }));
}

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

const ENSEMBLE = `persona Gate {
  intent: "approve or reject"
  max_tokens: 2000
  providers { a: 0.4  b: 0.3  c: 0.3  fuse: weighted_vote(approve, reject) }
}`;

const TOLERANT_ENSEMBLE = `persona Gate {
  intent: "approve or reject"
  max_tokens: 2000
  providers { a: 0.4  b: 0.3  c: 0.3  fuse: weighted_vote(approve, reject)  quorum: 0.5 }
}`;

const CHAIN = `persona Chained {
  intent: "answer"
  max_tokens: 2000
  providers { a, b  retries: 2 }
}`;

const SINGLE = `persona Solo {
  intent: "answer"
  max_tokens: 2000
}`;

function build(
  source: string,
  members: Record<string, Member>,
  tokenBudget: TokenBudgetConfig,
  observer = new TokenBudget()
): { runtime: Runtime; observer: TokenBudget } {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const runtime = createRuntime({
    providers: new Map(Object.entries(members)),
    tokenBudget,
    // An uncapped parent: charged with every reservation, so its `spent` is
    // what the runtime's own counter holds, read through the public API.
    sharedBudgets: [observer],
  });
  const first = Object.values(members)[0];
  if (first) runtime.setDefaultProvider(first);
  runtime.load(parsed.value.program);
  return { runtime, observer };
}

async function refusalOf(promise: Promise<unknown>): Promise<TokenBudgetError> {
  const failure = await promise.then(
    () => null,
    (error: unknown) => error
  );
  expect(failure).toBeInstanceOf(TokenBudgetError);
  return failure as TokenBudgetError;
}

describe('(a) the per-call ceiling judges each provider call alone', () => {
  it('refuses the send when one source exceeds it, however much room the total has', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      // 500 prompt tokens: this source's call is 2,500, the others 2,000.
      c: new Member('c', approving(1), 500),
    };
    const { runtime, observer } = build(ENSEMBLE, members, {
      perInvocation: 2_200,
      total: 1_000_000,
    });

    const failure = await refusalOf(
      runtime.getPersona('Gate')!.process(message('q'))
    );

    expect(failure.refusal).toMatchObject({
      scope: 'invocation',
      limit: 2_200,
      worstCase: 2_500,
      calls: 1,
      spent: 0,
    });
    expect(failure.message).toContain('per-call ceiling');
    // Refused before any source was called, and nothing was reserved.
    expect(members.a.calls + members.b.calls + members.c.calls).toBe(0);
    expect(observer.spent).toBe(0);
  });

  it('refuses a single call over the ceiling while the total has ample room', async () => {
    const solo = new Member('solo', approving(1), 500);
    const { runtime } = build(
      SINGLE,
      { solo },
      {
        perInvocation: 2_200,
        total: 1_000_000,
      }
    );

    const failure = await refusalOf(
      runtime.getPersona('Solo')!.process(message('q'))
    );

    expect(failure.refusal.scope).toBe('invocation');
    expect(failure.refusal.worstCase).toBe(2_500);
    expect(solo.calls).toBe(0);
  });

  it('is never multiplied: three calls at the ceiling pass a ceiling one call wide', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    // 2,000 per call, three calls: 6,000 in all — three times the ceiling,
    // and every call exactly at it.
    const { runtime } = build(ENSEMBLE, members, { perInvocation: 2_000 });

    const response = await runtime.getPersona('Gate')!.process(message('q'));

    expect(response.content).toBe('approve');
    expect(members.a.calls + members.b.calls + members.c.calls).toBe(3);
  });

  it('refuses on the ceiling before a cumulative budget is consulted — and takes nothing', () => {
    const parent = new TokenBudget({ total: 50 });
    const child = new TokenBudget({ perInvocation: 100, total: 10 }, [parent]);

    // The calls overrun this budget's total, the parent's total and the
    // ceiling: the ceiling is what refuses, because it is stateless and is
    // judged first, on every counter.
    const refused = child.reserve('A', [60, 120]);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.refusal).toMatchObject({
      scope: 'invocation',
      worstCase: 120,
      calls: 1,
      shared: false,
    });
    expect(child.spent).toBe(0);
    expect(parent.spent).toBe(0);
  });

  it("applies a shared parent's ceiling to each call too", () => {
    const parent = new TokenBudget({ perInvocation: 100 });
    const child = new TokenBudget({ total: 10_000 }, [parent]);

    const refused = child.reserve('A', [90, 101, 10]);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.refusal).toMatchObject({
      scope: 'invocation',
      worstCase: 101,
      shared: true,
    });
    expect(child.reserve('A', [100, 100, 100]).ok).toBe(true);
  });
});

describe('(b) the cumulative budget reserves every call of the send', () => {
  it('reserves 6,000 for an ensemble of three sources at 2,000, not 2,000', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    const reserve = vi.spyOn(TokenBudget.prototype, 'reserve');
    try {
      const { runtime, observer } = build(ENSEMBLE, members, {
        total: 10_000,
      });

      await runtime.getPersona('Gate')!.process(message('q'));

      const taken = reserve.mock.results[0]!.value as {
        ok: true;
        reservation: { worstCase: number };
      };
      expect(reserve.mock.calls[0]![1]).toEqual([2_000, 2_000, 2_000]);
      expect(taken.ok).toBe(true);
      expect(taken.reservation.worstCase).toBe(6_000);
      // Settled on what the three calls reported: 3 × 150.
      expect(observer.spent).toBe(450);
    } finally {
      reserve.mockRestore();
    }
  });

  it('refuses an ensemble whose three calls fit the ceiling one by one but not the total together', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    const { runtime, observer } = build(ENSEMBLE, members, {
      perInvocation: 2_000,
      total: 5_000,
    });

    const failure = await refusalOf(
      runtime.getPersona('Gate')!.process(message('q'))
    );

    expect(failure.refusal).toMatchObject({
      scope: 'runtime',
      limit: 5_000,
      worstCase: 6_000,
      calls: 3,
      spent: 0,
    });
    expect(failure.message).toContain('send of 3 provider calls');
    expect(members.a.calls + members.b.calls + members.c.calls).toBe(0);
    expect(observer.spent).toBe(0);
  });

  it('lets one of two concurrent ensembles through a total of 10,000', async () => {
    // Before the fix each send reserved 2,000: both fitted, and six calls
    // whose worst case is 12,000 ran under a budget of 10,000.
    const members = {
      a: new Member('a', approving(2), 0, 30),
      b: new Member('b', approving(2), 0, 30),
      c: new Member('c', approving(2), 0, 30),
    };
    const { runtime } = build(ENSEMBLE, members, { total: 10_000 });
    const persona = runtime.getPersona('Gate')!;

    const settled = await Promise.allSettled([
      persona.process(message('one')),
      persona.process(message('two')),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const rejected = settled.filter(
      (s): s is PromiseRejectedResult => s.status === 'rejected'
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(TokenBudgetError);
    expect(members.a.calls + members.b.calls + members.c.calls).toBe(3);
  });

  it('keeps a source that failed after being reached at its worst case', async () => {
    const members = {
      a: new Member('a', [{ error: 'upstream 503' }]),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    const { runtime, observer } = build(TOLERANT_ENSEMBLE, members, {
      total: 10_000,
    });

    const response = await runtime.getPersona('Gate')!.process(message('q'));

    expect(response.content).toBe('approve');
    // The quorum absorbed the failure; the budget does not: 2,000 for the
    // failed source, 150 + 150 for the two that reported.
    expect(observer.spent).toBe(2_300);
  });

  it('reserves members × (retries + 1) for a chain, and settles on the attempts made', async () => {
    const members = {
      a: new Member('a', [{ error: 'upstream 503' }, ...approving(1)]),
      b: new Member('b', approving(1)),
    };
    const reserve = vi.spyOn(TokenBudget.prototype, 'reserve');
    try {
      const { runtime, observer } = build(CHAIN, members, { total: 12_000 });

      const response = await runtime
        .getPersona('Chained')!
        .process(message('q'));

      expect(response.content).toBe('approve');
      // Two members, three attempts each: six calls of 2,000.
      expect(reserve.mock.calls[0]![1]).toEqual(Array(6).fill(2_000));
      // One failed attempt kept at its worst case, one answer as reported;
      // the four attempts never made are released.
      expect(members.a.calls).toBe(2);
      expect(members.b.calls).toBe(0);
      expect(observer.spent).toBe(2_000 + 150);
    } finally {
      reserve.mockRestore();
    }
  });

  it('settles a streamed chain on the attempts made, as the buffered one', async () => {
    const members = {
      a: new Member('a', [{ error: 'upstream 503' }, ...approving(1)]),
      b: new Member('b', approving(1)),
    };
    const { runtime, observer } = build(CHAIN, members, { total: 12_000 });

    const iterator = runtime.getPersona('Chained')!.processStream(message('q'));
    let text = '';
    for (
      let next = await iterator.next();
      !next.done;
      next = await iterator.next()
    ) {
      text += next.value.chunk;
    }

    expect(text).toBe('approve');
    // Failover before the first chunk: the failed attempt at its worst case,
    // the streamed answer as its final chunk reported it.
    expect(members.a.calls).toBe(2);
    expect(observer.spent).toBe(2_000 + 150);
  });

  it('refuses a chain whose attempts together exceed the total', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
    };
    const { runtime } = build(CHAIN, members, { total: 10_000 });

    const failure = await refusalOf(
      runtime.getPersona('Chained')!.process(message('q'))
    );

    expect(failure.refusal).toMatchObject({
      scope: 'runtime',
      worstCase: 12_000,
      calls: 6,
    });
    expect(members.a.calls + members.b.calls).toBe(0);
  });
});

describe('(c) each limit works without the other', () => {
  it('a ceiling alone caps each call and leaves the sum uncapped', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    const { runtime, observer } = build(ENSEMBLE, members, {
      perInvocation: 2_000,
    });

    await runtime.getPersona('Gate')!.process(message('q'));

    // Enforced — the ceiling alone makes the budget reserve and settle.
    expect(observer.spent).toBe(450);

    const wide = {
      a: new Member('a', approving(1), 1),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1)),
    };
    const refused = build(ENSEMBLE, wide, { perInvocation: 2_000 });
    const failure = await refusalOf(
      refused.runtime.getPersona('Gate')!.process(message('q'))
    );
    expect(failure.refusal.scope).toBe('invocation');
    expect(failure.refusal.worstCase).toBe(2_001);
  });

  it('a total alone admits any single call that fits it, and judges the sum', async () => {
    const members = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      // 2,500 for this source: no ceiling is set, so only the sum counts.
      c: new Member('c', approving(1), 500),
    };
    const { runtime } = build(ENSEMBLE, members, { total: 6_500 });

    const response = await runtime.getPersona('Gate')!.process(message('q'));
    expect(response.content).toBe('approve');

    const tight = {
      a: new Member('a', approving(1)),
      b: new Member('b', approving(1)),
      c: new Member('c', approving(1), 500),
    };
    const refused = build(ENSEMBLE, tight, { total: 6_499 });
    const failure = await refusalOf(
      refused.runtime.getPersona('Gate')!.process(message('q'))
    );
    expect(failure.refusal).toMatchObject({
      scope: 'runtime',
      worstCase: 6_500,
      calls: 3,
    });
  });

  it('refuses a reservation that covers no call', () => {
    expect(() => new TokenBudget({ total: 10 }).reserve('A', [])).toThrow(
      RangeError
    );
    expect(() =>
      new TokenBudget({ total: 10 }).reserve('A', [1, Number.NaN])
    ).toThrow(RangeError);
  });
});
