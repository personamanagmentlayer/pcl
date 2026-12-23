/**
 * Model Context Protocol (MCP) Types
 *
 * The subset of the MCP specification this package implements, with the
 * shapes the specification gives them: https://modelcontextprotocol.io/
 *
 * Revisions implemented: 2025-06-18 (preferred) and 2024-11-05. Both carry
 * the same messages for everything here; 2025-03-26 is not offered because it
 * requires accepting JSON-RPC batches, which this implementation refuses.
 */

import type {
  JsonRpcMessage,
  JsonRpcRequest,
  JsonRpcResponse,
} from './jsonrpc.js';

/**
 * Protocol revisions this implementation speaks, preferred first.
 */
export const MCP_SUPPORTED_VERSIONS = ['2025-06-18', '2024-11-05'] as const;

/** One protocol revision this implementation speaks. */
export type McpProtocolVersion = (typeof MCP_SUPPORTED_VERSIONS)[number];

/**
 * The revision proposed by the client and answered by the server when the
 * other side asks for one this implementation does not speak.
 */
export const MCP_VERSION: McpProtocolVersion = MCP_SUPPORTED_VERSIONS[0];

/** Whether a revision string names one this implementation speaks. */
export function isSupportedProtocolVersion(
  version: unknown
): version is McpProtocolVersion {
  return (
    typeof version === 'string' &&
    (MCP_SUPPORTED_VERSIONS as readonly string[]).includes(version)
  );
}

/**
 * Name and version of a client or server (`Implementation` in the
 * specification).
 */
export interface McpImplementation {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
}

/**
 * What a server offers, as an object keyed by feature — never a list.
 *
 * It was an array of `{ type, description }`, a shape no MCP client reads:
 * a client looks for `capabilities.tools` and found nothing, so it believed
 * the server offered no tools at all.
 */
export interface McpServerCapabilities {
  readonly tools?: { readonly listChanged?: boolean };
  readonly resources?: {
    readonly subscribe?: boolean;
    readonly listChanged?: boolean;
  };
  readonly prompts?: { readonly listChanged?: boolean };
  readonly logging?: Record<string, never>;
  readonly experimental?: Record<string, Record<string, unknown>>;
}

/** What a client offers. This client offers none of the optional features. */
export interface McpClientCapabilities {
  readonly roots?: { readonly listChanged?: boolean };
  readonly sampling?: Record<string, never>;
  readonly elicitation?: Record<string, never>;
  readonly experimental?: Record<string, Record<string, unknown>>;
}

/**
 * A JSON Schema for a tool's arguments, in the subset this server validates
 * itself before a handler runs: an object of named properties, each a string,
 * a number, an integer, a boolean, an object or an array, with required names
 * and `additionalProperties: false`. Nothing else is accepted at registration.
 */
export interface McpToolInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, McpPropertySchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
}

/** One property of a tool input schema. */
export interface McpPropertySchema {
  readonly type:
    | 'string'
    | 'number'
    | 'integer'
    | 'boolean'
    | 'object'
    | 'array';
  readonly description?: string;
  /** Strings: the bounds, inclusive, in UTF-16 code units. */
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Strings: the only values accepted. */
  readonly enum?: readonly string[];
  /**
   * Objects: the declared members. Given, the object is closed — a member
   * not declared is refused — and `required` names those it must carry.
   * Absent, any object is accepted (its members are the handler's to check).
   */
  readonly properties?: Readonly<Record<string, McpPropertySchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  /** Arrays: the schema of every item — required for an array. */
  readonly items?: McpPropertySchema;
  /** Arrays: the most items accepted — required for an array. */
  readonly maxItems?: number;
}

/**
 * MCP Tool Definition (for AI function calling)
 */
export interface McpTool {
  /**
   * `^[A-Za-z0-9_-]{1,64}$`. Wider names exist in the specification, but
   * clients that forward tools to a model API reject anything else — a name
   * like `persona/execute` made a tool invisible to them.
   */
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: McpToolInputSchema;
  readonly annotations?: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
}

/**
 * MCP Tool Call Request Parameters
 */
export interface McpToolCallParams {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

/** One block of a tool result. */
export type McpContent =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly data: string;
      readonly mimeType: string;
    };

/**
 * MCP Tool Call Result
 *
 * A tool that ran and failed reports it here, with `isError: true`, so the
 * model sees the failure; a call that could not be made at all (unknown tool,
 * invalid arguments) is a JSON-RPC error instead.
 */
export interface McpToolCallResult {
  readonly content: readonly McpContent[];
  readonly isError?: boolean;
}

/**
 * MCP Resource (a concrete, readable URI)
 */
export interface McpResource {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/**
 * A family of resources addressed by an RFC 6570 level-1 URI template, e.g.
 * `pcl://persona/{name}`. Listed by `resources/templates/list`, never by
 * `resources/list`, which carries only concrete URIs.
 */
export interface McpResourceTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/**
 * The contents of one resource. Exactly one of `text` and `blob` is set.
 */
export interface McpResourceContent {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text?: string;
  readonly blob?: string; // base64 encoded
}

/** What `resources/read` answers: a list, because a URI may expand to several. */
export interface McpReadResourceResult {
  readonly contents: readonly McpResourceContent[];
}

/**
 * MCP Prompt Template
 */
export interface McpPrompt {
  readonly name: string;
  readonly description?: string;
  readonly arguments?: Array<{
    readonly name: string;
    readonly description?: string;
    readonly required?: boolean;
  }>;
}

/**
 * MCP Prompt Result
 */
export interface McpPromptResult {
  readonly description?: string;
  readonly messages: Array<{
    readonly role: 'user' | 'assistant';
    readonly content: McpContent;
  }>;
}

/**
 * MCP Initialize Request Parameters
 */
export interface McpInitializeParams {
  readonly protocolVersion: string;
  readonly capabilities: McpClientCapabilities;
  readonly clientInfo: McpImplementation;
}

/**
 * MCP Initialize Result
 */
export interface McpInitializeResult {
  readonly protocolVersion: McpProtocolVersion;
  readonly capabilities: McpServerCapabilities;
  readonly serverInfo: McpImplementation;
  /** How to use this server, for the client to hand its model. */
  readonly instructions?: string;
}

/**
 * MCP method names this package sends or serves — and no other.
 *
 * The enum used to list fifteen names, among them `shutdown` (an LSP method,
 * not an MCP one) and `initialized` (the notification is
 * `notifications/initialized`), and nine nothing served or sent. A name here
 * is a promise that something answers it.
 */
export enum McpMethod {
  // Lifecycle
  Initialize = 'initialize',
  Ping = 'ping',

  // Tools
  ToolsList = 'tools/list',
  ToolsCall = 'tools/call',

  // Resources
  ResourcesList = 'resources/list',
  ResourcesTemplatesList = 'resources/templates/list',
  ResourcesRead = 'resources/read',

  // Prompts — sent by the client; this server offers none
  PromptsList = 'prompts/list',
  PromptsGet = 'prompts/get',

  // Elicitation — sent by this server, to ask the client's user (2025-06-18)
  ElicitationCreate = 'elicitation/create',

  // Notifications
  NotificationInitialized = 'notifications/initialized',
  NotificationCancelled = 'notifications/cancelled',
}

/**
 * MCP Request (extends JSON-RPC)
 */
export interface McpRequest extends JsonRpcRequest {
  readonly method: McpMethod | string;
}

/**
 * MCP Response (extends JSON-RPC)
 */
export type McpResponse = JsonRpcResponse;

/**
 * MCP Transport Interface
 *
 * Carries JSON-RPC messages, one per frame. The transport parses; it does not
 * validate — what arrives is `unknown` until the receiver has checked it.
 */
export interface McpTransport {
  /**
   * Send a message through the transport
   */
  send(message: JsonRpcMessage): Promise<void>;

  /**
   * Receive each parsed message. A frame that is not JSON is reported to
   * `onParseError`, never dropped in silence: JSON-RPC answers it.
   */
  onMessage(
    handler: (message: unknown) => void,
    onParseError?: () => void
  ): void;

  /**
   * Called once when the other side closes the channel (stdin ends, the
   * stream errors). The server stops; a client fails what it is waiting for.
   */
  onClose?(handler: () => void): void;

  /**
   * Close the transport
   */
  close(): Promise<void>;

  /**
   * Check if transport is connected
   */
  isConnected(): boolean;
}

/**
 * MCP Client Interface
 */
export interface McpClient {
  /**
   * Client information
   */
  readonly info: McpImplementation;

  /**
   * Connect to an MCP server
   */
  connect(transport: McpTransport): Promise<McpInitializeResult>;

  /**
   * Disconnect from the server
   */
  disconnect(): Promise<void>;

  /**
   * List available tools
   */
  listTools(): Promise<McpTool[]>;

  /**
   * Call a tool
   */
  callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<McpToolCallResult>;

  /**
   * List available resources
   */
  listResources(): Promise<McpResource[]>;

  /**
   * Read a resource
   */
  readResource(uri: string): Promise<McpReadResourceResult>;

  /**
   * List available prompts
   */
  listPrompts(): Promise<McpPrompt[]>;

  /**
   * Get a prompt
   */
  getPrompt(
    name: string,
    args?: Record<string, unknown>
  ): Promise<McpPromptResult>;
}
