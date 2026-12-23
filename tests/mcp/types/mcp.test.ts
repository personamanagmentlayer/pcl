/**
 * MCP Types Tests
 *
 * The constants and the method vocabulary, checked against behaviour rather
 * than against their own declarations. The previous suite built an object
 * literal of each interface and asserted it had the fields it was given —
 * which passed for `capabilities: [{ type: 'tools' }]`, an array where the
 * specification has an object, and for `McpMethod.Shutdown`, a method MCP
 * does not have. A type test that cannot fail on a wrong shape proves nothing.
 */

import { PclMcpServer } from '../../../src/mcp/server/server';
import {
  isSupportedProtocolVersion,
  MCP_SUPPORTED_VERSIONS,
  MCP_VERSION,
  McpMethod,
} from '../../../src/mcp/types/mcp';
import { JsonRpcErrorCode } from '../../../src/mcp/types/jsonrpc';

describe('protocol revisions', () => {
  it('prefers the newest revision it speaks', () => {
    expect(MCP_VERSION).toBe(MCP_SUPPORTED_VERSIONS[0]);
    expect(MCP_SUPPORTED_VERSIONS).toEqual(['2025-06-18', '2024-11-05']);
  });

  it('does not offer 2025-03-26, whose transport requires accepting batches', () => {
    expect(isSupportedProtocolVersion('2025-03-26')).toBe(false);
  });

  it.each([['2025-06-18'], ['2024-11-05']])('recognises %s', (version) => {
    expect(isSupportedProtocolVersion(version)).toBe(true);
  });

  it.each([[''], ['2099-01-01'], [undefined], [20250618], [null]])(
    'refuses %p',
    (version) => {
      expect(isSupportedProtocolVersion(version)).toBe(false);
    }
  );
});

describe('the method vocabulary', () => {
  it('is exactly the methods this package serves or sends', () => {
    expect(Object.values(McpMethod).sort()).toEqual(
      [
        'elicitation/create',
        'initialize',
        'notifications/cancelled',
        'notifications/initialized',
        'ping',
        'prompts/get',
        'prompts/list',
        'resources/list',
        'resources/read',
        'resources/templates/list',
        'tools/call',
        'tools/list',
      ].sort()
    );
  });

  it('spells the notifications as the specification does', () => {
    expect(McpMethod.NotificationInitialized).toBe('notifications/initialized');
    expect(McpMethod.NotificationCancelled).toBe('notifications/cancelled');
  });

  it('has no `shutdown`: MCP ends a session by closing the transport', () => {
    expect(Object.values(McpMethod)).not.toContain('shutdown');
    expect(Object.values(McpMethod)).not.toContain('initialized');
  });

  it('every request method in it is answered by the server, except the prompt and elicitation methods it only sends', async () => {
    const server = new PclMcpServer({ name: 't', version: '1' });
    server.registerTool(
      {
        name: 'noop',
        description: 'noop',
        inputSchema: { type: 'object', properties: {} },
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] })
    );

    let id = 0;
    const call = (method: string, params: Record<string, unknown> = {}) =>
      server.handleMessage({ jsonrpc: '2.0', id: ++id, method, params });

    await call(McpMethod.Initialize, {
      protocolVersion: MCP_VERSION,
      capabilities: {},
      clientInfo: { name: 'c', version: '1' },
    });

    const requests = Object.values(McpMethod).filter(
      (method) => !method.startsWith('notifications/')
    );
    for (const method of requests) {
      const params =
        method === McpMethod.ToolsCall
          ? { name: 'noop', arguments: {} }
          : method === McpMethod.ResourcesRead
            ? { uri: 'pcl://none' }
            : method === McpMethod.Initialize
              ? {
                  protocolVersion: MCP_VERSION,
                  capabilities: {},
                  clientInfo: { name: 'c', version: '1' },
                }
              : {};
      const response = await call(method, params);
      const code =
        response && 'error' in response ? response.error.code : undefined;

      if (
        method === McpMethod.PromptsList ||
        method === McpMethod.PromptsGet ||
        method === McpMethod.ElicitationCreate
      ) {
        expect(code, method).toBe(JsonRpcErrorCode.MethodNotFound);
      } else {
        expect(code, method).not.toBe(JsonRpcErrorCode.MethodNotFound);
      }
    }
  });
});
