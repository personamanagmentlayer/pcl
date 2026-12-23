/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor resolves `import` as `pcl check` does (ADR-037 D9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The language server analyses an open document with the CLI's loader, on the
 * editor's text: an imported file that is open is read from its buffer, an
 * error in an imported file is published against that file, and a change to
 * an imported file — typed in its buffer, or saved on disk while it is
 * closed — re-analyses the documents that import it.
 *
 * Driven through the protocol notifications the client sends, not through the
 * manager's internals.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Connection } from 'vscode-languageserver/node';
import { DocumentManager } from '../../src/lsp/document-manager';

type Handler = (params: unknown) => unknown;

/** A connection that records the handlers the server registers. */
function fakeConnection(): {
  connection: Connection;
  fire: (name: string, params: unknown) => Promise<void>;
} {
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
  return {
    connection,
    fire: async (name, params) => {
      await handlers.get(name)?.(params);
      // The document events run their analysis asynchronously.
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-lsp-import-'));
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

const LIB = 'export persona Critic { intent: "Criticise" }\n';
const MAIN =
  'import { Critic } from "./lib.pcl"\nteam T { members: [Critic] }\n';

function setUp() {
  writeFileSync(join(project, 'lib.pcl'), LIB);
  writeFileSync(join(project, 'main.pcl'), MAIN);
  const { connection, fire } = fakeConnection();
  const manager = new DocumentManager(connection);
  const published: string[] = [];
  manager.onDiagnosticsNeeded((uri) => published.push(uri));
  const uri = (name: string) => pathToFileURL(join(project, name)).href;
  const open = (name: string, text: string) =>
    fire('onDidOpenTextDocument', {
      textDocument: { uri: uri(name), languageId: 'pcl', version: 1, text },
    });
  const edit = (name: string, text: string, version: number) =>
    fire('onDidChangeTextDocument', {
      textDocument: { uri: uri(name), version },
      contentChanges: [{ text }],
    });
  const codes = (name: string) =>
    (manager.getDocumentInfo(uri(name))?.analysis?.errors ?? []).map(
      (error) => error.code
    );
  return { manager, published, uri, open, edit, codes, fire };
}

describe('the LSP resolves imports', () => {
  it('types an imported member, as pcl check does', async () => {
    const { open, codes } = setUp();
    await open('main.pcl', MAIN);
    expect(codes('main.pcl')).toEqual([]);
  });

  it('publishes an error of a closed imported file against that file', async () => {
    const { open, codes, manager, published, uri } = setUp();
    writeFileSync(
      join(project, 'lib.pcl'),
      LIB + 'team Broken { members: [Ghost] }\n'
    );
    await open('main.pcl', MAIN);

    expect(codes('main.pcl')).toEqual(['E_SEMANTIC_116']);
    expect(published).toContain(uri('lib.pcl'));
    expect(
      manager.getImportedDiagnostics(uri('lib.pcl'))?.errors.map((e) => e.code)
    ).toEqual(['E_TYPE_002']);
  });

  it('reads an open imported file from its buffer, and re-analyses its importers', async () => {
    const { open, edit, codes } = setUp();
    await open('lib.pcl', LIB);
    await open('main.pcl', MAIN);
    expect(codes('main.pcl')).toEqual([]);

    // Unsaved: the disk still exports Critic, the buffer no longer does.
    await edit('lib.pcl', 'persona Critic { intent: "Criticise" }\n', 2);
    expect(codes('main.pcl')).toEqual(['E_SEMANTIC_113']);
  });

  it('re-analyses importers when a closed imported file changes on disk', async () => {
    const { open, codes, fire, uri } = setUp();
    await open('main.pcl', MAIN);
    expect(codes('main.pcl')).toEqual([]);

    writeFileSync(join(project, 'lib.pcl'), 'persona Critic { intent: "c" }\n');
    await fire('onDidChangeWatchedFiles', {
      changes: [{ uri: uri('lib.pcl'), type: 2 }],
    });
    expect(codes('main.pcl')).toEqual(['E_SEMANTIC_113']);
  });
});
