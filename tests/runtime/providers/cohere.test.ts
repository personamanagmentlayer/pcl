// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Cohere Provider Tests
// The v2 Chat client, driven through an injected fetch (never globalThis)
// ═══════════════════════════════════════════════════════════════════════════════

import type { GenerationChunk } from '../../../src/runtime/providers/index';
import { providerOwnsModel } from '../../../src/runtime/providers/index';
import { CohereProvider } from '../../../src/runtime/providers/cohere';
import { message } from '../../helpers/result';
import {
  PROVIDER_ESTIMATE_BASIS,
  UNMEASURED_CONFIDENCE_ESTIMATE,
  MEAN_TOKEN_PROBABILITY,
} from '../../../src/runtime/providers/confidence';

/** The declared estimate every answer of this provider carries (ADR-052). */
const estimate = (provider: string) => ({
  value: UNMEASURED_CONFIDENCE_ESTIMATE,
  source: 'estimate' as const,
  basis: PROVIDER_ESTIMATE_BASIS,
  provider,
});

const KEY = 'co-secret-key-123';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A streamed body delivered in exactly the given pieces. */
function streamResponse(pieces: readonly string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function fetchReturning(response: Response) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) => response
  );
}

function answer(overrides: Record<string, unknown> = {}) {
  return {
    id: 'resp-1',
    finish_reason: 'COMPLETE',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'world' },
      ],
    },
    usage: { tokens: { input_tokens: 12, output_tokens: 3 } },
    ...overrides,
  };
}

async function collect(stream: AsyncIterable<GenerationChunk>) {
  const chunks: GenerationChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

describe('CohereProvider', () => {
  describe('construction', () => {
    it('refuses a missing API key', () => {
      expect(() => new CohereProvider({ apiKey: '' })).toThrow(
        'Cohere API key is required'
      );
    });

    it('refuses a non-https base URL, an invalid one, and one with credentials', () => {
      expect(
        () =>
          new CohereProvider({
            apiKey: KEY,
            baseUrl: 'http://api.cohere.com/v2',
          })
      ).toThrow('must use https');
      expect(
        () => new CohereProvider({ apiKey: KEY, baseUrl: 'ftp://example.com' })
      ).toThrow('must use https');
      expect(
        () => new CohereProvider({ apiKey: KEY, baseUrl: 'not a url' })
      ).toThrow('not a valid URL');
      expect(
        () =>
          new CohereProvider({
            apiKey: KEY,
            baseUrl: 'https://user:pw@api.cohere.com/v2',
          })
      ).toThrow('must not carry credentials');
    });

    it('accepts http on localhost only, and strips a trailing slash', async () => {
      const fetch = fetchReturning(jsonResponse(answer()));
      const provider = new CohereProvider({
        apiKey: KEY,
        baseUrl: 'http://localhost:8080/v2/',
        fetch,
      });
      await provider.generateResponse({ prompt: 'x' });
      expect(fetch.mock.calls[0]![0]).toBe('http://localhost:8080/v2/chat');
    });

    it('declares its capabilities and namespace', () => {
      const provider = new CohereProvider({ apiKey: KEY });
      expect(provider.name).toBe('cohere');
      expect(provider.capabilities.toolCalling).toBe(true);
      expect(provider.capabilities.streaming).toBe(true);
      expect(provider.capabilities.maxContextWindow).toBe(128_000);
      expect(providerOwnsModel(provider, 'command-a-03-2025')).toBe(true);
      expect(providerOwnsModel(provider, 'command')).toBe(true);
      expect(providerOwnsModel(provider, 'c4ai-aya-expanse-32b')).toBe(true);
      expect(providerOwnsModel(provider, 'commander')).toBe(false);
      expect(providerOwnsModel(provider, 'gpt-4o')).toBe(false);
      expect(provider.countTokens('abcdefgh')).toBe(2);
    });
  });

  describe('request shape', () => {
    it('posts to /chat with bearer auth and a v2 body, omitting undefined fields', async () => {
      const fetch = fetchReturning(jsonResponse(answer()));
      const provider = new CohereProvider({ apiKey: KEY, fetch });

      await provider.generateResponse({ prompt: 'Hi' });

      const [url, init] = fetch.mock.calls[0]!;
      expect(url).toBe('https://api.cohere.com/v2/chat');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      });
      expect(init).not.toHaveProperty('signal');
      expect(JSON.parse(init!.body as string)).toEqual({
        model: 'command-a-03-2025',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      });
    });

    it('maps system prompt, history roles, sampling, stops and tools', async () => {
      const fetch = fetchReturning(jsonResponse(answer()));
      const provider = new CohereProvider({
        apiKey: KEY,
        defaultModel: 'command-r-08-2024',
        fetch,
      });

      await provider.generateResponse({
        prompt: 'And now?',
        systemPrompt: 'You are terse.',
        history: [
          message({ from: null, content: 'Hello' }),
          message({ from: 'Writer', content: 'Hi there' }),
          message({ from: 'Critic', content: 'Objection' }),
        ],
        metadata: { persona: 'Writer', runId: 'r1' },
        model: 'command-r-plus-08-2024',
        temperature: 0.2,
        maxTokens: 100,
        topP: 0.9,
        frequencyPenalty: 0.1,
        presencePenalty: 0.3,
        stopSequences: ['END'],
        tools: [
          {
            name: 'lookup',
            description: 'Look a thing up',
            parameters: {
              type: 'object',
              properties: { q: { type: 'string' } },
              required: ['q'],
            },
          },
        ],
      });

      const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
      expect(body).toEqual({
        model: 'command-r-plus-08-2024',
        messages: [
          { role: 'system', content: 'You are terse.' },
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there' },
          { role: 'user', content: 'Objection' },
          { role: 'user', content: 'And now?' },
        ],
        stream: false,
        temperature: 0.2,
        max_tokens: 100,
        p: 0.9,
        frequency_penalty: 0.1,
        presence_penalty: 0.3,
        stop_sequences: ['END'],
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup',
              description: 'Look a thing up',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string' } },
                required: ['q'],
              },
            },
          },
        ],
      });
      // Correlation metadata never reaches the API.
      expect(JSON.stringify(body)).not.toContain('r1');
    });

    it('forwards the cancellation signal to fetch', async () => {
      const fetch = fetchReturning(jsonResponse(answer()));
      const provider = new CohereProvider({ apiKey: KEY, fetch });
      const controller = new AbortController();

      await provider.generateResponse({
        prompt: 'x',
        signal: controller.signal,
      });

      expect(fetch.mock.calls[0]![1]!.signal).toBe(controller.signal);
    });
  });

  describe('confidence (ADR-052)', () => {
    const LOGPROBS = [
      { token_ids: [1, 2], text: 'Hello ', logprobs: [-0.1, -0.3] },
      { token_ids: [3], text: 'world', logprobs: [-0.2] },
    ];
    const bodyOf = (fetch: ReturnType<typeof fetchReturning>) =>
      JSON.parse(fetch.mock.calls[0]![1]!.body as string) as Record<
        string,
        unknown
      >;

    it('does not ask for logprobs unless the host turns it on', async () => {
      const fetch = fetchReturning(
        jsonResponse(answer({ logprobs: LOGPROBS }))
      );
      const provider = new CohereProvider({ apiKey: KEY, fetch });
      const result = await provider.generateResponse({ prompt: 'x' });
      expect(bodyOf(fetch)).not.toHaveProperty('logprobs');
      // Returned anyway, not read: the host did not ask for a measurement.
      expect(result.confidence).toEqual(estimate('cohere'));
      expect(provider.capabilities.confidence).toEqual({
        measured: null,
        estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
      });
    });

    it('with logprobs: true, sends it and measures exp(mean) over every token', async () => {
      const fetch = fetchReturning(
        jsonResponse(answer({ logprobs: LOGPROBS }))
      );
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch,
        logprobs: true,
      });
      const result = await provider.generateResponse({ prompt: 'x' });
      expect(bodyOf(fetch).logprobs).toBe(true);
      expect(result.confidence).toEqual({
        value: Math.exp((-0.1 - 0.3 - 0.2) / 3),
        source: 'measured',
        basis: MEAN_TOKEN_PROBABILITY,
        provider: 'cohere',
      });
      expect(provider.capabilities.confidence?.measured).toBe(
        MEAN_TOKEN_PROBABILITY
      );
    });

    it('with logprobs: true, an answer without them carries the estimate', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse(answer())),
        logprobs: true,
      });
      const result = await provider.generateResponse({ prompt: 'x' });
      expect(result.confidence).toEqual(estimate('cohere'));
    });

    it('a malformed group is not a measurement', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse(
            answer({ logprobs: [{ token_ids: [1], logprobs: [0.4] }] })
          )
        ),
        logprobs: true,
      });
      const result = await provider.generateResponse({ prompt: 'x' });
      expect(result.confidence?.source).toBe('estimate');
    });

    it('never sends logprobs on a stream', async () => {
      const fetch = fetchReturning(
        streamResponse([
          'data: {"type":"message-end","delta":{"finish_reason":"COMPLETE"}}\n\n',
        ])
      );
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch,
        logprobs: true,
      });
      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
      expect(bodyOf(fetch)).not.toHaveProperty('logprobs');
      expect(chunks.at(-1)?.confidence).toEqual(estimate('cohere'));
    });
  });

  describe('generateResponse', () => {
    it('joins the text parts and reports usage and metadata', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse(answer())),
      });

      const result = await provider.generateResponse({ prompt: 'x' });

      expect(result).toEqual({
        content: 'Hello world',
        finishReason: 'stop',
        usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
        toolCalls: undefined,
        confidence: estimate('cohere'),
        metadata: {
          provider: 'cohere',
          model: 'command-a-03-2025',
          finishReason: 'COMPLETE',
          id: 'resp-1',
        },
      });
    });

    it('returns the tool calls the model asked for', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse(
            answer({
              finish_reason: 'TOOL_CALL',
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'lookup', arguments: '{"q":"cats"}' },
                  },
                ],
              },
            })
          )
        ),
      });

      const result = await provider.generateResponse({ prompt: 'x' });

      expect(result.content).toBe('');
      expect(result.finishReason).toBe('tool_use');
      expect(result.toolCalls).toEqual([
        { name: 'lookup', arguments: { q: 'cats' }, id: 'call_1' },
      ]);
    });

    it('fails closed on malformed tool-call arguments', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse(
            answer({
              finish_reason: 'TOOL_CALL',
              message: {
                tool_calls: [
                  { id: 'c', function: { name: 'lookup', arguments: '{q:' } },
                ],
              },
            })
          )
        ),
      });

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'the arguments of tool call "lookup" are not valid JSON'
      );
    });

    it('fails closed on tool-call arguments that are not an object', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse(
            answer({
              message: {
                tool_calls: [
                  { id: 'c', function: { name: 'lookup', arguments: '[1]' } },
                ],
              },
            })
          )
        ),
      });

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'are not a JSON object'
      );
    });

    it.each([
      ['COMPLETE', 'stop'],
      ['STOP_SEQUENCE', 'stop'],
      ['MAX_TOKENS', 'length'],
      ['TOOL_CALL', 'tool_use'],
      ['ERROR', 'error'],
      ['TIMEOUT', 'error'],
      ['SOMETHING_NEW', 'error'],
      [undefined, 'error'],
    ])('maps finish reason %s to %s', async (reason, expected) => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse(answer({ finish_reason: reason }))),
      });

      const result = await provider.generateResponse({ prompt: 'x' });

      expect(result.finishReason).toBe(expected);
    });

    it('falls back to billed units when token counts are absent', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse(
            answer({
              usage: { billed_units: { input_tokens: 7, output_tokens: 5 } },
            })
          )
        ),
      });

      const result = await provider.generateResponse({ prompt: 'x' });

      expect(result.usage).toEqual({
        promptTokens: 7,
        completionTokens: 5,
        totalTokens: 12,
      });
    });

    it('reports the HTTP status and the API message, never the key', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          jsonResponse({ message: 'invalid api token' }, 401)
        ),
      });

      const failure = await provider.generateResponse({ prompt: 'x' }).then(
        () => null,
        (error: Error) => error
      );

      expect(failure?.message).toBe(
        'Cohere API error: HTTP 401: invalid api token'
      );
      expect(failure?.message).not.toContain(KEY);
    });

    it('truncates a long API message and tolerates a non-JSON error body', async () => {
      const long = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse({ message: 'x'.repeat(500) }, 400)),
      });
      const failure = await long.generateResponse({ prompt: 'x' }).then(
        () => null,
        (error: Error) => error
      );
      expect(failure?.message.length).toBeLessThan(260);
      expect(failure?.message).toMatch(/^Cohere API error: HTTP 400: x{200}…$/);

      const html = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          new Response('<html>bad gateway</html>', { status: 502 })
        ),
      });
      await expect(html.generateResponse({ prompt: 'x' })).rejects.toThrow(
        /^Cohere API error: HTTP 502$/
      );
    });

    it('fails closed on a response without a message', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse({ id: 'x' })),
      });

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'carries no message'
      );
    });
  });

  describe('streamResponse', () => {
    const EVENTS = [
      'event: message-start\ndata: {"type":"message-start","id":"s1"}\n\n',
      ': keep-alive comment\n\n',
      'event: content-delta\ndata: {"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"Hel"}}}}\n\n',
      'event: content-delta\ndata: {"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"lo"}}}}\n\n',
      'event: message-end\ndata: {"type":"message-end","delta":{"finish_reason":"MAX_TOKENS","usage":{"tokens":{"input_tokens":4,"output_tokens":2}}}}',
    ].join('');

    const EXPECTED: GenerationChunk[] = [
      { content: 'Hel', done: false },
      { content: 'lo', done: false },
      {
        content: '',
        done: true,
        finishReason: 'length',
        usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
        confidence: estimate('cohere'),
      },
    ];

    it('requests a stream and yields deltas then exactly one final chunk', async () => {
      const fetch = fetchReturning(streamResponse([EVENTS]));
      const provider = new CohereProvider({ apiKey: KEY, fetch });

      const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

      expect(chunks).toEqual(EXPECTED);
      const init = fetch.mock.calls[0]![1]!;
      expect(JSON.parse(init.body as string).stream).toBe(true);
      expect((init.headers as Record<string, string>).Accept).toBe(
        'text/event-stream'
      );
    });

    it.each([1, 3, 7, 13, 50])(
      'parses the same events split every %i characters, mid-line',
      async (size) => {
        const pieces: string[] = [];
        for (let i = 0; i < EVENTS.length; i += size) {
          pieces.push(EVENTS.slice(i, i + size));
        }
        const provider = new CohereProvider({
          apiKey: KEY,
          fetch: fetchReturning(streamResponse(pieces)),
        });

        const chunks = await collect(provider.streamResponse({ prompt: 'x' }));

        expect(chunks).toEqual(EXPECTED);
      }
    );

    it('handles CRLF line endings', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(streamResponse([EVENTS.replace(/\n/g, '\r\n')])),
      });

      expect(await collect(provider.streamResponse({ prompt: 'x' }))).toEqual(
        EXPECTED
      );
    });

    it('fails closed when the stream ends without message-end', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(
          streamResponse([
            'data: {"type":"content-delta","delta":{"message":{"content":{"text":"Hi"}}}}\n\n',
          ])
        ),
      });

      const seen: GenerationChunk[] = [];
      await expect(async () => {
        for await (const chunk of provider.streamResponse({ prompt: 'x' })) {
          seen.push(chunk);
        }
      }).rejects.toThrow('the stream ended without a message-end event');
      expect(seen).toEqual([{ content: 'Hi', done: false }]);
    });

    it('fails closed on a malformed event', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(streamResponse(['data: {not json\n\n'])),
      });

      await expect(
        collect(provider.streamResponse({ prompt: 'x' }))
      ).rejects.toThrow('a stream event is not valid JSON');
    });

    it('reports a non-2xx stream request with its status', async () => {
      const provider = new CohereProvider({
        apiKey: KEY,
        fetch: fetchReturning(jsonResponse({ message: 'rate limited' }, 429)),
      });

      await expect(
        collect(provider.streamResponse({ prompt: 'x' }))
      ).rejects.toThrow('Cohere API error: HTTP 429: rate limited');
    });

    it('forwards the cancellation signal on a stream', async () => {
      const fetch = fetchReturning(streamResponse([EVENTS]));
      const provider = new CohereProvider({ apiKey: KEY, fetch });
      const controller = new AbortController();

      await collect(
        provider.streamResponse({ prompt: 'x', signal: controller.signal })
      );

      expect(fetch.mock.calls[0]![1]!.signal).toBe(controller.signal);
    });
  });
});

// Security review F5 (ADR-051): a consumer that stops early cancels the
// response, so the server stops generating (and billing).
describe('CohereProvider stream cancellation', () => {
  it('cancels the body when the consumer stops before the end', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"type":"content-delta","delta":{"message":{"content":{"text":"x"}}}}\n\n'
          )
        );
      },
      cancel() {
        cancelled = true;
      },
    });
    const provider = new CohereProvider({
      apiKey: KEY,
      fetch: fetchReturning(
        new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      ),
    });
    for await (const chunk of provider.streamResponse({ prompt: 'x' })) {
      expect(chunk.content).toBe('x');
      break;
    }
    expect(cancelled).toBe(true);
  });
});
