/**
 * The deprecated provider layer (`@pcl/sdk/providers`), hardened while it is
 * still published (ADR-051 keeps it until the next major version).
 *
 * Each block pins a defect measured on 2026-12-18: an instance shared across
 * configurations, a Google API key in the URL, unknown finish reasons read as
 * `stop`, truncated streams accepted, `maxRetries: 0` retried, 429 never
 * retried. No vendor API is reachable from this host: `fetch` is stubbed.
 */

import { BaseProvider } from '../../src/providers/base-provider';
import { ProviderRegistry } from '../../src/providers/provider-registry';
import { GoogleProvider } from '../../src/providers/google-provider';
import { AnthropicProvider } from '../../src/providers/anthropic-provider';
import { CohereProvider } from '../../src/providers/cohere-provider';
import { DeepSeekProvider } from '../../src/providers/deepseek-provider';
import { GroqProvider } from '../../src/providers/groq-provider';
import { MistralProvider } from '../../src/providers/mistral-provider';
import { OpenAIProvider } from '../../src/providers/openai-provider';
import { OllamaProvider } from '../../src/providers/ollama-provider';
import type {
  CompletionRequest,
  CompletionResponse,
  ModelInfo,
  ProviderCapabilities,
  ProviderConfig,
  StreamChunk,
} from '../../src/providers/provider-interface';

const request: CompletionRequest = {
  model: 'test-model',
  messages: [{ role: 'user', content: 'hi' }],
};

const answer: CompletionResponse = {
  content: 'ok',
  finishReason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  model: 'test-model',
};

/** A provider whose completion and stream are scripted per test. */
class ScriptedProvider extends BaseProvider {
  readonly name = 'scripted';
  readonly displayName = 'Scripted';
  readonly version = '1.0.0';
  complete$: () => Promise<CompletionResponse> = () => Promise.resolve(answer);
  chunks: StreamChunk[] = [];
  protected sleep(): Promise<void> {
    return Promise.resolve();
  }
  protected async doInitialize(): Promise<void> {}
  protected validateConfig(): void {}
  async getModels(): Promise<ModelInfo[]> {
    return [];
  }
  getCapabilities(): ProviderCapabilities {
    return {} as ProviderCapabilities;
  }
  protected doComplete(): Promise<CompletionResponse> {
    return this.complete$();
  }
  protected async *doStream(): AsyncIterable<StreamChunk> {
    yield* this.chunks;
  }
  async countTokens(): Promise<number> {
    return 0;
  }
}

async function scripted(config: ProviderConfig = {}) {
  const provider = new ScriptedProvider();
  await provider.initialize(config);
  return provider;
}

function httpError(status: number, retryAfterMs?: number) {
  return Object.assign(new Error(`HTTP ${status}`), {
    status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
}

// ─────────────────────────────────────────────────────────────────────────────

describe('ProviderRegistry.get: one shared instance per configuration', () => {
  const registry = ProviderRegistry.getInstance();
  const initialised: ProviderConfig[] = [];

  beforeEach(() => {
    registry.clear();
    initialised.length = 0;
    registry.register({
      metadata: {
        name: 'scripted',
        displayName: 'Scripted',
        description: '',
        version: '1',
      },
      factory: () => {
        const provider = new ScriptedProvider();
        const init = provider.initialize.bind(provider);
        provider.initialize = async (config) => {
          initialised.push(config);
          if (config.apiKey === 'bad') throw new Error('invalid key');
          return init(config);
        };
        return provider;
      },
    });
  });

  afterAll(() => registry.clear());

  it('never hands one caller an instance built with another caller’s key', async () => {
    const a = await registry.get('scripted', { apiKey: 'key-a' });
    const b = await registry.get('scripted', { apiKey: 'key-b' });
    const c = await registry.get('scripted', {
      apiKey: 'key-a',
      baseUrl: 'https://proxy.example',
    });
    expect(b).not.toBe(a);
    expect(c).not.toBe(a);
    expect(initialised.map((config) => config.apiKey)).toEqual([
      'key-a',
      'key-b',
      'key-a',
    ]);
  });

  it('shares the instance for an identical configuration, key order aside', async () => {
    const a = await registry.get('scripted', { apiKey: 'k', timeout: 5 });
    const b = await registry.get('scripted', { timeout: 5, apiKey: 'k' });
    expect(b).toBe(a);
  });

  it('shares one initialisation between concurrent calls', async () => {
    const [a, b] = await Promise.all([
      registry.get('scripted', { apiKey: 'k' }),
      registry.get('scripted', { apiKey: 'k' }),
    ]);
    expect(b).toBe(a);
    expect(initialised).toHaveLength(1);
  });

  it('does not cache a failed initialisation', async () => {
    await expect(registry.get('scripted', { apiKey: 'bad' })).rejects.toThrow(
      'invalid key'
    );
    await expect(registry.get('scripted', { apiKey: 'bad' })).rejects.toThrow(
      'invalid key'
    );
    expect(initialised).toHaveLength(2);
  });

  it('refuses a configuration it cannot compare rather than collide', async () => {
    await expect(
      registry.get('scripted', { apiKey: 'k', onToken: () => undefined })
    ).rejects.toThrow(
      'Provider configuration value at "onToken" cannot be compared'
    );
  });

  it('shuts down every instance of a name on unregister', async () => {
    const a = await registry.get('scripted', { apiKey: 'a' });
    const b = await registry.get('scripted', { apiKey: 'b' });
    const down = [vi.spyOn(a, 'shutdown'), vi.spyOn(b, 'shutdown')];
    registry.unregister('scripted');
    await Promise.resolve();
    await Promise.resolve();
    for (const spy of down) expect(spy).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('GoogleProvider sends its key in a header, never in the URL', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('complete and stream', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, headers: init.headers as Record<string, string> });
        if (url.includes('streamGenerateContent')) {
          return new Response(
            'data: {"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":"STOP"}]}\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ text: 'x' }] }, finishReason: 'STOP' },
            ],
          }),
          { headers: { 'content-type': 'application/json' } }
        );
      })
    );
    const provider = new GoogleProvider();
    await provider.initialize({ apiKey: 'secret-google-key' });

    await provider.complete({ ...request, model: 'gemini-1.5-pro' });
    for await (const _ of provider.stream({
      ...request,
      model: 'models/../x?y',
    })) {
      // drain
    }

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).not.toContain('secret-google-key');
      expect(call.url).not.toContain('key=');
      expect(call.headers['x-goog-api-key']).toBe('secret-google-key');
    }
    // A model id cannot rewrite the path or the query.
    expect(calls[1]!.url).toContain('/models/models%2F..%2Fx%3Fy:');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Finish reasons are an allowlist in every deprecated provider', () => {
  type Converter = { convertFinishReason(reason: unknown): string };
  const providers: [string, Converter, string][] = [
    ['anthropic', new AnthropicProvider() as unknown as Converter, 'end_turn'],
    ['cohere', new CohereProvider() as unknown as Converter, 'COMPLETE'],
    ['deepseek', new DeepSeekProvider() as unknown as Converter, 'stop'],
    ['google', new GoogleProvider() as unknown as Converter, 'STOP'],
    ['groq', new GroqProvider() as unknown as Converter, 'stop'],
    ['mistral', new MistralProvider() as unknown as Converter, 'stop'],
    ['openai', new OpenAIProvider() as unknown as Converter, 'stop'],
  ];

  it.each(providers)(
    '%s: unknown or absent is an error',
    (_, provider, known) => {
      expect(provider.convertFinishReason(known)).toBe('stop');
      expect(provider.convertFinishReason('pause_turn')).toBe('error');
      expect(provider.convertFinishReason('SOMETHING_NEW')).toBe('error');
      expect(provider.convertFinishReason(undefined)).toBe('error');
      expect(provider.convertFinishReason(null)).toBe('error');
    }
  );

  it('cohere: ERROR is an error, not a content filter', () => {
    const cohere = new CohereProvider() as unknown as Converter;
    expect(cohere.convertFinishReason('ERROR')).toBe('error');
    expect(cohere.convertFinishReason('ERROR_TOXIC')).toBe('content_filter');
  });

  it('openai: a response without finish_reason is an error, not stop', () => {
    const openai = new OpenAIProvider() as unknown as {
      convertResponse(response: unknown): CompletionResponse;
    };
    const converted = openai.convertResponse({
      model: 'gpt-4o',
      choices: [{ message: { role: 'assistant', content: 'x' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    expect(converted.finishReason).toBe('error');
  });

  it('ollama: done_reason is read, and an unknown one is an error', () => {
    const ollama = new OllamaProvider() as unknown as {
      convertResponse(response: unknown, model: string): CompletionResponse;
    };
    const read = (done: boolean, done_reason?: string) =>
      ollama.convertResponse(
        { message: { role: 'assistant', content: 'x' }, done, done_reason },
        'llama3'
      ).finishReason;
    expect(read(true, 'stop')).toBe('stop');
    expect(read(true)).toBe('stop');
    expect(read(true, 'length')).toBe('length');
    expect(read(true, 'load')).toBe('error');
    expect(read(false, 'stop')).toBe('error');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('BaseProvider.stream fails closed on a truncated stream', () => {
  it('throws when the body ends before a final chunk', async () => {
    const provider = await scripted();
    provider.chunks = [{ content: 'partial', done: false }];
    const seen: string[] = [];
    await expect(async () => {
      for await (const chunk of provider.stream(request))
        seen.push(chunk.content);
    }).rejects.toThrow(
      'Provider scripted: the stream ended without a final chunk'
    );
    expect(seen).toEqual(['partial']);
  });

  it('yields exactly one final chunk', async () => {
    const provider = await scripted();
    provider.chunks = [
      { content: 'a', done: false },
      { content: '', done: true, finishReason: 'stop' },
      { content: '', done: true, finishReason: 'stop' },
    ];
    const chunks: StreamChunk[] = [];
    for await (const chunk of provider.stream(request)) chunks.push(chunk);
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('BaseProvider retries', () => {
  it('maxRetries: 0 is one attempt', async () => {
    const provider = await scripted({ maxRetries: 0 });
    const attempt = vi.fn(() => Promise.reject(httpError(503)));
    provider.complete$ = attempt;
    await expect(provider.complete(request)).rejects.toThrow('HTTP 503');
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('refuses a negative or fractional maxRetries at initialisation', async () => {
    await expect(scripted({ maxRetries: -1 })).rejects.toThrow(
      'maxRetries must be a non-negative integer'
    );
    await expect(scripted({ maxRetries: 1.5 })).rejects.toThrow(
      'maxRetries must be a non-negative integer'
    );
  });

  it('retries a 429 (and a 408), not another 4xx', async () => {
    for (const status of [429, 408]) {
      const provider = await scripted({ maxRetries: 2 });
      const attempt = vi
        .fn<() => Promise<CompletionResponse>>()
        .mockRejectedValueOnce(httpError(status))
        .mockResolvedValueOnce(answer);
      provider.complete$ = attempt;
      await expect(provider.complete(request)).resolves.toBe(answer);
      expect(attempt).toHaveBeenCalledTimes(2);
    }

    const provider = await scripted({ maxRetries: 2 });
    const attempt = vi.fn(() => Promise.reject(httpError(400)));
    provider.complete$ = attempt;
    await expect(provider.complete(request)).rejects.toThrow('HTTP 400');
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('waits at least what Retry-After asked for, capped at one minute', async () => {
    const provider = await scripted({ maxRetries: 2, retryDelay: 10 });
    const waits: number[] = [];
    (provider as unknown as { sleep: (ms: number) => Promise<void> }).sleep = (
      ms
    ) => {
      waits.push(ms);
      return Promise.resolve();
    };
    provider.complete$ = vi
      .fn<() => Promise<CompletionResponse>>()
      .mockRejectedValueOnce(httpError(429, 5_000))
      .mockRejectedValueOnce(httpError(429, 3_600_000))
      .mockResolvedValueOnce(answer);
    await provider.complete(request);
    expect(waits).toEqual([5_000, 60_000]);
  });

  it('reads Retry-After from the HTTP response', async () => {
    const provider = await scripted();
    const handle = (
      provider as unknown as {
        handleErrorResponse(response: Response): Promise<never>;
      }
    ).handleErrorResponse.bind(provider);
    const error = (await handle(
      new Response('slow down', {
        status: 429,
        headers: { 'retry-after': '7' },
      })
    ).catch((caught: unknown) => caught)) as {
      status: number;
      retryAfterMs: number;
    };
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(7_000);
  });
});
