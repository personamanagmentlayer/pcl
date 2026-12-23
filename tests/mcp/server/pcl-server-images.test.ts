/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Images through the MCP server, driven by the official MCP client
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `persona_execute`, `team_execute` and `workflow_run` take `images`, each in
 * the shape MCP gives an image everywhere it carries one (`ImageContent`:
 * `{ type: "image", data, mimeType }`). The client below is
 * `@modelcontextprotocol/sdk`'s own `Client`, speaking newline-delimited
 * JSON-RPC to this server's real `StdioTransport` through a pair of pipes —
 * the framing, the message bound, the protocol handshake and the argument
 * validation are the ones a real client meets. What the provider received is
 * read from the provider, never from a flag.
 */

import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { createRuntime, type Runtime } from '../../../src/runtime';
import { PclServer } from '../../../src/mcp/server/pcl-server';
import { StdioTransport } from '../../../src/mcp/transports/stdio';
import type {
  AIProvider,
  GenerationRequest,
} from '../../../src/runtime/providers';
import { IMAGE_LIMITS } from '../../../src/runtime/providers/images';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { jpegBytes, pngBytes } from '../../runtime/providers/image-fixtures';
import { parseAnalysed } from '../../helpers/analysed';

const PROGRAM = `
persona Looker { intent: "Describe pictures" }
persona Other { intent: "Second opinion" }
team Pair {
  members: [Looker, Other]
  merge: chain
}
workflow Look {
  steps: Looker -> Other
}
`;

/** A provider that declares vision and records every request. */
function seeing(): AIProvider & { requests: GenerationRequest[] } {
  const requests: GenerationRequest[] = [];
  return {
    name: 'seeing',
    requests,
    capabilities: {
      streaming: false,
      toolCalling: false,
      vision: true,
      maxTokens: 4096,
      maxContextWindow: 200_000,
      models: [],
    },
    async generateResponse(request) {
      requests.push(request);
      return {
        content: `saw ${request.images?.length ?? 0}`,
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      };
    },
    async *streamResponse() {
      throw new Error('not streamed here');
    },
    countTokens: (text: string) => Math.ceil(text.length / 4),
  };
}

function runtimeWith(provider: AIProvider): Runtime {
  const parsed = parseAnalysed(PROGRAM);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error('test program does not parse');
  }
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return runtime;
}

/**
 * The SDK client's side of a stdio connection, in process: what it sends is
 * written, newline-terminated, to the server's stdin; what the server writes
 * is split into lines and handed back.
 */
class PipeClientTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private pending = '';

  constructor(
    private readonly toServer: PassThrough,
    private readonly fromServer: PassThrough
  ) {}

  async start(): Promise<void> {
    this.fromServer.setEncoding('utf8');
    this.fromServer.on('data', (chunk: string) => {
      this.pending += chunk;
      let newline = this.pending.indexOf('\n');
      while (newline !== -1) {
        const line = this.pending.slice(0, newline);
        this.pending = this.pending.slice(newline + 1);
        if (line.trim() !== '') {
          this.onmessage?.(JSON.parse(line) as JSONRPCMessage);
        }
        newline = this.pending.indexOf('\n');
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.toServer.write(`${JSON.stringify(message)}\n`);
  }

  async close(): Promise<void> {
    this.toServer.end();
    this.onclose?.();
  }
}

async function connected(
  provider: AIProvider,
  options: { readonly maxMessageBytes?: number } = {}
) {
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const logged: string[] = [];
  const server = new PclServer({
    name: 'pcl-images',
    version: '1',
    runtime: runtimeWith(provider),
    log: (line) => logged.push(line),
  });
  await server.start(
    new StdioTransport({
      input: toServer,
      output: fromServer,
      ...(options.maxMessageBytes !== undefined
        ? { maxMessageBytes: options.maxMessageBytes }
        : {}),
    })
  );
  const client = new Client({ name: 'sdk-client', version: '1' });
  await client.connect(new PipeClientTransport(toServer, fromServer));
  return {
    client,
    logged,
    close: async () => {
      await client.close();
      await server.stop();
    },
  };
}

const PHOTO = {
  type: 'image',
  data: pngBytes(640, 480).toString('base64'),
  mimeType: 'image/png',
} as const;
const SCAN = {
  type: 'image',
  data: jpegBytes(100, 200).toString('base64'),
  mimeType: 'image/jpeg',
} as const;

const textOf = (result: unknown): string =>
  (result as { content: { type: string; text: string }[] }).content
    .map((block) => block.text)
    .join('');

describe('MCP tools with images (official SDK client)', () => {
  it('lists images on the three execution tools, as bounded MCP image content', async () => {
    const { client, close } = await connected(seeing());
    try {
      const { tools } = await client.listTools();
      for (const name of ['persona_execute', 'team_execute', 'workflow_run']) {
        const images = (
          tools.find((tool) => tool.name === name)!.inputSchema as {
            properties: Record<string, Record<string, unknown>>;
          }
        ).properties.images!;
        expect(images.type, name).toBe('array');
        expect(images.maxItems, name).toBe(IMAGE_LIMITS.maxImages);
        expect(images.items, name).toMatchObject({
          type: 'object',
          required: ['type', 'data', 'mimeType'],
          additionalProperties: false,
          properties: {
            type: { enum: ['image'] },
            mimeType: { enum: ['image/png', 'image/jpeg', 'image/webp'] },
          },
        });
      }
    } finally {
      await close();
    }
  });

  it('hands them to the persona, every team member and every workflow step', async () => {
    const provider = seeing();
    const { client, close } = await connected(provider);
    try {
      const persona = await client.callTool({
        name: 'persona_execute',
        arguments: { persona: 'Looker', input: 'what?', images: [PHOTO, SCAN] },
      });
      expect(persona.isError).toBeFalsy();
      expect(textOf(persona)).toBe('saw 2');

      const team = await client.callTool({
        name: 'team_execute',
        arguments: { team: 'Pair', input: 'what?', images: [PHOTO] },
      });
      expect(team.isError).toBeFalsy();

      const workflow = await client.callTool({
        name: 'workflow_run',
        arguments: { workflow: 'Look', input: 'what?', images: [SCAN] },
      });
      expect(workflow.isError).toBeFalsy();

      const expected = [[PHOTO, SCAN], [PHOTO], [PHOTO], [SCAN], [SCAN]].map(
        (list) =>
          list.map((image) => ({ mediaType: image.mimeType, data: image.data }))
      );
      expect(provider.requests.map((request) => request.images)).toEqual(
        expected
      );
    } finally {
      await close();
    }
  });

  it('refuses, before the handler runs, a list over the bound, an undeclared member and a type outside the set', async () => {
    const provider = seeing();
    const { client, close } = await connected(provider, {
      maxMessageBytes: 16 * 1024 * 1024,
    });
    try {
      const cases: readonly [unknown, RegExp][] = [
        [
          Array.from({ length: IMAGE_LIMITS.maxImages + 1 }, () => PHOTO),
          /images" .*must hold at most 20 items/,
        ],
        [
          [{ ...PHOTO, url: 'https://example.com/x.png' }],
          /images\[0\]\.url" .*is not declared/,
        ],
        [[{ ...PHOTO, annotations: { priority: 1 } }], /is not declared/],
        [
          [{ ...PHOTO, mimeType: 'image/gif' }],
          /images\[0\]\.mimeType" .*must be one of/,
        ],
        [
          [{ ...PHOTO, type: 'text' }],
          /images\[0\]\.type" .*must be one of image/,
        ],
        [
          [{ type: 'image', mimeType: 'image/png' }],
          /images\[0\]\.data" .*is required/,
        ],
        ['not a list', /images" .*must be an array/],
      ];
      for (const [images, message] of cases) {
        await expect(
          client.callTool({
            name: 'persona_execute',
            arguments: { persona: 'Looker', input: 'x', images },
          })
        ).rejects.toThrow(message);
      }
      expect(provider.requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('refuses images that are not what they declare as a tool error naming the rule, never the bytes', async () => {
    const provider = seeing();
    const { client, close } = await connected(provider);
    try {
      const result = await client.callTool({
        name: 'persona_execute',
        arguments: {
          persona: 'Looker',
          input: 'x',
          // JPEG bytes declared as PNG.
          images: [{ ...SCAN, mimeType: 'image/png' }],
        },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^images: Image 1 is declared image\/png/);
      expect(textOf(result)).not.toContain(SCAN.data);
      expect(provider.requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('answers a target that cannot see them with a fixed sentence, the provider named only in the log', async () => {
    const blind = new MockProvider();
    const spy = vi.spyOn(blind, 'generateResponse');
    const { client, logged, close } = await connected(blind);
    try {
      for (const [name, args] of [
        ['persona_execute', { persona: 'Looker', input: 'x' }],
        ['team_execute', { team: 'Pair', input: 'x' }],
        ['workflow_run', { workflow: 'Look', input: 'x' }],
      ] as const) {
        const result = await client.callTool({
          name,
          arguments: { ...args, images: [PHOTO] },
        });
        expect(result.isError, name).toBe(true);
        expect(textOf(result), name).toBe(
          'The images were refused: a model the call would reach cannot be shown images.'
        );
      }
      expect(spy).not.toHaveBeenCalled();
      expect(logged.join('\n')).toContain('IMAGES_REFUSED');
    } finally {
      await close();
    }
  });
});
