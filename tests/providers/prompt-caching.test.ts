/**
 * Prompt caching and cached-token usage in the fetch-based providers and the
 * runtime adapter.
 */

import { AnthropicProvider } from '../../src/providers/anthropic-provider';
import { OpenAIProvider } from '../../src/providers/openai-provider';
import type { CompletionRequest } from '../../src/providers/provider-interface';
import { createProviderAdapter } from '../../src/runtime/providers/provider-adapter';

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const request = (
  overrides: Partial<CompletionRequest> = {}
): CompletionRequest => ({
  model: 'claude-sonnet-4-6',
  messages: [{ role: 'user', content: 'hello' }],
  system: 'You are a formatter.',
  temperature: 0.2,
  ...overrides,
});

describe('Anthropic prompt caching', () => {
  let provider: AnthropicProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 200,
          cache_read_input_tokens: 800,
        },
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    provider = new AnthropicProvider();
    await provider.initialize({ apiKey: 'test-key', maxRetries: 0 });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

  it('sends the system prompt as a cached text block when requested', async () => {
    await provider.complete(request({ cache: { systemPrompt: true } }));
    expect(sentBody().system).toEqual([
      {
        type: 'text',
        text: 'You are a formatter.',
        cache_control: { type: 'ephemeral' },
      },
    ]);
  });

  it('sends a plain system prompt otherwise', async () => {
    await provider.complete(request());
    expect(sentBody().system).toBe('You are a formatter.');
  });

  it('reports all input tokens with the cached parts broken out', async () => {
    const response = await provider.complete(request());
    expect(response.usage).toEqual({
      inputTokens: 1010,
      outputTokens: 5,
      totalTokens: 1015,
      cacheReadTokens: 800,
      cacheWriteTokens: 200,
    });
  });

  it('omits sampling parameters for models that reject them', async () => {
    await provider.complete(request({ model: 'claude-opus-5', topP: 0.9 }));
    const body = sentBody();
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');

    fetchMock.mockClear();
    await provider.complete(request({ model: 'claude-haiku-4-5' }));
    expect(sentBody().temperature).toBe(0.2);
  });

  it('forwards the cancellation signal and does not retry a cancelled request', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          );
        })
    );
    const retrying = new AnthropicProvider();
    await retrying.initialize({
      apiKey: 'test-key',
      maxRetries: 3,
      retryDelay: 1,
    });

    const pending = retrying.complete(request({ signal: controller.signal }));
    controller.abort();
    await expect(pending).rejects.toThrow('Request cancelled');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lists current models only', async () => {
    const ids = (await provider.getModels()).map((m) => m.id);
    expect(ids).toContain('claude-opus-5');
    expect(ids.some((id) => id.startsWith('claude-3'))).toBe(false);
  });
});

describe('OpenAI cached tokens', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reports prompt_tokens_details.cached_tokens as cache reads', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        created: 0,
        model: 'gpt-4-turbo',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 10,
          total_tokens: 1210,
          prompt_tokens_details: { cached_tokens: 1024 },
        },
      })
    ) as unknown as typeof fetch;

    const provider = new OpenAIProvider();
    await provider.initialize({ apiKey: 'test-key', maxRetries: 0 });
    const response = await provider.complete({
      model: 'gpt-4-turbo',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(response.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 10,
      totalTokens: 1210,
      cacheReadTokens: 1024,
    });
  });
});

describe('ProviderAdapter', () => {
  const fakeProvider = () => {
    const complete = vi.fn(async (req: CompletionRequest) => ({
      content: 'ok',
      finishReason: 'stop' as const,
      model: req.model,
      usage: {
        inputTokens: 100,
        outputTokens: 5,
        totalTokens: 105,
        cacheReadTokens: 90,
      },
    }));
    return {
      complete,
      provider: {
        name: 'fake',
        complete,
        getCapabilities: () => ({
          streaming: false,
          functionCalling: false,
          vision: false,
          maxContextTokens: 1,
          maxOutputTokens: 1,
        }),
        getModels: async () => [],
      } as never,
    };
  };

  it('refuses requests without a model instead of sending a placeholder', async () => {
    const { provider, complete } = fakeProvider();
    await expect(
      createProviderAdapter(provider).generateResponse({ prompt: 'x' })
    ).rejects.toThrow(/No model selected/);
    expect(complete).not.toHaveBeenCalled();
  });

  it('maps history roles from the persona and forwards cache hints and usage', async () => {
    const { provider, complete } = fakeProvider();
    const adapter = createProviderAdapter(provider, { defaultModel: 'fake-1' });
    const message = (from: string | null, content: string) => ({
      id: content,
      from,
      to: null,
      content,
      metadata: {},
      timestamp: new Date(),
    });

    const response = await adapter.generateResponse({
      prompt: 'now',
      history: [
        message('workflow', 'task'),
        message('Writer', 'draft'),
        message(null, 'host'),
      ],
      cache: { systemPrompt: true },
      metadata: { persona: 'Writer', runId: 'run-1' },
    });

    const sent = complete.mock.calls[0][0];
    expect(sent.model).toBe('fake-1');
    expect(sent.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    expect(sent.cache).toEqual({ systemPrompt: true });
    expect(sent).not.toHaveProperty('metadata');
    expect(response.usage).toEqual({
      promptTokens: 100,
      completionTokens: 5,
      totalTokens: 105,
      cacheReadTokens: 90,
    });
  });
});
