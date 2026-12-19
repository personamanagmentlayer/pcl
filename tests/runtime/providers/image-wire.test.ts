// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Images on the wire, per vendor (ADR-063)
// ═══════════════════════════════════════════════════════════════════════════════
//
// `vision: true` was declared by six providers while `GenerationRequest` had no
// field for an image: a capability no caller could reach. These tests watch the
// request the **real** SDK clients send to a loopback server and assert the
// image is in it, in the vendor's own shape. Bedrock and Azure cannot be
// pointed at a loopback host, so their SDK call is intercepted instead.
//
// What this proves: each client builds the shape its SDK documents. What it
// cannot prove from this host (no route to any vendor): that the live APIs
// still accept that shape.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { AzureOpenAIProvider } from '../../../src/runtime/providers/azure';
import { BedrockProvider } from '../../../src/runtime/providers/bedrock';
import { CohereProvider } from '../../../src/runtime/providers/cohere';
import { DeepSeekProvider } from '../../../src/runtime/providers/deepseek';
import { GeminiProvider } from '../../../src/runtime/providers/gemini';
import { GroqProvider } from '../../../src/runtime/providers/groq';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { OpenAIProvider } from '../../../src/runtime/providers/openai';
import { ProviderAdapter } from '../../../src/runtime/providers/provider-adapter';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import type {
  AIProvider,
  GenerationRequest,
} from '../../../src/runtime/providers';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
import { jpeg, png, pngBytes } from './image-fixtures';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, any>;
}

let server: http.Server;
let base: string;
let seen: Seen[];
/** What `/api/show` reports for the model Ollama is asked about. */
let ollamaCapabilities: string[] | undefined;

const OPENAI_ANSWER = {
  id: 'c',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-4o',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'ok' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

function answerFor(url: string): unknown {
  if (url.endsWith('/messages')) {
    return {
      id: 'm',
      type: 'message',
      role: 'assistant',
      model: 'claude-x',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  }
  if (url.endsWith('/chat/completions')) return OPENAI_ANSWER;
  if (url.includes(':generateContent')) {
    return {
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'ok' }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: {
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
      },
    };
  }
  if (url.endsWith('/api/show')) {
    return ollamaCapabilities === undefined
      ? {}
      : { capabilities: ollamaCapabilities };
  }
  if (url.endsWith('/api/chat')) {
    return {
      model: 'llava',
      created_at: '2026-12-18T00:00:00Z',
      message: { role: 'assistant', content: 'ok' },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 1,
      eval_count: 1,
    };
  }
  return {};
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body: text.length > 0 ? JSON.parse(text) : {},
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(answerFor(req.url ?? '')));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  seen = [];
  ollamaCapabilities = undefined;
});

const first = png(640, 480);
const second = jpeg(32, 16);
const request: GenerationRequest = {
  prompt: 'What is in these pictures?',
  systemPrompt: 'Describe images.',
  images: [first, second],
};

describe('a vision provider sends the images, in its vendor’s shape', () => {
  it('anthropic: base64 image blocks, in order, then the prompt as text', async () => {
    const provider = new AnthropicProvider({
      apiKey: 'k',
      baseURL: base,
      maxRetries: 0,
      defaultModel: 'claude-x',
    });
    const response = await provider.generateResponse(request);
    expect(response.content).toBe('ok');

    expect(seen).toHaveLength(1);
    const messages = seen[0]!.body.messages;
    expect(messages.at(-1)).toEqual({
      role: 'user',
      content: [
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: first.data },
        },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/jpeg',
            data: second.data,
          },
        },
        { type: 'text', text: 'What is in these pictures?' },
      ],
    });
  });

  it('anthropic: without images the prompt stays a plain string', async () => {
    const provider = new AnthropicProvider({
      apiKey: 'k',
      baseURL: base,
      maxRetries: 0,
      defaultModel: 'claude-x',
    });
    await provider.generateResponse({ prompt: 'hi' });
    expect(seen[0]!.body.messages.at(-1)).toEqual({
      role: 'user',
      content: 'hi',
    });
  });

  it('openai: image_url parts with data: URLs, in order, then the prompt', async () => {
    const provider = new OpenAIProvider({
      apiKey: 'k',
      baseURL: `${base}/v1`,
      maxRetries: 0,
      defaultModel: 'gpt-4o',
    });
    const response = await provider.generateResponse(request);
    expect(response.content).toBe('ok');

    expect(seen[0]!.url).toBe('/v1/chat/completions');
    expect(seen[0]!.body.messages.at(-1)).toEqual({
      role: 'user',
      content: [
        {
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${first.data}` },
        },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${second.data}` },
        },
        { type: 'text', text: 'What is in these pictures?' },
      ],
    });
  });

  it('openai: streaming sends the same images', async () => {
    // The loopback answers JSON, not SSE: the stream fails after the request
    // left, which is all this asserts on.
    const provider = new OpenAIProvider({
      apiKey: 'k',
      baseURL: `${base}/v1`,
      maxRetries: 0,
      defaultModel: 'gpt-4o',
    });
    await expect(async () => {
      for await (const _ of provider.streamResponse(request)) void _;
    }).rejects.toThrow();
    expect(seen[0]!.body.stream).toBe(true);
    expect(seen[0]!.body.messages.at(-1).content[0]).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${first.data}` },
    });
  });

  it('gemini: inlineData parts, in order, then the prompt', async () => {
    const provider = new GeminiProvider({ apiKey: 'k', baseUrl: base });
    const response = await provider.generateResponse(request);
    expect(response.content).toBe('ok');

    expect(seen[0]!.url).toContain(':generateContent');
    expect(seen[0]!.body.contents.at(-1)).toEqual({
      role: 'user',
      parts: [
        { inlineData: { mimeType: 'image/png', data: first.data } },
        { inlineData: { mimeType: 'image/jpeg', data: second.data } },
        { text: 'What is in these pictures?' },
      ],
    });
  });

  it('ollama: asks the model for its capabilities, then sends base64 images on the user message', async () => {
    ollamaCapabilities = ['completion', 'vision'];
    const provider = new OllamaProvider({ host: base, defaultModel: 'llava' });
    const response = await provider.generateResponse(request);
    expect(response.content).toBe('ok');

    expect(seen.map((s) => s.url)).toEqual(['/api/show', '/api/chat']);
    expect(seen[0]!.body.model).toBe('llava');
    expect(seen[1]!.body.messages.at(-1)).toEqual({
      role: 'user',
      content: 'What is in these pictures?',
      images: [first.data, second.data],
    });
  });

  it('ollama: no capability question without images', async () => {
    const provider = new OllamaProvider({ host: base, defaultModel: 'llama2' });
    await provider.generateResponse({ prompt: 'hi' });
    expect(seen.map((s) => s.url)).toEqual(['/api/chat']);
    expect(seen[0]!.body.messages.at(-1).images).toBeUndefined();
  });

  it('azure: the same Chat Completions image parts', async () => {
    const provider = new AzureOpenAIProvider({
      apiKey: 'k',
      resourceName: 'mine',
      deployment: 'gpt4o',
    });
    const create = vi
      .spyOn(
        (
          provider as unknown as {
            client: {
              chat: { completions: { create: (...a: unknown[]) => unknown } };
            };
          }
        ).client.chat.completions,
        'create'
      )
      .mockResolvedValue(OPENAI_ANSWER as never);
    await provider.generateResponse(request);
    const body = create.mock.calls[0]![0] as {
      messages: { content: unknown }[];
    };
    expect(body.messages.at(-1)!.content).toEqual([
      {
        type: 'image_url',
        image_url: { url: `data:image/png;base64,${first.data}` },
      },
      {
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${second.data}` },
      },
      { type: 'text', text: 'What is in these pictures?' },
    ]);
  });

  it('bedrock: Converse image blocks carrying the raw bytes, then the prompt', async () => {
    const provider = new BedrockProvider({
      region: 'us-east-1',
      accessKeyId: 'a',
      secretAccessKey: 's',
    });
    const send = vi
      .spyOn(
        (
          provider as unknown as {
            client: { send: (...a: unknown[]) => unknown };
          }
        ).client,
        'send'
      )
      .mockResolvedValue({
        output: { message: { role: 'assistant', content: [{ text: 'ok' }] } },
        stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        $metadata: {},
      } as never);
    await provider.generateResponse(request);
    const input = (
      send.mock.calls[0]![0] as {
        input: { messages: { role: string; content: any[] }[] };
      }
    ).input;
    const last = input.messages.at(-1)!;
    expect(last.role).toBe('user');
    expect(last.content).toHaveLength(3);
    expect(last.content[0].image.format).toBe('png');
    expect(
      Buffer.from(last.content[0].image.source.bytes).equals(pngBytes(640, 480))
    ).toBe(true);
    expect(last.content[1].image.format).toBe('jpeg');
    expect(last.content[2]).toEqual({ text: 'What is in these pictures?' });
  });
});

describe('an image a vision provider cannot take is refused before the network', () => {
  it.each([
    [
      'anthropic',
      () =>
        new AnthropicProvider({ apiKey: 'k', baseURL: base, maxRetries: 0 }),
    ],
    [
      'openai',
      () =>
        new OpenAIProvider({
          apiKey: 'k',
          baseURL: `${base}/v1`,
          maxRetries: 0,
        }),
    ],
    ['gemini', () => new GeminiProvider({ apiKey: 'k', baseUrl: base })],
    ['ollama', () => new OllamaProvider({ host: base })],
  ] as const)('%s: a mislabelled image', async (_name, make) => {
    await expect(
      make().generateResponse({
        prompt: 'p',
        images: [{ mediaType: 'image/webp', data: first.data }],
      })
    ).rejects.toBeInstanceOf(WorkflowConfigurationError);
    expect(seen).toHaveLength(0);
  });

  it('ollama: a model that does not declare vision is refused, and chat is never called', async () => {
    ollamaCapabilities = ['completion'];
    const provider = new OllamaProvider({ host: base, defaultModel: 'llama2' });
    const failure = provider.generateResponse(request);
    await expect(failure).rejects.toBeInstanceOf(WorkflowConfigurationError);
    await expect(failure).rejects.toThrow(
      /"llama2" does not declare the vision capability \(it declares completion\)/
    );
    expect(seen.map((s) => s.url)).toEqual(['/api/show']);
  });

  it('ollama: a server that reports no capabilities cannot confirm vision, and is refused', async () => {
    const provider = new OllamaProvider({ host: base, defaultModel: 'llava' });
    await expect(provider.generateResponse(request)).rejects.toThrow(
      /the server reports no capabilities/
    );
    expect(seen.map((s) => s.url)).toEqual(['/api/show']);
  });
});

describe('a provider without vision refuses images, never drops them', () => {
  const blind: readonly (readonly [string, () => AIProvider])[] = [
    [
      'deepseek',
      () => new DeepSeekProvider({ apiKey: 'k', baseUrl: `${base}/v1` }),
    ],
    [
      'mistral',
      () => new MistralProvider({ apiKey: 'k', baseUrl: `${base}/v1` }),
    ],
    ['groq', () => new GroqProvider({ apiKey: 'k', baseUrl: `${base}/v1` })],
    [
      'cohere',
      () => new CohereProvider({ apiKey: 'k', baseUrl: `${base}/v2` }),
    ],
    ['mock', () => new MockProvider()],
    [
      'scripted',
      () => new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } }),
    ],
    [
      'adapter',
      () =>
        new ProviderAdapter(
          {
            name: 'legacy',
            getCapabilities: () => ({ vision: true }),
          } as never,
          { defaultModel: 'm' }
        ),
    ],
  ];

  it.each(blind)('%s: declares no vision', (_name, make) => {
    expect(make().capabilities.vision).toBe(false);
  });

  it.each(blind)(
    '%s: generateResponse refuses, and nothing is sent',
    async (name, make) => {
      const provider = make();
      const failure = provider.generateResponse(request);
      await expect(failure).rejects.toBeInstanceOf(WorkflowConfigurationError);
      await expect(failure).rejects.toThrow(/declares no vision/);
      expect(seen).toHaveLength(0);
      void name;
    }
  );

  it.each(blind)(
    '%s: streamResponse refuses, and nothing is sent',
    async (_name, make) => {
      await expect(async () => {
        for await (const _ of make().streamResponse(request)) void _;
      }).rejects.toBeInstanceOf(WorkflowConfigurationError);
      expect(seen).toHaveLength(0);
    }
  );
});
