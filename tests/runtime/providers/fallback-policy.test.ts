/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the fallback policy a chain actually applies (ADR-011, ROADMAP 10.2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `FallbackConfig.strategy` and `maxRetries` were declared, defaulted and given
 * builder setters that callers used — and read by no execution path: every call
 * tried each provider once, in declaration order. An API that invites a setting
 * nothing reads is worse than a missing one, and this file is what makes the
 * difference observable.
 *
 * Each test states the behaviour that was absent, never the implementation:
 * which provider answered, how many attempts it took, and what the caller is
 * told when the chain gives up.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  FALLBACK_RETRY_LIMITS,
  FallbackChain,
  FallbackChainBuilder,
} from '../../../src/runtime/providers/fallback';
import { ProviderHealthMonitor } from '../../../src/runtime/providers/health';
import { MockProvider } from '../../../src/runtime/providers/mock';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import {
  ProviderInvocationError,
  WorkflowCancelledError,
} from '../../../src/runtime/workflow/errors';

const REQUEST: GenerationRequest = {
  prompt: 'review this',
  metadata: { persona: 'Auditor' },
};

function answer(content: string): GenerationResponse {
  return {
    content,
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    finishReason: 'stop',
  };
}

/** A provider that answers, or fails a given number of times first. */
function flaky(
  name: string,
  options: { failures?: number; latencyMs?: number } = {}
): { provider: AIProvider; calls: () => number } {
  let calls = 0;
  const failures = options.failures ?? 0;
  const provider = new MockProvider();

  vi.spyOn(provider, 'generateResponse').mockImplementation(async () => {
    calls++;
    if (calls <= failures) throw new Error(`${name} failed (call ${calls})`);
    if (options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    }
    return answer(name);
  });

  return { provider, calls: () => calls };
}

/** A monitor reporting a fixed health picture, without running a probe. */
function monitorFor(
  provider: AIProvider,
  status: 'healthy' | 'degraded' | 'unhealthy',
  options: { latency?: number; failures?: number } = {}
): ProviderHealthMonitor {
  const monitor = new ProviderHealthMonitor(provider);
  vi.spyOn(monitor, 'getStatus').mockReturnValue({
    status,
    timestamp: new Date(),
    latency: options.latency,
  });
  vi.spyOn(monitor, 'isAvailable').mockReturnValue(status !== 'unhealthy');
  const checked = new Date();
  vi.spyOn(monitor, 'getStats').mockReturnValue({
    circuitState: 'closed',
    failureCount: options.failures ?? 0,
    successCount: 0,
    lastCheck: checked,
    lastResult: { status, timestamp: checked, latency: options.latency },
  });
  return monitor;
}

describe('strategy decides the order, and it used to decide nothing', () => {
  it('sequential tries the providers in declaration order', async () => {
    const a = flaky('a', { failures: 1 });
    const b = flaky('b');
    const chain = new FallbackChain(
      new Map([
        ['a', a.provider],
        ['b', b.provider],
      ]),
      ['a', 'b'],
      new Map(),
      { strategy: 'sequential' }
    );

    const result = await chain.generateResponse(REQUEST);

    expect(result.provider).toBe('b');
    expect(result.result.content).toBe('b');
  });

  it('fastest tries the lowest measured latency first', async () => {
    const slow = flaky('slow');
    const quick = flaky('quick');
    const chain = new FallbackChain(
      new Map([
        ['slow', slow.provider],
        ['quick', quick.provider],
      ]),
      // Declared slow-first on purpose: declaration order must lose here, or
      // the strategy is doing nothing.
      ['slow', 'quick'],
      new Map([
        ['slow', monitorFor(slow.provider, 'healthy', { latency: 900 })],
        ['quick', monitorFor(quick.provider, 'healthy', { latency: 40 })],
      ]),
      { strategy: 'fastest' }
    );

    const result = await chain.generateResponse(REQUEST);

    expect(result.provider).toBe('quick');
    expect(slow.calls()).toBe(0);
  });

  it('ranks an unmeasured provider last, because unknown is not fast', async () => {
    const measured = flaky('measured');
    const unknown = flaky('unknown');
    const chain = new FallbackChain(
      new Map([
        ['unknown', unknown.provider],
        ['measured', measured.provider],
      ]),
      ['unknown', 'measured'],
      new Map([
        // No latency reported for `unknown`.
        ['unknown', monitorFor(unknown.provider, 'healthy')],
        [
          'measured',
          monitorFor(measured.provider, 'healthy', { latency: 500 }),
        ],
      ]),
      { strategy: 'fastest' }
    );

    const result = await chain.generateResponse(REQUEST);

    expect(result.provider).toBe('measured');
    expect(unknown.calls()).toBe(0);
  });

  it('health-based prefers healthy, then the fewest failures', async () => {
    const degraded = flaky('degraded');
    const shaky = flaky('shaky');
    const solid = flaky('solid');
    const chain = new FallbackChain(
      new Map([
        ['degraded', degraded.provider],
        ['shaky', shaky.provider],
        ['solid', solid.provider],
      ]),
      ['degraded', 'shaky', 'solid'],
      new Map([
        ['degraded', monitorFor(degraded.provider, 'degraded')],
        ['shaky', monitorFor(shaky.provider, 'healthy', { failures: 7 })],
        ['solid', monitorFor(solid.provider, 'healthy', { failures: 0 })],
      ]),
      { strategy: 'health-based' }
    );

    const result = await chain.generateResponse(REQUEST);

    expect(result.provider).toBe('solid');
    expect(degraded.calls()).toBe(0);
    expect(shaky.calls()).toBe(0);
  });

  it('keeps declaration order as the tiebreak, so the chain is deterministic', async () => {
    const first = flaky('first');
    const second = flaky('second');
    const monitors = new Map([
      ['first', monitorFor(first.provider, 'healthy', { latency: 100 })],
      ['second', monitorFor(second.provider, 'healthy', { latency: 100 })],
    ]);

    for (const strategy of ['fastest', 'health-based'] as const) {
      const chain = new FallbackChain(
        new Map([
          ['first', first.provider],
          ['second', second.provider],
        ]),
        ['first', 'second'],
        monitors,
        { strategy }
      );

      const result = await chain.generateResponse(REQUEST);
      expect(result.provider, `strategy ${strategy}`).toBe('first');
    }
  });
});

describe('maxRetries is read, and bounded', () => {
  it('retries the same provider before moving to the next', async () => {
    const a = flaky('a', { failures: 2 });
    const b = flaky('b');
    const chain = new FallbackChain(
      new Map([
        ['a', a.provider],
        ['b', b.provider],
      ]),
      ['a', 'b'],
      new Map(),
      {
        maxRetries: 2,
        backoff: {
          strategy: 'constant',
          delayMs: 1,
          maxDelayMs: 1,
          jitter: false,
        },
      }
    );

    const result = await chain.generateResponse(REQUEST);

    // Three attempts on `a` (one plus two retries), and the third succeeded,
    // so `b` was never needed.
    expect(a.calls()).toBe(3);
    expect(result.provider).toBe('a');
    expect(result.attemptCount).toBe(3);
    expect(b.calls()).toBe(0);
  });

  it('attempts each provider once when no retry is configured', async () => {
    const a = flaky('a', { failures: 5 });
    const b = flaky('b');
    const chain = new FallbackChain(
      new Map([
        ['a', a.provider],
        ['b', b.provider],
      ]),
      ['a', 'b']
    );

    const result = await chain.generateResponse(REQUEST);

    // The default is what the chain did while the field was never read.
    expect(a.calls()).toBe(1);
    expect(result.provider).toBe('b');
    expect(result.attemptCount).toBe(2);
  });

  it('refuses a retry count outside the bound instead of clamping it', () => {
    const a = flaky('a');
    const providers = new Map([['a', a.provider]]);

    expect(
      () =>
        new FallbackChain(providers, ['a'], new Map(), {
          maxRetries: FALLBACK_RETRY_LIMITS.max + 1,
        })
    ).toThrow(RangeError);
    expect(
      () => new FallbackChain(providers, ['a'], new Map(), { maxRetries: -1 })
    ).toThrow(RangeError);
    expect(
      () => new FallbackChain(providers, ['a'], new Map(), { maxRetries: 1.5 })
    ).toThrow(RangeError);
    // A caller asking for 500 retries has misunderstood the field; silently
    // giving them 10 would hide that.
    expect(() =>
      new FallbackChainBuilder()
        .withProviders('a')
        .withMaxRetries(500)
        .build(providers)
    ).toThrow(/between 0 and 10/);
  });

  it('refuses a non-positive timeout', () => {
    const a = flaky('a');
    expect(
      () =>
        new FallbackChain(new Map([['a', a.provider]]), ['a'], new Map(), {
          timeout: 0,
        })
    ).toThrow(RangeError);
  });
});

describe('what the caller is told when the chain gives up', () => {
  it('classifies an exhausted chain as a provider failure', async () => {
    const a = flaky('a', { failures: 1 });
    const b = flaky('b', { failures: 1 });
    const chain = new FallbackChain(
      new Map([
        ['a', a.provider],
        ['b', b.provider],
      ]),
      ['a', 'b']
    );

    const failure = await chain
      .generateResponse(REQUEST)
      .catch((error: unknown) => error);

    // Classified, so the failure taxonomy can decide retry / escalate /
    // fallback on it instead of receiving a bare Error it cannot route.
    expect(failure).toBeInstanceOf(ProviderInvocationError);
    expect((failure as ProviderInvocationError).code).toBe(
      'PROVIDER_INVOCATION'
    );
    // Named after the persona the request carries, not "(unnamed)".
    expect((failure as Error).message).toContain('Auditor');
    expect((failure as Error).cause).toBeInstanceOf(AggregateError);
    expect(((failure as Error).cause as AggregateError).errors).toHaveLength(2);
  });

  it('cancels instead of trying the next provider', async () => {
    const a = flaky('a', { failures: 1 });
    const b = flaky('b');
    const controller = new AbortController();
    controller.abort();

    const chain = new FallbackChain(
      new Map([
        ['a', a.provider],
        ['b', b.provider],
      ]),
      ['a', 'b']
    );

    const failure = await chain
      .generateResponse({ ...REQUEST, signal: controller.signal })
      .catch((error: unknown) => error);

    // A cancelled run is not a provider failure: continuing down the chain
    // would be doing work the caller already called off.
    expect(failure).toBeInstanceOf(WorkflowCancelledError);
    expect(a.calls()).toBe(0);
    expect(b.calls()).toBe(0);
  });

  it('times out a provider that ignores its abort signal', async () => {
    // The timeout is raced, not merely signalled: a provider that never looks
    // at the signal would otherwise make it inert, and a timeout that depends
    // on the goodwill of what it bounds is not a timeout.
    const stubborn = new MockProvider();
    vi.spyOn(stubborn, 'generateResponse').mockImplementation(
      () =>
        new Promise<GenerationResponse>((resolve) =>
          setTimeout(() => resolve(answer('too late')), 10_000)
        )
    );
    const quick = flaky('quick');

    const chain = new FallbackChain(
      new Map([
        ['stubborn', stubborn],
        ['quick', quick.provider],
      ]),
      ['stubborn', 'quick'],
      new Map(),
      { timeout: 20 }
    );

    const result = await chain.generateResponse(REQUEST);

    expect(result.provider).toBe('quick');
    expect(result.errors[0]?.error.message).toContain('no response within');
  });
});
