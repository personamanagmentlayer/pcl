/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — every provider type the command line constructs (ADR-051)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * README and docs/FEATURES.md promise eight providers; until 2026-12-17 the
 * command line built two. This file holds the other side of that promise for
 * each of the ten types `--provider` and `--provider-name` now take:
 *
 *   1. a file naming a provider of that type is **accepted at load** and runs,
 *      end to end, through `pcl run` with the **real** provider class built by
 *      `createSdkProvider` — only the vendor SDK (or `fetch`, for Cohere) below
 *      it is replaced, since this host has no network route to any vendor;
 *   2. the type reads its configuration from the environment, exactly, and
 *      refuses an incomplete one by naming the variables, never their values;
 *   3. a value a provider refuses (a resource name that is not a host label,
 *      a URL that is not http(s), a malformed region) is a usage error that
 *      does not echo the value.
 *
 * What this cannot prove: that a vendor's live API accepts the request. The
 * per-provider suites in tests/runtime/providers/ pin the request and
 * response shapes; nothing here or there has reached a vendor.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSdkProvider,
  parseNamedProviders,
  PROVIDER_ENVIRONMENT,
  PROVIDER_TYPES,
  readProviderSettings,
  RUN_EXIT,
  runCommand,
  selectProvider,
  type ProviderName,
} from '../../../src/cli/commands/run';
import {
  commandCommand,
  SESSION_EXIT,
} from '../../../src/cli/commands/session';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';

// ─────────────────────────────────────────────────────────────────────────────
// The vendor SDKs, replaced: each answers "answer from <type>", so the output
// of `pcl run` names the provider class that actually produced it.
// ─────────────────────────────────────────────────────────────────────────────

const sdk = vi.hoisted(() => ({
  /** Every client constructor call, by SDK: what the provider configured. */
  constructed: [] as { sdk: string; options: unknown }[],
  /** Every request a client was asked to send. */
  requests: [] as { sdk: string; body: unknown }[],
}));

vi.mock('openai', () => {
  // OpenAI, DeepSeek, Mistral, Groq share the default export; Azure uses
  // AzureOpenAI. The vendor is read back from the endpoint it was built on.
  const vendorOf = (options: { baseURL?: string }) => {
    const url = options.baseURL ?? '';
    if (url.includes('openai.azure.com')) return 'azure';
    if (url.includes('mistral')) return 'mistral';
    if (url.includes('groq')) return 'groq';
    if (url.includes('deepseek')) return 'deepseek';
    return 'openai';
  };
  const make = (name: string) =>
    vi.fn().mockImplementation(function (options: { baseURL?: string }) {
      sdk.constructed.push({ sdk: name, options });
      const vendor = vendorOf(options);
      return {
        chat: {
          completions: {
            create: vi.fn(async (body: unknown) => {
              sdk.requests.push({ sdk: name, body });
              return {
                id: 'cmpl',
                model: 'm',
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: `answer from ${vendor}`,
                    },
                    finish_reason: 'stop',
                  },
                ],
                usage: {
                  prompt_tokens: 3,
                  completion_tokens: 2,
                  total_tokens: 5,
                },
              };
            }),
          },
        },
      };
    });
  return { default: make('openai'), AzureOpenAI: make('azure-openai') };
});

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(function (options: unknown) {
    sdk.constructed.push({ sdk: 'anthropic', options });
    return {
      messages: {
        create: vi.fn(async (body: unknown) => {
          sdk.requests.push({ sdk: 'anthropic', body });
          return {
            id: 'msg',
            model: 'claude',
            role: 'assistant',
            type: 'message',
            content: [{ type: 'text', text: 'answer from anthropic' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 3, output_tokens: 2 },
          };
        }),
      },
    };
  }),
}));

vi.mock('@google/generative-ai', async (importOriginal) => {
  const original = await importOriginal<object>();
  return {
    ...original,
    GoogleGenerativeAI: vi.fn().mockImplementation(function (apiKey: unknown) {
      sdk.constructed.push({ sdk: 'gemini', options: { apiKey } });
      return {
        getGenerativeModel: vi.fn(() => ({
          generateContent: vi.fn(async (body: unknown) => {
            sdk.requests.push({ sdk: 'gemini', body });
            return {
              response: {
                candidates: [
                  {
                    content: {
                      role: 'model',
                      parts: [{ text: 'answer from gemini' }],
                    },
                    finishReason: 'STOP',
                  },
                ],
                usageMetadata: {
                  promptTokenCount: 3,
                  candidatesTokenCount: 2,
                  totalTokenCount: 5,
                },
              },
            };
          }),
        })),
      };
    }),
  };
});

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => {
  const original = await importOriginal<object>();
  return {
    ...original,
    BedrockRuntimeClient: vi.fn().mockImplementation(function (
      options: unknown
    ) {
      sdk.constructed.push({ sdk: 'bedrock', options });
      return {
        send: vi.fn(async (command: { input: unknown }) => {
          sdk.requests.push({ sdk: 'bedrock', body: command.input });
          return {
            output: {
              message: {
                role: 'assistant',
                content: [{ text: 'answer from bedrock' }],
              },
            },
            stopReason: 'end_turn',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
            $metadata: {},
          };
        }),
      };
    }),
  };
});

vi.mock('ollama', () => ({
  Ollama: vi.fn().mockImplementation(function (options: unknown) {
    sdk.constructed.push({ sdk: 'ollama', options });
    return {
      chat: vi.fn(async (body: unknown) => {
        sdk.requests.push({ sdk: 'ollama', body });
        return {
          model: 'llama2',
          message: { role: 'assistant', content: 'answer from ollama' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 3,
          eval_count: 2,
        };
      }),
      list: vi.fn(),
      pull: vi.fn(),
    };
  }),
}));

// ─────────────────────────────────────────────────────────────────────────────

/** A complete environment for each type, with values a test can recognise. */
const ENV: Readonly<Record<ProviderName, NodeJS.ProcessEnv>> = {
  anthropic: { ANTHROPIC_API_KEY: 'key-anthropic' },
  openai: { OPENAI_API_KEY: 'key-openai' },
  gemini: { GOOGLE_API_KEY: 'key-gemini' },
  mistral: { MISTRAL_API_KEY: 'key-mistral' },
  deepseek: { DEEPSEEK_API_KEY: 'key-deepseek' },
  groq: { GROQ_API_KEY: 'key-groq' },
  cohere: { COHERE_API_KEY: 'key-cohere' },
  azure: {
    AZURE_OPENAI_API_KEY: 'key-azure',
    AZURE_OPENAI_RESOURCE: 'my-resource',
    AZURE_OPENAI_DEPLOYMENT: 'gpt-4o-prod',
    AZURE_OPENAI_API_VERSION: '2024-10-21',
  },
  bedrock: { AWS_REGION: 'eu-west-1' },
  ollama: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
};

/** What each type's settings read from {@link ENV}, exactly. */
const SETTINGS: Readonly<Record<ProviderName, unknown>> = {
  anthropic: { apiKey: 'key-anthropic' },
  openai: { apiKey: 'key-openai' },
  gemini: { apiKey: 'key-gemini' },
  mistral: { apiKey: 'key-mistral' },
  deepseek: { apiKey: 'key-deepseek' },
  groq: { apiKey: 'key-groq' },
  cohere: { apiKey: 'key-cohere' },
  azure: {
    apiKey: 'key-azure',
    resourceName: 'my-resource',
    deployment: 'gpt-4o-prod',
    apiVersion: '2024-10-21',
  },
  bedrock: { region: 'eu-west-1' },
  ollama: { host: 'http://127.0.0.1:11434' },
};

/** A persona that names its provider `writer`, which --provider-name binds. */
const NAMED = `
persona Writer {
  intent: "Write"
  provider: "writer"
}
workflow Draft {
  steps: Writer
}
`;

let dir: string;
let stdout: string[];
let stderr: string[];
let colorsWereEnabled: boolean;
let realFetch: typeof fetch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-provider-types-'));
  stdout = [];
  stderr = [];
  sdk.constructed.length = 0;
  sdk.requests.length = 0;
  colorsWereEnabled = isColorEnabled();
  setColorEnabled(false);
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.join(' '));
  });
  // Cohere speaks HTTP through `fetch` itself; replaced the same way.
  realFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    sdk.requests.push({
      sdk: 'cohere',
      body: { url: String(input), ...JSON.parse(String(init?.body)) },
    });
    return new Response(
      JSON.stringify({
        id: 'c',
        finish_reason: 'COMPLETE',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'answer from cohere' }],
        },
        usage: { tokens: { input_tokens: 3, output_tokens: 2 } },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
  setColorEnabled(colorsWereEnabled);
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, content: string): string {
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
}

function run(
  options: Parameters<typeof runCommand>[1],
  env: NodeJS.ProcessEnv
): Promise<number> {
  return runCommand(
    write('named.pcl', NAMED),
    { input: 'go', ...options },
    {
      env,
      cwd: dir,
      signal: new AbortController().signal,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    }
  );
}

describe('the provider types of the command line', () => {
  it('are the ten runtime providers, mock excluded', () => {
    expect([...PROVIDER_TYPES].sort()).toEqual(
      [
        'anthropic',
        'azure',
        'bedrock',
        'cohere',
        'deepseek',
        'gemini',
        'groq',
        'mistral',
        'ollama',
        'openai',
      ].sort()
    );
    expect(PROVIDER_TYPES).not.toContain('mock');
  });
});

describe.each([...PROVIDER_TYPES])('--provider-name writer=%s', (type) => {
  it('is accepted at load and answers through the real provider class', async () => {
    // The default provider is anthropic, so the only way the output can name
    // `type` is that the persona's `writer` resolved to the provider built
    // from `writer=<type>`.
    const code = await run(
      { namedProviders: [`writer=${type}`] },
      { ANTHROPIC_API_KEY: 'key-anthropic', ...ENV[type] }
    );

    expect(stderr.join('\n')).not.toMatch(/not registered|refused/i);
    expect(code, stderr.join('\n')).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual([`answer from ${type}`]);
  });

  it('reads exactly its environment', () => {
    const read = readProviderSettings(type, { ...ENV[type], UNRELATED: 'x' });
    expect(read).toEqual({ ok: true, settings: SETTINGS[type] });
  });

  it('builds the runtime provider that reports its name', () => {
    const providers = parseNamedProviders([`writer=${type}`], ENV[type]);
    expect(providers.get('writer')?.name).toBe(type);
  });

  it('opens a session over the file with the real provider (pcl cmd)', async () => {
    const printed: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(args.join(' '));
    });
    const code = await commandCommand(
      '/persona status',
      { file: write('named.pcl', NAMED), namedProviders: [`writer=${type}`] },
      { env: ENV[type], interactive: false }
    );
    expect(code).toBe(SESSION_EXIT.OK);
    expect(printed.join('\n')).toContain('1 persona(s)');
  });
});

describe.each(
  PROVIDER_TYPES.filter(
    (type) => PROVIDER_ENVIRONMENT[type].required.length > 0
  )
)('an incomplete environment for %s', (type) => {
  it('is refused at registration, naming every missing variable', async () => {
    // The default provider must be configured, and by another type's key.
    const base =
      type === 'anthropic'
        ? { OPENAI_API_KEY: 'key-openai' }
        : { ANTHROPIC_API_KEY: 'key-anthropic' };
    const code = await run({ namedProviders: [`writer=${type}`] }, base);
    expect(code, stderr.join('\n')).toBe(RUN_EXIT.USAGE);
    const said = stderr.join('\n');
    expect(said).toContain(`Registering "writer" as ${type} requires the`);
    for (const variable of PROVIDER_ENVIRONMENT[type].required) {
      expect(said).toContain(variable);
    }
    expect(sdk.requests).toEqual([]);
  });

  it('is refused by --provider, naming the variables', () => {
    expect(() => selectProvider(type, {})).toThrow(
      `Provider "${type}" requires the ${PROVIDER_ENVIRONMENT[type].required[0]}`
    );
  });
});

describe('--provider <type>', () => {
  it.each([...PROVIDER_TYPES])(
    'runs %s as the default provider',
    async (type) => {
      const persona = `
persona Writer {
  intent: "Write"
}
workflow Draft {
  steps: Writer
}
`;
      const code = await runCommand(
        write('plain.pcl', persona),
        { input: 'go', provider: type },
        {
          env: ENV[type],
          cwd: dir,
          signal: new AbortController().signal,
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        }
      );
      expect(code, stderr.join('\n')).toBe(RUN_EXIT.OK);
      expect(stdout).toEqual([`answer from ${type}`]);
    }
  );

  it('never selects a type other than anthropic or openai on its own', () => {
    // A GOOGLE_API_KEY or AWS_REGION set for another tool must not decide
    // which vendor a run is billed to; ollama needs nothing at all.
    const everythingButTheTwo = Object.assign(
      {},
      ...PROVIDER_TYPES.filter((t) => t !== 'anthropic' && t !== 'openai').map(
        (t) => ENV[t]
      )
    );
    expect(() => selectProvider(undefined, everythingButTheTwo)).toThrow(
      'No AI provider configured'
    );
  });

  it('refuses an unknown type, listing the ten', () => {
    expect(() => selectProvider('watsonx', {})).toThrow(
      'Unknown provider "watsonx": expected anthropic, openai, gemini, mistral, deepseek, groq, cohere, azure, bedrock or ollama'
    );
  });

  it('sends --model to azure as the deployment', async () => {
    const provider = createSdkProvider('azure', {
      ...(SETTINGS.azure as object),
      model: 'other-deploy',
    });
    await provider.generateResponse({ prompt: 'x' });
    expect((sdk.requests.at(-1)!.body as { model: string }).model).toBe(
      'other-deploy'
    );
  });
});

describe('a value a provider refuses is a usage error that does not echo it', () => {
  it.each([
    [
      'azure',
      { ...ENV.azure, AZURE_OPENAI_RESOURCE: 'evil.example/x?' },
      'evil.example',
    ],
    ['azure', { ...ENV.azure, AZURE_OPENAI_DEPLOYMENT: '../keys' }, '../keys'],
    ['ollama', { OLLAMA_BASE_URL: 'file:///etc/passwd' }, '/etc/passwd'],
    ['bedrock', { AWS_REGION: 'us-east-1.evil.example/' }, 'evil.example'],
  ] as const)('%s', async (type, env, value) => {
    const code = await run(
      { namedProviders: [`writer=${type}`] },
      { ANTHROPIC_API_KEY: 'key-anthropic', ...env }
    );
    expect(code, stderr.join('\n')).toBe(RUN_EXIT.USAGE);
    const said = stderr.join('\n');
    expect(said).toContain(`Provider "${type}" refused its configuration`);
    expect(said).not.toContain(value);
    expect(sdk.requests).toEqual([]);
  });
});

describe('credentials never come from arguments', () => {
  it('the key a provider sends is the environment’s', async () => {
    await run(
      { namedProviders: ['writer=mistral'] },
      {
        ANTHROPIC_API_KEY: 'key-anthropic',
        ...ENV.mistral,
      }
    );
    const mistral = sdk.constructed.find((c) =>
      (c.options as { baseURL?: string }).baseURL?.includes('mistral')
    );
    expect(mistral?.options).toMatchObject({ apiKey: 'key-mistral' });
  });
});
