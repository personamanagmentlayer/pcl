/**
 * The MCP server's requests to its client (`requestClient`): the one way it
 * asks something of the client — today `elicitation/create`, for an approval.
 *
 * A response reaches only the request it names; the client's error text is
 * logged, never returned; an abort tells the client (`notifications/cancelled`)
 * and refuses; stopping the server refuses what is still waiting; a response
 * naming nothing is ignored, never answered.
 */

import { PclMcpServer } from '../../../src/mcp/server/server';
import {
  MCP_VERSION,
  McpMethod,
  type McpTransport,
} from '../../../src/mcp/types/mcp';

function harness() {
  const sent: Record<string, unknown>[] = [];
  let deliver: (message: unknown) => void = () => undefined;
  const transport: McpTransport = {
    send: async (message) => {
      sent.push(message as unknown as Record<string, unknown>);
    },
    onMessage: (handler) => {
      deliver = handler;
    },
    close: async () => undefined,
    isConnected: () => true,
  };
  const logged: string[] = [];
  const server = new PclMcpServer({
    name: 't',
    version: '1',
    log: (line) => logged.push(line),
  });
  return {
    server,
    transport,
    sent,
    logged,
    deliver: (m: unknown) => deliver(m),
  };
}

async function connected(capabilities: Record<string, unknown> = {}) {
  const h = harness();
  await h.server.start(h.transport);
  await h.server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: MCP_VERSION,
      capabilities,
      clientInfo: { name: 'c', version: '1' },
    },
  });
  return h;
}

const lastRequest = (sent: Record<string, unknown>[]) =>
  sent.filter((m) => m.method === McpMethod.ElicitationCreate).at(-1)!;

describe('the client capabilities', () => {
  it('are what initialize declared, and nothing before it', async () => {
    expect(harness().server.clientDeclares('elicitation')).toBe(false);
    expect(
      (await connected({ elicitation: {} })).server.clientDeclares(
        'elicitation'
      )
    ).toBe(true);
    expect((await connected({})).server.clientDeclares('elicitation')).toBe(
      false
    );
  });
});

describe('requestClient', () => {
  it('is refused before initialize', async () => {
    const h = harness();
    await h.server.start(h.transport);
    await expect(
      h.server.requestClient(
        McpMethod.ElicitationCreate,
        {},
        new AbortController().signal
      )
    ).rejects.toThrow('the client is not connected');
  });

  it('resolves with the result of the response that names it, and only that one', async () => {
    const h = await connected();
    const first = h.server.requestClient(
      McpMethod.ElicitationCreate,
      { n: 1 },
      new AbortController().signal
    );
    const second = h.server.requestClient(
      McpMethod.ElicitationCreate,
      { n: 2 },
      new AbortController().signal
    );
    const [a, b] = h.sent.filter(
      (m) => m.method === McpMethod.ElicitationCreate
    );

    await h.server.handleMessage({
      jsonrpc: '2.0',
      id: b!.id,
      result: { answer: 2 },
    });
    await h.server.handleMessage({
      jsonrpc: '2.0',
      id: a!.id,
      result: { answer: 1 },
    });

    await expect(first).resolves.toEqual({ answer: 1 });
    await expect(second).resolves.toEqual({ answer: 2 });
  });

  it('rejects on an error response, logging the client text and never returning it', async () => {
    const h = await connected();
    const pending = h.server.requestClient(
      McpMethod.ElicitationCreate,
      {},
      new AbortController().signal
    );
    await h.server.handleMessage({
      jsonrpc: '2.0',
      id: lastRequest(h.sent).id,
      error: { code: -1, message: 'client says <script>' },
    });

    await expect(pending).rejects.toThrow('the client answered with an error');
    await expect(pending).rejects.not.toThrow('<script>');
    expect(h.logged.join('\n')).toContain('client says');
  });

  it('on abort, tells the client and rejects; a late response is then ignored', async () => {
    const h = await connected();
    const controller = new AbortController();
    const pending = h.server.requestClient(
      McpMethod.ElicitationCreate,
      {},
      controller.signal
    );
    const id = lastRequest(h.sent).id;

    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(h.sent).toContainEqual({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: id, reason: 'no longer needed' },
    });

    expect(
      await h.server.handleMessage({
        jsonrpc: '2.0',
        id,
        result: { late: true },
      })
    ).toBeNull();
  });

  it('rejects what is still waiting when the server stops', async () => {
    const h = await connected();
    const pending = h.server.requestClient(
      McpMethod.ElicitationCreate,
      {},
      new AbortController().signal
    );
    await h.server.stop();
    await expect(pending).rejects.toThrow('the server stopped');
  });

  it('ignores a response that names no request, and answers nothing', async () => {
    const h = await connected();
    const before = h.sent.length;
    expect(
      await h.server.handleMessage({
        jsonrpc: '2.0',
        id: 'pcl-server-99',
        result: {},
      })
    ).toBeNull();
    expect(h.sent.length).toBe(before);
  });
});
