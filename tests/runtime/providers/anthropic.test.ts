// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Anthropic Provider Tests
// Comprehensive tests for Claude AI integration
// ═══════════════════════════════════════════════════════════════════════════════

import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import type { GenerationRequest } from '../../../src/runtime/providers';
import { message } from '../../helpers/result';

// Mock Anthropic SDK
vi.mock('@anthropic-ai/sdk', () => {
  return {
    default: vi.fn().mockImplementation(function () {
      return {
        messages: {
          create: vi.fn(),
          stream: vi.fn(),
        },
      };
    }),
  };
});

describe('AnthropicProvider', () => {
  let provider: AnthropicProvider;
  let mockCreate: any;
  let mockStream: any;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new AnthropicProvider({
      apiKey: 'test-anthropic-key',
    });
    mockCreate = (provider as any).client.messages.create;
    mockStream = (provider as any).client.messages.stream;
  });

  describe('initialization', () => {
    it('should initialize with API key', () => {
      const newProvider = new AnthropicProvider({
        apiKey: 'test-key',
      });

      expect(newProvider).toBeDefined();
      expect(newProvider.name).toBe('anthropic');
    });

    it('should initialize with custom model', () => {
      const newProvider = new AnthropicProvider({
        apiKey: 'test-key',
        defaultModel: 'claude-3-opus-20240229',
      });

      expect(newProvider.getDefaultModel()).toBe('claude-3-opus-20240229');
    });

    it('should initialize with custom base URL', () => {
      const newProvider = new AnthropicProvider({
        apiKey: 'test-key',
        baseURL: 'https://custom.endpoint.com',
      });

      expect(newProvider).toBeDefined();
    });

    it('should set default model', () => {
      expect(provider.getDefaultModel()).toBe('claude-opus-5');
    });
  });

  describe('capabilities', () => {
    it('should have correct capabilities', () => {
      const { capabilities } = provider;

      expect(capabilities.streaming).toBe(true);
      expect(capabilities.toolCalling).toBe(true);
      expect(capabilities.vision).toBe(true);
      expect(capabilities.maxTokens).toBe(128_000);
      expect(capabilities.maxContextWindow).toBe(1_000_000);
    });

    it('should list supported models', () => {
      const { capabilities } = provider;

      expect(capabilities.models).toContain('claude-opus-5');
      expect(capabilities.models).toContain('claude-sonnet-5');
      expect(capabilities.models).toContain('claude-haiku-4-5');
    });
  });

  describe('generateResponse', () => {
    const request: GenerationRequest = {
      prompt: 'Hello, Claude!',
      systemPrompt: 'You are a helpful assistant',
    };

    it('should generate response', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [
          {
            type: 'text',
            text: 'Hello! How can I assist you today?',
          },
        ],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 15,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.content).toBe('Hello! How can I assist you today?');
      expect(response.finishReason).toBe('stop');
      expect(response.usage?.promptTokens).toBe(10);
      expect(response.usage?.completionTokens).toBe(15);
      expect(response.usage?.totalTokens).toBe(25);
    });

    it('should include metadata', async () => {
      const mockResponse = {
        id: 'msg_456',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-opus-20240229',
        content: [{ type: 'text', text: 'Test' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 5,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.metadata?.provider).toBe('anthropic');
      expect(response.metadata?.model).toBe('claude-3-opus-20240229');
      expect(response.metadata?.id).toBe('msg_456');
      expect(response.metadata?.stopReason).toBe('end_turn');
    });

    it('should handle custom parameters', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        ...request,
        model: 'claude-sonnet-4-6',
        temperature: 0.7,
        maxTokens: 1000,
        topP: 0.9,
      });

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          temperature: 0.7,
          max_tokens: 1000,
          top_p: 0.9,
        })
      );
    });

    it('should omit sampling parameters for models that reject them', async () => {
      mockCreate.mockResolvedValueOnce({
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 10 },
      });

      const response = await provider.generateResponse({
        ...request,
        temperature: 0.7,
        topP: 0.9,
      });

      const params = mockCreate.mock.calls[0][0];
      expect(params).not.toHaveProperty('temperature');
      expect(params).not.toHaveProperty('top_p');
      expect(response.metadata?.droppedParameters).toEqual([
        'temperature',
        'top_p',
      ]);
    });

    it('should cache the system prompt and report cached tokens', async () => {
      mockCreate.mockResolvedValueOnce({
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 900,
        },
      });

      const response = await provider.generateResponse({
        ...request,
        cache: { systemPrompt: true },
      });

      expect(mockCreate.mock.calls[0][0].system).toEqual([
        {
          type: 'text',
          text: 'You are a helpful assistant',
          cache_control: { type: 'ephemeral' },
        },
      ]);
      expect(response.usage).toEqual({
        promptTokens: 910,
        completionTokens: 5,
        totalTokens: 915,
        cacheReadTokens: 900,
        cacheWriteTokens: 0,
      });
    });

    it('should report a refusal as an error finish reason', async () => {
      mockCreate.mockResolvedValueOnce({
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5',
        content: [],
        stop_reason: 'refusal',
        usage: { input_tokens: 10, output_tokens: 0 },
      });

      const response = await provider.generateResponse(request);
      expect(response.finishReason).toBe('error');
    });

    it('should forward the cancellation signal', async () => {
      mockCreate.mockResolvedValueOnce({
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      const controller = new AbortController();

      await provider.generateResponse({
        ...request,
        signal: controller.signal,
      });
      expect(mockCreate.mock.calls[0][1]).toEqual({
        signal: controller.signal,
      });
    });

    it('should handle conversation history', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Follow-up response' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 30,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      // Messages produced by the persona are assistant turns; everything the
      // persona received is a user turn.
      await provider.generateResponse({
        prompt: 'Follow-up question',
        systemPrompt: 'You are helpful',
        history: [
          message({ from: 'user', content: 'First question' }),
          message({ from: 'Claude', content: 'First answer' }),
        ],
        metadata: { persona: 'Claude' },
      });

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [
            { role: 'user', content: 'First question' },
            { role: 'assistant', content: 'First answer' },
            { role: 'user', content: 'Follow-up question' },
          ],
        })
      );
    });

    it('should handle max_tokens finish reason', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Truncated response' }],
        stop_reason: 'max_tokens',
        usage: {
          input_tokens: 10,
          output_tokens: 4096,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.finishReason).toBe('length');
    });

    it('should handle tool_use finish reason', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [
          {
            type: 'tool_use',
            id: 'tool_123',
            name: 'get_weather',
            input: { location: 'San Francisco' },
          },
        ],
        stop_reason: 'tool_use',
        usage: {
          input_tokens: 20,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse({
        ...request,
        tools: [
          {
            name: 'get_weather',
            description: 'Get weather',
            parameters: {
              type: 'object',
              properties: {
                location: { type: 'string' },
              },
              required: ['location'],
            },
          },
        ],
      });

      expect(response.finishReason).toBe('tool_use');
      expect(response.toolCalls).toHaveLength(1);
      expect(response.toolCalls?.[0]).toEqual({
        id: 'tool_123',
        name: 'get_weather',
        arguments: { location: 'San Francisco' },
      });
    });

    it.each([
      ['a string', '{"location":"Paris"}'],
      ['an array', ['Paris']],
      ['null', null],
      ['a number', 42],
    ])(
      'refuses tool arguments that are %s, by name, instead of casting them',
      async (_case, input) => {
        mockCreate.mockResolvedValueOnce({
          id: 'msg_123',
          type: 'message',
          role: 'assistant',
          model: 'claude-3-7-sonnet-20250219',
          content: [
            { type: 'tool_use', id: 'tool_1', name: 'get_weather', input },
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 1, output_tokens: 1 },
        });

        await expect(provider.generateResponse(request)).rejects.toThrow(
          'Tool call "get_weather" carried arguments that are not an object'
        );
      }
    );

    it('should handle multiple content blocks', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [
          { type: 'text', text: 'First part ' },
          { type: 'text', text: 'second part' },
        ],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.content).toBe('First part second part');
    });

    it('should handle API errors', async () => {
      mockCreate.mockRejectedValueOnce(new Error('API rate limit exceeded'));

      await expect(provider.generateResponse(request)).rejects.toThrow(
        'Anthropic API error: API rate limit exceeded'
      );
    });

    it('should handle stop sequences', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'stop_sequence',
        usage: {
          input_tokens: 10,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse({
        ...request,
        stopSequences: ['\n\n', 'END'],
      });

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          stop_sequences: ['\n\n', 'END'],
        })
      );
    });
  });

  describe('streamResponse', () => {
    const request: GenerationRequest = {
      prompt: 'Stream test',
    };

    it('should stream response chunks', async () => {
      const mockStreamEvents = {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: 'Hello',
            },
          };
          yield {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: ' from',
            },
          };
          yield {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: ' Claude!',
            },
          };
          yield {
            type: 'message_stop',
          };
        },
      };

      mockStream.mockResolvedValueOnce(mockStreamEvents);

      const chunks: Array<{ content: string; done: boolean }> = [];
      for await (const chunk of provider.streamResponse(request)) {
        chunks.push({ content: chunk.content, done: chunk.done });
      }

      expect(chunks).toHaveLength(4);
      expect(chunks[0]).toEqual({ content: 'Hello', done: false });
      expect(chunks[1]).toEqual({ content: ' from', done: false });
      expect(chunks[2]).toEqual({ content: ' Claude!', done: false });
      expect(chunks[3]).toEqual({ content: '', done: true });
    });

    it('should call stream API with correct parameters', async () => {
      const mockStreamEvents = {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'message_stop',
          };
        },
      };

      mockStream.mockResolvedValueOnce(mockStreamEvents);

      await provider
        .streamResponse({
          prompt: 'Test',
          systemPrompt: 'System',
          model: 'claude-sonnet-4-6',
          temperature: 0.8,
        })
        [Symbol.asyncIterator]()
        .next();

      expect(mockStream).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [{ role: 'user', content: 'Test' }],
          system: 'System',
          temperature: 0.8,
        })
      );
    });

    it('should handle empty deltas', async () => {
      const mockStreamEvents = {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'content_block_start',
          };
          yield {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: 'Content',
            },
          };
          yield {
            type: 'message_stop',
          };
        },
      };

      mockStream.mockResolvedValueOnce(mockStreamEvents);

      const chunks: string[] = [];
      for await (const chunk of provider.streamResponse(request)) {
        chunks.push(chunk.content);
      }

      expect(chunks).toEqual(['Content', '']);
    });

    it('should handle streaming errors', async () => {
      mockStream.mockRejectedValueOnce(new Error('Stream connection lost'));

      const iterator = provider.streamResponse(request);
      await expect(iterator[Symbol.asyncIterator]().next()).rejects.toThrow(
        'Anthropic streaming error: Stream connection lost'
      );
    });

    it('should indicate when stream is done', async () => {
      const mockStreamEvents = {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: 'Test',
            },
          };
          // The API always sends the stop reason in message_delta first.
          yield {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 1 },
          };
          yield {
            type: 'message_stop',
          };
        },
      };

      mockStream.mockResolvedValueOnce(mockStreamEvents);

      const chunks: Array<{ done: boolean; finishReason?: string }> = [];
      for await (const chunk of provider.streamResponse(request)) {
        chunks.push({
          done: chunk.done,
          finishReason: chunk.finishReason,
        });
      }

      expect(chunks[0].done).toBe(false);
      expect(chunks[1].done).toBe(true);
      expect(chunks[1].finishReason).toBe('stop');
    });

    // Security review F2 (ADR-051): fail closed.
    it('reports a stream with no stop reason as an error', async () => {
      mockStream.mockResolvedValueOnce({
        async *[Symbol.asyncIterator]() {
          yield { type: 'message_stop' };
        },
      });
      const chunks = [];
      for await (const chunk of provider.streamResponse(request)) {
        chunks.push(chunk);
      }
      expect(chunks.at(-1)?.finishReason).toBe('error');
    });

    it('throws when a stream ends without message_stop', async () => {
      mockStream.mockResolvedValueOnce({
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'partial' },
          };
        },
      });
      await expect(
        (async () => {
          for await (const _chunk of provider.streamResponse(request)) {
            // drain
          }
        })()
      ).rejects.toThrow(
        'Anthropic streaming error: the stream ended without message_stop'
      );
    });
  });

  describe('countTokens', () => {
    it('should estimate token count for text', () => {
      const text = 'Hello, this is a test message for token counting';
      const count = provider.countTokens(text);

      expect(count).toBeGreaterThan(0);
      expect(typeof count).toBe('number');
    });

    it('should handle empty text', () => {
      const count = provider.countTokens('');
      expect(count).toBe(0);
    });

    it('should use ~4 chars per token approximation', () => {
      const text = 'a'.repeat(400); // 400 characters
      const count = provider.countTokens(text);

      // Should be ~100 tokens (400 / 4)
      expect(count).toBe(100);
    });

    it('should handle Unicode characters', () => {
      const text = '你好世界 Hello World';
      const count = provider.countTokens(text);

      expect(count).toBeGreaterThan(0);
    });
  });

  describe('setDefaultModel', () => {
    it('should update default model', () => {
      provider.setDefaultModel('claude-3-opus-20240229');
      expect(provider.getDefaultModel()).toBe('claude-3-opus-20240229');
    });

    // The API is the authority on which models exist: new models must not
    // require a library release.
    it('should accept model identifiers it does not list', () => {
      provider.setDefaultModel('claude-future-model');
      expect(provider.getDefaultModel()).toBe('claude-future-model');
    });

    it('should reject an empty model identifier', () => {
      expect(() => provider.setDefaultModel('  ')).toThrow(
        'Model must be a non-empty string'
      );
    });

    it('should accept all listed models', () => {
      const models = ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'];

      models.forEach((model) => {
        expect(() => provider.setDefaultModel(model)).not.toThrow();
        expect(provider.getDefaultModel()).toBe(model);
      });
    });
  });

  describe('tool calling', () => {
    const request: GenerationRequest = {
      prompt: 'What is the weather in NYC?',
      tools: [
        {
          name: 'get_weather',
          description: 'Get current weather',
          parameters: {
            type: 'object',
            properties: {
              location: { type: 'string' },
              unit: { type: 'string' },
            },
            required: ['location'],
          },
        },
      ],
    };

    it('should pass tools to API', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 20,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      await provider.generateResponse(request);

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: [
            {
              name: 'get_weather',
              description: 'Get current weather',
              input_schema: {
                type: 'object',
                properties: {
                  location: { type: 'string' },
                  unit: { type: 'string' },
                },
                required: ['location'],
              },
            },
          ],
        })
      );
    });

    it('should handle tool use in response', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [
          {
            type: 'tool_use',
            id: 'tool_abc',
            name: 'get_weather',
            input: {
              location: 'New York City',
              unit: 'fahrenheit',
            },
          },
        ],
        stop_reason: 'tool_use',
        usage: {
          input_tokens: 25,
          output_tokens: 15,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.toolCalls).toHaveLength(1);
      expect(response.toolCalls?.[0]).toEqual({
        id: 'tool_abc',
        name: 'get_weather',
        arguments: {
          location: 'New York City',
          unit: 'fahrenheit',
        },
      });
    });

    it('should handle mixed text and tool use', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [
          {
            type: 'text',
            text: 'Let me check the weather for you. ',
          },
          {
            type: 'tool_use',
            id: 'tool_123',
            name: 'get_weather',
            input: { location: 'NYC' },
          },
        ],
        stop_reason: 'tool_use',
        usage: {
          input_tokens: 20,
          output_tokens: 20,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);

      expect(response.content).toBe('Let me check the weather for you. ');
      expect(response.toolCalls).toHaveLength(1);
    });
  });

  describe('edge cases', () => {
    it('should handle very long prompts', async () => {
      const longPrompt = 'a'.repeat(10000);
      const request: GenerationRequest = {
        prompt: longPrompt,
      };

      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Processed' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 2500,
          output_tokens: 5,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);
      expect(response.content).toBe('Processed');
    });

    it('should handle special characters', async () => {
      const request: GenerationRequest = {
        prompt: 'Special chars: \n\t"\'\\',
      };

      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [{ type: 'text', text: 'Handled' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 15,
          output_tokens: 5,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const response = await provider.generateResponse(request);
      expect(response.content).toBeDefined();
    });

    it('should handle empty content array', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-7-sonnet-20250219',
        content: [],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 5,
          output_tokens: 0,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const request: GenerationRequest = { prompt: 'test' };
      const response = await provider.generateResponse(request);
      expect(response.content).toBe('');
    });

    it('should handle custom model in request', async () => {
      const mockResponse = {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-opus-20240229',
        content: [{ type: 'text', text: 'Response' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          output_tokens: 10,
        },
      };

      mockCreate.mockResolvedValueOnce(mockResponse);

      const request: GenerationRequest = {
        prompt: 'test',
        model: 'claude-3-opus-20240229',
      };

      await provider.generateResponse(request);

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'claude-3-opus-20240229',
        })
      );
    });
  });
});
