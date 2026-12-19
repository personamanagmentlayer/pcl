// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - The OpenAI-compatible vendors (Mistral, Groq, DeepSeek)
// ═══════════════════════════════════════════════════════════════════════════════
//
// OpenAI, DeepSeek, Azure, Mistral and Groq share one Chat Completions
// implementation (`openai-compatible.ts`). OpenAI, DeepSeek and Azure keep
// their own suites; this one holds what differs per vendor — endpoint, error
// wording, `stream_options`, where a stream's usage lives — and the two new
// vendors end to end against a mocked SDK. No live API is reachable from this
// host: these prove request and response shapes, not the vendor's protocol.

import OpenAI from 'openai';
import type { GenerationChunk } from '../../../src/runtime/providers';
import { providerOwnsModel } from '../../../src/runtime/providers';
import { DeepSeekProvider } from '../../../src/runtime/providers/deepseek';
import { GroqProvider } from '../../../src/runtime/providers/groq';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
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

vi.mock('openai', () => {
  const client = vi.fn().mockImplementation(function () {
    return { chat: { completions: { create: vi.fn() } } };
  });
  return { default: client, AzureOpenAI: client };
});

const answer = (over: Record<string, unknown> = {}) => ({
  id: 'cmpl-1',
  model: 'm',
  choices: [
    { message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  ...over,
});

function stream(...chunks: unknown[]) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* chunks;
    },
  };
}

async function collect(
  iterable: AsyncIterable<GenerationChunk>
): Promise<GenerationChunk[]> {
  const out: GenerationChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

const createOf = (provider: object) =>
  (provider as { client: { chat: { completions: { create: any } } } }).client
    .chat.completions.create;

beforeEach(() => {
  vi.mocked(OpenAI).mockClear();
});

describe.each([
  {
    vendor: 'mistral',
    make: () => new MistralProvider({ apiKey: 'k' }),
    baseURL: 'https://api.mistral.ai/v1',
    model: 'mistral-large-latest',
    generateError: 'Mistral generation failed',
    keyError: 'Mistral API key is required',
    construct: () => new MistralProvider({ apiKey: '' }),
  },
  {
    vendor: 'groq',
    make: () => new GroqProvider({ apiKey: 'k' }),
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    generateError: 'Groq generation failed',
    keyError: 'Groq API key is required',
    construct: () => new GroqProvider({ apiKey: '' }),
  },
])(
  '$vendor',
  ({ vendor, make, baseURL, model, generateError, keyError, construct }) => {
    it('builds its client on its own endpoint', () => {
      make();
      expect(vi.mocked(OpenAI).mock.calls[0]![0]).toEqual({
        apiKey: 'k',
        baseURL,
        // Pinned, so the SDK never falls back to OPENAI_ORG_ID / _PROJECT_ID.
        organization: null,
        project: null,
      });
    });

    it('refuses a missing key', () => {
      expect(construct).toThrow(keyError);
    });

    it('sends its default model, the messages and the tools', async () => {
      const provider = make();
      createOf(provider).mockResolvedValueOnce(answer());
      const response = await provider.generateResponse({
        prompt: 'now',
        systemPrompt: 'sys',
        tools: [
          {
            name: 'f',
            description: 'd',
            parameters: { type: 'object', properties: {} },
          },
        ],
      });
      const body = createOf(provider).mock.calls[0][0];
      expect(body.model).toBe(model);
      expect(body.messages).toEqual([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'now' },
      ]);
      expect(body.tools).toEqual([
        {
          type: 'function',
          function: {
            name: 'f',
            description: 'd',
            parameters: { type: 'object', properties: {} },
          },
        },
      ]);
      // No historical default: the vendor's own temperature applies.
      expect(body.temperature).toBeUndefined();
      expect(response.content).toBe('hi');
      expect(response.metadata?.provider).toBe(vendor);
    });

    it('reads tool calls and refuses arguments that are not a JSON object', async () => {
      const provider = make();
      const call = (args: string) =>
        answer({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: { name: 'f', arguments: args },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
      createOf(provider)
        .mockResolvedValueOnce(call('{"a":1}'))
        .mockResolvedValueOnce(call('{not json'))
        .mockResolvedValueOnce(call('[1]'));

      const ok = await provider.generateResponse({ prompt: 'x' });
      expect(ok.finishReason).toBe('tool_use');
      expect(ok.toolCalls).toEqual([
        { id: 'c1', name: 'f', arguments: { a: 1 } },
      ]);

      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        `${generateError}: Tool call "f" carried arguments that are not JSON`
      );
      await expect(provider.generateResponse({ prompt: 'x' })).rejects.toThrow(
        'carried arguments that are not an object'
      );
    });

    it('forwards the cancellation signal only when there is one', async () => {
      const provider = make();
      const signal = new AbortController().signal;
      createOf(provider)
        .mockResolvedValueOnce(answer())
        .mockResolvedValueOnce(answer());
      await provider.generateResponse({ prompt: 'x', signal });
      await provider.generateResponse({ prompt: 'x' });
      expect(createOf(provider).mock.calls[0][1]).toEqual({ signal });
      expect(createOf(provider).mock.calls[1]).toHaveLength(1);
    });

    it('does not send stream_options, an extension it may reject', async () => {
      const provider = make();
      createOf(provider).mockResolvedValueOnce(
        stream({
          choices: [{ delta: { content: 'a' }, finish_reason: 'stop' }],
        })
      );
      await collect(provider.streamResponse({ prompt: 'x' }));
      expect('stream_options' in createOf(provider).mock.calls[0][0]).toBe(
        false
      );
    });
  }
);

describe('where a stream reports its usage', () => {
  it('Mistral: `usage` on the final chunk', async () => {
    const provider = new MistralProvider({ apiKey: 'k' });
    createOf(provider).mockResolvedValueOnce(
      stream(
        { choices: [{ delta: { content: 'Bon' }, finish_reason: null }] },
        {
          choices: [{ delta: { content: 'jour' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        }
      )
    );
    expect(await collect(provider.streamResponse({ prompt: 'x' }))).toEqual([
      { content: 'Bon', done: false },
      { content: 'jour', done: false },
      {
        content: '',
        done: true,
        finishReason: 'length',
        usage: {
          promptTokens: 4,
          completionTokens: 2,
          totalTokens: 6,
          cacheReadTokens: 0,
        },
        confidence: estimate('mistral'),
      },
    ]);
  });

  it('Groq: `x_groq.usage` on the last chunk', async () => {
    const provider = new GroqProvider({ apiKey: 'k' });
    createOf(provider).mockResolvedValueOnce(
      stream(
        { choices: [{ delta: { content: 'a' }, finish_reason: null }] },
        {
          choices: [{ delta: {}, finish_reason: 'stop' }],
          x_groq: {
            usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 },
          },
        }
      )
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    expect(chunks.at(-1)).toEqual({
      content: '',
      done: true,
      finishReason: 'stop',
      usage: {
        promptTokens: 7,
        completionTokens: 1,
        totalTokens: 8,
        cacheReadTokens: 0,
      },
      confidence: estimate('groq'),
    });
  });

  it('a stream with a finish and no usage still ends with one final chunk', async () => {
    const provider = new GroqProvider({ apiKey: 'k' });
    createOf(provider).mockResolvedValueOnce(
      stream({ choices: [{ delta: { content: 'a' }, finish_reason: 'stop' }] })
    );
    expect(await collect(provider.streamResponse({ prompt: 'x' }))).toEqual([
      { content: 'a', done: false },
      {
        content: '',
        done: true,
        finishReason: 'stop',
        confidence: estimate('groq'),
      },
    ]);
  });

  it('DeepSeek: asks for usage with stream_options, and reports it', async () => {
    const provider = new DeepSeekProvider({ apiKey: 'k' });
    createOf(provider).mockResolvedValueOnce(
      stream(
        { choices: [{ delta: { content: 'a' }, finish_reason: 'stop' }] },
        {
          choices: [],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }
      )
    );
    const chunks = await collect(provider.streamResponse({ prompt: 'x' }));
    expect(createOf(provider).mock.calls[0][0].stream_options).toEqual({
      include_usage: true,
    });
    expect(chunks.at(-1)?.usage?.totalTokens).toBe(3);
    // DeepSeek keeps the 0.7 it has always sent when a request names none.
    expect(createOf(provider).mock.calls[0][0].temperature).toBe(0.7);
  });
});

describe('model namespaces', () => {
  it('Mistral owns its own ids and none of its neighbours’', () => {
    const provider = new MistralProvider({ apiKey: 'k' });
    for (const id of [
      'mistral-large-latest',
      'open-mistral-nemo',
      'codestral-latest',
      'ministral-8b-latest',
    ]) {
      expect(providerOwnsModel(provider, id)).toBe(true);
    }
    // Bedrock's `mistral.` id, an Ollama tag, OpenAI's and DeepSeek's ids.
    for (const id of [
      'mistral.mistral-large-2402-v1:0',
      'mistral',
      'gpt-4o',
      'deepseek-chat',
    ]) {
      expect(providerOwnsModel(provider, id)).toBe(false);
    }
  });

  it('Groq is unconstrained, and says why', () => {
    const namespace = new GroqProvider({ apiKey: 'k' }).capabilities
      .modelNamespace;
    expect(namespace?.kind).toBe('unconstrained');
    expect(namespace?.kind === 'unconstrained' && namespace.why).toMatch(
      /other vendors/
    );
  });
});

// Security review F2 (ADR-051): an allow-list of finish reasons, and a stream
// that never said why it stopped is a failure, not a clean stop.
describe('fails closed', () => {
  it.each([null, 'something_new', 'content_filter'])(
    'reports the finish reason %j as an error',
    async (finish) => {
      const provider = new MistralProvider({ apiKey: 'k' });
      createOf(provider).mockResolvedValueOnce(
        answer({
          choices: [
            {
              message: { role: 'assistant', content: '' },
              finish_reason: finish,
            },
          ],
        })
      );
      const response = await provider.generateResponse({ prompt: 'x' });
      expect(response.finishReason).toBe('error');
      expect(response.metadata?.finishReason).toBe(finish);
    }
  );

  it('throws when a stream ends without a finish reason', async () => {
    const provider = new GroqProvider({ apiKey: 'k' });
    createOf(provider).mockResolvedValueOnce(
      stream({
        choices: [{ delta: { content: 'partial' }, finish_reason: null }],
      })
    );
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of provider.streamResponse({ prompt: 'x' })) {
          seen.push(chunk.content);
        }
      })()
    ).rejects.toThrow(
      'Groq streaming failed: the stream ended without a finish reason'
    );
    expect(seen).toEqual(['partial']);
  });
});
