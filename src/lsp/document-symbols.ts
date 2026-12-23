/**
 * PCL Language Server - Document Symbols Provider
 *
 * Provides document outline/symbols functionality
 */

import {
  Connection,
  DocumentSymbol,
  DocumentSymbolParams,
  SymbolKind,
} from 'vscode-languageserver/node.js';

import { DocumentManager } from './document-manager';
import { indexSymbols } from './symbol-index';

/**
 * The outline icon for one analyzer symbol kind.
 *
 * Exported as a function rather than kept private, so the mapping can be
 * asserted against `SymbolKind` itself (`tests/lsp/language-surface.test.ts`).
 * A kind without a case falls through to `Variable`, which is how `interface`,
 * `enum`, `function` and `module` declarations all showed under the wrong icon
 * until 2026-10-04 — and the `const` case that used to be here was **dead**:
 * the analyzer names that kind `variable` and carries `mutable: false` for a
 * `const`, which is what the second parameter reads.
 */
export function symbolKindFor(kind: string, mutable?: boolean): SymbolKind {
  switch (kind?.toLowerCase()) {
    case 'persona':
      return SymbolKind.Class;
    case 'team':
      return SymbolKind.Module;
    case 'workflow':
      return SymbolKind.Function;
    case 'skill':
      return SymbolKind.Interface;
    case 'interface':
      return SymbolKind.Interface;
    case 'capability':
      // An action, so a Method rather than a Class: a capability is something
      // a persona may call, not something it is.
      return SymbolKind.Method;
    case 'enum':
      return SymbolKind.Enum;
    case 'function':
      return SymbolKind.Function;
    case 'module':
      return SymbolKind.Namespace;
    case 'type':
      return SymbolKind.TypeParameter;
    case 'parameter':
      return SymbolKind.Variable;
    case 'variable':
      return mutable === false ? SymbolKind.Constant : SymbolKind.Variable;
    // A named value (ADR-042): never reassigned.
    case 'constant':
      return SymbolKind.Constant;
    default:
      return SymbolKind.Variable;
  }
}

/**
 * Document symbols provider handles textDocument/documentSymbol requests
 */
export class DocumentSymbolsProvider {
  constructor(
    private connection: Connection,
    private documentManager: DocumentManager
  ) {}

  /**
   * Provide document symbols
   */
  async provideDocumentSymbols(
    params: DocumentSymbolParams
  ): Promise<DocumentSymbol[] | null> {
    const uri = params.textDocument.uri;

    try {
      const docInfo = this.documentManager.getDocumentInfo(uri);

      // `Object.entries(analysis.symbols)` used to be the source here, and it
      // yielded the SymbolTable's two scope fields rather than any symbol; each
      // lacked the `location` this read, so the outline was **always** empty.
      // `symbol-index.ts` records the measurement.
      const symbols: DocumentSymbol[] = indexSymbols(docInfo?.analysis).map(
        (entry) => {
          const range = {
            start: { line: entry.line, character: entry.character },
            end: {
              line: entry.line,
              character: entry.character + entry.name.length,
            },
          };

          return {
            name: entry.name,
            kind: symbolKindFor(entry.kind, entry.mutable),
            range,
            selectionRange: range,
            detail: entry.kind,
          };
        }
      );

      return symbols.length > 0 ? symbols : null;
    } catch (error) {
      this.connection.console.error(
        `Error providing document symbols: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }
}
