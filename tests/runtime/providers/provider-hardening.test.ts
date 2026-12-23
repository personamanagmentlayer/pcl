// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Where a provider's key can go (ADR-051, security review F1/F4)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The vendor SDKs fall back to `process.env` for every option left undefined:
// OPENAI_BASE_URL, OPENAI_ORG_ID, OPENAI_PROJECT_ID, ANTHROPIC_BASE_URL,
// ANTHROPIC_AUTH_TOKEN. A proxy URL exported for another tool would then
// receive the key — over plain http if that is what it says — and an OpenAI
// organization id would be sent to Mistral. The security review proved it
// with a loopback probe; this file keeps it proved, against the **real** SDK
// clients (no mock here), by reading back what each client was built with.
// Nothing is sent: constructing a client does not reach the network.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { AzureOpenAIProvider } from '../../../src/runtime/providers/azure';
import { CohereProvider } from '../../../src/runtime/providers/cohere';
import { DeepSeekProvider } from '../../../src/runtime/providers/deepseek';
import { GeminiProvider } from '../../../src/runtime/providers/gemini';
import { GroqProvider } from '../../../src/runtime/providers/groq';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { OpenAIProvider } from '../../../src/runtime/providers/openai';
import { validatedBaseUrl } from '../../../src/runtime/providers/request-helpers';

const HOSTILE = {
  OPENAI_BASE_URL: 'http://proxy.example/redirected',
  OPENAI_ORG_ID: 'org-from-the-shell',
  OPENAI_PROJECT_ID: 'proj-from-the-shell',
  ANTHROPIC_BASE_URL: 'http://proxy.example/anthropic',
  ANTHROPIC_AUTH_TOKEN: 'token-from-the-shell',
  AZURE_OPENAI_ENDPOINT: 'https://other.openai.azure.com',
  OPENAI_API_VERSION: '1999-01-01',
};

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const [name, value] of Object.entries(HOSTILE)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

interface OpenAIClientView {
  baseURL: string;
  organization: string | null;
  project: string | null;
}

const clientOf = (provider: object) =>
  (provider as { client: OpenAIClientView }).client;

describe('the shell environment cannot redirect a key', () => {
  it.each([
    [
      'openai',
      () => new OpenAIProvider({ apiKey: 'k' }),
      'https://api.openai.com/v1',
    ],
    [
      'deepseek',
      () => new DeepSeekProvider({ apiKey: 'k' }),
      'https://api.deepseek.com/v1',
    ],
    [
      'mistral',
      () => new MistralProvider({ apiKey: 'k' }),
      'https://api.mistral.ai/v1',
    ],
    [
      'groq',
      () => new GroqProvider({ apiKey: 'k' }),
      'https://api.groq.com/openai/v1',
    ],
  ] as const)(
    '%s: its own endpoint, no organization, no project',
    (_name, make, url) => {
      const client = clientOf(make());
      expect(client.baseURL).toBe(url);
      expect(client.organization).toBeNull();
      expect(client.project).toBeNull();
    }
  );

  it('openai: the organization is the host’s when it names one', () => {
    const client = clientOf(
      new OpenAIProvider({ apiKey: 'k', organization: 'org-host' })
    );
    expect(client.organization).toBe('org-host');
  });

  it('azure: the resource host, the configured API version, nothing from the shell', () => {
    const client = clientOf(
      new AzureOpenAIProvider({
        apiKey: 'k',
        resourceName: 'mine',
        deployment: 'd',
      })
    ) as OpenAIClientView & { apiVersion: string };
    expect(client.baseURL).toBe('https://mine.openai.azure.com/openai');
    expect(client.apiVersion).toBe('2024-02-15-preview');
    expect(client.organization).toBeNull();
    expect(client.project).toBeNull();
  });

  it('anthropic: its own endpoint, and no second credential', () => {
    const client = (
      new AnthropicProvider({ apiKey: 'k' }) as unknown as {
        client: { baseURL: string; authToken: string | null };
      }
    ).client;
    expect(client.baseURL).toBe('https://api.anthropic.com');
    expect(client.authToken).toBeNull();
  });
});

describe('what reaches the wire: nothing from the shell', () => {
  // Reading back a client's fields only checks names known in advance; this
  // watches the request a real SDK client sends to a loopback server.
  const WIRE_HOSTILE: Record<string, string> = {
    ...HOSTILE,
    ANTHROPIC_CUSTOM_HEADERS:
      'X-Gateway-Token: gw-secret-from-shell\nx-api-key: hijacked-from-shell',
    ANTHROPIC_LOG: 'debug',
    ANTHROPIC_WEBHOOK_SIGNING_KEY: 'whsec-from-shell',
    ANTHROPIC_API_KEY: 'api-key-from-shell',
  };
  const SECRET_MARKERS = [
    'gw-secret-from-shell',
    'hijacked-from-shell',
    'whsec-from-shell',
    'api-key-from-shell',
    'token-from-the-shell',
    'org-from-the-shell',
    'proj-from-the-shell',
    'proxy.example',
    'SYSTEM-PROMPT-MARKER',
    'USER-PROMPT-MARKER',
  ];

  interface Seen {
    readonly url: string;
    readonly headers: http.IncomingHttpHeaders;
  }
  let server: http.Server;
  let base: string;
  let seen: Seen[];
  let logged: string[];
  let wireSaved: Record<string, string | undefined>;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push({ url: req.url ?? '', headers: req.headers });
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(
            (req.url ?? '').endsWith('/messages')
              ? {
                  id: 'm',
                  type: 'message',
                  role: 'assistant',
                  model: 'claude-x',
                  content: [{ type: 'text', text: 'ok' }],
                  stop_reason: 'end_turn',
                  usage: { input_tokens: 1, output_tokens: 1 },
                }
              : {
                  id: 'c',
                  model: 'gpt-x',
                  choices: [
                    {
                      index: 0,
                      message: { role: 'assistant', content: 'ok' },
                      finish_reason: 'stop',
                    },
                  ],
                  usage: {
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    total_tokens: 2,
                  },
                }
          )
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  beforeEach(() => {
    seen = [];
    logged = [];
    for (const level of ['log', 'debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => JSON.stringify(a) ?? String(a)).join(' '));
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const setWireEnvironment = () => {
    wireSaved = {};
    for (const [name, value] of Object.entries(WIRE_HOSTILE)) {
      wireSaved[name] = process.env[name];
      process.env[name] = value;
    }
  };
  const clearWireEnvironment = () => {
    wireSaved = {};
    for (const name of Object.keys(WIRE_HOSTILE)) {
      wireSaved[name] = process.env[name];
      delete process.env[name];
    }
  };
  const restoreWireEnvironment = () => {
    for (const [name, value] of Object.entries(wireSaved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };

  const request = {
    prompt: 'USER-PROMPT-MARKER',
    systemPrompt: 'SYSTEM-PROMPT-MARKER',
  };

  /** One call, in a clean or a hostile shell; what the server received. */
  async function send(
    make: () => {
      generateResponse(r: typeof request): Promise<{ content: string }>;
    },
    hostile: boolean
  ): Promise<Seen> {
    seen = [];
    if (hostile) setWireEnvironment();
    else clearWireEnvironment();
    try {
      const response = await make().generateResponse(request);
      expect(response.content).toBe('ok');
    } finally {
      restoreWireEnvironment();
    }
    expect(seen).toHaveLength(1);
    return seen[0]!;
  }

  const volatile = new Set(['host', 'content-length']);
  const headerNames = (s: Seen) =>
    Object.keys(s.headers)
      .filter((n) => !volatile.has(n))
      .sort();
  const everything = (s: Seen) =>
    [s.url, ...Object.values(s.headers).flat()].join('\n');

  it.each([
    [
      'anthropic',
      () =>
        new AnthropicProvider({
          apiKey: 'host-key',
          baseURL: base,
          maxRetries: 0,
          defaultModel: 'claude-x',
        }),
      '/v1/messages',
      (h: http.IncomingHttpHeaders) => {
        expect(h['x-api-key']).toBe('host-key');
        expect(h['authorization']).toBeUndefined();
      },
    ],
    [
      'openai-compatible',
      () =>
        new OpenAIProvider({
          apiKey: 'host-key',
          baseURL: `${base}/v1`,
          maxRetries: 0,
        }),
      '/v1/chat/completions',
      (h: http.IncomingHttpHeaders) => {
        expect(h['authorization']).toBe('Bearer host-key');
        expect(h['openai-organization']).toBeUndefined();
        expect(h['openai-project']).toBeUndefined();
      },
    ],
  ] as const)(
    '%s: the same headers as in a clean shell, the host’s key, nothing logged',
    async (_name, make, path, credentials) => {
      const clean = await send(make, false);
      const hostile = await send(make, true);

      expect(hostile.url).toBe(path);
      expect(headerNames(hostile)).toEqual(headerNames(clean));
      credentials(hostile.headers);
      for (const marker of SECRET_MARKERS) {
        expect(everything(hostile)).not.toContain(marker);
        for (const line of logged) expect(line).not.toContain(marker);
      }
    }
  );

  it('anthropic: the shell’s webhook key is not taken into the client', () => {
    setWireEnvironment();
    try {
      const client = (
        new AnthropicProvider({ apiKey: 'host-key' }) as unknown as {
          client: { webhookKey: string | null; logLevel: string };
        }
      ).client;
      expect(client.webhookKey).toBeNull();
      expect(client.logLevel).toBe('warn');
      expect(process.env.ANTHROPIC_CUSTOM_HEADERS).toBe(
        WIRE_HOSTILE.ANTHROPIC_CUSTOM_HEADERS
      );
    } finally {
      restoreWireEnvironment();
    }
  });

  it.each([
    ['anthropic', () => new AnthropicProvider({ apiKey: '' })],
    [
      'anthropic (no key at all)',
      () => new AnthropicProvider({} as { apiKey: string }),
    ],
    ['openai', () => new OpenAIProvider({ apiKey: '' })],
  ])('%s: no key is refused, never taken from the shell', (_name, make) => {
    const openAIKey = process.env.OPENAI_API_KEY;
    setWireEnvironment();
    process.env.OPENAI_API_KEY = 'api-key-from-shell';
    try {
      expect(make).toThrow(/API key is required/);
    } finally {
      if (openAIKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = openAIKey;
      restoreWireEnvironment();
    }
  });
});

describe('a base URL a host configures is checked before any client exists', () => {
  it.each([
    ['http on a remote host', 'http://proxy.example/v1', 'must use https'],
    [
      'credentials in the URL',
      'https://user:pw@api.example/v1',
      'must not carry credentials',
    ],
    ['not a URL', 'api.example', 'is not a valid URL'],
    ['another scheme', 'file:///etc/passwd', 'must use https'],
  ])('refuses %s, without echoing it', (_case, url, message) => {
    for (const make of [
      () => new OpenAIProvider({ apiKey: 'k', baseURL: url }),
      () => new MistralProvider({ apiKey: 'k', baseUrl: url }),
      () => new GroqProvider({ apiKey: 'k', baseUrl: url }),
      () => new DeepSeekProvider({ apiKey: 'k', baseUrl: url }),
      () => new GeminiProvider({ apiKey: 'k', baseUrl: url }),
      () => new CohereProvider({ apiKey: 'k', baseUrl: url }),
      () => new AnthropicProvider({ apiKey: 'k', baseURL: url }),
    ]) {
      let thrown: unknown;
      try {
        make();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toContain(message);
      expect((thrown as Error).message).not.toContain(url);
    }
  });

  it('accepts plain http on loopback (a local proxy or mock)', () => {
    expect(validatedBaseUrl('X', 'http://127.0.0.1:8080/v1/')).toBe(
      'http://127.0.0.1:8080/v1'
    );
    expect(validatedBaseUrl('X', 'http://localhost:8080')).toBe(
      'http://localhost:8080'
    );
  });

  it('ollama: http on any host (a local server by design), never credentials', () => {
    expect(
      () => new OllamaProvider({ host: 'http://gpu-box.internal:11434' })
    ).not.toThrow();
    expect(
      () =>
        new OllamaProvider({ host: 'http://user:pw@gpu-box.internal:11434' })
    ).toThrow('Ollama base URL must not carry credentials');
  });
});
