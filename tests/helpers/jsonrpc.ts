/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — reading a JSON-RPC result without discarding the error
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `JsonRpcResponse` is `{ result: unknown } | { error: JsonRpcError }`, and
 * `result` is `unknown` by protocol: what it holds depends on the method. Tests
 * wrote
 *
 *   expect('result' in response).toBe(true);
 *   if ('result' in response) { …every assertion… }
 *
 * so an **error response skipped the whole block** and the test still passed.
 * That compiled only because `tsconfig.json` excluded `tests/`.
 *
 * These helpers assert what the test is about and report what actually came
 * back when it is not that. The casts are the protocol's: a method's result
 * shape is not in the envelope, so the caller is the thing that knows it.
 *
 * @module tests/helpers/jsonrpc
 */

import type { McpResponse } from '../../src/mcp/types/mcp';

/** The result of a successful response, typed as the caller declares. */
export function resultOf<T>(response: McpResponse, what = 'the request'): T {
  if ('error' in response) {
    throw new Error(
      `Expected ${what} to return a result, got JSON-RPC error ` +
        `${response.error.code}: ${response.error.message}`
    );
  }
  return response.result as T;
}

/** The error of a failed response, asserted to be present. */
export function errorOf(response: McpResponse, what = 'the request') {
  if (!('error' in response)) {
    throw new Error(
      `Expected ${what} to fail, got result ${JSON.stringify(response.result)}`
    );
  }
  return response.error;
}

/** One MCP content block. */
export interface ContentBlock {
  readonly type: string;
  readonly text: string;
}

/** An MCP tool call result, with the content block list asserted present. */
export interface ToolCallResult {
  readonly content: readonly ContentBlock[];
  readonly isError?: boolean;
  /** PCL puts the structured payload here alongside the text rendering. */
  readonly json?: unknown;
}

/**
 * A tool call's result, with `content` checked rather than assumed.
 *
 * `response.result.content[0].text` on a result that carried no content would
 * throw `undefined is not an object`; this names what came back instead.
 */
export function toolResultOf(
  response: McpResponse,
  what = 'the tool call'
): ToolCallResult {
  const result = resultOf<{ content?: unknown; isError?: boolean }>(
    response,
    what
  );

  if (!Array.isArray(result.content)) {
    throw new Error(
      `Expected ${what} to return content blocks, got ${JSON.stringify(result)}`
    );
  }
  return result as ToolCallResult;
}

/** The first content block's text, asserted to exist. */
export function textOf(response: McpResponse, what = 'the tool call'): string {
  const blocks = toolResultOf(response, what).content;

  if (blocks.length === 0) {
    throw new Error(`Expected ${what} to return at least one content block`);
  }
  return blocks[0].text;
}

/**
 * A `resources/read` result.
 *
 * Not a tool call: a resource read carries `uri`, `mimeType` and the content —
 * `text`, or the structured `json` PCL adds — and no content blocks at all.
 */
export interface ResourceContent {
  readonly uri: string;
  readonly mimeType: string;
  readonly text?: string;
  readonly json?: unknown;
}

export function resourceOf(
  response: McpResponse,
  what = 'the resource read'
): ResourceContent {
  const result = resultOf<{ uri?: unknown; mimeType?: unknown }>(
    response,
    what
  );

  if (typeof result.uri !== 'string' || typeof result.mimeType !== 'string') {
    throw new Error(
      `Expected ${what} to return a uri and a mimeType, got ${JSON.stringify(result)}`
    );
  }
  return result as ResourceContent;
}

/** A `tools/list`, `resources/list` or `prompts/list` payload. */
export function listingOf<K extends 'tools' | 'resources' | 'prompts'>(
  response: McpResponse,
  key: K,
  what = `the ${key} listing`
): readonly Record<string, unknown>[] {
  const result = resultOf<Record<K, unknown>>(response, what);
  const listing = result[key];

  if (!Array.isArray(listing)) {
    throw new Error(
      `Expected ${what} to carry a "${key}" array, got ${JSON.stringify(result)}`
    );
  }
  return listing as readonly Record<string, unknown>[];
}
