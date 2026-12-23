/**
 * The legacy Google and DeepSeek clients advertise `functionCalling: true`,
 * which the provider adapter reports to the runtime as `toolCalling`. Both
 * used to drop `request.tools` from the wire body: the model answered without
 * ever seeing the tools it was offered. These tests read the body actually
 * sent and the call actually returned.
 */

import { DeepSeekProvider } from '../../src/providers/deepseek-provider';
import { GoogleProvider } from '../../src/providers/google-provider';
import type {
  CompletionRequest,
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

// ─────────────────────────────────────────────────────────────────────────────
// Google
// ─────────────────────────────────────────────────────────────────────────────

describe('GoogleProvider function calling', () => {
  let provider: GoogleProvider;
  beforeEach(async () => {
    provider = new GoogleProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
  });

  const geminiCall = (
    parts: unknown[],
    finishReason = 'STOP'
  ): Record<string, unknown> => ({
    candidates: [{ content: { role: 'model', parts }, finishReason }],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 5,
      totalTokenCount: 15,
    },
  });

  it('sends the tools as functionDeclarations', async () => {
    fetchSpy.mockResolvedValue(json(geminiCall([{ text: 'hi' }])));

    await provider.complete({
      model: 'gemini-1.5-pro',
      messages: [{ role: 'user', content: 'Weather in Paris?' }],
      tools: [WEATHER],
    });

    expect(sentBody().tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'get_weather',
            description: 'Current weather for a city',
            parameters: WEATHER.inputSchema,
          },
        ],
      },
    ]);
  });

  it('sends no tools key when the request offers none', async () => {
    fetchSpy.mockResolvedValue(json(geminiCall([{ text: 'hi' }])));
    await provider.complete({
      model: 'gemini-1.5-pro',
      messages: [{ role: 'user', content: 'Hello' }],
      tools: [],
    });
    expect(sentBody()).not.toHaveProperty('tools');
  });

  it('returns the function call with its arguments as JSON text', async () => {
    fetchSpy.mockResolvedValue(
      json(
        geminiCall([
          { functionCall: { name: 'get_weather', args: { city: 'Paris' } } },
        ])
      )
    );

    const response = await provider.complete({
      model: 'gemini-1.5-pro',
      messages: [{ role: 'user', content: 'Weather in Paris?' }],
      tools: [WEATHER],
    });

    expect(response.finishReason).toBe('function_call');
    expect(response.functionCall).toEqual({
      name: 'get_weather',
      arguments: '{"city":"Paris"}',
    });
    expect(response.content).toBe('');
  });

  it('keeps text from every part, not only the first', async () => {
    fetchSpy.mockResolvedValue(
      json(geminiCall([{ text: 'Checking ' }, { text: 'now.' }]))
    );
    const response = await provider.complete({
      model: 'gemini-1.5-pro',
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(response.content).toBe('Checking now.');
    expect(response.functionCall).toBeUndefined();
    expect(response.finishReason).toBe('stop');
  });

  it('refuses several calls in one turn rather than running only the first', async () => {
    fetchSpy.mockResolvedValue(
      json(
        geminiCall([
          { functionCall: { name: 'get_weather', args: { city: 'Paris' } } },
          { functionCall: { name: 'get_weather', args: { city: 'Rome' } } },
        ])
      )
    );
    await expect(
      provider.complete({
        model: 'gemini-1.5-pro',
        messages: [{ role: 'user', content: 'x' }],
        tools: [WEATHER],
      })
    ).rejects.toThrow(
      'Provider google: the model requested 2 function calls in one turn; this provider interface carries one.'
    );
  });

  it('carries the round trip: model functionCall, then user functionResponse', async () => {
    fetchSpy.mockResolvedValue(json(geminiCall([{ text: 'It is sunny.' }])));

    await provider.complete({
      model: 'gemini-1.5-pro',
      messages: [
        { role: 'user', content: 'Weather in Paris?' },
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
          role: 'function',
          content: '',
          functionResponse: { name: 'get_weather', content: 'sunny' },
        },
      ],
      tools: [WEATHER],
    });

    expect(sentBody().contents).toEqual([
      { role: 'user', parts: [{ text: 'Weather in Paris?' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { name: 'get_weather', args: { city: 'Paris' } } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { name: 'get_weather', response: { temp: 21 } } },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'get_weather',
              response: { result: 'sunny' },
            },
          },
        ],
      },
    ]);
  });

  it('joins a system message of the history to the system instruction instead of dropping it', async () => {
    fetchSpy.mockResolvedValue(json(geminiCall([{ text: 'ok' }])));
    await provider.complete({
      model: 'gemini-1.5-pro',
      system: 'Be brief.',
      messages: [
        { role: 'system', content: 'Answer in French.' },
        { role: 'user', content: 'Hello' },
      ],
    });
    expect(sentBody().systemInstruction).toEqual({
      parts: [{ text: 'Be brief.' }, { text: 'Answer in French.' }],
    });
    expect(sentBody().contents).toEqual([
      { role: 'user', parts: [{ text: 'Hello' }] },
    ]);
  });

  it('refuses a history call whose arguments are not a JSON object, before sending', async () => {
    await expect(
      provider.complete({
        model: 'gemini-1.5-pro',
        messages: [
          {
            role: 'assistant',
            content: '',
            functionCall: { name: 'get_weather', arguments: '"Paris"' },
          },
        ],
      })
    ).rejects.toThrow(
      'Provider google: the arguments of function call "get_weather" in the history are not a JSON object'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a function message without its result, before sending', async () => {
    await expect(
      provider.complete({
        model: 'gemini-1.5-pro',
        messages: [{ role: 'function', content: 'x' }],
      })
    ).rejects.toThrow("a 'function' message must carry functionResponse");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a response with no candidate, naming the block reason', async () => {
    fetchSpy.mockResolvedValue(
      json({ promptFeedback: { blockReason: 'SAFETY' } })
    );
    await expect(
      provider.complete({
        model: 'gemini-1.5-pro',
        messages: [{ role: 'user', content: 'x' }],
      })
    ).rejects.toThrow(
      'Provider google: the response carries no candidate (prompt blocked: SAFETY)'
    );
  });

  it('refuses to stream a request with tools, before any request is sent', async () => {
    await expect(
      drain(
        provider.stream({
          model: 'gemini-1.5-pro',
          messages: [{ role: 'user', content: 'x' }],
          tools: [WEATHER],
        })
      )
    ).rejects.toThrow(
      'Provider google: a streamed response cannot carry a function call'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails a stream on an unreadable event instead of skipping it, without quoting it', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Hel' }] } }],
        }),
        '{"candidates": SECRET-CONTENT',
      ])
    );
    const error = await drain(
      provider.stream({
        model: 'gemini-1.5-pro',
        messages: [{ role: 'user', content: 'x' }],
      })
    ).catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'Provider google: unreadable stream event'
    );
    expect((error as Error).cause).toBeUndefined();
  });

  it('streams every text part of an event', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] } }],
        }),
        JSON.stringify({
          candidates: [{ content: { parts: [] }, finishReason: 'STOP' }],
        }),
      ])
    );
    const chunks = (await drain(
      provider.stream({
        model: 'gemini-1.5-pro',
        messages: [{ role: 'user', content: 'x' }],
      })
    )) as Array<{ content: string; done: boolean }>;
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('ab');
    expect(chunks.at(-1)?.done).toBe(true);
  });

  it('reaches the runtime: the adapter sends the tools and returns the call', async () => {
    fetchSpy.mockResolvedValue(
      json(
        geminiCall([
          { functionCall: { name: 'get_weather', args: { city: 'Paris' } } },
        ])
      )
    );
    const adapter = createProviderAdapter(provider, {
      defaultModel: 'gemini-1.5-pro',
    });
    expect(adapter.capabilities.toolCalling).toBe(true);

    const response = await adapter.generateResponse({
      prompt: 'Weather in Paris?',
      tools: [
        {
          name: 'get_weather',
          description: 'Current weather for a city',
          parameters: WEATHER.inputSchema,
        },
      ],
    });

    expect(sentBody().tools[0].functionDeclarations[0].name).toBe(
      'get_weather'
    );
    expect(response.finishReason).toBe('tool_use');
    expect(response.toolCalls?.[0]).toMatchObject({
      name: 'get_weather',
      arguments: { city: 'Paris' },
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DeepSeek
// ─────────────────────────────────────────────────────────────────────────────

describe('DeepSeekProvider tool calling', () => {
  let provider: DeepSeekProvider;
  beforeEach(async () => {
    provider = new DeepSeekProvider();
    await provider.initialize({ apiKey: 'k', maxRetries: 0 });
  });

  const chat = (
    message: Record<string, unknown>,
    finish_reason = 'stop'
  ): Record<string, unknown> => ({
    choices: [{ message: { role: 'assistant', ...message }, finish_reason }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });

  const request = (
    extra: Partial<CompletionRequest> = {}
  ): CompletionRequest => ({
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'Weather in Paris?' }],
    ...extra,
  });

  it('sends the tools in the OpenAI-compatible function shape', async () => {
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
  });

  it('sends no tools key when the request offers none', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'hi' })));
    await provider.complete(request());
    expect(sentBody()).not.toHaveProperty('tools');
  });

  it('returns the tool call, with finish_reason tool_calls read as function_call', async () => {
    fetchSpy.mockResolvedValue(
      json(
        chat(
          {
            content: null,
            tool_calls: [
              {
                id: 'call_abc',
                type: 'function',
                function: {
                  name: 'get_weather',
                  arguments: '{"city":"Paris"}',
                },
              },
            ],
          },
          'tool_calls'
        )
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
    const call = (city: string) => ({
      id: city,
      type: 'function',
      function: { name: 'get_weather', arguments: `{"city":"${city}"}` },
    });
    fetchSpy.mockResolvedValue(
      json(
        chat(
          { content: null, tool_calls: [call('Paris'), call('Rome')] },
          'tool_calls'
        )
      )
    );
    await expect(
      provider.complete(request({ tools: [WEATHER] }))
    ).rejects.toThrow(
      'Provider deepseek: the model requested 2 tool calls in one turn; this provider interface carries one.'
    );
  });

  it('carries the round trip with paired ids, and keeps system messages as system', async () => {
    fetchSpy.mockResolvedValue(json(chat({ content: 'Sunny in both.' })));

    await provider.complete(
      request({
        system: 'Be brief.',
        messages: [
          { role: 'system', content: 'Answer in French.' },
          { role: 'user', content: 'Weather in Paris and Rome?' },
          {
            role: 'assistant',
            content: '',
            functionCall: {
              name: 'get_weather',
              arguments: '{"city":"Paris"}',
            },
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
        ],
        tools: [WEATHER],
      })
    );

    expect(sentBody().messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'system', content: 'Answer in French.' },
      { role: 'user', content: 'Weather in Paris and Rome?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_0',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_0', content: '{"temp":21}' },
      {
        role: 'assistant',
        content: 'And Rome:',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Rome"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"temp":25}' },
    ]);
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
      'Provider deepseek: the result of "get_weather" answers no earlier assistant function call in the history'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to stream a request with tools, before any request is sent', async () => {
    await expect(
      drain(provider.stream(request({ tools: [WEATHER] })))
    ).rejects.toThrow(
      'Provider deepseek: a streamed response cannot carry a tool call'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails a stream on an unreadable event instead of skipping it', async () => {
    fetchSpy.mockResolvedValue(
      sse([
        JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }),
        '{not json',
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      ])
    );
    await expect(drain(provider.stream(request()))).rejects.toThrow(
      'Provider deepseek: unreadable stream event'
    );
  });

  it('reaches the runtime: the adapter sends the tools and returns the call', async () => {
    fetchSpy.mockResolvedValue(
      json(
        chat(
          {
            content: null,
            tool_calls: [
              {
                id: 'x',
                type: 'function',
                function: {
                  name: 'get_weather',
                  arguments: '{"city":"Paris"}',
                },
              },
            ],
          },
          'tool_calls'
        )
      )
    );
    const adapter = createProviderAdapter(provider, {
      defaultModel: 'deepseek-chat',
    });
    expect(adapter.capabilities.toolCalling).toBe(true);

    const response = await adapter.generateResponse({
      prompt: 'Weather in Paris?',
      tools: [
        {
          name: 'get_weather',
          description: 'Current weather for a city',
          parameters: WEATHER.inputSchema,
        },
      ],
    });

    expect(sentBody().tools[0].function.name).toBe('get_weather');
    expect(response.finishReason).toBe('tool_use');
    expect(response.toolCalls?.[0]).toMatchObject({
      name: 'get_weather',
      arguments: { city: 'Paris' },
    });
  });
});
