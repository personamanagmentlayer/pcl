// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Ollama Provider Tests
// Comprehensive tests for Ollama local LLM provider
// ═══════════════════════════════════════════════════════════════════════════════

import type { GenerationRequest } from '../../../src/runtime/providers/index';
import { Ollama } from 'ollama';
import {
  boundedFetch,
  OllamaProvider,
} from '../../../src/runtime/providers/ollama';
import { message } from '../../helpers/result';
import {
  PROVIDER_ESTIMATE_BASIS,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from '../../../src/runtime/providers/confidence';

/** The declared estimate every answer of this provider carries (ADR-052). */
const estimate = (provider: string) => ({
  value: UNMEASURED_CONFIDENCE_ESTIMATE,
  source: 'estimate' as const,
  basis: PROVIDER_ESTIMATE_BASIS,
  provider,
});

// Mock Ollama SDK
vi.mock('ollama', () => {
  return {
    Ollama: vi.fn().mockImplementation(function () {
      return {
        chat: vi.fn(),
        list: vi.fn(),
        pull: vi.fn(),
      };
    }),
  };
});

describe('OllamaProvider', () => {
  let provider: OllamaProvider;
  let mockChat: any;
  let mockList: any;
  let mockPull: any;

  beforeEach(async () => {
    // Reset all mocks
    vi.clearAllMocks();

    // Create provider
    provider = new OllamaProvider();

    // Get references to mocked methods
    const client = (provider as any).client;
    mockChat = client.chat;
    mockList = client.list;
    mockPull = client.pull;
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Initialization
  // ───────────────────────────────────────────────────────────────────────────

  describe('initialization', () => {
    test('should create provider with default config', () => {
      expect(provider.name).toBe('ollama');
      expect(provider.capabilities).toBeDefined();
    });

    test('should use custom default model', () => {
      const customProvider = new OllamaProvider({
        defaultModel: 'mistral',
      });

      expect(customProvider.name).toBe('ollama');
    });

    test('should use custom host', () => {
      const customProvider = new OllamaProvider({
        host: 'http://custom-host:11434',
      });

      expect(customProvider.name).toBe('ollama');
    });

    test('should use custom timeout', () => {
      const customProvider = new OllamaProvider({
        timeout: 60000,
      });

      expect(customProvider.name).toBe('ollama');
    });

    test('should allow empty config', () => {
      const emptyProvider = new OllamaProvider({});
      expect(emptyProvider.name).toBe('ollama');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Capabilities
  // ───────────────────────────────────────────────────────────────────────────

  describe('capabilities', () => {
    test('should have correct capabilities', () => {
      expect(provider.capabilities.streaming).toBe(true);
      expect(provider.capabilities.toolCalling).toBe(true);
      expect(provider.capabilities.vision).toBe(true);
      expect(provider.capabilities.maxTokens).toBe(4096);
      expect(provider.capabilities.maxContextWindow).toBe(8192);
      expect(provider.capabilities.models).toContain('llama2');
      expect(provider.capabilities.models).toContain('mistral');
    });

    test('should support streaming', () => {
      expect(provider.capabilities.streaming).toBe(true);
    });

    // Ollama's chat endpoint takes `tools`; a model without tool support is
    // refused by the server rather than having its tools dropped here.
    test('declares tool calling, and sends and reads tools (see below)', () => {
      expect(provider.capabilities.toolCalling).toBe(true);
    });

    test('should support vision', () => {
      expect(provider.capabilities.vision).toBe(true);
    });

    test('should have multiple models available', () => {
      expect(provider.capabilities.models.length).toBeGreaterThan(3);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Response Generation
  // ───────────────────────────────────────────────────────────────────────────

  describe('generateResponse', () => {
    test('should generate response with mocked API', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Hello! How can I help you?',
        },
        done: true,
        done_reason: 'stop',
        total_duration: 1000000,
        load_duration: 100000,
        prompt_eval_count: 10,
        eval_count: 20,
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      const request: GenerationRequest = {
        prompt: 'Hello',
      };

      const response = await provider.generateResponse(request);

      expect(response.content).toBe('Hello! How can I help you?');
      expect(response.finishReason).toBe('stop');
      expect(response.usage.promptTokens).toBeGreaterThan(0);
      expect(response.usage.completionTokens).toBeGreaterThan(0);
      expect(response.usage.totalTokens).toBeGreaterThan(0);
      expect(response.metadata?.model).toBe('llama2');
    });

    test('should use default model when not specified', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Test',
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'llama2',
        })
      );
    });

    test('should use specified model', async () => {
      const mockResponse = {
        model: 'mistral',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Mistral response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Test',
        model: 'mistral',
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'mistral',
        })
      );
    });

    test('should handle system prompt', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Formal response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Hello',
        systemPrompt: 'You are a formal assistant.',
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'system',
              content: 'You are a formal assistant.',
            }),
          ]),
        })
      );
    });

    test('should handle conversation history', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Follow-up response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'What did I ask?',
        history: [
          message({ from: 'user', content: 'Hello' }),
          message({ from: 'Assistant', content: 'Hi!' }),
        ],
        metadata: { persona: 'Assistant' },
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ role: 'user', content: 'Hello' }),
            expect.objectContaining({ role: 'assistant', content: 'Hi!' }),
          ]),
        })
      );
    });

    test('should handle temperature parameter', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Creative response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Be creative',
        temperature: 1.5,
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            temperature: 1.5,
          }),
        })
      );
    });

    test('should handle maxTokens parameter', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Short',
        },
        done: true,
        done_reason: 'length',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Write briefly',
        maxTokens: 100,
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            num_predict: 100,
          }),
        })
      );
    });

    test('should handle topP parameter', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Focused',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Focus',
        topP: 0.9,
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            top_p: 0.9,
          }),
        })
      );
    });

    test('should handle stop sequences', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Test',
        stopSequences: ['STOP', 'END'],
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            stop: ['STOP', 'END'],
          }),
        })
      );
    });

    test('should handle length finish reason', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Truncated',
        },
        done: true,
        done_reason: 'length',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse({
        prompt: 'Long prompt',
      });

      expect(response.finishReason).toBe('length');
    });

    test('should handle load error finish reason', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: '',
        },
        done: true,
        done_reason: 'load',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse({
        prompt: 'Test',
      });

      expect(response.finishReason).toBe('error');
    });

    test('should handle API errors', async () => {
      mockChat.mockRejectedValueOnce(new Error('Connection refused'));

      await expect(
        provider.generateResponse({
          prompt: 'Test',
        })
      ).rejects.toThrow('Ollama generation failed');
    });

    test('should include metadata in response', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: '2024-01-01T00:00:00Z',
        message: {
          role: 'assistant',
          content: 'Response',
        },
        done: true,
        done_reason: 'stop',
        total_duration: 5000000,
        load_duration: 1000000,
        prompt_eval_count: 15,
        eval_count: 25,
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse({
        prompt: 'Test',
      });

      expect(response.metadata).toBeDefined();
      expect(response.metadata?.created_at).toBe('2024-01-01T00:00:00Z');
      expect(response.metadata?.total_duration).toBe(5000000);
    });

    test('should use default temperature when not specified', async () => {
      const mockResponse = {
        model: 'llama2',
        created_at: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: 'Response',
        },
        done: true,
        done_reason: 'stop',
      };

      mockChat.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        prompt: 'Test',
      });

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            temperature: 0.7,
          }),
        })
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Token Counting
  // ───────────────────────────────────────────────────────────────────────────

  describe('countTokens', () => {
    test('should count tokens approximately', () => {
      const text = 'Hello world';
      const tokens = provider.countTokens(text);

      expect(tokens).toBeGreaterThan(0);
      expect(tokens).toBe(Math.ceil(text.length / 4));
    });

    test('should handle empty string', () => {
      const tokens = provider.countTokens('');
      expect(tokens).toBe(0);
    });

    test('should handle long text', () => {
      const longText = 'word '.repeat(1000);
      const tokens = provider.countTokens(longText);

      expect(tokens).toBeGreaterThan(1000);
    });

    test('should use 4 characters per token approximation', () => {
      const text = 'a'.repeat(100);
      const tokens = provider.countTokens(text);

      expect(tokens).toBe(25);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Model Management
  // ───────────────────────────────────────────────────────────────────────────

  describe('listModels', () => {
    test('should list available models', async () => {
      const mockModels = {
        models: [
          { name: 'llama2' },
          { name: 'mistral' },
          { name: 'codellama' },
        ],
      };

      mockList.mockResolvedValueOnce(mockModels);

      const models = await provider.listModels();

      expect(models).toEqual(['llama2', 'mistral', 'codellama']);
    });

    test('should handle empty model list', async () => {
      mockList.mockResolvedValueOnce({ models: [] });

      const models = await provider.listModels();

      expect(models).toEqual([]);
    });

    test('should handle list error', async () => {
      mockList.mockRejectedValueOnce(new Error('Connection failed'));

      await expect(provider.listModels()).rejects.toThrow(
        'Failed to list Ollama models'
      );
    });
  });

  describe('pullModel', () => {
    test('should pull a model', async () => {
      mockPull.mockResolvedValueOnce({});

      await provider.pullModel('llama2');

      expect(mockPull).toHaveBeenCalledWith({
        model: 'llama2',
        stream: false,
      });
    });

    test('should handle pull error', async () => {
      mockPull.mockRejectedValueOnce(new Error('Download failed'));

      await expect(provider.pullModel('invalid-model')).rejects.toThrow(
        "Failed to pull Ollama model 'invalid-model'"
      );
    });
  });

  describe('isServerRunning', () => {
    test('should return true when server is running', async () => {
      mockList.mockResolvedValueOnce({ models: [] });

      const running = await provider.isServerRunning();

      expect(running).toBe(true);
    });

    test('should return false when server is not running', async () => {
      mockList.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      const running = await provider.isServerRunning();

      expect(running).toBe(false);
    });

    test('should handle network errors gracefully', async () => {
      mockList.mockRejectedValueOnce(new Error('Network error'));

      const running = await provider.isServerRunning();

      expect(running).toBe(false);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Streaming (Basic Tests)
  // ───────────────────────────────────────────────────────────────────────────

  describe('streamResponse', () => {
    test('should handle streaming error', async () => {
      mockChat.mockRejectedValueOnce(new Error('Streaming failed'));

      const generator = provider.streamResponse({
        prompt: 'Test',
      });

      await expect(generator[Symbol.asyncIterator]().next()).rejects.toThrow(
        'Ollama streaming failed'
      );
    });

    test('should create stream with correct parameters', async () => {
      const mockStream = (async function* () {
        yield {
          message: { content: 'test' },
          done: false,
        };
        yield {
          message: { content: '' },
          done: true,
          done_reason: 'stop',
        };
      })();

      mockChat.mockResolvedValueOnce(mockStream);

      const generator = provider.streamResponse({
        prompt: 'Test',
        temperature: 0.8,
      });

      await generator[Symbol.asyncIterator]().next();

      expect(mockChat).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            temperature: 0.8,
          }),
          stream: true,
        })
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Tools, reported usage, configuration refusals, cancellation and timeout
  // ───────────────────────────────────────────────────────────────────────────

  describe('tools', () => {
    const tool = {
      name: 'lookup',
      description: 'Look a word up',
      parameters: {
        type: 'object' as const,
        properties: { word: { type: 'string' } },
        required: ['word'],
      },
    };

    test('sends the tools in the chat request', async () => {
      mockChat.mockResolvedValueOnce({
        model: 'llama3.1',
        message: { role: 'assistant', content: 'plain' },
        done: true,
        done_reason: 'stop',
      });
      await provider.generateResponse({ prompt: 'x', tools: [tool] });
      expect(mockChat.mock.calls[0][0].tools).toEqual([
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Look a word up',
            parameters: tool.parameters,
          },
        },
      ]);
    });

    test('sends no tools field when the request offers none', async () => {
      mockChat.mockResolvedValueOnce({
        model: 'llama3.1',
        message: { role: 'assistant', content: 'plain' },
        done: true,
      });
      await provider.generateResponse({ prompt: 'x' });
      expect('tools' in mockChat.mock.calls[0][0]).toBe(false);
    });

    test('reads tool calls, with positional ids, as a tool_use answer', async () => {
      mockChat.mockResolvedValueOnce({
        model: 'llama3.1',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            { function: { name: 'lookup', arguments: { word: 'a' } } },
            { function: { name: 'lookup', arguments: { word: 'b' } } },
          ],
        },
        done: true,
        done_reason: 'stop',
      });
      const response = await provider.generateResponse({
        prompt: 'x',
        tools: [tool],
      });
      expect(response.finishReason).toBe('tool_use');
      expect(response.toolCalls).toEqual([
        { id: 'ollama-call-0', name: 'lookup', arguments: { word: 'a' } },
        { id: 'ollama-call-1', name: 'lookup', arguments: { word: 'b' } },
      ]);
    });
  });

  describe('usage', () => {
    test("uses the server's own counts when it reports them", async () => {
      mockChat.mockResolvedValueOnce({
        model: 'llama2',
        message: { role: 'assistant', content: 'four score' },
        done: true,
        prompt_eval_count: 17,
        eval_count: 5,
      });
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.usage).toEqual({
        promptTokens: 17,
        completionTokens: 5,
        totalTokens: 22,
      });
    });

    test('approximates from the text when the server reports nothing', async () => {
      mockChat.mockResolvedValueOnce({
        model: 'llama2',
        message: { role: 'assistant', content: '12345678' },
        done: true,
      });
      const response = await provider.generateResponse({ prompt: '1234' });
      expect(response.usage).toEqual({
        promptTokens: 1,
        completionTokens: 2,
        totalTokens: 3,
      });
    });

    test('a stream reports usage on its final chunk only', async () => {
      mockChat.mockResolvedValueOnce(
        (async function* () {
          yield { message: { content: 'Hel' }, done: false };
          yield { message: { content: 'lo' }, done: false };
          yield {
            message: { content: '' },
            done: true,
            done_reason: 'length',
            prompt_eval_count: 9,
            eval_count: 2,
          };
        })()
      );
      const chunks = [];
      for await (const chunk of provider.streamResponse({ prompt: 'x' })) {
        chunks.push(chunk);
      }
      expect(chunks).toEqual([
        { content: 'Hel', done: false },
        { content: 'lo', done: false },
        {
          content: '',
          done: true,
          finishReason: 'length',
          usage: { promptTokens: 9, completionTokens: 2, totalTokens: 11 },
          confidence: estimate('ollama'),
        },
      ]);
    });
  });

  describe('configuration refusals', () => {
    test.each(['not a url', 'file:///etc/passwd', 'ftp://host:21'])(
      'refuses the host %j',
      (host) => {
        expect(() => new OllamaProvider({ host })).toThrow(/Ollama base URL/);
      }
    );

    test.each([0, -1, 1.5, Number.NaN])('refuses the timeout %j', (timeout) => {
      expect(() => new OllamaProvider({ timeout })).toThrow(
        'Ollama timeout must be a positive integer'
      );
    });

    test('builds the client on the host, with the bounded fetch', () => {
      vi.mocked(Ollama).mockClear();
      new OllamaProvider({ host: 'https://ollama.internal:8443' });
      const config = vi.mocked(Ollama).mock.calls[0]![0]!;
      expect(config.host).toBe('https://ollama.internal:8443');
      expect(typeof config.fetch).toBe('function');
    });
  });

  describe('cancellation and timeout', () => {
    test("the client's fetch carries the signal of the call it runs under", async () => {
      let seen: AbortSignal | undefined;
      // Replaced before the provider exists: its fetch wraps the global one.
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        seen = init?.signal ?? undefined;
        return new Response('{}');
      }) as typeof fetch;
      vi.mocked(Ollama).mockClear();
      const provider = new OllamaProvider();
      const clientFetch = vi.mocked(Ollama).mock.calls[0]![0]!.fetch!;
      const client = (provider as any).client;
      // The real client calls its fetch from inside `chat`: so does this one.
      client.chat.mockImplementationOnce(async () => {
        await clientFetch('http://localhost:11434/api/chat', {
          method: 'POST',
        });
        return {
          model: 'llama2',
          message: { role: 'assistant', content: 'ok' },
          done: true,
        };
      });
      try {
        const controller = new AbortController();
        await provider.generateResponse({
          prompt: 'x',
          signal: controller.signal,
        });
        expect(seen).toBeDefined();
        expect(seen!.aborted).toBe(false);
        controller.abort();
        expect(seen!.aborted).toBe(true);
      } finally {
        globalThis.fetch = realFetch;
      }
    });

    test('boundedFetch aborts on the timeout', async () => {
      let seen: AbortSignal | undefined;
      const fetch = boundedFetch(5, (async (_input, init) => {
        seen = init?.signal ?? undefined;
        return new Response('{}');
      }) as typeof globalThis.fetch);
      await fetch('http://localhost:11434/api/tags');
      expect(seen!.aborted).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(seen!.aborted).toBe(true);
      expect(seen!.reason).toBeInstanceOf(DOMException);
      expect((seen!.reason as DOMException).name).toBe('TimeoutError');
    });

    test("boundedFetch keeps the client's own signal (a stream's abort)", async () => {
      let seen: AbortSignal | undefined;
      const fetch = boundedFetch(60_000, (async (_input, init) => {
        seen = init?.signal ?? undefined;
        return new Response('{}');
      }) as typeof globalThis.fetch);
      const own = new AbortController();
      await fetch('http://localhost:11434/api/chat', { signal: own.signal });
      expect(seen!.aborted).toBe(false);
      own.abort();
      expect(seen!.aborted).toBe(true);
    });
  });
});

// Security review F2/F3 (ADR-051): an allow-list of finish reasons, a stream
// without its done chunk fails, tool arguments must be an object.
describe('OllamaProvider fails closed', () => {
  let provider: OllamaProvider;
  let chat: any;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new OllamaProvider();
    chat = (provider as any).client.chat;
  });

  const reply = (over: Record<string, unknown>) => ({
    model: 'llama2',
    message: { role: 'assistant', content: 'x' },
    ...over,
  });

  test.each([
    [
      'an unknown reason',
      { done: true, done_reason: 'something_new' },
      'error',
    ],
    ['load', { done: true, done_reason: 'load' }, 'error'],
    ['an answer not marked done', { done: false }, 'error'],
    ['done without a reason (older servers)', { done: true }, 'stop'],
    ['stop', { done: true, done_reason: 'stop' }, 'stop'],
    ['length', { done: true, done_reason: 'length' }, 'length'],
  ])('%s', async (_case, over, expected) => {
    chat.mockResolvedValueOnce(reply(over));
    const response = await provider.generateResponse({ prompt: 'x' });
    expect(response.finishReason).toBe(expected);
  });

  test('a stream that ends without its done chunk fails', async () => {
    chat.mockResolvedValueOnce(
      (async function* () {
        yield { message: { content: 'partial' }, done: false };
      })()
    );
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of provider.streamResponse({ prompt: 'x' })) {
          seen.push(chunk.content);
        }
      })()
    ).rejects.toThrow(
      'Ollama streaming failed: the stream ended without a done chunk'
    );
    expect(seen).toEqual(['partial']);
  });

  test('refuses tool-call arguments that are not an object', async () => {
    chat.mockResolvedValueOnce(
      reply({
        done: true,
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'f', arguments: 'NOT_AN_OBJECT' } }],
        },
      })
    );
    await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
      'Tool call "f" carried arguments that are not an object'
    );
  });
});
