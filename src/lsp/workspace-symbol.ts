/**
 * PCL Language Server — workspace symbol search
 *
 * `workspaceSymbolProvider: true` was advertised in `capabilities.ts` with
 * no handler registered for it — Ctrl+T / Cmd+T sent `workspace/symbol` and
 * got `-32601 method not handled`.
 *
 * The server keeps no persistent index of files the editor has not opened —
 * `textDocument/references` and rename have the same scope limit, stated in
 * their own providers — so this searches the symbols of every currently
 * open document, the same source `textDocument/documentSymbol` reads
 * through `indexSymbols`. Opening the files a search should reach is a
 * workspace-enumeration feature this server does not have; what it does
 * have, it now answers from.
 */

import {
  Connection,
  SymbolInformation,
  WorkspaceSymbolParams,
} from 'vscode-languageserver/node.js';

import { DocumentManager } from './document-manager';
import { symbolKindFor } from './document-symbols';
import { indexSymbols } from './symbol-index';

/**
 * Workspace symbol provider handles workspace/symbol requests
 */
export class WorkspaceSymbolProvider {
  constructor(
    private connection: Connection,
    private documentManager: DocumentManager
  ) {}

  async provideWorkspaceSymbols(
    params: WorkspaceSymbolParams
  ): Promise<SymbolInformation[] | null> {
    try {
      const query = params.query.toLowerCase();
      const results: SymbolInformation[] = [];

      for (const document of this.documentManager.getAllDocuments()) {
        const docInfo = this.documentManager.getDocumentInfo(document.uri);
        for (const entry of indexSymbols(docInfo?.analysis)) {
          if (query !== '' && !entry.name.toLowerCase().includes(query)) {
            continue;
          }

          const range = {
            start: { line: entry.line, character: entry.character },
            end: {
              line: entry.line,
              character: entry.character + entry.name.length,
            },
          };

          results.push({
            name: entry.name,
            kind: symbolKindFor(entry.kind, entry.mutable),
            location: { uri: document.uri, range },
          });
        }
      }

      return results.length > 0 ? results : null;
    } catch (error) {
      this.connection.console.error(
        `Error providing workspace symbols: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }
}
