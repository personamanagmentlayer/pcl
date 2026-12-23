// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Provider registry reliability: rate limits, circuit breaker,
// cost records, HTTP status on errors, API key refusal
// ═══════════════════════════════════════════════════════════════════════════════
//
// Each block pins a defect measured on 2026-12-18 and the behaviour that
// replaced it. No live API is reachable from this host: SDK clients are real
// objects with their transport stubbed, which proves the error shapes PCL
// reads, not the vendors' protocols.

import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers/index';
import { ProviderRegistry } from '../../../src/runtime/providers/index';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { RateLimiter } from '../../../src/runtime/providers/rate-limiter';
import {
  httpStatusOf,
  providerError,
} from '../../../src/runtime/providers/request-helpers';
import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { OpenAIProvider } from '../../../src/runtime/providers/openai';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
import { CohereProvider } from '../../../src/runtime/providers/cohere';
import { GeminiProvider } from '../../../src/runtime/providers/gemini';
import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { BedrockProvider } from '../../../src/runtime/providers/bedrock';
import { UNSPECIFIED_MODEL } from '../../../src/runtime/providers/cost-meter';

const request: GenerationRequest = { prompt: 'hello', maxTokens: 20 };

function httpFailure(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

// ─────────────────────────────────────────────────────────────────────────────
// RateLimiter
// ─────────────────────────────────────────────────────────────────────────────

describe('RateLimiter window and token accounting', () => {
  const limiters: RateLimiter[] = [];
  const make = (config: ConstructorParameters<typeof RateLimiter>[0]) => {
    const limiter = new RateLimiter(config);
    limiters.push(limiter);
    return limiter;
  };

  afterEach(() => {
    vi.useRealTimers();
    for (const limiter of limiters.splice(0)) limiter.stop();
  });

  it('drops every expired request from the window, not every other one', async () => {
    vi.useFakeTimers();
    const limiter = make({
      maxRequests: 10,
      windowMs: 1_000,
      maxTokens: 1_000,
      queueRequests: false,
    });
    for (let i = 0; i < 4; i++) await limiter.acquire(10);
    expect(limiter.getStats()).toMatchObject({
      requestsInWindow: 4,
      tokensUsed: 40,
    });

    vi.advanceTimersByTime(1_001);

    expect(limiter.getStats()).toMatchObject({
      requestsInWindow: 0,
      tokensUsed: 0,
    });
  });

  it('never keeps the process alive: its queue timer is unref-ed', () => {
    const limiter = make({ queueRequests: true });
    const timer = (limiter as unknown as { processIntervalId: NodeJS.Timeout })
      .processIntervalId;
    expect(timer.hasRef()).toBe(false);
  });

  it('counts a queued request’s tokens when it is admitted', async () => {
    vi.useFakeTimers();
    const limiter = make({
      maxRequests: 10,
      windowMs: 1_000,
      maxTokens: 100,
      queueRequests: true,
    });
    await limiter.acquire(80);
    let admitted = false;
    const queued = limiter.acquire(50).then((reservation) => {
      admitted = true;
      return reservation;
    });

    // A request slot is free but the tokens are not: it keeps waiting.
    await vi.advanceTimersByTimeAsync(300);
    expect(admitted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await queued).tokens).toBe(50);
    expect(limiter.getStats().tokensUsed).toBe(50);
  });

  it('refuses at once a request larger than the whole token window', async () => {
    const limiter = make({ maxTokens: 100, queueRequests: true });
    await expect(limiter.acquire(101)).rejects.toThrow(
      'a request of 101 tokens exceeds the 100-token window'
    );
    expect(limiter.getStats().queueSize).toBe(0);
  });

  it('replaces a reservation by the settled usage, once', async () => {
    const limiter = make({ maxTokens: 1_000, queueRequests: false });
    const reservation = await limiter.acquire(300);
    expect(limiter.getStats().tokensUsed).toBe(300);

    reservation.settle(120);
    expect(limiter.getStats().tokensUsed).toBe(120);
    expect(reservation.tokens).toBe(120);
    expect(() => reservation.settle(10)).toThrow('already settled');
  });

  it('refuses to queue once stopped, since nothing would release it', async () => {
    const limiter = make({ maxRequests: 1, queueRequests: true });
    await limiter.acquire();
    limiter.stop();
    await expect(limiter.acquire()).rejects.toThrow('Rate limit exceeded');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ProviderRegistry.generateWithTracking
// ─────────────────────────────────────────────────────────────────────────────

describe('ProviderRegistry.generateWithTracking', () => {
  let registry: ProviderRegistry;
  let provider: MockProvider;

  beforeEach(() => {
    registry = new ProviderRegistry();
    provider = new MockProvider();
  });

  afterEach(() => {
    registry.clear();
    vi.restoreAllMocks();
  });

  it('counts the request’s tokens against maxTokens', async () => {
    registry.register(provider, {
      rateLimiter: { maxTokens: 60, queueRequests: false },
    });

    const first = await registry.generateWithTracking('mock', request);
    // The reservation (input + maxTokens) was replaced by the real usage.
    expect(registry.getRateLimitStats('mock')?.tokensUsed).toBe(
      first.usage.totalTokens
    );

    // Second reservation: 39 input + 20 output fits the window on its own
    // (59 <= 60) but no longer next to the first call's usage.
    const prompt = Array.from({ length: 30 }, () => 'word').join(' ');
    expect(provider.countTokens(prompt)).toBe(39);
    await expect(
      registry.generateWithTracking('mock', { prompt, maxTokens: 20 })
    ).rejects.toThrow(
      `Rate limit exceeded: ${first.usage.totalTokens} + 59 tokens over 60 in 60000ms window`
    );
  });

  it('keeps the reservation of a failed call: it may have been billed', async () => {
    registry.register(provider, {
      rateLimiter: { maxTokens: 1_000, queueRequests: false },
    });
    vi.spyOn(provider, 'generateResponse').mockRejectedValueOnce(
      new Error('down')
    );
    await expect(
      registry.generateWithTracking('mock', request)
    ).rejects.toThrow('down');
    expect(registry.getRateLimitStats('mock')?.tokensUsed).toBe(
      provider.countTokens('\nhello') + 20
    );
  });

  it('records successes: failures separated by a success never open the circuit', async () => {
    registry.register(provider);
    const generate = vi.spyOn(provider, 'generateResponse');
    const fail = () =>
      generate.mockRejectedValueOnce(new Error('transient failure'));

    fail();
    fail();
    await expect(
      registry.generateWithTracking('mock', request)
    ).rejects.toThrow();
    await expect(
      registry.generateWithTracking('mock', request)
    ).rejects.toThrow();
    await registry.generateWithTracking('mock', request);
    fail();
    fail();
    await expect(
      registry.generateWithTracking('mock', request)
    ).rejects.toThrow();
    await expect(
      registry.generateWithTracking('mock', request)
    ).rejects.toThrow();

    expect(registry.getHealthMonitor('mock')?.getCircuitState()).toBe('closed');
    expect(registry.isProviderHealthy('mock')).toBe(true);
  });

  it('closes a half-open circuit on real successes', async () => {
    registry.register(provider);
    const monitor = registry.getHealthMonitor('mock')!;
    (monitor as unknown as { circuitState: string }).circuitState = 'half-open';

    await registry.generateWithTracking('mock', request);
    await registry.generateWithTracking('mock', request);

    expect(monitor.getCircuitState()).toBe('closed');
  });

  it('does not count a caller’s bad request against the provider’s health', async () => {
    registry.register(provider);
    const generate = vi.spyOn(provider, 'generateResponse');
    for (let i = 0; i < 3; i++)
      generate.mockRejectedValueOnce(httpFailure(400));
    for (let i = 0; i < 3; i++) {
      await expect(
        registry.generateWithTracking('mock', request)
      ).rejects.toThrow();
    }
    expect(registry.isProviderHealthy('mock')).toBe(true);

    for (let i = 0; i < 3; i++)
      generate.mockRejectedValueOnce(httpFailure(429));
    for (let i = 0; i < 3; i++) {
      await expect(
        registry.generateWithTracking('mock', request)
      ).rejects.toThrow();
    }
    expect(registry.isProviderHealthy('mock')).toBe(false);
  });

  it('records cost under the model the provider reported, never "default"', async () => {
    registry.register(provider);
    await registry.generateWithTracking('mock', { prompt: 'hello' });

    const stats = registry.getGlobalCostTracker().getStats();
    expect(stats.unpricedModels).toEqual(['mock-1']);
    expect(stats.unpricedRequestCount).toBe(1);
    expect(registry.getGlobalCostTracker().getRecords()[0]?.model).toBe(
      'mock-1'
    );
  });

  it('records a call without a named model as (unspecified), counted as unpriced', async () => {
    registry.register(provider);
    vi.spyOn(provider, 'generateResponse').mockResolvedValueOnce({
      content: 'x',
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    } satisfies GenerationResponse);
    await registry.generateWithTracking('mock', { prompt: 'hello' });

    const record = registry.getCostTracker('mock')!.getRecords()[0]!;
    expect(record.model).toBe(UNSPECIFIED_MODEL);
    expect(record.pricingKnown).toBe(false);
  });

  it('records a health probe as a call: it is billed', async () => {
    registry.register(provider);
    await registry.getHealthMonitor('mock')!.checkHealth();
    expect(registry.getGlobalCostTracker().getStats().requestCount).toBe(1);
  });

  it('releases the rate limiter on unregister', () => {
    registry.register(provider);
    const limiter = registry.getRateLimiter('mock')!;
    registry.unregister('mock');
    expect(registry.getRateLimiter('mock')).toBeUndefined();
    const timer = (limiter as unknown as { processIntervalId?: NodeJS.Timeout })
      .processIntervalId;
    expect(timer).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HTTP status on provider errors
// ─────────────────────────────────────────────────────────────────────────────

describe('HTTP status carried by provider errors', () => {
  it('reads the status wherever an SDK puts it', () => {
    expect(httpStatusOf({ status: 429 })).toBe(429);
    expect(httpStatusOf({ status_code: 503 })).toBe(503);
    expect(httpStatusOf({ $metadata: { httpStatusCode: 400 } })).toBe(400);
    expect(httpStatusOf(new Error('x', { cause: { status: 502 } }))).toBe(502);
    expect(httpStatusOf({ status: 'bad' })).toBeUndefined();
    expect(httpStatusOf({ status: 42 })).toBeUndefined();
    expect(httpStatusOf(new Error('network'))).toBeUndefined();
    expect(providerError('m', new Error('n')).status).toBeUndefined();
  });

  async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (error) {
      return error;
    }
    throw new Error('expected a failure');
  }

  it('Anthropic', async () => {
    const provider = new AnthropicProvider({ apiKey: 'k' });
    (provider as unknown as { client: unknown }).client = {
      messages: { create: () => Promise.reject(httpFailure(529)) },
    };
    const error = (await failureOf(() =>
      provider.generateResponse(request)
    )) as { status?: number; message: string };
    expect(error.status).toBe(529);
    expect(error.message).toBe('Anthropic API error: HTTP 529');
  });

  it('OpenAI-compatible (OpenAI, Mistral)', async () => {
    for (const provider of [
      new OpenAIProvider({ apiKey: 'k' }),
      new MistralProvider({ apiKey: 'k' }),
    ]) {
      (provider as unknown as { client: unknown }).client = {
        chat: {
          completions: { create: () => Promise.reject(httpFailure(429)) },
        },
      };
      const error = (await failureOf(() =>
        provider.generateResponse(request)
      )) as { status?: number };
      expect(error.status).toBe(429);
    }
  });

  it('Cohere, from the HTTP response itself', async () => {
    const provider = new CohereProvider({
      apiKey: 'k',
      fetch: () =>
        Promise.resolve(
          new Response('{"message":"busy"}', {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        ),
    });
    const error = (await failureOf(() =>
      provider.generateResponse(request)
    )) as { status?: number; message: string };
    expect(error.status).toBe(503);
    expect(error.message).toBe('Cohere API error: HTTP 503: busy');
  });

  it('Gemini', async () => {
    const provider = new GeminiProvider({ apiKey: 'k' });
    (provider as unknown as { client: unknown }).client = {
      getGenerativeModel: () => ({
        generateContent: () => Promise.reject(httpFailure(500)),
      }),
    };
    const error = (await failureOf(() =>
      provider.generateResponse(request)
    )) as { status?: number };
    expect(error.status).toBe(500);
  });

  it('Ollama (status_code)', async () => {
    const provider = new OllamaProvider();
    (provider as unknown as { client: unknown }).client = {
      chat: () =>
        Promise.reject(Object.assign(new Error('busy'), { status_code: 503 })),
    };
    const error = (await failureOf(() =>
      provider.generateResponse({ ...request, model: 'llama3' })
    )) as { status?: number };
    expect(error.status).toBe(503);
  });

  it('Bedrock ($metadata.httpStatusCode)', async () => {
    const provider = new BedrockProvider({ region: 'us-east-1' });
    (provider as unknown as { client: unknown }).client = {
      send: () =>
        Promise.reject(
          Object.assign(new Error('throttled'), {
            $metadata: { httpStatusCode: 429 },
          })
        ),
    };
    const error = (await failureOf(() =>
      provider.generateResponse({
        ...request,
        model: 'anthropic.claude-3-haiku-20240307-v1:0',
      })
    )) as { status?: number };
    expect(error.status).toBe(429);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// API keys
// ─────────────────────────────────────────────────────────────────────────────

describe('An empty or blank API key is no key', () => {
  it.each([
    ['Anthropic', () => new AnthropicProvider({ apiKey: '' })],
    ['Anthropic', () => new AnthropicProvider({ apiKey: '   ' })],
    ['OpenAI', () => new OpenAIProvider({ apiKey: '' })],
    ['OpenAI', () => new OpenAIProvider({ apiKey: ' \t' })],
    ['Mistral', () => new MistralProvider({ apiKey: '  ' })],
    [
      'Anthropic',
      () => new AnthropicProvider({ apiKey: undefined as unknown as string }),
    ],
  ])('%s refuses it', (vendor, construct) => {
    expect(construct).toThrow(`${vendor} API key is required`);
  });
});
