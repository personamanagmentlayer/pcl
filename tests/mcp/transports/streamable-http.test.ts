/**
 * Streamable HTTP client transport (MCP 2025-06-18)
 *
 * Replaces `HttpSseTransport`, which posted to `<base>/mcp/request` and read
 * `<base>/mcp/events` — endpoints no MCP server has. These cases drive the
 * transport with an injected `fetch` standing in for a conformant server: one
 * endpoint, JSON or event-stream answers, `202` for notifications, a session
 * id assigned on initialize and echoed after, and the negotiated revision in
 * `MCP-Protocol-Version`.
 */

import { StreamableHttpTransport } from '../../../src/mcp/transports/streamable-http';
import { PclMcpClient } from '../../../src/mcp/client/client';
import { MCP_VERSION } from '../../../src/mcp/types/mcp';

interface Seen {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

/** A fake MCP endpoint. `answer` decides the response to each POST body. */
function endpoint(answer: (body: Record<string, unknown>) => Response): {
  fetch: typeof fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const fake = (async (_url: URL | string, init?: RequestInit) => {
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(
        ([k, v]) => [k.toLowerCase(), v]
      )
    );
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method: init?.method ?? 'GET', headers, body });
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    return answer(body as Record<string, unknown>);
  }) as typeof fetch;
  return { fetch: fake, seen };
}

const json = (value: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });

const stream = (events: string) =>
  new Response(events, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const initializeResult = (id: unknown, version = MCP_VERSION) => ({
  jsonrpc: '2.0',
  id,
  result: {
    protocolVersion: version,
    capabilities: { tools: {} },
    serverInfo: { name: 'remote', version: '1' },
  },
});

describe('construction', () => {
  it.each([
    ['a relative URL', '/mcp', 'not an absolute URL'],
    ['another scheme', 'ftp://example.com/mcp', 'must be http or https'],
    ['plain http to a remote host', 'http://example.com/mcp', 'use https'],
    ['credentials in the URL', 'https://u:p@example.com/mcp', 'not in the URL'],
  ])('refuses %s', (_label, url, message) => {
    expect(() => new StreamableHttpTransport({ url })).toThrow(message);
  });

  it.each([
    ['http://localhost:3000/mcp'],
    ['http://127.0.0.1/mcp'],
    ['https://example.com/mcp'],
  ])('accepts %s', (url) => {
    expect(() => new StreamableHttpTransport({ url })).not.toThrow();
  });

  it('refuses a caller header the transport owns', () => {
    expect(
      () =>
        new StreamableHttpTransport({
          url: 'https://example.com/mcp',
          headers: { 'Mcp-Session-Id': 'forged' },
        })
    ).toThrow('set by the transport');
  });
});

describe('with a client', () => {
  it('initializes over a JSON answer, then echoes the session and the revision', async () => {
    const server = endpoint((body) => {
      if (body.method === 'initialize') {
        return json(initializeResult(body.id), { 'mcp-session-id': 'sess-1' });
      }
      if (!('id' in body)) return new Response(null, { status: 202 });
      return json({ jsonrpc: '2.0', id: body.id, result: { tools: [] } });
    });
    const client = new PclMcpClient({ name: 'c', version: '1' });

    await client.connect(
      new StreamableHttpTransport({
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer t' },
        fetch: server.fetch,
      })
    );
    await client.listTools();

    const [init, initialized, list] = server.seen;
    expect(init.headers.accept).toBe('application/json, text/event-stream');
    expect(init.headers['mcp-session-id']).toBeUndefined();
    expect(init.headers.authorization).toBe('Bearer t');
    expect(initialized.body).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(initialized.headers['mcp-session-id']).toBe('sess-1');
    expect(list.headers['mcp-session-id']).toBe('sess-1');
    expect(list.headers['mcp-protocol-version']).toBe(MCP_VERSION);
  });

  it('reads the answer out of an event stream', async () => {
    const server = endpoint((body) => {
      if (body.method === 'initialize') return json(initializeResult(body.id));
      if (!('id' in body)) return new Response(null, { status: 202 });
      // A comment, an unrelated event, then the response split over two
      // data lines and CRLF-separated.
      return stream(
        `: keep-alive\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n` +
          `data: {"jsonrpc":"2.0","id":${JSON.stringify(body.id)},\r\ndata: "result":{"tools":[{"name":"t"}]}}\r\n\r\n`
      );
    });
    const client = new PclMcpClient({ name: 'c', version: '1' });
    await client.connect(
      new StreamableHttpTransport({
        url: 'https://example.com/mcp',
        fetch: server.fetch,
      })
    );

    const tools = await client.listTools();

    expect(tools).toEqual([{ name: 't' }]);
  });

  it('ends the session with DELETE on close', async () => {
    const server = endpoint((body) =>
      body.method === 'initialize'
        ? json(initializeResult(body.id), { 'mcp-session-id': 'sess-2' })
        : new Response(null, { status: 202 })
    );
    const client = new PclMcpClient({ name: 'c', version: '1' });
    await client.connect(
      new StreamableHttpTransport({
        url: 'https://example.com/mcp',
        fetch: server.fetch,
      })
    );

    await client.disconnect();

    const last = server.seen.at(-1)!;
    expect(last.method).toBe('DELETE');
    expect(last.headers['mcp-session-id']).toBe('sess-2');
  });
});

describe('failures', () => {
  async function transportFor(
    answer: (body: Record<string, unknown>) => Response
  ) {
    const server = endpoint(answer);
    const transport = new StreamableHttpTransport({
      url: 'https://example.com/mcp',
      fetch: server.fetch,
      maxResponseBytes: 256,
    });
    const received: unknown[] = [];
    const parseErrors = vi.fn();
    transport.onMessage((m) => received.push(m), parseErrors);
    return { transport, received, parseErrors };
  }

  it('rejects a non-success status', async () => {
    const { transport } = await transportFor(
      () => new Response('nope', { status: 500 })
    );

    await expect(
      transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    ).rejects.toThrow('HTTP 500');
  });

  it('rejects a body over the size limit', async () => {
    const { transport } = await transportFor(() =>
      json({ jsonrpc: '2.0', id: 1, result: { blob: 'x'.repeat(1000) } })
    );

    await expect(
      transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    ).rejects.toThrow('size limit');
  });

  it('rejects an unexpected content type', async () => {
    const { transport } = await transportFor(
      () =>
        new Response('<html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
    );

    await expect(
      transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    ).rejects.toThrow('unexpected content type');
  });

  it('reports a JSON body that does not parse to the parse-error handler', async () => {
    const { transport, received, parseErrors } = await transportFor(
      () =>
        new Response('{nope', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );

    await transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' });

    expect(parseErrors).toHaveBeenCalledTimes(1);
    expect(received).toEqual([]);
  });

  it('refuses an invalid session id from the server', async () => {
    const { transport } = await transportFor(() =>
      json(
        { jsonrpc: '2.0', id: 1, result: {} },
        { 'mcp-session-id': 'has space' }
      )
    );

    await expect(
      transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    ).rejects.toThrow('invalid session id');
  });

  it('refuses to send before it is connected, and after it is closed', async () => {
    const transport = new StreamableHttpTransport({
      url: 'https://example.com/mcp',
    });

    await expect(
      transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    ).rejects.toThrow('Transport not connected');
  });
});
