/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * MCP protocol server: framing, lifecycle, validation, cancellation, A10
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Asserted against the specification (revisions 2025-06-18 and 2024-11-05),
 * not against what the implementation used to do. The previous suite pinned
 * four non-conformances as expected behaviour — `capabilities` as an array,
 * a version mismatch refused, an answer sent to every notification, and
 * `error.data.stack` carrying the server's file paths to the client — the
 * last one under the title "should include stack trace in error data".
 */

import { PclMcpServer } from '../../../src/mcp/server/server';
import type {
  JsonRpcMessage,
  JsonRpcErrorResponse,
} from '../../../src/mcp/types/jsonrpc';
import { JsonRpcErrorCode } from '../../../src/mcp/types/jsonrpc';
import type { McpResponse, McpTransport } from '../../../src/mcp/types/mcp';
import { MCP_VERSION, McpMethod } from '../../../src/mcp/types/mcp';
import { errorOf, resultOf } from '../../helpers/jsonrpc';

// ═══════════════════════════════════════════════════════════════════════════════
//                              FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

class MockTransport implements McpTransport {
  public sent: JsonRpcMessage[] = [];
  public closed = false;
  private handler: ((message: unknown) => void) | null = null;
  private parseError: (() => void) | null = null;
  private closeHandler: (() => void) | null = null;

  async send(message: JsonRpcMessage): Promise<void> {
    this.sent.push(message);
  }
  onMessage(handler: (message: unknown) => void, onParseError?: () => void) {
    this.handler = handler;
    this.parseError = onParseError ?? null;
  }
  onClose(handler: () => void) {
    this.closeHandler = handler;
  }
  async close() {
    this.closed = true;
  }
  isConnected() {
    return !this.closed;
  }

  deliver(message: unknown) {
    this.handler?.(message);
  }
  failParse() {
    this.parseError?.();
  }
  peerCloses() {
    this.closeHandler?.();
  }
}

const INITIALIZE = {
  protocolVersion: MCP_VERSION,
  capabilities: {},
  clientInfo: { name: 'test-client', version: '1.0.0' },
};

/** A path and a stack, as an internal error carries them. */
const INTERNAL = 'C:\\Projets\\secret\\store.ts: ENOENT /var/lib/pcl/token.key';

let nextId = 0;
function request(method: string, params?: unknown, id: unknown = ++nextId) {
  return {
    jsonrpc: '2.0',
    id,
    method,
    ...(params !== undefined ? { params } : {}),
  };
}

async function initialized(server: PclMcpServer): Promise<void> {
  const response = await server.handleMessage(
    request(McpMethod.Initialize, INITIALIZE)
  );
  resultOf(response!, 'initialize');
}

function echoServer(log?: (line: string) => void): PclMcpServer {
  const server = new PclMcpServer({
    name: 'test-server',
    version: '1.0.0',
    ...(log ? { log } : {}),
  });
  server.registerTool(
    {
      name: 'echo',
      description: 'Echo a message',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', minLength: 1, maxLength: 10 },
          count: { type: 'integer' },
          loud: { type: 'boolean' },
          ratio: { type: 'number' },
          options: { type: 'object' },
        },
        required: ['message'],
      },
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(args) }],
    })
  );
  return server;
}

function serialized(response: McpResponse | null): string {
  return JSON.stringify(response);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              LIFECYCLE
// ═══════════════════════════════════════════════════════════════════════════════

describe('initialize', () => {
  it('answers with the revision, capabilities as an object, and serverInfo', async () => {
    const server = echoServer();

    const result = resultOf<Record<string, unknown>>(
      (await server.handleMessage(request(McpMethod.Initialize, INITIALIZE)))!
    );

    expect(result.protocolVersion).toBe(MCP_VERSION);
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(Array.isArray(result.capabilities)).toBe(false);
    expect(result.serverInfo).toEqual({
      name: 'test-server',
      version: '1.0.0',
    });
  });

  it('echoes an older revision it supports', async () => {
    const server = echoServer();

    const result = resultOf<{ protocolVersion: string }>(
      (await server.handleMessage(
        request(McpMethod.Initialize, {
          ...INITIALIZE,
          protocolVersion: '2024-11-05',
        })
      ))!
    );

    expect(result.protocolVersion).toBe('2024-11-05');
    expect(server.protocolVersion).toBe('2024-11-05');
  });

  it('answers a revision it does not speak with the one it prefers, rather than refusing', async () => {
    const server = echoServer();

    const result = resultOf<{ protocolVersion: string }>(
      (await server.handleMessage(
        request(McpMethod.Initialize, {
          ...INITIALIZE,
          protocolVersion: '2099-01-01',
        })
      ))!
    );

    expect(result.protocolVersion).toBe(MCP_VERSION);
  });

  it('announces only the features something serves', async () => {
    const bare = new PclMcpServer({ name: 'bare', version: '1' });

    const result = resultOf<{ capabilities: Record<string, unknown> }>(
      (await bare.handleMessage(request(McpMethod.Initialize, INITIALIZE)))!
    );

    expect(result.capabilities).toEqual({});
  });

  it('passes the instructions on', async () => {
    const server = new PclMcpServer({
      name: 's',
      version: '1',
      instructions: 'Use tools.',
    });

    const result = resultOf<{ instructions?: string }>(
      (await server.handleMessage(request(McpMethod.Initialize, INITIALIZE)))!
    );

    expect(result.instructions).toBe('Use tools.');
  });

  it.each([
    [
      'no protocolVersion',
      { capabilities: {}, clientInfo: INITIALIZE.clientInfo },
    ],
    ['capabilities as an array', { ...INITIALIZE, capabilities: [] }],
    ['no clientInfo', { protocolVersion: MCP_VERSION, capabilities: {} }],
    [
      'clientInfo without a version',
      { ...INITIALIZE, clientInfo: { name: 'c' } },
    ],
  ])('refuses %s with -32602', async (_label, params) => {
    const server = echoServer();

    const error = errorOf(
      (await server.handleMessage(request(McpMethod.Initialize, params)))!
    );

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(server.protocolVersion).toBeNull();
  });

  it('refuses a second initialize', async () => {
    const server = echoServer();
    await initialized(server);

    const error = errorOf(
      (await server.handleMessage(request(McpMethod.Initialize, INITIALIZE)))!
    );

    expect(error.code).toBe(JsonRpcErrorCode.InvalidRequest);
  });
});

describe('before initialize', () => {
  it('answers ping', async () => {
    const server = echoServer();

    expect(
      resultOf((await server.handleMessage(request(McpMethod.Ping)))!)
    ).toEqual({});
  });

  it.each([
    [McpMethod.ToolsList],
    [McpMethod.ToolsCall],
    [McpMethod.ResourcesList],
    [McpMethod.ResourcesTemplatesList],
    [McpMethod.ResourcesRead],
  ])('refuses %s with -32600', async (method) => {
    const server = echoServer();

    const error = errorOf((await server.handleMessage(request(method, {})))!);

    expect(error.code).toBe(JsonRpcErrorCode.InvalidRequest);
    expect(error.message).toBe('Server not initialized');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              FRAMING
// ═══════════════════════════════════════════════════════════════════════════════

describe('JSON-RPC framing', () => {
  it.each([
    [
      'notifications/initialized',
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ],
    [
      'an unknown notification',
      { jsonrpc: '2.0', method: 'notifications/whatever' },
    ],
    [
      'a cancellation for nothing',
      {
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 99 },
      },
    ],
  ])('sends nothing back for %s', async (_label, message) => {
    const server = echoServer();
    await initialized(server);

    expect(await server.handleMessage(message)).toBeNull();
  });

  it('sends nothing back for a response from the client', async () => {
    const server = echoServer();

    expect(
      await server.handleMessage({ jsonrpc: '2.0', id: 1, result: {} })
    ).toBeNull();
  });

  it.each([
    ['a batch', [request(McpMethod.Ping)]],
    ['a string', 'hello'],
    ['null', null],
    ['no jsonrpc member', { id: 1, method: 'ping' }],
    ['jsonrpc 1.0', { jsonrpc: '1.0', id: 1, method: 'ping' }],
    ['a numeric method', { jsonrpc: '2.0', id: 1, method: 7 }],
    ['a null id', { jsonrpc: '2.0', id: null, method: 'ping' }],
    ['an object id', { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' }],
  ])('answers %s with -32600 Invalid Request', async (_label, message) => {
    const server = echoServer();

    const error = errorOf((await server.handleMessage(message))!);

    expect(error.code).toBe(JsonRpcErrorCode.InvalidRequest);
  });

  it('answers params that are not an object with -32602', async () => {
    const server = echoServer();

    const error = errorOf(
      (await server.handleMessage(request(McpMethod.Ping, [1, 2])))!
    );

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('answers an unknown method with -32601, without echoing it', async () => {
    const server = echoServer();
    await initialized(server);

    const error = errorOf(
      (await server.handleMessage(request('<script>evil</script>')))!
    );

    expect(error.code).toBe(JsonRpcErrorCode.MethodNotFound);
    expect(error.message).toBe('Method not found');
  });

  it('has no shutdown method', async () => {
    const server = echoServer();
    await initialized(server);

    const error = errorOf((await server.handleMessage(request('shutdown')))!);

    expect(error.code).toBe(JsonRpcErrorCode.MethodNotFound);
  });

  it('keeps the request id, string or number', async () => {
    const server = echoServer();

    const byString = await server.handleMessage(
      request(McpMethod.Ping, undefined, 'abc')
    );
    const byNumber = await server.handleMessage(
      request(McpMethod.Ping, undefined, 42)
    );

    expect(byString?.id).toBe('abc');
    expect(byNumber?.id).toBe(42);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

describe('tool registration', () => {
  const tool = (name: string) => ({
    name,
    description: 'd',
    inputSchema: { type: 'object' as const, properties: {} },
  });
  const ok = async () => ({ content: [{ type: 'text' as const, text: '' }] });

  it.each([['persona/execute'], ['has space'], [''], ['x'.repeat(65)], ['é']])(
    'refuses the name %p, which clients reject',
    (name) => {
      const server = new PclMcpServer({ name: 's', version: '1' });

      expect(() => server.registerTool(tool(name), ok)).toThrow(
        /not accepted by MCP clients/
      );
    }
  );

  it('refuses a second tool under the same name rather than replacing the first', () => {
    const server = new PclMcpServer({ name: 's', version: '1' });
    server.registerTool(tool('one'), ok);

    expect(() => server.registerTool(tool('one'), ok)).toThrow(
      /already registered/
    );
  });

  it('refuses a property type it could not validate', () => {
    const server = new PclMcpServer({ name: 's', version: '1' });

    expect(() =>
      server.registerTool(
        {
          name: 'bad',
          description: 'd',
          inputSchema: {
            type: 'object',
            properties: { list: { type: 'array' as never } },
          },
        },
        ok
      )
    ).toThrow(/does not validate/);
  });

  it('refuses a required name the schema does not declare', () => {
    const server = new PclMcpServer({ name: 's', version: '1' });

    expect(() =>
      server.registerTool(
        {
          name: 'bad',
          description: 'd',
          inputSchema: { type: 'object', properties: {}, required: ['ghost'] },
        },
        ok
      )
    ).toThrow(/required but not declared/);
  });

  it('lists every tool as closed to undeclared arguments', async () => {
    const server = echoServer();
    await initialized(server);

    const { tools } = resultOf<{ tools: Record<string, unknown>[] }>(
      (await server.handleMessage(request(McpMethod.ToolsList)))!
    );

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('echo');
    expect(
      (tools[0].inputSchema as { additionalProperties?: boolean })
        .additionalProperties
    ).toBe(false);
  });
});

describe('tools/call argument validation', () => {
  async function call(
    args: unknown,
    name = 'echo'
  ): Promise<McpResponse | null> {
    const server = echoServer();
    await initialized(server);
    return server.handleMessage(
      request(McpMethod.ToolsCall, { name, arguments: args })
    );
  }

  it('hands valid arguments to the handler', async () => {
    const response = await call({ message: 'hi', count: 2, loud: true });

    const result = resultOf<{ content: { text: string }[] }>(response!);
    expect(JSON.parse(result.content[0].text)).toEqual({
      message: 'hi',
      count: 2,
      loud: true,
    });
  });

  it('treats absent arguments as an empty object', async () => {
    const server = echoServer();
    await initialized(server);

    const error = errorOf(
      (await server.handleMessage(
        request(McpMethod.ToolsCall, { name: 'echo' })
      ))!
    );

    expect(error.message).toContain('Missing required argument "message"');
  });

  it('answers an unknown tool with -32602, as the specification gives it', async () => {
    const error = errorOf((await call({}, 'nope'))!);

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.message).toBe('Unknown tool: nope');
  });

  it.each([
    ['a missing required argument', {}, 'Missing required argument "message"'],
    [
      'an undeclared argument',
      { message: 'hi', extra: 1 },
      'Unknown argument "extra"',
    ],
    ['a number for a string', { message: 5 }, 'must be a string'],
    [
      'a numeric string for an integer — no coercion',
      { message: 'hi', count: '3' },
      'must be an integer',
    ],
    [
      'a fraction for an integer',
      { message: 'hi', count: 1.5 },
      'must be an integer',
    ],
    [
      'a string for a boolean',
      { message: 'hi', loud: 'true' },
      'must be a boolean',
    ],
    [
      'NaN for a number',
      { message: 'hi', ratio: Number.NaN },
      'must be a number',
    ],
    [
      'an array for an object',
      { message: 'hi', options: [] },
      'must be an object',
    ],
    ['a string below its minimum', { message: '' }, 'at least 1 characters'],
    [
      'a string above its maximum',
      { message: 'x'.repeat(11) },
      'at most 10 characters',
    ],
  ])('refuses %s with -32602', async (_label, args, expected) => {
    const error = errorOf((await call(args))!);

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.message).toContain(expected);
  });

  it.each([[[]], ['text'], [7]])(
    'refuses arguments %p that are not an object',
    async (args) => {
      const error = errorOf((await call(args))!);

      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.message).toBe('arguments must be an object');
    }
  );

  it('names the field and the rule, never the value', async () => {
    const secret = 'sk-live-0123456789abcdef';

    const response = await call({ message: 'hi', count: secret });

    expect(serialized(response)).not.toContain(secret);
  });
});

describe('a tool that fails', () => {
  it('is reported in the result with isError, and leaks nothing internal', async () => {
    const logged: string[] = [];
    const server = new PclMcpServer({
      name: 's',
      version: '1',
      log: (line) => logged.push(line),
    });
    server.registerTool(
      {
        name: 'broken',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
      },
      async () => {
        throw new Error(INTERNAL);
      }
    );
    await initialized(server);

    const response = await server.handleMessage(
      request(McpMethod.ToolsCall, { name: 'broken', arguments: {} })
    );

    const result = resultOf<{ isError: boolean; content: { text: string }[] }>(
      response!
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('The tool failed to run.');
    const wire = serialized(response);
    expect(wire).not.toContain('Projets');
    expect(wire).not.toContain('token.key');
    expect(wire).not.toContain('ENOENT');
    expect(wire).not.toContain('stack');
    expect(wire).not.toMatch(/at .*\.(ts|js):\d+/);
    // The detail goes to the server's own log, not nowhere.
    expect(logged.join('\n')).toContain('token.key');
  });

  it('survives a thrown non-Error', async () => {
    const server = new PclMcpServer({ name: 's', version: '1' });
    server.registerTool(
      {
        name: 'odd',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
      },
      async () => {
        throw 'a string';
      }
    );
    await initialized(server);

    const result = resultOf<{ isError: boolean }>(
      (await server.handleMessage(
        request(McpMethod.ToolsCall, { name: 'odd', arguments: {} })
      ))!
    );

    expect(result.isError).toBe(true);
  });
});

describe('cancellation', () => {
  it('aborts the handler and sends no response for a cancelled request', async () => {
    const server = new PclMcpServer({ name: 's', version: '1' });
    let seen: AbortSignal | null = null;
    let release: () => void = () => {};
    server.registerTool(
      {
        name: 'slow',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
      },
      async (_args, { signal }) => {
        seen = signal;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { content: [{ type: 'text', text: 'late' }] };
      }
    );
    await initialized(server);

    const pending = server.handleMessage(
      request(McpMethod.ToolsCall, { name: 'slow', arguments: {} }, 'job-1')
    );
    await Promise.resolve();
    expect(
      await server.handleMessage({
        jsonrpc: '2.0',
        method: McpMethod.NotificationCancelled,
        params: { requestId: 'job-1', reason: 'user' },
      })
    ).toBeNull();
    release();

    expect(await pending).toBeNull();
    expect(seen!.aborted).toBe(true);
  });

  it('aborts every running request when the server stops', async () => {
    const server = new PclMcpServer({ name: 's', version: '1' });
    let seen: AbortSignal | null = null;
    server.registerTool(
      {
        name: 'slow',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
      },
      async (_args, { signal }) => {
        seen = signal;
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve())
        );
        return { content: [{ type: 'text', text: 'late' }] };
      }
    );
    await server.start(new MockTransport());
    await initialized(server);

    const pending = server.handleMessage(
      request(McpMethod.ToolsCall, { name: 'slow', arguments: {} })
    );
    await Promise.resolve();
    await server.stop();

    expect(await pending).toBeNull();
    expect(seen!.aborted).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESOURCES
// ═══════════════════════════════════════════════════════════════════════════════

describe('resources', () => {
  function resourceServer(): PclMcpServer {
    const server = new PclMcpServer({ name: 's', version: '1' });
    server.registerResource(
      { uri: 'pcl://about', name: 'About', mimeType: 'text/plain' },
      async (uri) => ({ uri, mimeType: 'text/plain', text: 'about' })
    );
    server.registerResourceTemplate(
      {
        uriTemplate: 'pcl://item/{name}',
        name: 'Item',
        mimeType: 'application/json',
      },
      {
        list: () => [
          { uri: 'pcl://item/a', name: 'a' },
          { uri: 'pcl://item/b%20c', name: 'b c' },
        ],
        read: async (uri, { name }) =>
          name === 'missing'
            ? null
            : name === 'explode'
              ? Promise.reject(new Error(INTERNAL))
              : {
                  uri,
                  mimeType: 'application/json',
                  text: JSON.stringify({ name }),
                },
      }
    );
    return server;
  }

  it('refuses a template registered as a concrete resource', () => {
    const server = new PclMcpServer({ name: 's', version: '1' });

    expect(() =>
      server.registerResource(
        { uri: 'pcl://x/{id}', name: 'x' },
        async () => null
      )
    ).toThrow(/URI template/);
  });

  it('refuses template syntax beyond {name}', () => {
    const server = new PclMcpServer({ name: 's', version: '1' });

    expect(() =>
      server.registerResourceTemplate(
        { uriTemplate: 'pcl://x/{+path}', name: 'x' },
        { list: () => [], read: async () => null }
      )
    ).toThrow(/beyond \{name\}/);
  });

  it('announces resources once something is registered', async () => {
    const server = resourceServer();

    const result = resultOf<{ capabilities: Record<string, unknown> }>(
      (await server.handleMessage(request(McpMethod.Initialize, INITIALIZE)))!
    );

    expect(result.capabilities).toEqual({
      resources: { subscribe: false, listChanged: false },
    });
  });

  it('lists concrete URIs only, the templates expanded', async () => {
    const server = resourceServer();
    await initialized(server);

    const { resources } = resultOf<{ resources: { uri: string }[] }>(
      (await server.handleMessage(request(McpMethod.ResourcesList)))!
    );

    expect(resources.map((r) => r.uri)).toEqual([
      'pcl://about',
      'pcl://item/a',
      'pcl://item/b%20c',
    ]);
    expect(resources.every((r) => !r.uri.includes('{'))).toBe(true);
  });

  it('lists the templates under resources/templates/list', async () => {
    const server = resourceServer();
    await initialized(server);

    const { resourceTemplates } = resultOf<{
      resourceTemplates: { uriTemplate: string }[];
    }>(
      (await server.handleMessage(request(McpMethod.ResourcesTemplatesList)))!
    );

    expect(resourceTemplates.map((t) => t.uriTemplate)).toEqual([
      'pcl://item/{name}',
    ]);
  });

  it('reads a concrete resource as a contents list', async () => {
    const server = resourceServer();
    await initialized(server);

    const result = resultOf<{ contents: { uri: string; text: string }[] }>(
      (await server.handleMessage(
        request(McpMethod.ResourcesRead, { uri: 'pcl://about' })
      ))!
    );

    expect(result.contents).toEqual([
      { uri: 'pcl://about', mimeType: 'text/plain', text: 'about' },
    ]);
  });

  it('reads through a template, percent-decoding the variable', async () => {
    const server = resourceServer();
    await initialized(server);

    const result = resultOf<{ contents: { text: string }[] }>(
      (await server.handleMessage(
        request(McpMethod.ResourcesRead, { uri: 'pcl://item/b%20c' })
      ))!
    );

    expect(JSON.parse(result.contents[0].text)).toEqual({ name: 'b c' });
  });

  it.each([
    ['nothing at a template URI', 'pcl://item/missing'],
    ['a URI no registration matches', 'pcl://other/a'],
    ['a variable spanning two segments', 'pcl://item/a/b'],
    ['a malformed percent-encoding', 'pcl://item/%E0%A4%A'],
  ])('answers %s with -32002 Resource not found', async (_label, uri) => {
    const server = resourceServer();
    await initialized(server);

    const error = errorOf(
      (await server.handleMessage(request(McpMethod.ResourcesRead, { uri })))!
    );

    expect(error.code).toBe(-32002);
    expect(error.message).toBe('Resource not found');
  });

  it('answers a reader that throws with -32603, leaking nothing', async () => {
    const server = resourceServer();
    await initialized(server);

    const response = await server.handleMessage(
      request(McpMethod.ResourcesRead, { uri: 'pcl://item/explode' })
    );

    const error = errorOf(response!);
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
    expect(error.message).toBe('Internal error');
    expect((error as JsonRpcErrorResponse['error']).data).toBeUndefined();
    expect(serialized(response)).not.toContain('token.key');
  });

  it('refuses a read with no uri', async () => {
    const server = resourceServer();
    await initialized(server);

    const error = errorOf(
      (await server.handleMessage(request(McpMethod.ResourcesRead, {})))!
    );

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              TRANSPORT
// ═══════════════════════════════════════════════════════════════════════════════

describe('over a transport', () => {
  it('refuses to start twice', async () => {
    const server = echoServer();
    await server.start(new MockTransport());

    await expect(server.start(new MockTransport())).rejects.toThrow(
      /already started/
    );
  });

  it('answers a request through the transport, and a notification not at all', async () => {
    const server = echoServer();
    const transport = new MockTransport();
    await server.start(transport);

    transport.deliver(request(McpMethod.Initialize, INITIALIZE, 1));
    transport.deliver({ jsonrpc: '2.0', method: 'notifications/initialized' });
    transport.deliver(request(McpMethod.ToolsList, undefined, 2));
    await vi.waitFor(() => expect(transport.sent).toHaveLength(2));

    expect(transport.sent.map((m) => (m as { id: unknown }).id)).toEqual([
      1, 2,
    ]);
  });

  it('answers a frame that is not JSON with -32700 and a null id', async () => {
    const server = echoServer();
    const transport = new MockTransport();
    await server.start(transport);

    transport.failParse();
    await vi.waitFor(() => expect(transport.sent).toHaveLength(1));

    const error = errorOf(transport.sent[0] as McpResponse);
    expect(error.code).toBe(JsonRpcErrorCode.ParseError);
    expect((transport.sent[0] as { id: unknown }).id).toBeNull();
  });

  it('stops, and tells its listeners, when the client closes the channel', async () => {
    const server = echoServer();
    const transport = new MockTransport();
    const stopped = vi.fn();
    server.onStop(stopped);
    await server.start(transport);
    transport.deliver(request(McpMethod.Initialize, INITIALIZE));

    transport.peerCloses();
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));

    expect(transport.closed).toBe(true);
    expect(server.protocolVersion).toBeNull();
  });

  it('stop is idempotent, and calls its listeners once', async () => {
    const server = echoServer();
    const stopped = vi.fn();
    server.onStop(stopped);
    await server.start(new MockTransport());

    await server.stop();
    await server.stop();

    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('logs, and does not throw, when the transport cannot send', async () => {
    const logged: string[] = [];
    const server = echoServer((line) => logged.push(line));
    const transport = new MockTransport();
    transport.send = async () => {
      throw new Error('EPIPE');
    };
    await server.start(transport);

    transport.deliver(request(McpMethod.Ping));
    await vi.waitFor(() => expect(logged.join()).toContain('EPIPE'));
  });
});
