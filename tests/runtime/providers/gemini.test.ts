// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Google Gemini Provider Tests
// Request shape, response reading, tool calls, cancellation and streaming of
// the Gemini provider, against a mocked SDK (no route to the API here).
// ═══════════════════════════════════════════════════════════════════════════════

import type {
  GenerationChunk,
  GenerationRequest,
} from '../../../src/runtime/providers/index';
import { GeminiProvider } from '../../../src/runtime/providers/gemini';
import { message } from '../../helpers/result';
import {
  MEAN_TOKEN_PROBABILITY,
  PROVIDER_ESTIMATE_BASIS,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from '../../../src/runtime/providers/confidence';

// Mock Google Generative AI SDK
vi.mock('@google/generative-ai', () => {
  const model = {
    generateContent: vi.fn(),
    generateContentStream: vi.fn(),
  };
  return {
    GoogleGenerativeAI: vi.fn().mockImplementation(function () {
      return {
        getGenerativeModel: vi.fn().mockReturnValue(model),
      };
    }),
  };
});

interface Usage {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
  cachedContentTokenCount?: number;
}

const USAGE: Usage = {
  promptTokenCount: 10,
  candidatesTokenCount: 20,
  totalTokenCount: 30,
};

/** A `generateContent` result whose first candidate carries `parts`. */
function answer(
  parts: object[],
  finishReason: string | undefined = 'STOP',
  usageMetadata: Usage | null = USAGE
) {
  return {
    response: {
      candidates: [
        { index: 0, content: { role: 'model', parts }, finishReason },
      ],
      usageMetadata,
    },
  };
}

const text = (value: string) => ({ text: value });

/** A `generateContentStream` result yielding `chunks`. */
function stream(chunks: object[]) {
  return {
    stream: (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
  };
}

function chunk(
  parts: object[],
  finishReason?: string,
  usageMetadata?: Usage
): object {
  return {
    candidates: [{ index: 0, content: { role: 'model', parts }, finishReason }],
    ...(usageMetadata ? { usageMetadata } : {}),
  };
}

async function collect(
  iterable: AsyncIterable<GenerationChunk>
): Promise<GenerationChunk[]> {
  const chunks: GenerationChunk[] = [];
  for await (const c of iterable) chunks.push(c);
  return chunks;
}

describe('GeminiProvider', () => {
  let provider: GeminiProvider;
  let mockModel: any;
  let getGenerativeModel: any;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new GeminiProvider({ apiKey: 'test-gemini-key' });
    getGenerativeModel = (provider as any).client.getGenerativeModel;
    mockModel = getGenerativeModel({ model: 'probe' });
    getGenerativeModel.mockClear();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Initialization
  // ───────────────────────────────────────────────────────────────────────────

  describe('initialization', () => {
    test('throws when the API key is missing', () => {
      expect(() => new GeminiProvider({} as any)).toThrow(
        'Gemini API key is required'
      );
    });

    test('defaults to gemini-2.5-flash, the 1.5 family being retired', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));

      const response = await provider.generateResponse({ prompt: 'Test' });

      expect(getGenerativeModel).toHaveBeenCalledWith({
        model: 'gemini-2.5-flash',
      });
      expect(response.metadata?.model).toBe('gemini-2.5-flash');
    });

    test('uses a configured default model', async () => {
      const custom = new GeminiProvider({
        apiKey: 'k',
        defaultModel: 'gemini-2.5-pro',
      });
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));

      const response = await custom.generateResponse({ prompt: 'Test' });

      expect(response.metadata?.model).toBe('gemini-2.5-pro');
    });

    test('hands a configured base URL to the SDK as RequestOptions.baseUrl', async () => {
      const custom = new GeminiProvider({
        apiKey: 'k',
        baseUrl: 'https://proxy.example.test',
      });
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));
      const getModel = (custom as any).client.getGenerativeModel;

      await custom.generateResponse({ prompt: 'Test' });

      expect(getModel).toHaveBeenCalledWith(
        { model: 'gemini-2.5-flash' },
        { baseUrl: 'https://proxy.example.test' }
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Capabilities
  // ───────────────────────────────────────────────────────────────────────────

  describe('capabilities', () => {
    test('declares what the provider actually does', () => {
      expect(provider.capabilities.streaming).toBe(true);
      expect(provider.capabilities.toolCalling).toBe(true);
      expect(provider.capabilities.maxTokens).toBe(8192);
      expect(provider.capabilities.maxContextWindow).toBe(1_000_000);
      expect(provider.capabilities.models).toEqual([
        'gemini-2.5-pro',
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
      ]);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Request shape
  // ───────────────────────────────────────────────────────────────────────────

  describe('request', () => {
    test('sends the system prompt as systemInstruction, never inside the user turn', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));

      await provider.generateResponse({
        prompt: 'Hello',
        systemPrompt: 'You are a formal assistant.',
      });

      expect(getGenerativeModel).toHaveBeenCalledWith({
        model: 'gemini-2.5-flash',
        systemInstruction: 'You are a formal assistant.',
      });
      const sent = mockModel.generateContent.mock.calls[0][0];
      expect(sent.contents).toEqual([
        { role: 'user', parts: [{ text: 'Hello' }] },
      ]);
      expect(JSON.stringify(sent)).not.toContain('formal assistant');
    });

    test('maps history to user and model turns, then the prompt', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));

      await provider.generateResponse({
        prompt: 'What did I just ask?',
        history: [
          message({ from: 'user', content: 'Hello' }),
          message({ from: 'Assistant', content: 'Hi there!' }),
        ],
        metadata: { persona: 'Assistant' },
      });

      expect(mockModel.generateContent.mock.calls[0][0].contents).toEqual([
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there!' }] },
        { role: 'user', parts: [{ text: 'What did I just ask?' }] },
      ]);
    });

    test('sends the sampling parameters, with the defaults when absent', async () => {
      mockModel.generateContent
        .mockResolvedValueOnce(answer([text('ok')]))
        .mockResolvedValueOnce(answer([text('ok')]));

      await provider.generateResponse({
        prompt: 'x',
        temperature: 1.5,
        maxTokens: 100,
        topP: 0.9,
        stopSequences: ['STOP', 'END'],
      });
      await provider.generateResponse({ prompt: 'y' });

      expect(
        mockModel.generateContent.mock.calls[0][0].generationConfig
      ).toEqual({
        temperature: 1.5,
        maxOutputTokens: 100,
        topP: 0.9,
        stopSequences: ['STOP', 'END'],
      });
      expect(
        mockModel.generateContent.mock.calls[1][0].generationConfig
      ).toMatchObject({ temperature: 0.7, maxOutputTokens: 2048 });
    });

    test('sends tools as function declarations', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));
      const parameters = {
        type: 'object' as const,
        properties: { city: { type: 'string' } },
        required: ['city'],
      };

      await provider.generateResponse({
        prompt: 'Weather?',
        tools: [{ name: 'weather', description: 'Look it up', parameters }],
      });

      expect(mockModel.generateContent.mock.calls[0][0].tools).toEqual([
        {
          functionDeclarations: [
            { name: 'weather', description: 'Look it up', parameters },
          ],
        },
      ]);
    });

    test('sends no tools key when the request offers none', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));

      await provider.generateResponse({ prompt: 'x', tools: [] });

      expect(mockModel.generateContent.mock.calls[0][0]).not.toHaveProperty(
        'tools'
      );
    });

    test('passes the cancellation signal only when there is one', async () => {
      mockModel.generateContent
        .mockResolvedValueOnce(answer([text('ok')]))
        .mockResolvedValueOnce(answer([text('ok')]));
      const controller = new AbortController();

      await provider.generateResponse({ prompt: 'x' });
      await provider.generateResponse({
        prompt: 'y',
        signal: controller.signal,
      });

      expect(mockModel.generateContent.mock.calls[0]).toHaveLength(1);
      expect(mockModel.generateContent.mock.calls[1][1]).toEqual({
        signal: controller.signal,
      });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Response reading
  // ───────────────────────────────────────────────────────────────────────────

  describe('generateResponse', () => {
    test('returns the text of every text part, with the usage', async () => {
      mockModel.generateContent.mockResolvedValueOnce(
        answer([text('Hello! '), text('How can I help?')], 'STOP', {
          ...USAGE,
          cachedContentTokenCount: 4,
        })
      );

      const response = await provider.generateResponse({ prompt: 'Hello' });

      expect(response.content).toBe('Hello! How can I help?');
      expect(response.finishReason).toBe('stop');
      expect(response.toolCalls).toBeUndefined();
      expect(response.usage).toEqual({
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
        cacheReadTokens: 4,
      });
      expect(response.metadata?.stopReason).toBe('STOP');
    });

    test('reads function calls, with a synthesized deterministic id', async () => {
      mockModel.generateContent.mockResolvedValueOnce(
        answer([
          text('Checking.'),
          { functionCall: { name: 'weather', args: { city: 'Paris' } } },
          { functionCall: { name: 'weather', args: { city: 'Oslo' } } },
        ])
      );

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.content).toBe('Checking.');
      expect(response.finishReason).toBe('tool_use');
      expect(response.toolCalls).toEqual([
        { id: 'weather-0', name: 'weather', arguments: { city: 'Paris' } },
        { id: 'weather-1', name: 'weather', arguments: { city: 'Oslo' } },
      ]);
    });

    test('a tool-only answer has empty content and its calls', async () => {
      mockModel.generateContent.mockResolvedValueOnce(
        answer([{ functionCall: { name: 'lookup', args: {} } }])
      );

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.content).toBe('');
      expect(response.finishReason).toBe('tool_use');
      expect(response.toolCalls).toEqual([
        { id: 'lookup-0', name: 'lookup', arguments: {} },
      ]);
    });

    test('MAX_TOKENS is a length finish', async () => {
      mockModel.generateContent.mockResolvedValueOnce(
        answer([text('Truncated...')], 'MAX_TOKENS')
      );

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.finishReason).toBe('length');
      expect(response.content).toBe('Truncated...');
    });

    test.each([
      'SAFETY',
      'RECITATION',
      'LANGUAGE',
      'BLOCKLIST',
      'PROHIBITED_CONTENT',
      'SPII',
      'MALFORMED_FUNCTION_CALL',
      'OTHER',
    ])(
      'a %s candidate is an error carrying its reason, never a success',
      async (reason) => {
        mockModel.generateContent.mockResolvedValueOnce(answer([], reason));

        const response = await provider.generateResponse({ prompt: 'x' });

        expect(response.finishReason).toBe('error');
        expect(response.metadata?.stopReason).toBe(reason);
      }
    );

    test('a blocked prompt is an error naming the block reason', async () => {
      mockModel.generateContent.mockResolvedValueOnce({
        response: {
          promptFeedback: { blockReason: 'SAFETY', safetyRatings: [] },
          usageMetadata: USAGE,
        },
      });

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.finishReason).toBe('error');
      expect(response.content).toBe('');
      expect(response.metadata?.stopReason).toBe('PROMPT_BLOCKED:SAFETY');
      // Billed all the same, so the cost is still reported.
      expect(response.usage.totalTokens).toBe(30);
    });

    test('a response with no candidate and no reason is an error, not an empty success', async () => {
      mockModel.generateContent.mockResolvedValueOnce({
        response: { candidates: [], usageMetadata: USAGE },
      });

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.finishReason).toBe('error');
      expect(response.metadata?.stopReason).toBe('NO_CANDIDATE');
    });

    test('approximates both sides when usage metadata is missing', async () => {
      mockModel.generateContent.mockResolvedValueOnce(
        answer([text('abcdefgh')], 'STOP', null)
      );

      const response = await provider.generateResponse({ prompt: 'abcd' });

      expect(response.usage).toEqual({
        promptTokens: 1,
        completionTokens: 2,
        totalTokens: 3,
      });
    });

    test('reports the candidate count', async () => {
      const result = answer([text('a')]);
      (result.response.candidates as object[]).push({
        index: 1,
        content: { role: 'model', parts: [text('b')] },
        finishReason: 'STOP',
      });
      mockModel.generateContent.mockResolvedValueOnce(result);

      const response = await provider.generateResponse({ prompt: 'x' });

      expect(response.metadata?.candidateCount).toBe(2);
      expect(response.content).toBe('a');
    });

    test('wraps an API error, keeping its cause', async () => {
      const cause = new Error('API error');
      mockModel.generateContent.mockRejectedValueOnce(cause);

      const failure = await provider
        .generateResponse({ prompt: 'x' })
        .catch((error: Error) => error);

      expect((failure as Error).message).toBe(
        'Gemini generation failed: API error'
      );
      expect((failure as Error).cause).toBe(cause);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Token Counting
  // ───────────────────────────────────────────────────────────────────────────

  describe('countTokens', () => {
    test('uses a 4-characters-per-token approximation', () => {
      expect(provider.countTokens('')).toBe(0);
      expect(provider.countTokens('Hello world')).toBe(3);
      expect(provider.countTokens('a'.repeat(100))).toBe(25);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Confidence (ADR-052)
  // ───────────────────────────────────────────────────────────────────────────

  describe('confidence', () => {
    const withAvg = (avgLogprobs: unknown, finishReason = 'STOP') => {
      const result = answer([text('ok')], finishReason);
      (result.response.candidates[0] as Record<string, unknown>).avgLogprobs =
        avgLogprobs;
      return result;
    };

    test('is measured from the candidate avgLogprobs, exp(mean)', async () => {
      mockModel.generateContent.mockResolvedValueOnce(withAvg(-0.2));
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.confidence).toEqual({
        value: Math.exp(-0.2),
        source: 'measured',
        basis: MEAN_TOKEN_PROBABILITY,
        provider: 'gemini',
      });
    });

    test('varies with the signal: two answers, two confidences', async () => {
      mockModel.generateContent
        .mockResolvedValueOnce(withAvg(-0.05))
        .mockResolvedValueOnce(withAvg(-1.5));
      const sure = await provider.generateResponse({ prompt: 'x' });
      const unsure = await provider.generateResponse({ prompt: 'x' });
      expect(sure.confidence!.value).toBeCloseTo(Math.exp(-0.05), 12);
      expect(unsure.confidence!.value).toBeCloseTo(Math.exp(-1.5), 12);
      expect(sure.confidence!.value).toBeGreaterThan(unsure.confidence!.value);
    });

    test('carries the declared estimate when the API returned no avgLogprobs', async () => {
      mockModel.generateContent.mockResolvedValueOnce(answer([text('ok')]));
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.confidence).toEqual({
        value: UNMEASURED_CONFIDENCE_ESTIMATE,
        source: 'estimate',
        basis: PROVIDER_ESTIMATE_BASIS,
        provider: 'gemini',
      });
    });

    test.each([[0.3], [Number.NaN], ['-0.1'], [null]])(
      'a malformed avgLogprobs (%s) is not a measurement',
      async (value) => {
        mockModel.generateContent.mockResolvedValueOnce(withAvg(value));
        const response = await provider.generateResponse({ prompt: 'x' });
        expect(response.confidence?.source).toBe('estimate');
      }
    );

    test('a blocked candidate is never measured', async () => {
      mockModel.generateContent.mockResolvedValueOnce(withAvg(-0.1, 'SAFETY'));
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.finishReason).toBe('error');
      expect(response.confidence?.source).toBe('estimate');
    });

    test('never asks for log-probabilities: avgLogprobs is read, not requested', async () => {
      mockModel.generateContent.mockResolvedValueOnce(withAvg(-0.1));
      await provider.generateResponse({ prompt: 'x' });
      const sent = mockModel.generateContent.mock.calls[0][0];
      expect(sent.generationConfig).not.toHaveProperty('responseLogprobs');
      expect(sent.generationConfig).not.toHaveProperty('logprobs');
    });

    test('declares what it measures and its estimate', () => {
      expect(provider.capabilities.confidence).toEqual({
        measured: MEAN_TOKEN_PROBABILITY,
        estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
      });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Streaming
  // ───────────────────────────────────────────────────────────────────────────

  describe('streamResponse', () => {
    test('yields deltas, then one final chunk with the reason and usage', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([
          chunk([text('Hel')]),
          chunk([text('lo')]),
          chunk([text('!')], 'STOP', USAGE),
        ])
      );

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

      expect(chunks).toEqual([
        { content: 'Hel', done: false },
        { content: 'lo', done: false },
        { content: '!', done: false },
        {
          content: '',
          done: true,
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
          // A stream is never measured: what avgLogprobs covers on a chunk
          // is undocumented (ADR-052).
          confidence: {
            value: UNMEASURED_CONFIDENCE_ESTIMATE,
            source: 'estimate',
            basis: PROVIDER_ESTIMATE_BASIS,
            provider: 'gemini',
          },
        },
      ]);
    });

    test('a MAX_TOKENS stream ends as length, not overwritten by stop', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([chunk([text('Trunc')]), chunk([text('ated')], 'MAX_TOKENS')])
      );

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
      const finals = chunks.filter((c) => c.done);

      expect(finals).toHaveLength(1);
      expect(finals[0]!.finishReason).toBe('length');
    });

    test('a candidate blocked mid-stream ends as error', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([chunk([text('Some')]), chunk([], 'SAFETY')])
      );

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

      expect(chunks.at(-1)).toMatchObject({
        done: true,
        finishReason: 'error',
      });
    });

    test('a stream with no candidate at all ends as error', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([{ usageMetadata: USAGE }])
      );

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({ done: true, finishReason: 'error' });
    });

    test('a function call in the stream ends as tool_use', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([chunk([{ functionCall: { name: 'f', args: {} } }], 'STOP')])
      );

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

      expect(chunks).toEqual([
        expect.objectContaining({ done: true, finishReason: 'tool_use' }),
      ]);
    });

    test('sends systemInstruction, the generation config and the signal', async () => {
      mockModel.generateContentStream.mockResolvedValueOnce(
        stream([chunk([text('ok')], 'STOP')])
      );
      const controller = new AbortController();

      await collect(
        provider.streamResponse({
          prompt: 'Test',
          systemPrompt: 'Be terse.',
          temperature: 0.8,
          signal: controller.signal,
        })
      );

      expect(getGenerativeModel).toHaveBeenCalledWith({
        model: 'gemini-2.5-flash',
        systemInstruction: 'Be terse.',
      });
      const [sent, options] = mockModel.generateContentStream.mock.calls[0];
      expect(sent.generationConfig.temperature).toBe(0.8);
      expect(sent.contents).toEqual([
        { role: 'user', parts: [{ text: 'Test' }] },
      ]);
      expect(options).toEqual({ signal: controller.signal });
    });

    test('wraps a streaming error', async () => {
      mockModel.generateContentStream.mockRejectedValueOnce(
        new Error('Streaming failed')
      );

      await expect(
        collect(provider.streamResponse({ prompt: 'x' } as GenerationRequest))
      ).rejects.toThrow('Gemini streaming failed: Streaming failed');
    });
  });
});

// Security review F2/F3 (ADR-051): an allow-list of finish reasons, and a
// stream that never said it finished is a failure, not a clean stop.
describe('GeminiProvider fails closed', () => {
  let provider: GeminiProvider;
  let model: any;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new GeminiProvider({ apiKey: 'k' });
    model = (provider as any).client.getGenerativeModel({ model: 'probe' });
  });

  it('reports a finish reason it does not know as an error', async () => {
    model.generateContent.mockResolvedValueOnce(
      answer([text('picture withheld')], 'IMAGE_SAFETY')
    );
    const response = await provider.generateResponse({ prompt: 'x' });
    expect(response.finishReason).toBe('error');
  });

  it('reports an answer with no finish reason as an error', async () => {
    // Built by hand: `answer`'s default would fill in STOP.
    model.generateContent.mockResolvedValueOnce({
      response: {
        candidates: [
          { index: 0, content: { role: 'model', parts: [text('half')] } },
        ],
        usageMetadata: USAGE,
      },
    });
    const response = await provider.generateResponse({ prompt: 'x' });
    expect(response.finishReason).toBe('error');
  });

  it('ends a stream that never carried a finish reason with an error', async () => {
    model.generateContentStream.mockResolvedValueOnce(
      stream([chunk([text('partial')])])
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    expect(chunks.at(-1)).toMatchObject({ done: true, finishReason: 'error' });
  });

  it('refuses function-call arguments that are not an object', async () => {
    model.generateContent.mockResolvedValueOnce(
      answer([{ functionCall: { name: 'f', args: 'NOT_AN_OBJECT' } }])
    );
    await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
      'Tool call "f" carried arguments that are not an object'
    );
  });
});
