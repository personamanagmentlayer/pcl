/**
 * MCP Client Implementation
 *
 * Connect to and interact with MCP servers
 */

import type {
  McpClient,
  McpImplementation,
  McpTransport,
  McpInitializeResult,
  McpTool,
  McpToolCallResult,
  McpResource,
  McpReadResourceResult,
  McpPrompt,
  McpPromptResult,
  McpResponse,
} from '../types/mcp.js';
import {
  isSupportedProtocolVersion,
  MCP_VERSION,
  McpMethod,
} from '../types/mcp.js';
import {
  createJsonRpcErrorResponse,
  createJsonRpcNotification,
  createJsonRpcRequest,
  createJsonRpcSuccessResponse,
  isJsonRpcSuccessResponse,
  JsonRpcErrorCode,
  JSONRPC_VERSION,
} from '../types/jsonrpc.js';

/**
 * MCP Client Configuration
 */
export interface McpClientConfig {
  readonly name: string;
  readonly version: string;
  /**
   * How long to wait for a response before failing a request, in milliseconds.
   * Defaults to 30s. A server that never answers must not hang the caller
   * forever, nor leave the request pending in memory. A request that times out
   * is cancelled at the server (`notifications/cancelled`).
   */
  readonly requestTimeoutMs?: number;
}

/** Default request timeout (ms) */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * PCL MCP Client Implementation
 */
export class PclMcpClient implements McpClient {
  public readonly info: McpImplementation;

  private transport: McpTransport | null = null;
  private requestId = 0;
  private pendingRequests = new Map<
    number,
    {
      resolve: (response: McpResponse) => void;
      reject: (error: Error) => void;
    }
  >();
  private serverInfo: McpInitializeResult | null = null;
  private readonly requestTimeoutMs: number;

  constructor(config: McpClientConfig) {
    this.info = {
      name: config.name,
      version: config.version,
    };
    this.requestTimeoutMs =
      config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /**
   * Connect to an MCP server
   *
   * Follows the lifecycle: `initialize`, check the revision the server
   * answered, then `notifications/initialized`. A server answering with a
   * revision this client does not speak is disconnected, as the specification
   * has the client do.
   */
  public async connect(transport: McpTransport): Promise<McpInitializeResult> {
    if (this.transport) {
      throw new Error('Client already connected');
    }

    this.transport = transport;

    transport.onMessage((message) => {
      this.handleMessage(message);
    });
    transport.onClose?.(() => {
      this.transport = null;
      this.serverInfo = null;
      this.failPendingRequests(new Error('Server closed the connection'));
    });

    let result: McpInitializeResult;
    try {
      result = await this.sendRequest<McpInitializeResult>(
        McpMethod.Initialize,
        {
          protocolVersion: MCP_VERSION,
          capabilities: {},
          clientInfo: this.info,
        }
      );
    } catch (error) {
      await this.disconnect();
      throw error;
    }

    if (!isSupportedProtocolVersion(result.protocolVersion)) {
      await this.disconnect();
      throw new Error(
        `The server speaks MCP ${String(result.protocolVersion)}, which this client does not`
      );
    }

    this.serverInfo = result;
    await this.transport?.send(
      createJsonRpcNotification(McpMethod.NotificationInitialized)
    );

    return result;
  }

  /**
   * Disconnect from the server
   *
   * MCP has no shutdown request: a client ends the session by closing its
   * transport. (This client used to send `shutdown`, an LSP method no MCP
   * server answers, and wait for it to time out.)
   */
  public async disconnect(): Promise<void> {
    const transport = this.transport;
    this.transport = null;
    this.serverInfo = null;
    this.failPendingRequests(new Error('Client disconnected'));
    if (transport) await transport.close();
  }

  /**
   * Fail every in-flight request. Dropping the handlers instead would leave
   * their callers awaiting a promise that can never settle.
   */
  private failPendingRequests(error: Error): void {
    const pending = Array.from(this.pendingRequests.values());
    this.pendingRequests.clear();
    for (const { reject } of pending) {
      reject(error);
    }
  }

  /**
   * List available tools
   */
  public async listTools(): Promise<McpTool[]> {
    this.ensureConnected();

    const result = await this.sendRequest<{ tools: McpTool[] }>(
      McpMethod.ToolsList
    );

    return result.tools;
  }

  /**
   * Call a tool
   */
  public async callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<McpToolCallResult> {
    this.ensureConnected();

    return this.sendRequest<McpToolCallResult>(McpMethod.ToolsCall, {
      name,
      arguments: args,
    });
  }

  /**
   * List available resources
   */
  public async listResources(): Promise<McpResource[]> {
    this.ensureConnected();

    const result = await this.sendRequest<{ resources: McpResource[] }>(
      McpMethod.ResourcesList
    );

    return result.resources;
  }

  /**
   * Read a resource
   */
  public async readResource(uri: string): Promise<McpReadResourceResult> {
    this.ensureConnected();

    return this.sendRequest<McpReadResourceResult>(McpMethod.ResourcesRead, {
      uri,
    });
  }

  /**
   * List available prompts
   */
  public async listPrompts(): Promise<McpPrompt[]> {
    this.ensureConnected();

    const result = await this.sendRequest<{ prompts: McpPrompt[] }>(
      McpMethod.PromptsList
    );

    return result.prompts;
  }

  /**
   * Get a prompt
   */
  public async getPrompt(
    name: string,
    args?: Record<string, unknown>
  ): Promise<McpPromptResult> {
    this.ensureConnected();

    return this.sendRequest<McpPromptResult>(McpMethod.PromptsGet, {
      name,
      ...(args !== undefined ? { arguments: args } : {}),
    });
  }

  /**
   * Send a JSON-RPC request and wait for response
   */
  private async sendRequest<T>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const transport = this.transport;
    if (!transport) {
      throw new Error('Not connected');
    }

    const id = ++this.requestId;
    const request = createJsonRpcRequest(method, params, id);

    // Bounded by the request timeout so an unresponsive server cannot block
    // the caller or leak the pending entry.
    const timeoutMs = this.requestTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const responsePromise = new Promise<McpResponse>((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });

      timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        // Tell the server to stop working on it; nothing waits any more.
        void transport
          .send(
            createJsonRpcNotification(McpMethod.NotificationCancelled, {
              requestId: id,
              reason: 'timeout',
            })
          )
          .catch(() => {});
        reject(new Error(`Request timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      // Do not hold the process open just for this timer
      timer.unref?.();
    });

    let response: McpResponse;
    try {
      await transport.send(request);
      response = await responsePromise;
    } finally {
      clearTimeout(timer);
      this.pendingRequests.delete(id);
    }

    if (!isJsonRpcSuccessResponse(response)) {
      throw new Error(`Request failed: ${response.error.message}`);
    }

    return response.result as T;
  }

  /**
   * Handle one incoming message: a response to a request of ours, or a
   * request or notification from the server.
   */
  private handleMessage(message: unknown): void {
    if (typeof message !== 'object' || message === null) return;
    const incoming = message as Record<string, unknown>;
    if (incoming.jsonrpc !== JSONRPC_VERSION) return;

    if (typeof incoming.method === 'string') {
      // A server request. Both sides must answer `ping`; this client offers no
      // other client feature, so anything else is "method not found".
      // Notifications (no id) need no answer.
      const id = incoming.id;
      if (typeof id !== 'string' && typeof id !== 'number') return;
      void this.transport
        ?.send(
          incoming.method === McpMethod.Ping
            ? createJsonRpcSuccessResponse({}, id)
            : createJsonRpcErrorResponse(
                JsonRpcErrorCode.MethodNotFound,
                'Method not found',
                id
              )
        )
        .catch(() => {});
      return;
    }

    if (typeof incoming.id !== 'number') return;
    const handler = this.pendingRequests.get(incoming.id);
    if (handler) {
      this.pendingRequests.delete(incoming.id);
      handler.resolve(incoming as unknown as McpResponse);
    }
  }

  /**
   * Ensure client is connected
   */
  private ensureConnected(): void {
    if (!this.transport || !this.serverInfo) {
      throw new Error('Not connected to server');
    }
  }

  /**
   * Get server information
   */
  public getServerInfo(): McpInitializeResult | null {
    return this.serverInfo;
  }

  /**
   * Check if client is connected
   */
  public isConnected(): boolean {
    return this.transport !== null && this.serverInfo !== null;
  }
}
