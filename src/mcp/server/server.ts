/**
 * MCP Server Implementation
 *
 * The protocol layer: JSON-RPC framing, the MCP lifecycle, tool and resource
 * dispatch, argument validation and cancellation. It knows nothing of PCL —
 * `pcl-server.ts` registers the PCL tools on top of it.
 *
 * Every error this layer sends is written for the client, never copied from
 * an exception: messages and stacks of internal errors carry absolute paths,
 * file names and library internals, and they went to the client verbatim in
 * `error.data.stack` (OWASP A10). They now go to the server's own log, and the
 * client receives a fixed sentence.
 */

import {
  createJsonRpcErrorResponse,
  createJsonRpcSuccessResponse,
  JsonRpcErrorCode,
  JSONRPC_VERSION,
  type JsonRpcId,
} from '../types/jsonrpc.js';
import {
  isSupportedProtocolVersion,
  MCP_VERSION,
  McpMethod,
  type McpImplementation,
  type McpInitializeResult,
  type McpReadResourceResult,
  type McpResource,
  type McpResourceContent,
  type McpResourceTemplate,
  type McpResponse,
  type McpServerCapabilities,
  type McpTool,
  type McpToolCallResult,
  type McpTransport,
  type McpProtocolVersion,
} from '../types/mcp.js';

/**
 * MCP Server Configuration
 */
export interface McpServerConfig {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
  /** How to use this server, for the client to hand its model. */
  readonly instructions?: string;
  /**
   * Where the server writes what it does not send the client: internal
   * failures, and what it refused and why. A stdio server must never write to
   * stdout — that is the protocol channel — so the default discards, and
   * `pcl serve mcp` passes a writer to stderr.
   */
  readonly log?: (line: string) => void;
}

/** What a tool handler receives besides its validated arguments. */
export interface ToolCallContext {
  /** Aborted when the client cancels the request, or the server stops. */
  readonly signal: AbortSignal;
}

/**
 * Tool Handler Function
 *
 * Receives arguments already validated against the tool's input schema:
 * required present, every value of its declared type, nothing undeclared.
 */
export type ToolHandler = (
  args: Readonly<Record<string, unknown>>,
  context: ToolCallContext
) => Promise<McpToolCallResult>;

/**
 * Reads one concrete resource URI. Returns null when there is nothing at it.
 */
export type ResourceReader = (
  uri: string,
  variables: Readonly<Record<string, string>>
) => Promise<McpResourceContent | null>;

/**
 * The tool name the specification and the clients that forward tools to a
 * model API both accept.
 */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Server-defined JSON-RPC code for a URI with nothing at it (spec: -32002). */
export const RESOURCE_NOT_FOUND = -32002;

/** Longest message, in characters, a request may make this server log. */
const MAX_LOGGED = 200;

interface TemplateEntry {
  readonly definition: McpResourceTemplate;
  readonly pattern: RegExp;
  readonly variables: readonly string[];
  readonly list: () => readonly McpResource[];
  readonly read: ResourceReader;
}

/**
 * PCL MCP Server Implementation
 */
export class PclMcpServer {
  public readonly info: McpImplementation;

  private readonly instructions: string | undefined;
  private readonly log: (line: string) => void;
  private transport: McpTransport | null = null;
  private readonly tools = new Map<
    string,
    { definition: McpTool; handler: ToolHandler }
  >();
  private readonly resources = new Map<
    string,
    { definition: McpResource; read: ResourceReader }
  >();
  private readonly templates = new Map<string, TemplateEntry>();
  /** Set once `initialize` has been answered. */
  private negotiated: McpProtocolVersion | null = null;
  /** Requests running now, by id, so a cancellation can reach them. */
  private readonly inFlight = new Map<JsonRpcId, AbortController>();
  private stopListeners: (() => void)[] = [];

  constructor(config: McpServerConfig) {
    this.info = {
      name: config.name,
      version: config.version,
      ...(config.title !== undefined ? { title: config.title } : {}),
    };
    this.instructions = config.instructions;
    this.log = config.log ?? (() => {});
  }

  /** The revision agreed with the client, or null before `initialize`. */
  public get protocolVersion(): McpProtocolVersion | null {
    return this.negotiated;
  }

  /**
   * What this server offers, derived from what is registered — a capability
   * is announced only when something serves it.
   */
  public get capabilities(): McpServerCapabilities {
    return {
      ...(this.tools.size > 0 ? { tools: { listChanged: false } } : {}),
      ...(this.resources.size > 0 || this.templates.size > 0
        ? { resources: { subscribe: false, listChanged: false } }
        : {}),
    };
  }

  /**
   * Register a tool handler
   *
   * Refuses, at registration, a name a client would reject and a schema this
   * server could not enforce: a tool whose arguments are not validated would
   * hand its handler whatever a model produced.
   */
  public registerTool(tool: McpTool, handler: ToolHandler): void {
    if (!TOOL_NAME.test(tool.name)) {
      throw new Error(
        `Tool name "${tool.name}" is not accepted by MCP clients: use letters, digits, "_" and "-", at most 64`
      );
    }
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    assertEnforceableSchema(tool);
    this.tools.set(tool.name, {
      definition: {
        ...tool,
        inputSchema: { ...tool.inputSchema, additionalProperties: false },
      },
      handler,
    });
  }

  /**
   * Register one concrete resource
   */
  public registerResource(resource: McpResource, read: ResourceReader): void {
    if (resource.uri.includes('{')) {
      throw new Error(
        `"${resource.uri}" is a URI template: register it with registerResourceTemplate`
      );
    }
    this.resources.set(resource.uri, { definition: resource, read });
  }

  /**
   * Register a family of resources addressed by a URI template.
   *
   * `list` enumerates the concrete resources that exist now, so
   * `resources/list` can show them; `read` serves one, given the variables the
   * template matched. Each `{name}` matches one non-empty path segment,
   * percent-decoded.
   */
  public registerResourceTemplate(
    template: McpResourceTemplate,
    source: {
      readonly list: () => readonly McpResource[];
      readonly read: ResourceReader;
    }
  ): void {
    const variables: string[] = [];
    const pattern = template.uriTemplate
      .split(/(\{[^}]+\})/)
      .map((part) => {
        const variable = /^\{([A-Za-z0-9_]+)\}$/.exec(part);
        if (variable) {
          variables.push(variable[1]);
          return '([^/]+)';
        }
        if (part.includes('{') || part.includes('}')) {
          throw new Error(
            `"${template.uriTemplate}" uses template syntax beyond {name}`
          );
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('');
    this.templates.set(template.uriTemplate, {
      definition: template,
      pattern: new RegExp(`^${pattern}$`),
      variables,
      list: source.list,
      read: source.read,
    });
  }

  /**
   * Start the server with a transport
   */
  public async start(transport: McpTransport): Promise<void> {
    if (this.transport) {
      throw new Error('Server already started');
    }

    this.transport = transport;

    transport.onMessage(
      (message) => {
        void this.receive(message);
      },
      () => {
        void this.reply(
          createJsonRpcErrorResponse(
            JsonRpcErrorCode.ParseError,
            'Parse error',
            null
          )
        );
      }
    );
    transport.onClose?.(() => {
      void this.stop();
    });
  }

  /**
   * Called once when the server stops, whoever stopped it: `stop()`, or the
   * client closing the transport.
   */
  public onStop(listener: () => void): void {
    this.stopListeners.push(listener);
  }

  /**
   * Stop the server: abort what is running, close the transport.
   */
  public async stop(): Promise<void> {
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();

    const transport = this.transport;
    this.transport = null;
    this.negotiated = null;
    if (transport) {
      await transport.close();
      const listeners = this.stopListeners;
      this.stopListeners = [];
      for (const listener of listeners) listener();
    }
  }

  private async receive(message: unknown): Promise<void> {
    const response = await this.handleMessage(message);
    if (response !== null) await this.reply(response);
  }

  private async reply(response: McpResponse): Promise<void> {
    const transport = this.transport;
    if (!transport) return;
    try {
      await transport.send(response);
    } catch (error) {
      this.log(`mcp: could not send a response: ${describe(error)}`);
    }
  }

  /**
   * Handle one incoming JSON-RPC message.
   *
   * Returns the response to send, or null when none is due: a notification
   * (JSON-RPC forbids answering one), a response from the client, or a request
   * the client cancelled.
   */
  public async handleMessage(message: unknown): Promise<McpResponse | null> {
    if (Array.isArray(message)) {
      return invalidRequest(null, 'Batches are not supported');
    }
    if (!isObject(message) || message.jsonrpc !== JSONRPC_VERSION) {
      return invalidRequest(idOf(message), 'Not a JSON-RPC 2.0 message');
    }

    if (!('method' in message)) {
      // A response to a request this server never sends. Nothing to answer.
      return null;
    }
    if (typeof message.method !== 'string') {
      return invalidRequest(idOf(message), 'method must be a string');
    }

    const params = message.params;
    if (params !== undefined && !isObject(params)) {
      return 'id' in message
        ? invalidParams(idOf(message), 'params must be an object')
        : null;
    }

    if (!('id' in message)) {
      this.handleNotification(message.method, params ?? {});
      return null;
    }

    const id = message.id;
    if (typeof id !== 'string' && typeof id !== 'number') {
      // MCP: "the ID MUST NOT be null", and JSON-RPC allows nothing else.
      return invalidRequest(null, 'id must be a string or a number');
    }

    try {
      return await this.handleRequest(message.method, params ?? {}, id);
    } catch (error) {
      this.log(`mcp: ${message.method} failed: ${describe(error)}`);
      return createJsonRpcErrorResponse(
        JsonRpcErrorCode.InternalError,
        'Internal error',
        id
      );
    }
  }

  private handleNotification(
    method: string,
    params: Record<string, unknown>
  ): void {
    if (method === McpMethod.NotificationCancelled) {
      const target = params.requestId;
      if (typeof target === 'string' || typeof target === 'number') {
        const controller = this.inFlight.get(target);
        if (controller) {
          controller.abort();
          this.inFlight.delete(target);
        }
      }
    }
    // `notifications/initialized` needs no action: requests are served once
    // `initialize` has been answered. Every other notification is ignored, as
    // the specification allows.
  }

  private async handleRequest(
    method: string,
    params: Record<string, unknown>,
    id: string | number
  ): Promise<McpResponse | null> {
    if (method === McpMethod.Ping) {
      return createJsonRpcSuccessResponse({}, id);
    }

    if (method === McpMethod.Initialize) {
      return this.handleInitialize(params, id);
    }

    if (this.negotiated === null) {
      return invalidRequest(id, 'Server not initialized');
    }

    switch (method) {
      case McpMethod.ToolsList:
        return createJsonRpcSuccessResponse(
          { tools: [...this.tools.values()].map((t) => t.definition) },
          id
        );

      case McpMethod.ToolsCall:
        return this.handleToolsCall(params, id);

      case McpMethod.ResourcesList:
        return createJsonRpcSuccessResponse(
          { resources: this.listResources() },
          id
        );

      case McpMethod.ResourcesTemplatesList:
        return createJsonRpcSuccessResponse(
          {
            resourceTemplates: [...this.templates.values()].map(
              (t) => t.definition
            ),
          },
          id
        );

      case McpMethod.ResourcesRead:
        return this.handleResourcesRead(params, id);

      default:
        return createJsonRpcErrorResponse(
          JsonRpcErrorCode.MethodNotFound,
          'Method not found',
          id
        );
    }
  }

  /**
   * Answer `initialize`, negotiating the revision.
   *
   * A revision this server does not speak is not an error: the specification
   * has the server answer with one it does speak, and the client decides
   * whether to go on. The request was refused outright before, so a client a
   * revision ahead could not connect at all.
   */
  private handleInitialize(
    params: Record<string, unknown>,
    id: string | number
  ): McpResponse {
    if (this.negotiated !== null) {
      return invalidRequest(id, 'Server already initialized');
    }

    const clientInfo = params.clientInfo;
    if (
      typeof params.protocolVersion !== 'string' ||
      !isObject(params.capabilities) ||
      !isObject(clientInfo) ||
      typeof clientInfo.name !== 'string' ||
      typeof clientInfo.version !== 'string'
    ) {
      return invalidParams(
        id,
        'initialize needs protocolVersion, capabilities and clientInfo { name, version }'
      );
    }

    this.negotiated = isSupportedProtocolVersion(params.protocolVersion)
      ? params.protocolVersion
      : MCP_VERSION;

    const result: McpInitializeResult = {
      protocolVersion: this.negotiated,
      capabilities: this.capabilities,
      serverInfo: this.info,
      ...(this.instructions !== undefined
        ? { instructions: this.instructions }
        : {}),
    };
    return createJsonRpcSuccessResponse(result, id);
  }

  private async handleToolsCall(
    params: Record<string, unknown>,
    id: string | number
  ): Promise<McpResponse | null> {
    if (typeof params.name !== 'string') {
      return invalidParams(id, 'tools/call needs a tool name');
    }
    const tool = this.tools.get(params.name);
    if (!tool) {
      // -32602, as the specification gives it: the method exists, the
      // parameter names nothing.
      return invalidParams(id, `Unknown tool: ${truncate(params.name)}`);
    }

    const args = params.arguments ?? {};
    if (!isObject(args)) {
      return invalidParams(id, 'arguments must be an object');
    }
    const refusal = validateArguments(tool.definition, args);
    if (refusal !== null) {
      return invalidParams(id, refusal);
    }

    const controller = new AbortController();
    this.inFlight.set(id, controller);
    let result: McpToolCallResult;
    try {
      result = await tool.handler(args, { signal: controller.signal });
    } catch (error) {
      this.log(`mcp: tool ${tool.definition.name} failed: ${describe(error)}`);
      result = {
        content: [{ type: 'text', text: 'The tool failed to run.' }],
        isError: true,
      };
    } finally {
      if (this.inFlight.get(id) === controller) this.inFlight.delete(id);
    }

    // Cancelled: the specification has the receiver send nothing.
    if (controller.signal.aborted) return null;
    return createJsonRpcSuccessResponse(result, id);
  }

  private listResources(): McpResource[] {
    const concrete = [...this.resources.values()].map((r) => r.definition);
    for (const template of this.templates.values()) {
      concrete.push(...template.list());
    }
    return concrete;
  }

  private async handleResourcesRead(
    params: Record<string, unknown>,
    id: string | number
  ): Promise<McpResponse> {
    const uri = params.uri;
    if (typeof uri !== 'string') {
      return invalidParams(id, 'resources/read needs a uri');
    }

    let content: McpResourceContent | null = null;
    const exact = this.resources.get(uri);
    if (exact) {
      content = await exact.read(uri, {});
    } else {
      for (const template of this.templates.values()) {
        const match = template.pattern.exec(uri);
        if (!match) continue;
        const variables: Record<string, string> = {};
        let decodable = true;
        template.variables.forEach((name, index) => {
          try {
            variables[name] = decodeURIComponent(match[index + 1]);
          } catch {
            decodable = false;
          }
        });
        if (!decodable) break;
        content = await template.read(uri, variables);
        break;
      }
    }

    if (content === null) {
      return createJsonRpcErrorResponse(
        RESOURCE_NOT_FOUND,
        'Resource not found',
        id,
        { uri: truncate(uri) }
      );
    }
    const result: McpReadResourceResult = { contents: [content] };
    return createJsonRpcSuccessResponse(result, id);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              ARGUMENT VALIDATION
// ═══════════════════════════════════════════════════════════════════════════════

/** Refuse, at registration, a schema `validateArguments` could not enforce. */
function assertEnforceableSchema(tool: McpTool): void {
  const schema = tool.inputSchema;
  if (schema.type !== 'object' || !isObject(schema.properties)) {
    throw new Error(
      `Tool "${tool.name}": inputSchema must be an object schema`
    );
  }
  for (const [name, property] of Object.entries(schema.properties)) {
    if (
      !['string', 'number', 'integer', 'boolean', 'object'].includes(
        property.type
      )
    ) {
      throw new Error(
        `Tool "${tool.name}": property "${name}" has a type this server does not validate`
      );
    }
  }
  for (const name of schema.required ?? []) {
    if (!(name in schema.properties)) {
      throw new Error(
        `Tool "${tool.name}": "${name}" is required but not declared`
      );
    }
  }
}

/**
 * Check arguments against the tool's schema. Returns why they are refused, or
 * null. Names fields and rules, never values: a value can be the secret.
 *
 * No coercion. `"3"` is not a number and `1` is not a string; an undeclared
 * field is refused rather than ignored, because an ignored field is one the
 * caller believes was honoured.
 */
function validateArguments(
  tool: McpTool,
  args: Record<string, unknown>
): string | null {
  const { properties, required = [] } = tool.inputSchema;

  for (const name of Object.keys(args)) {
    if (!Object.hasOwn(properties, name)) {
      return `Unknown argument "${truncate(name)}" for ${tool.name}`;
    }
  }
  for (const name of required) {
    if (args[name] === undefined) {
      return `Missing required argument "${name}" for ${tool.name}`;
    }
  }
  for (const [name, value] of Object.entries(args)) {
    const property = properties[name];
    if (!matchesType(property.type, value)) {
      return `Argument "${name}" of ${tool.name} must be ${article(property.type)}`;
    }
    if (property.type === 'string') {
      const length = (value as string).length;
      if (property.minLength !== undefined && length < property.minLength) {
        return `Argument "${name}" of ${tool.name} must be at least ${property.minLength} characters`;
      }
      if (property.maxLength !== undefined && length > property.maxLength) {
        return `Argument "${name}" of ${tool.name} must be at most ${property.maxLength} characters`;
      }
    }
  }
  return null;
}

function matchesType(
  type: McpTool['inputSchema']['properties'][string]['type'],
  value: unknown
): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return isObject(value);
  }
}

function article(type: string): string {
  return type === 'integer' || type === 'object' ? `an ${type}` : `a ${type}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The id of a malformed message, when it carries a usable one. */
function idOf(message: unknown): JsonRpcId {
  if (!isObject(message)) return null;
  const id = message.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

function invalidRequest(id: JsonRpcId, message: string): McpResponse {
  return createJsonRpcErrorResponse(
    JsonRpcErrorCode.InvalidRequest,
    message,
    id
  );
}

function invalidParams(id: JsonRpcId, message: string): McpResponse {
  return createJsonRpcErrorResponse(
    JsonRpcErrorCode.InvalidParams,
    message,
    id
  );
}

/** A client-supplied string, bounded before it is echoed or logged. */
function truncate(value: string): string {
  return value.length > MAX_LOGGED ? `${value.slice(0, MAX_LOGGED)}…` : value;
}

/** An error, as a one-line message for the server's own log. */
function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return truncate(text.replace(/[\r\n]+/g, ' '));
}
