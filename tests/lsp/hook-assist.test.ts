/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP — lifecycle hooks: hover and completion after `@` (ADR-027)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Both are built from the hook matrix of `src/types`, so the editor cannot
 * propose a hook the analyzer refuses on that entity (E_SEMANTIC_076), nor
 * describe a payload the analyzer does not check.
 */

import type { Connection } from 'vscode-languageserver/node';
import { CompletionProvider } from '../../src/lsp/completion';
import { DocumentManager } from '../../src/lsp/document-manager';
import { HoverProvider } from '../../src/lsp/hover';
import { HOOK_ENTITIES, HOOK_TYPES } from '../../src/types';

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

async function open(text: string) {
  const { connection, fire } = fakeConnection();
  const manager = new DocumentManager(connection);
  const uri = 'file:///hooks.pcl';
  await fire('onDidOpenTextDocument', {
    textDocument: { uri, languageId: 'pcl', version: 1, text },
  });
  return { connection, manager, uri };
}

function cursorAfter(text: string, needle: string) {
  const before = text
    .slice(0, text.indexOf(needle) + needle.length)
    .split('\n');
  return {
    line: before.length - 1,
    character: before[before.length - 1]!.length,
  };
}

describe('completion after @', () => {
  it.each(['persona', 'team', 'workflow'] as const)(
    'in a %s body proposes exactly the hooks that fire on it',
    async (entity) => {
      const header =
        entity === 'persona' ? 'persona Child extends Base' : `${entity} X`;
      const text = `${header} {\n  @`;
      const { connection, manager, uri } = await open(text);
      const items = await new CompletionProvider(
        connection,
        manager
      ).provideCompletions({
        textDocument: { uri },
        position: cursorAfter(text, '@'),
      });
      expect(items.map((item) => item.label).sort()).toEqual(
        HOOK_TYPES.filter((hook) => HOOK_ENTITIES[hook].includes(entity)).sort()
      );
      expect(items[0]!.insertText).toMatch(/^\w+\(\$1\)$/);
    }
  );
});

describe('hover on a hook', () => {
  it('names the payload the capability must accept, and the timing', async () => {
    const text = 'persona P {\n  intent: "p"\n  @onMessage(said)\n}\n';
    const { connection, manager, uri } = await open(text);
    const hover = await new HoverProvider(connection, manager).provideHover({
      textDocument: { uri },
      position: cursorAfter(text, '@onM'),
    });
    const value = (hover?.contents as { value: string } | undefined)?.value;
    expect(value).toContain('**@onMessage(capability)**');
    expect(value).toContain('`{ persona: String, content: String }`');
    expect(value).toContain('**before**');
  });

  it('says nothing of the same word without @', async () => {
    const text = 'persona P {\n  intent: "onMessage"\n}\n';
    const { connection, manager, uri } = await open(text);
    const hover = await new HoverProvider(connection, manager).provideHover({
      textDocument: { uri },
      position: cursorAfter(text, '"onM'),
    });
    const value =
      (hover?.contents as { value: string } | undefined)?.value ?? '';
    expect(value).not.toContain('lifecycle hook');
  });
});
