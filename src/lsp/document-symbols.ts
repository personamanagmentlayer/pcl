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
} from 'vscode-languageserver/node';

import { DocumentManager } from './document-manager';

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
      if (!docInfo?.analysis?.symbols) {
        return null;
      }

      const symbols: DocumentSymbol[] = [];
      const symbolsMap: any = docInfo.analysis.symbols;

      for (const [name, symbol] of Object.entries<any>(symbolsMap)) {
        if (symbol && symbol.location) {
          const line = symbol.location.line - 1;
          const character = symbol.location.column - 1;

          symbols.push({
            name,
            kind: this.getSymbolKind(symbol.kind, symbol.mutable),
            range: {
              start: { line, character },
              end: { line, character: character + name.length },
            },
            selectionRange: {
              start: { line, character },
              end: { line, character: character + name.length },
            },
            detail: symbol.kind,
          });
        }
      }

      return symbols.length > 0 ? symbols : null;
    } catch (error) {
      this.connection.console.error(
        `Error providing document symbols: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }

  /** Get LSP symbol kind from PCL symbol kind. See {@link symbolKindFor}. */
  private getSymbolKind(kind: string, mutable?: boolean): SymbolKind {
    return symbolKindFor(kind, mutable);
  }
}
