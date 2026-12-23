/**
 * The legacy Anthropic, OpenAI, Groq and Mistral clients advertise
 * `functionCalling: true`, which the provider adapter reports to the runtime
 * as `toolCalling`. Each lost part of a tool round trip: history calls and
 * results were dropped or flattened to user text, history system messages were
 * dropped or demoted, a turn with several calls kept only the first, a stream
 * with tools ended on a call nobody saw, and an unreadable stream event was
 * skipped so a cut answer passed as whole. These tests read the body actually
 * sent and the call actually returned.
 */

import { AnthropicProvider } from '../../src/providers/anthropic-provider';
import type { BaseProvider } from '../../src/providers/base-provider';
import { GroqProvider } from '../../src/providers/groq-provider';
import { MistralProvider } from '../../src/providers/mistral-provider';
import { OpenAIProvider } from '../../src/providers/openai-provider';
import type {
  CompletionRequest,
  Message,
  ToolDefinition,
} from '../../src/providers/provider-interface';
import { createProviderAdapter } from '../../src/runtime/providers/provider-adapter';

const WEATHER: ToolDefinition = {
  name: 'get_weather',
  description: 'Current weather for a city',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
};

const RUNTIME_WEATHER = {
  name: 'get_weather',
  description: 'Current weather for a city',
  parameters: WEATHER.inputSchema,
};

/** Paris, then Rome: two single-call turns, each answered. */
const ROUND_TRIP: Message[] = [
  { role: 'system', content: 'Answer in French.' },
  { role: 'user', content: 'Weather in Paris and Rome?' },
  {
    role: 'assistant',
    content: '',
    functionCall: { name: 'get_weather', arguments: '{"city":"Paris"}' },
  },
  {
    role: 'function',
    content: '',
    functionResponse: { name: 'get_weather', content: '{"temp":21}' },
  },
  {
    role: 'assistant',
    content: 'And Rome:',
    functionCall: { name: 'get_weather', arguments: '{"city":"Rome"}' },
  },
  {
    role: 'function',
    content: '',
    functionResponse: { name: 'get_weather', content: '{"temp":25}' },
  },
];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function sse(lines: string[]): Response {
  return new Response(lines.map((line) => `data: ${line}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

let fetchSpy: ReturnType<typeof vi.spyOn>;
const sentBody = (call = 0) =>
  JSON.parse(String((fetchSpy.mock.calls[call][1] as RequestInit).body));

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});
afterEach(() => {
  fetchSpy.mockRestore();
});

async function drain(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

/** A fetch that never answers and rejects as fetch does when its signal aborts. */
function hangUntilAborted(): void {
  fetchSpy.mockImplementation(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })
  );
}

async function expectCancellable(
  run: (signal: AbortSignal) => Promise<unknown>
) {
  hangUntilAborted();
  const controller = new AbortController();
  const pending = run(controller.signal);
  await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
  controller.abort();
  await expect(pending).rejects.toThrow('Request cancelled');
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI-shaped: OpenAI, Groq, Mistral
// ─────────────────────────────────────────────────────────────────────────────

interface OpenAIShapedCase {
  name: 'openai' | 'groq' | 'mistral';
  create: () => BaseProvider;
  model: string;
  runtimeClass: string;
  /** The id the client gives the n-th call of the history. */
  callId: (index: number) => string;
  /** Mistral also names the tool in a result message. */
  resultNamesTool: boolean;
}

const OPENAI_SHAPED: OpenAIShapedCase[] = [
  {
    name: 'openai',
    create: () => new OpenAIProvider(),
    model: 'gpt-4o',
    runtimeClass: 'OpenAIProvider',
    callId: (index) => `call_${index}`,
    resultNamesTool: false,
  },
  {
    name: 'groq',
    create: () => new GroqProvider(),
    model: 'llama-3.3-70b-versatile',
    runtimeClass: 'GroqProvider',
    callId: (index) => `call_${index}`,
    resultNamesTool: false,
  },
  {
    name: 'mistral',
    create: () => new MistralProvider(),
    model: 'mistral-large-latest',
    runtimeClass: 'MistralProvider',
    callId: (index) => `c${String(index).padStart(8, '0')}`,
    resultNamesTool: true,
  },
];

describe.each(OPENAI_SHAPED)('$name legacy tool calling', (spec) => {
  let provider: BaseProvider;
  beforeEach(async () => {
    provider = spec.create();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
  });

  const chat = (
    message: Record<string, unknown>,
    finish_reason = 'stop'
  ): Record<string, unknown> => ({
    id: 'r',
    model: spec.model,
    choices: [
      { index: 0, message: { role: 'assistant', ...message }, finish_reason },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });

  const toolCall = (city: string) => ({
    id: `id_${city}`,
    type: 'function',
    function: { name: 'get_weather', arguments: `{"city":"${city}"}` },
  });

  const request = (
    extra: Partial<CompletionRequest> = {}
  ): CompletionRequest => ({
    model: spec.model,
    messages: [{ role: 'user', content: 'Weather in Paris?' }],
    ...extra,
  });

  it('sends the tools in the function-tool shape', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'hi' })));
    await provider.complete(request({ tools: [WEATHER] }));

    expect(sentBody().tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Current weather for a city',
          parameters: WEATHER.inputSchema,
        },
      },
    ]);
    expect(sentBody()).not.toHaveProperty('functions');
    expect(sentBody()).not.toHaveProperty('function_call');
  });

  it('sends no tools key when the request offers none', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'hi' })));
    await provider.complete(request({ tools: [] }));
    expect(sentBody()).not.toHaveProperty('tools');
  });

  it('returns the tool call, with finish_reason tool_calls read as function_call', async () => {
    fetchSpy.mockResolvedValue(
      json(
        chat({ content: null, tool_calls: [toolCall('Paris')] }, 'tool_calls')
      )
    );

    const response = await provider.complete(request({ tools: [WEATHER] }));

    expect(response.finishReason).toBe('function_call');
    expect(response.content).toBe('');
    expect(response.functionCall).toEqual({
      name: 'get_weather',
      arguments: '{"city":"Paris"}',
    });
  });

  it('refuses several tool calls in one turn rather than running only the first', async () => {
    fetchSpy.mockResolvedValue(
      json(
        chat(
          { content: null, tool_calls: [toolCall('Paris'), toolCall('Rome')] },
          'tool_calls'
        )
      )
    );
    await expect(
      provider.complete(request({ tools: [WEATHER] }))
    ).rejects.toThrow(
      `Provider ${spec.name}: the model requested 2 tool calls in one turn; this provider interface carries one. Use the runtime's ${spec.runtimeClass}, which carries several.`
    );
  });

  it('carries the round trip with paired ids, and keeps system messages as system', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'Sunny in both.' })));

    await provider.complete(
      request({ system: 'Be brief.', messages: ROUND_TRIP, tools: [WEATHER] })
    );

    const result = (index: number, content: string) => ({
      role: 'tool',
      ...(spec.resultNamesTool ? { name: 'get_weather' } : {}),
      tool_call_id: spec.callId(index),
      content,
    });
    expect(sentBody().messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'system', content: 'Answer in French.' },
      { role: 'user', content: 'Weather in Paris and Rome?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: spec.callId(0),
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
          },
        ],
      },
      result(0, '{"temp":21}'),
      {
        role: 'assistant',
        content: 'And Rome:',
        tool_calls: [
          {
            id: spec.callId(1),
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Rome"}' },
          },
        ],
      },
      result(1, '{"temp":25}'),
    ]);
  });

  it('keeps a structured system message as its text, not as an empty string', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'ok' })));
    await provider.complete(
      request({
        messages: [
          { role: 'system', content: { type: 'text', text: 'Be formal.' } },
          { role: 'user', content: 'Hello' },
        ],
      })
    );
    expect(sentBody().messages[0]).toEqual({
      role: 'system',
      content: JSON.stringify({ type: 'text', text: 'Be formal.' }),
    });
  });

  it('refuses a result that answers no earlier call, before sending', async () => {
    await expect(
      provider.complete(
        request({
          messages: [
            { role: 'user', content: 'x' },
            {
              role: 'function',
              content: '',
              functionResponse: { name: 'get_weather', content: '{}' },
            },
          ],
        })
      )
    ).rejects.toThrow(
      `Provider ${spec.name}: the result of "get_weather" answers no earlier assistant function call in the history`
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a function message without its result, before sending', async () => {
    await expect(
      provider.complete(
        request({ messages: [{ role: 'function', content: 'x' }] })
      )
    ).rejects.toThrow(
      `Provider ${spec.name}: a 'function' message must carry functionResponse`
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a response with no choice', async () => {
    fetchSpy.mockResolvedValue(
      json({ id: 'r', model: spec.model, choices: [], usage: {} })
    );
    await expect(provider.complete(request())).rejects.toThrow(
      `Provider ${spec.name}: the response carries no choice`
    );
  });

  it('refuses to stream a request with tools, before any request is sent', async () => {
    await expect(
      drain(provider.stream(request({ tools: [WEATHER] })))
    ).rejects.toThrow(
      `Provider ${spec.name}: a streamed response cannot carry a tool call`
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails a stream on an unreadable event instead of skipping it, without quoting it', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }),
        '{"choices": SECRET-CONTENT',
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      ])
    );
    const error = await drain(provider.stream(request())).catch(
      (caught: Error) => caught
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      `Provider ${spec.name}: unreadable stream event`
    );
    expect((error as Error).cause).toBeUndefined();
  });

  it('fails a stream on an error event, naming its kind and not its message', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }),
        JSON.stringify({
          error: { type: 'server_error', message: 'SECRET prompt echo' },
        }),
      ])
    );
    const error = await drain(provider.stream(request())).catch(
      (caught: Error) => caught
    );
    expect((error as Error).message).toBe(
      `Provider ${spec.name}: the stream reported an error (server_error)`
    );
    expect((error as Error).message).not.toContain('SECRET');
  });

  it('fails a stream on an event that is valid JSON but not an object', async () => {
    fetchSpy.mockResolvedValue(sse(['null']));
    await expect(drain(provider.stream(request()))).rejects.toThrow(
      `Provider ${spec.name}: unreadable stream event`
    );
  });

  it('still streams a whole answer', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }),
        JSON.stringify({ choices: [{ delta: { content: 'lo' } }] }),
        JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }),
        '[DONE]',
      ])
    );
    const chunks = (await drain(provider.stream(request()))) as Array<{
      content: string;
      done: boolean;
      finishReason?: string;
    }>;
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('Hello');
    expect(chunks.at(-1)).toMatchObject({ done: true, finishReason: 'stop' });
  });

  it('cancels a completion through the request signal', async () => {
    await expectCancellable((signal) => provider.complete(request({ signal })));
  });

  it('cancels a stream through the request signal', async () => {
    await expectCancellable((signal) =>
      drain(provider.stream(request({ signal })))
    );
  });

  it('reaches the runtime: the adapter sends the tools and returns the call', async () => {
    fetchSpy.mockResolvedValue(
      json(
        chat({ content: null, tool_calls: [toolCall('Paris')] }, 'tool_calls')
      )
    );
    const adapter = createProviderAdapter(provider, {
      defaultModel: spec.model,
    });
    expect(adapter.capabilities.toolCalling).toBe(true);

    const response = await adapter.generateResponse({
      prompt: 'Weather in Paris?',
      tools: [RUNTIME_WEATHER],
    });

    expect(sentBody().tools[0].function.name).toBe('get_weather');
    expect(response.finishReason).toBe('tool_use');
    expect(response.toolCalls?.[0]).toMatchObject({
      name: 'get_weather',
      arguments: { city: 'Paris' },
    });
  });
});

describe('provider-specific stream usage and finish reasons', () => {
  it('groq reads a stream usage from x_groq instead of inventing zero input tokens', async () => {
    const provider = new GroqProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }),
        JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          x_groq: {
            usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
          },
        }),
      ])
    );
    const chunks = (await drain(
      provider.stream({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: 'x' }],
      })
    )) as Array<{ usage?: unknown }>;
    expect(chunks.at(-1)?.usage).toEqual({
      inputTokens: 7,
      outputTokens: 2,
      totalTokens: 9,
    });
  });

  it('groq reports a stream usage as unknown, not as zeros, when none is sent', async () => {
    const provider = new GroqProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
    fetchSpy.mockResolvedValue(
      sse([JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })])
    );
    const chunks = (await drain(
      provider.stream({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: 'x' }],
      })
    )) as Array<{ usage?: unknown }>;
    expect(chunks.at(-1)?.usage).toBeUndefined();
  });

  it('mistral reads model_length as a cut answer, not as an error or a stop', async () => {
    const provider = new MistralProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
    fetchSpy.mockResolvedValue(
      json({
        choices: [
          {
            message: { role: 'assistant', content: 'cut' },
            finish_reason: 'model_length',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    );
    const response = await provider.complete({
      model: 'mistral-large-latest',
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(response.finishReason).toBe('length');
  });

  it('mistral sends call ids of nine letters or digits', async () => {
    const provider = new MistralProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
    fetchSpy.mockResolvedValue(
      json({
        choices: [
          {
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    );
    await provider.complete({
      model: 'mistral-large-latest',
      messages: ROUND_TRIP,
    });
    const ids = (sentBody().messages as Array<Record<string, unknown>>).flatMap(
      (sent) => [
        ...((sent.tool_calls as Array<{ id: string }> | undefined) ?? []).map(
          (call) => call.id
        ),
        ...(typeof sent.tool_call_id === 'string' ? [sent.tool_call_id] : []),
      ]
    );
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z0-9]{9}$/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Anthropic
// ─────────────────────────────────────────────────────────────────────────────

describe('AnthropicProvider legacy tool calling', () => {
  const MODEL = 'claude-3-5-sonnet-20241022';
  let provider: AnthropicProvider;
  beforeEach(async () => {
    provider = new AnthropicProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
  });

  const message = (
    content: unknown[],
    stop_reason = 'end_turn'
  ): Record<string, unknown> => ({
    id: 'msg',
    type: 'message',
    role: 'assistant',
    content,
    model: MODEL,
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 5 },
  });

  const toolUse = (city: string) => ({
    type: 'tool_use',
    id: `toolu_${city}`,
    name: 'get_weather',
    input: { city },
  });

  const request = (
    extra: Partial<CompletionRequest> = {}
  ): CompletionRequest => ({
    model: MODEL,
    messages: [{ role: 'user', content: 'Weather in Paris?' }],
    ...extra,
  });

  it('sends the tools with their input schema', async () => {
    fetchSpy.mockResolvedValue(json(message([{ type: 'text', text: 'hi' }])));
    await provider.complete(request({ tools: [WEATHER] }));
    expect(sentBody().tools).toEqual([
      {
        name: 'get_weather',
        description: 'Current weather for a city',
        input_schema: WEATHER.inputSchema,
      },
    ]);
  });

  it('sends no tools key when the request offers none', async () => {
    fetchSpy.mockResolvedValue(json(message([{ type: 'text', text: 'hi' }])));
    await provider.complete(request({ tools: [] }));
    expect(sentBody()).not.toHaveProperty('tools');
  });

  it('returns the tool call with its input as JSON text', async () => {
    fetchSpy.mockResolvedValue(json(message([toolUse('Paris')], 'tool_use')));
    const response = await provider.complete(request({ tools: [WEATHER] }));
    expect(response.finishReason).toBe('function_call');
    expect(response.functionCall).toEqual({
      name: 'get_weather',
      arguments: '{"city":"Paris"}',
    });
  });

  it('refuses several tool calls in one turn rather than running only the first', async () => {
    fetchSpy.mockResolvedValue(
      json(message([toolUse('Paris'), toolUse('Rome')], 'tool_use'))
    );
    await expect(
      provider.complete(request({ tools: [WEATHER] }))
    ).rejects.toThrow(
      "Provider anthropic: the model requested 2 tool calls in one turn; this provider interface carries one. Use the runtime's AnthropicProvider, which carries several."
    );
  });

  it('carries the round trip as tool_use and tool_result blocks with paired ids, and keeps history system messages', async () => {
    fetchSpy.mockResolvedValue(
      json(message([{ type: 'text', text: 'Sunny in both.' }]))
    );

    await provider.complete(
      request({ system: 'Be brief.', messages: ROUND_TRIP, tools: [WEATHER] })
    );

    expect(sentBody().system).toEqual([
      { type: 'text', text: 'Be brief.' },
      { type: 'text', text: 'Answer in French.' },
    ]);
    expect(sentBody().messages).toEqual([
      { role: 'user', content: 'Weather in Paris and Rome?' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'call_0',
            name: 'get_weather',
            input: { city: 'Paris' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_0',
            content: '{"temp":21}',
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'And Rome:' },
          {
            type: 'tool_use',
            id: 'call_1',
            name: 'get_weather',
            input: { city: 'Rome' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_1',
            content: '{"temp":25}',
          },
        ],
      },
    ]);
  });

  it('puts the cache breakpoint on the last system block when the history adds one', async () => {
    fetchSpy.mockResolvedValue(json(message([{ type: 'text', text: 'ok' }])));
    await provider.complete(
      request({
        system: 'Be brief.',
        cache: { systemPrompt: true },
        messages: [
          { role: 'system', content: 'Answer in French.' },
          { role: 'user', content: 'Hello' },
        ],
      })
    );
    expect(sentBody().system).toEqual([
      { type: 'text', text: 'Be brief.' },
      {
        type: 'text',
        text: 'Answer in French.',
        cache_control: { type: 'ephemeral' },
      },
    ]);
  });

  it('refuses a history call whose arguments are not a JSON object, before sending', async () => {
    await expect(
      provider.complete(
        request({
          messages: [
            {
              role: 'assistant',
              content: '',
              functionCall: { name: 'get_weather', arguments: '"Paris"' },
            },
          ],
        })
      )
    ).rejects.toThrow(
      'Provider anthropic: the arguments of function call "get_weather" in the history are not a JSON object'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a result that answers no earlier call, before sending', async () => {
    await expect(
      provider.complete(
        request({
          messages: [
            { role: 'user', content: 'x' },
            {
              role: 'function',
              content: '',
              functionResponse: { name: 'get_weather', content: '{}' },
            },
          ],
        })
      )
    ).rejects.toThrow(
      'Provider anthropic: the result of "get_weather" answers no earlier assistant function call in the history'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a function message without its result, before sending', async () => {
    await expect(
      provider.complete(
        request({ messages: [{ role: 'function', content: 'x' }] })
      )
    ).rejects.toThrow(
      "Provider anthropic: a 'function' message must carry functionResponse"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to stream a request with tools, before any request is sent', async () => {
    await expect(
      drain(provider.stream(request({ tools: [WEATHER] })))
    ).rejects.toThrow(
      'Provider anthropic: a streamed response cannot carry a tool call'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails a stream on an unreadable event instead of skipping it, without quoting it', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hel' },
        }),
        '{"type": SECRET-CONTENT',
        JSON.stringify({ type: 'message_stop' }),
      ])
    );
    const error = await drain(provider.stream(request())).catch(
      (caught: Error) => caught
    );
    expect((error as Error).message).toBe(
      'Provider anthropic: unreadable stream event'
    );
    expect((error as Error).cause).toBeUndefined();
  });

  it('fails a stream on an error event, naming its type and not its message', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hel' },
        }),
        JSON.stringify({
          type: 'error',
          error: { type: 'overloaded_error', message: 'SECRET' },
        }),
      ])
    );
    const error = await drain(provider.stream(request())).catch(
      (caught: Error) => caught
    );
    expect((error as Error).message).toBe(
      'Provider anthropic: the stream reported an error (overloaded_error)'
    );
  });

  it('still streams a whole answer', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({
          type: 'message_start',
          message: { usage: { input_tokens: 4, output_tokens: 0 } },
        }),
        JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hello' },
        }),
        JSON.stringify({
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 2 },
        }),
        JSON.stringify({ type: 'message_stop' }),
      ])
    );
    const chunks = (await drain(provider.stream(request()))) as Array<{
      content: string;
      done: boolean;
      finishReason?: string;
    }>;
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('Hello');
    expect(chunks.at(-1)).toMatchObject({ done: true, finishReason: 'stop' });
  });

  it('reaches the runtime: the adapter sends the tools and returns the call', async () => {
    fetchSpy.mockResolvedValue(json(message([toolUse('Paris')], 'tool_use')));
    const adapter = createProviderAdapter(provider, { defaultModel: MODEL });
    expect(adapter.capabilities.toolCalling).toBe(true);

    const response = await adapter.generateResponse({
      prompt: 'Weather in Paris?',
      tools: [RUNTIME_WEATHER],
    });

    expect(sentBody().tools[0].name).toBe('get_weather');
    expect(response.finishReason).toBe('tool_use');
    expect(response.toolCalls?.[0]).toMatchObject({
      name: 'get_weather',
      arguments: { city: 'Paris' },
    });
  });
});
