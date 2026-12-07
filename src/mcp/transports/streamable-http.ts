/**
 * MCP Streamable HTTP Transport (client side)
 *
 * Connects a `PclMcpClient` to a remote MCP server over the Streamable HTTP
 * transport of the 2025-06-18 revision: every message is a POST to one
 * endpoint, answered by a JSON body, an event stream, or `202 Accepted`.
 *
 * It replaces `HttpSseTransport`, which posted to `<base>/mcp/request` and
 * listened on `<base>/mcp/events` — paths no MCP server serves, under neither
 * the current transport nor the deprecated HTTP+SSE one. It could connect to
 * nothing.
 *
 * Not implemented, and so not claimed: the optional GET stream a server may
 * open for messages unrelated to a request, and resuming a broken stream with
 * `Last-Event-ID`. A server that needs either still answers every request on
 * its POST; what is lost is server-initiated traffic, which this client does
 * not use.
 */

import type { JsonRpcMessage } from '../types/jsonrpc.js';
import { isSupportedProtocolVersion, type McpTransport } from '../types/mcp.js';

/** Longest response body accepted, in bytes, when none is configured. */
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Streamable HTTP Transport Configuration
 */
export interface StreamableHttpTransportConfig {
  /** The server's MCP endpoint, e.g. `https://example.com/mcp`. */
  readonly url: string;

  /**
   * Extra headers sent with every request — typically `Authorization`.
   *
   * Because they usually carry a credential, a plain `http:` URL is refused
   * unless it names this machine: a bearer token must not cross a network in
   * clear text.
   */
  readonly headers?: Readonly<Record<string, string>>;

  /** Longest response body accepted, in bytes. */
  readonly maxResponseBytes?: number;

  /** The `fetch` to use. Defaults to the global one. */
  readonly fetch?: typeof fetch;
}

/** Headers the transport owns; a caller-supplied value would be overwritten. */
const RESERVED_HEADERS = new Set([
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
]);

/**
 * MCP Streamable HTTP Transport Implementation
 */
export class StreamableHttpTransport implements McpTransport {
  private readonly url: URL;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly maxResponseBytes: number;
  private readonly fetchImpl: typeof fetch;

  private connected = false;
  private messageHandler: ((message: unknown) => void) | null = null;
  private parseErrorHandler: (() => void) | null = null;
  private closeHandler: (() => void) | null = null;
  /** Assigned by the server on `initialize`, echoed on every later request. */
  private sessionId: string | null = null;
  /** The revision the server answered, echoed on every later request. */
  private protocolVersion: string | null = null;
  private readonly inFlight = new Set<AbortController>();

  constructor(config: StreamableHttpTransportConfig) {
    let url: URL;
    try {
      url = new URL(config.url);
    } catch {
      throw new Error('StreamableHttpTransport: url is not an absolute URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('StreamableHttpTransport: url must be http or https');
    }
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
      throw new Error(
        'StreamableHttpTransport: a plain http URL is accepted only for this machine; use https'
      );
    }
    if (url.username !== '' || url.password !== '') {
      throw new Error(
        'StreamableHttpTransport: credentials belong in headers, not in the URL'
      );
    }
    for (const name of Object.keys(config.headers ?? {})) {
      if (RESERVED_HEADERS.has(name.toLowerCase())) {
        throw new Error(
          `StreamableHttpTransport: the ${name} header is set by the transport`
        );
      }
    }

    this.url = url;
    this.headers = { ...(config.headers ?? {}) };
    this.maxResponseBytes =
      config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.fetchImpl = config.fetch ?? fetch;
  }

  /**
   * POST one message. The answer, if any, is delivered to the message handler
   * — from a JSON body or from each event of a stream.
   */
  public async send(message: JsonRpcMessage): Promise<void> {
    if (!this.connected) {
      throw new Error('Transport not connected');
    }

    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: this.requestHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        }),
        body: JSON.stringify(message),
        signal: controller.signal,
        redirect: 'error',
      });

      if (response.status === 404 && this.sessionId !== null) {
        this.sessionId = null;
        throw new Error('The server ended the MCP session');
      }
      if (response.status === 202) {
        await response.body?.cancel();
        return;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`The MCP server answered HTTP ${response.status}`);
      }

      const session = response.headers.get('mcp-session-id');
      if (session !== null && this.sessionId === null) {
        if (!/^[\x21-\x7e]+$/.test(session)) {
          throw new Error('The MCP server assigned an invalid session id');
        }
        this.sessionId = session;
      }

      const type = response.headers.get('content-type') ?? '';
      if (type.startsWith('text/event-stream')) {
        await this.readEventStream(response);
      } else if (type.startsWith('application/json')) {
        this.deliver(await this.readBody(response));
      } else {
        await response.body?.cancel();
        throw new Error(
          'The MCP server answered with an unexpected content type'
        );
      }
    } finally {
      this.inFlight.delete(controller);
    }
  }

  /**
   * Set up message handler
   */
  public onMessage(
    handler: (message: unknown) => void,
    onParseError?: () => void
  ): void {
    this.messageHandler = handler;
    this.parseErrorHandler = onParseError ?? null;
    this.connected = true;
  }

  /** Called once when the transport is closed. */
  public onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  /**
   * Close the transport, and end the session at the server when there is one.
   */
  public async close(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    for (const controller of this.inFlight) controller.abort();
    this.inFlight.clear();

    if (this.sessionId !== null) {
      // The specification lets a server refuse (405); either way the session
      // is over for this client.
      try {
        const response = await this.fetchImpl(this.url, {
          method: 'DELETE',
          headers: this.requestHeaders({}),
          redirect: 'error',
        });
        await response.body?.cancel();
      } catch {
        // Closing must not fail because the server is already gone.
      }
      this.sessionId = null;
    }

    const handler = this.closeHandler;
    this.messageHandler = null;
    this.parseErrorHandler = null;
    this.closeHandler = null;
    handler?.();
  }

  /**
   * Check if transport is connected
   */
  public isConnected(): boolean {
    return this.connected;
  }

  private requestHeaders(base: Record<string, string>): Record<string, string> {
    return {
      ...this.headers,
      ...base,
      ...(this.sessionId !== null ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.protocolVersion !== null
        ? { 'MCP-Protocol-Version': this.protocolVersion }
        : {}),
    };
  }

  /** Parse one JSON text and hand it on, learning the revision on the way. */
  private deliver(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.parseErrorHandler?.();
      return;
    }

    // The answer to `initialize` names the revision; every later request
    // carries it in MCP-Protocol-Version, as the transport requires.
    if (
      this.protocolVersion === null &&
      typeof message === 'object' &&
      message !== null
    ) {
      const result = (message as { result?: { protocolVersion?: unknown } })
        .result;
      if (isSupportedProtocolVersion(result?.protocolVersion)) {
        this.protocolVersion = result.protocolVersion;
      }
    }

    this.messageHandler?.(message);
  }

  /** Read a whole body as text, bounded. */
  private async readBody(response: Response): Promise<string> {
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    for await (const chunk of iterate(response)) {
      bytes += chunk.byteLength;
      if (bytes > this.maxResponseBytes) {
        // Leaving the loop cancels the body (see `iterate`).
        throw new Error('The MCP server response exceeds the size limit');
      }
      text += decoder.decode(chunk, { stream: true });
    }
    return text + decoder.decode();
  }

  /**
   * Read an event stream, delivering the `data` of each event as a message.
   *
   * The server-sent events format: events are separated by a blank line, a
   * `data:` field contributes one line, several are joined with newlines, and
   * other fields (`id`, `event`, `retry`) and comments are ignored here.
   */
  private async readEventStream(response: Response): Promise<void> {
    const decoder = new TextDecoder();
    let pending = '';
    let data: string[] = [];
    let bytes = 0;

    const dispatch = () => {
      if (data.length > 0) this.deliver(data.join('\n'));
      data = [];
    };

    for await (const chunk of iterate(response)) {
      bytes += chunk.byteLength;
      if (bytes > this.maxResponseBytes) {
        throw new Error('The MCP server stream exceeds the size limit');
      }
      pending += decoder.decode(chunk, { stream: true });

      let newline: number;
      while ((newline = pending.search(/\r\n|\r|\n/)) !== -1) {
        const line = pending.slice(0, newline);
        const separator = pending.startsWith('\r\n', newline) ? 2 : 1;
        pending = pending.slice(newline + separator);

        if (line === '') dispatch();
        else if (line.startsWith('data:')) {
          data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
        }
      }
    }
    dispatch();
  }
}

/**
 * The chunks of a body. A consumer that stops early — a size limit, an
 * error — cancels the rest through the reader that holds the lock:
 * `response.body.cancel()` would throw on a locked stream and leave the
 * connection open.
 */
async function* iterate(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  const reader = response.body.getReader();
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        return;
      }
      if (value) yield value;
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}
