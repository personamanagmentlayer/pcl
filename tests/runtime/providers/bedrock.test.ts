// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Bedrock Provider Tests
// The Converse API mapping: request shape, answer shape, failure paths
// ═══════════════════════════════════════════════════════════════════════════════
//
// Nothing here reaches AWS (no network route from the test host): the SDK
// module is replaced, the commands capture their input, and `send` answers
// what each test scripts. What is proved is the mapping between the runtime's
// request/response and the Converse shapes declared by the installed
// @aws-sdk/client-bedrock-runtime — not that a live endpoint accepts them.

import { BedrockProvider } from '../../../src/runtime/providers/bedrock';
import type { GenerationRequest } from '../../../src/runtime/providers';
import { providerOwnsModel } from '../../../src/runtime/providers';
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

vi.mock('@aws-sdk/client-bedrock-runtime', () => {
  return {
    BedrockRuntimeClient: vi.fn().mockImplementation(function () {
      return { send: vi.fn() };
    }),
    ConverseCommand: vi.fn().mockImplementation(function (
      this: { kind: string; input: unknown },
      input: unknown
    ) {
      this.kind = 'converse';
      this.input = input;
    }),
    ConverseStreamCommand: vi.fn().mockImplementation(function (
      this: { kind: string; input: unknown },
      input: unknown
    ) {
      this.kind = 'converse-stream';
      this.input = input;
    }),
  };
});

/** A Converse answer with one text block. */
function answer(
  text: string,
  stopReason = 'end_turn',
  usage: Record<string, number> = {
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
  }
) {
  return {
    output: { message: { role: 'assistant', content: [{ text }] } },
    stopReason,
    usage,
    metrics: { latencyMs: 1 },
    $metadata: { requestId: 'req-1' },
  };
}

async function* events(...items: unknown[]) {
  for (const item of items) yield item;
}

async function collect(iterable: AsyncIterable<unknown>) {
  const out: any[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

describe('BedrockProvider', () => {
  let provider: BedrockProvider;
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new BedrockProvider({
      region: 'us-east-1',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
    });
    send = (provider as any).client.send;
  });

  /** The input of the n-th command sent. */
  const sent = (n = 0) =>
    send.mock.calls[n]![0] as { kind: string; input: any };

  describe('construction', () => {
    it('names itself bedrock', () => {
      expect(new BedrockProvider({ region: 'us-west-2' }).name).toBe('bedrock');
    });

    it('refuses a missing region', () => {
      expect(() => new BedrockProvider({ region: '' } as any)).toThrow(
        'AWS Bedrock region is required'
      );
    });

    it.each([
      'us-east-1',
      'eu-central-2',
      'us-gov-west-1',
      'cn-northwest-1',
      'eusc-de-east-1',
    ])('accepts the region %s', (region) => {
      expect(() => new BedrockProvider({ region })).not.toThrow();
    });

    it.each([
      'us-east-1.evil.example/',
      'US-EAST-1',
      'east',
      'us-east-1 ',
      'us_east_1',
    ])('refuses %j as a region without echoing it', (region) => {
      let thrown: Error | undefined;
      try {
        new BedrockProvider({ region });
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown?.message).toBe(
        'AWS Bedrock region is not an AWS region name (expected e.g. us-east-1)'
      );
    });
  });

  describe('model namespace', () => {
    it.each([
      'anthropic.claude-3-haiku-20240307-v1:0',
      'us.anthropic.claude-opus-5-v1:0',
      'global.anthropic.claude-sonnet-4-6',
      'meta.llama3-70b-instruct-v1:0',
      'mistral.mistral-large-2402-v1:0',
    ])('owns %s', (id) => {
      expect(providerOwnsModel(provider, id)).toBe(true);
    });

    it.each([
      'claude-haiku-4-5',
      'us.claude-haiku-4-5',
      'gpt-3.5-turbo',
      'us.',
    ])('does not own %s', (id) => {
      expect(providerOwnsModel(provider, id)).toBe(false);
    });
  });

  describe('generateResponse — request', () => {
    it('sends the system prompt as a system block and the prompt as the last user turn', async () => {
      send.mockResolvedValue(answer('hi'));

      await provider.generateResponse({
        prompt: 'Hello',
        systemPrompt: 'You are terse.',
      });

      expect(sent().kind).toBe('converse');
      expect(sent().input).toEqual({
        modelId: 'anthropic.claude-3-haiku-20240307-v1:0',
        system: [{ text: 'You are terse.' }],
        messages: [{ role: 'user', content: [{ text: 'Hello' }] }],
        inferenceConfig: { maxTokens: 4096 },
      });
    });

    it('maps history roles from the persona and merges consecutive same-role turns', async () => {
      send.mockResolvedValue(answer('ok'));

      await provider.generateResponse({
        prompt: 'third question',
        metadata: { persona: 'Writer' },
        history: [
          message({ from: null, content: 'first question' }),
          message({ from: 'Critic', content: 'a note from another persona' }),
          message({ from: 'Writer', content: 'my answer' }),
          message({ from: 'Writer', content: 'my follow-up' }),
        ],
      });

      expect(sent().input.messages).toEqual([
        {
          role: 'user',
          content: [
            { text: 'first question' },
            { text: 'a note from another persona' },
          ],
        },
        {
          role: 'assistant',
          content: [{ text: 'my answer' }, { text: 'my follow-up' }],
        },
        { role: 'user', content: [{ text: 'third question' }] },
      ]);
    });

    it('sends the sampling and limits the request sets', async () => {
      send.mockResolvedValue(answer('ok'));

      await provider.generateResponse({
        prompt: 'x',
        model: 'meta.llama3-70b-instruct-v1:0',
        temperature: 0.2,
        topP: 0.9,
        maxTokens: 300,
        stopSequences: ['END'],
      });

      expect(sent().input.modelId).toBe('meta.llama3-70b-instruct-v1:0');
      expect(sent().input.inferenceConfig).toEqual({
        maxTokens: 300,
        temperature: 0.2,
        topP: 0.9,
        stopSequences: ['END'],
      });
    });

    it('invents no sampling the request did not set', async () => {
      send.mockResolvedValue(answer('ok'));

      await provider.generateResponse({ prompt: 'x' });

      expect(sent().input.inferenceConfig).toEqual({ maxTokens: 4096 });
    });

    it.each([
      'anthropic.claude-opus-5-v1:0',
      'us.anthropic.claude-opus-5-v1:0',
      'global.anthropic.claude-sonnet-5-v1:0',
    ])('omits sampling for %s, which refuses it', async (model) => {
      send.mockResolvedValue(answer('ok'));

      await provider.generateResponse({
        prompt: 'x',
        model,
        temperature: 0.5,
        topP: 0.8,
      });

      expect(sent().input.inferenceConfig).toEqual({ maxTokens: 4096 });
    });

    it('uses the configured default model', async () => {
      const configured = new BedrockProvider({
        region: 'eu-west-1',
        defaultModel: 'eu.anthropic.claude-sonnet-4-6',
      });
      const configuredSend = (configured as any).client.send;
      configuredSend.mockResolvedValue(answer('ok'));

      await configured.generateResponse({ prompt: 'x' });

      expect(configuredSend.mock.calls[0][0].input.modelId).toBe(
        'eu.anthropic.claude-sonnet-4-6'
      );
    });

    it('sends the tools as a Converse toolConfig', async () => {
      send.mockResolvedValue(answer('ok'));

      await provider.generateResponse({
        prompt: 'weather?',
        tools: [
          {
            name: 'get_weather',
            description: 'Current weather',
            parameters: {
              type: 'object',
              properties: { city: { type: 'string' } },
              required: ['city'],
            },
          },
        ],
      });

      expect(sent().input.toolConfig).toEqual({
        tools: [
          {
            toolSpec: {
              name: 'get_weather',
              description: 'Current weather',
              inputSchema: {
                json: {
                  type: 'object',
                  properties: { city: { type: 'string' } },
                  required: ['city'],
                },
              },
            },
          },
        ],
      });
    });

    it('sends no toolConfig without tools', async () => {
      send.mockResolvedValue(answer('ok'));
      await provider.generateResponse({ prompt: 'x', tools: [] });
      expect(sent().input).not.toHaveProperty('toolConfig');
    });

    it('passes the abort signal when the request has one', async () => {
      send.mockResolvedValue(answer('ok'));
      const controller = new AbortController();

      await provider.generateResponse({
        prompt: 'x',
        signal: controller.signal,
      });

      expect(send.mock.calls[0]).toHaveLength(2);
      expect(send.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
    });

    it('passes no options argument without a signal', async () => {
      send.mockResolvedValue(answer('ok'));
      await provider.generateResponse({ prompt: 'x' });
      expect(send.mock.calls[0]).toHaveLength(1);
    });
  });

  describe('generateResponse — answer', () => {
    it('reads the answer of a region-profile Claude id (was "" with error)', async () => {
      send.mockResolvedValue(answer('Bonjour'));

      const response = await provider.generateResponse({
        prompt: 'x',
        model: 'us.anthropic.claude-sonnet-4-6',
      });

      expect(response.content).toBe('Bonjour');
      expect(response.finishReason).toBe('stop');
      expect(response.metadata).toEqual({
        model: 'us.anthropic.claude-sonnet-4-6',
        requestId: 'req-1',
        stopReason: 'end_turn',
      });
    });

    it('joins text blocks and reads tool-use blocks as tool calls', async () => {
      send.mockResolvedValue({
        output: {
          message: {
            role: 'assistant',
            content: [
              { text: 'Let me check. ' },
              {
                toolUse: {
                  toolUseId: 'tu_1',
                  name: 'get_weather',
                  input: { city: 'Paris' },
                },
              },
              { text: 'One moment.' },
            ],
          },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
        $metadata: {},
      });

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.content).toBe('Let me check. One moment.');
      expect(response.finishReason).toBe('tool_use');
      expect(response.toolCalls).toEqual([
        { id: 'tu_1', name: 'get_weather', arguments: { city: 'Paris' } },
      ]);
    });

    it('has no toolCalls when the model used none', async () => {
      send.mockResolvedValue(answer('plain'));
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response).not.toHaveProperty('toolCalls');
    });

    it('refuses a toolUse block with no id', async () => {
      send.mockResolvedValue({
        output: {
          message: {
            role: 'assistant',
            content: [{ toolUse: { name: 'get_weather', input: {} } }],
          },
        },
        stopReason: 'tool_use',
        usage: undefined,
        $metadata: {},
      });

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'a toolUse block carried no id or name'
      );
    });

    it.each([
      ['end_turn', 'stop'],
      ['stop_sequence', 'stop'],
      ['max_tokens', 'length'],
      ['model_context_window_exceeded', 'length'],
      ['tool_use', 'tool_use'],
      ['guardrail_intervened', 'error'],
      ['content_filtered', 'error'],
      ['malformed_model_output', 'error'],
      ['malformed_tool_use', 'error'],
      ['a_reason_aws_adds_later', 'error'],
    ])('maps stop reason %s to %s', async (stopReason, expected) => {
      send.mockResolvedValue(answer('t', stopReason));
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.finishReason).toBe(expected);
      expect(response.metadata?.stopReason).toBe(stopReason);
    });

    it('maps a missing stop reason to error, never to stop', async () => {
      send.mockResolvedValue({ ...answer('t'), stopReason: undefined });
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.finishReason).toBe('error');
    });

    it('reports usage, cache reads and writes included', async () => {
      send.mockResolvedValue(
        answer('t', 'end_turn', {
          inputTokens: 120,
          outputTokens: 30,
          totalTokens: 150,
          cacheReadInputTokens: 100,
          cacheWriteInputTokens: 20,
        })
      );

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.usage).toEqual({
        promptTokens: 120,
        completionTokens: 30,
        totalTokens: 150,
        cacheReadTokens: 100,
        cacheWriteTokens: 20,
      });
    });

    it('reports no cache fields the response did not carry, and zero usage when absent', async () => {
      send.mockResolvedValue({ ...answer('t'), usage: undefined });
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.usage).toEqual({
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      });
    });

    it('fails closed when the response carries no output message', async () => {
      send.mockResolvedValue({
        output: undefined,
        stopReason: 'end_turn',
        usage: undefined,
        $metadata: {},
      });

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'AWS Bedrock generation failed: the response carried no output message'
      );
    });

    it('wraps an SDK error with its cause', async () => {
      const cause = new Error('AccessDeniedException');
      send.mockRejectedValue(cause);

      const error = await provider
        .generateResponse({ prompt: 'x' })
        .catch((e: Error) => e);

      expect((error as Error).message).toBe(
        'AWS Bedrock generation failed: AccessDeniedException'
      );
      expect((error as Error).cause).toBe(cause);
    });
  });

  describe('streamResponse', () => {
    const request: GenerationRequest = { prompt: 'Tell me', systemPrompt: 'S' };

    it('sends a ConverseStreamCommand with the same input shape', async () => {
      send.mockResolvedValue({
        stream: events({ messageStop: { stopReason: 'end_turn' } }),
      });

      await collect(provider.streamResponse(request));

      expect(sent().kind).toBe('converse-stream');
      expect(sent().input).toEqual({
        modelId: 'anthropic.claude-3-haiku-20240307-v1:0',
        system: [{ text: 'S' }],
        messages: [{ role: 'user', content: [{ text: 'Tell me' }] }],
        inferenceConfig: { maxTokens: 4096 },
      });
    });

    it('yields text deltas, then one final chunk with the stop reason and usage', async () => {
      send.mockResolvedValue({
        stream: events(
          { messageStart: { role: 'assistant' } },
          { contentBlockStart: { contentBlockIndex: 0, start: {} } },
          {
            contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'Hel' } },
          },
          {
            contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'lo' } },
          },
          { contentBlockStop: { contentBlockIndex: 0 } },
          { messageStop: { stopReason: 'max_tokens' } },
          {
            metadata: {
              usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
              metrics: { latencyMs: 3 },
            },
          }
        ),
      });

      const chunks = await collect(provider.streamResponse(request));

      expect(chunks).toEqual([
        { content: 'Hel', done: false },
        { content: 'lo', done: false },
        {
          content: '',
          done: true,
          finishReason: 'length',
          usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 },
          confidence: estimate('bedrock'),
        },
      ]);
    });

    it('closes without usage when no metadata event came', async () => {
      send.mockResolvedValue({
        stream: events(
          { contentBlockDelta: { delta: { text: 'x' } } },
          { messageStop: { stopReason: 'end_turn' } }
        ),
      });

      const chunks = await collect(provider.streamResponse(request));

      expect(chunks.at(-1)).toEqual({
        content: '',
        done: true,
        finishReason: 'stop',
        confidence: estimate('bedrock'),
      });
    });

    it('fails closed when the stream ends without messageStop', async () => {
      send.mockResolvedValue({
        stream: events({ contentBlockDelta: { delta: { text: 'cut sho' } } }),
      });

      await expect(collect(provider.streamResponse(request))).rejects.toThrow(
        'AWS Bedrock streaming failed: the stream ended without a messageStop event'
      );
    });

    it('fails on an exception event inside the stream', async () => {
      send.mockResolvedValue({
        stream: events(
          { contentBlockDelta: { delta: { text: 'a' } } },
          { throttlingException: { message: 'Too many requests' } }
        ),
      });

      await expect(collect(provider.streamResponse(request))).rejects.toThrow(
        'AWS Bedrock streaming failed: Too many requests'
      );
    });

    it('fails when the response has no stream', async () => {
      send.mockResolvedValue({});
      await expect(collect(provider.streamResponse(request))).rejects.toThrow(
        'AWS Bedrock streaming failed: No response stream from Bedrock'
      );
    });

    it('refuses tools rather than streaming them away', async () => {
      await expect(
        collect(
          provider.streamResponse({
            prompt: 'x',
            tools: [
              {
                name: 't',
                description: 'd',
                parameters: { type: 'object', properties: {} },
              },
            ],
          })
        )
      ).rejects.toThrow('tools cannot be streamed');
      expect(send).not.toHaveBeenCalled();
    });

    it('passes the abort signal when the request has one, and none otherwise', async () => {
      const controller = new AbortController();
      // A fresh stream per call: an async generator is consumed once.
      send.mockImplementation(async () => ({
        stream: events({ messageStop: { stopReason: 'end_turn' } }),
      }));

      await collect(
        provider.streamResponse({ prompt: 'x', signal: controller.signal })
      );
      await collect(provider.streamResponse({ prompt: 'x' }));

      expect(send.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
      expect(send.mock.calls[1]).toHaveLength(1);
    });

    it('wraps an SDK error with its cause', async () => {
      const cause = new Error('ValidationException');
      send.mockRejectedValue(cause);

      const error = await collect(provider.streamResponse(request)).catch(
        (e: Error) => e
      );

      expect((error as Error).message).toBe(
        'AWS Bedrock streaming failed: ValidationException'
      );
      expect((error as Error).cause).toBe(cause);
    });
  });

  describe('countTokens', () => {
    it('approximates four characters per token, rounding up', () => {
      expect(provider.countTokens('')).toBe(0);
      expect(provider.countTokens('abcd')).toBe(1);
      expect(provider.countTokens('abcde')).toBe(2);
    });
  });
});

// Security review F3 (ADR-051): tool input is refused, never coerced to {}.
describe('BedrockProvider tool input', () => {
  it('refuses a toolUse whose input is not an object', async () => {
    const provider = new BedrockProvider({ region: 'us-east-1' });
    const send = (provider as any).client.send as ReturnType<typeof vi.fn>;
    send.mockResolvedValueOnce({
      output: {
        message: {
          role: 'assistant',
          content: [
            { toolUse: { toolUseId: 't1', name: 'f', input: 'NOT_AN_OBJECT' } },
          ],
        },
      },
      stopReason: 'tool_use',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      $metadata: {},
    });
    await expect(
      provider.generateResponse({
        prompt: 'x',
        model: 'anthropic.claude-3-haiku-20240307-v1:0',
      })
    ).rejects.toThrow('tool call "f" carried arguments that are not an object');
  });
});
