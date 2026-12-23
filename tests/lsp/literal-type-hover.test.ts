/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP — hover shows a literal type as written
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The hover formatter read a union's members under `types`, a field the
 * analyzer's `UnionType` does not have (its field is `members`), and printed
 * the bare word `union` for every union. With literal types, the alias
 * `type Status = "success" | "failure"` must hover as exactly that.
 */

import type { Connection } from 'vscode-languageserver/node';
import { DocumentManager } from '../../src/lsp/document-manager';
import { HoverProvider } from '../../src/lsp/hover';

type Handler = (params: unknown) => unknown;

function fakeConnection() {
  const handlers = new Map<string, Handler>();
  const connection = new Proxy(
    {},
    {
      get: (_target, key) => {
        if (key === 'console') {
          return {
            log: () => {},
            error: () => {},
            warn: () => {},
            info: () => {},
          };
        }
        return (handler: Handler) => {
          handlers.set(String(key), handler);
          return { dispose: () => {} };
        };
      },
    }
  ) as unknown as Connection;
  const fire = async (name: string, params: unknown) => {
    await handlers.get(name)?.(params);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  return { connection, fire };
}

describe('hover on a literal type alias', () => {
  it('prints the literal set', async () => {
    const { connection, fire } = fakeConnection();
    const manager = new DocumentManager(connection);
    const uri = 'file:///literal.pcl';
    const text =
      'type Status = "success" | "failure"\npersona A { intent: "a" }\n';
    await fire('onDidOpenTextDocument', {
      textDocument: { uri, languageId: 'pcl', version: 1, text },
    });

    const hover = await new HoverProvider(connection, manager).provideHover({
      textDocument: { uri },
      position: { line: 0, character: 6 },
    });
    const value = (hover?.contents as { value: string } | undefined)?.value;
    expect(value).toContain('Type: `"success" | "failure"`');
  });
});
