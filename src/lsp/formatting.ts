/**
 * PCL Language Server - Formatting Provider
 *
 * Provides code formatting functionality
 */

import {
  Connection,
  DocumentFormattingParams,
  DocumentRangeFormattingParams,
  FormattingOptions,
  TextEdit,
} from 'vscode-languageserver/node.js';

import { DocumentManager } from './document-manager';

/** One line's indentation, in and out, so a range can resume mid-document. */
interface IndentedLines {
  readonly lines: readonly string[];
  readonly endIndentLevel: number;
}

/**
 * Formatting provider handles textDocument/formatting requests
 */
export class FormattingProvider {
  constructor(
    private connection: Connection,
    private documentManager: DocumentManager
  ) {}

  /**
   * Provide document formatting
   */
  async provideFormatting(
    params: DocumentFormattingParams
  ): Promise<TextEdit[] | null> {
    const uri = params.textDocument.uri;

    try {
      const document = this.documentManager.getDocument(uri);
      if (!document) {
        return null;
      }

      const text = document.getText();
      const { lines } = this.indentLines(text.split('\n'), 0, params.options);
      const formatted = lines.join('\n');

      if (formatted === text) {
        return null; // No changes
      }

      // Return single edit that replaces entire document
      return [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: document.lineCount, character: 0 },
          },
          newText: formatted,
        },
      ];
    } catch (error) {
      this.connection.console.error(
        `Error formatting document: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }

  /**
   * Provide formatting for a selected range (`textDocument/rangeFormatting`).
   *
   * `documentRangeFormattingProvider: true` was advertised in
   * `capabilities.ts` with no handler registered for it — an editor's
   * "format selection" sent `-32601 method not handled`. The indenter is
   * line-based and stateless between lines except for the running brace
   * depth, so the fix is to replay it from the top of the document to learn
   * the depth the selection starts at, then format only the selection's own
   * lines (extended to whole lines, since the indenter works a line at a
   * time) from that depth — never touching anything outside the range.
   */
  async provideRangeFormatting(
    params: DocumentRangeFormattingParams
  ): Promise<TextEdit[] | null> {
    const uri = params.textDocument.uri;

    try {
      const document = this.documentManager.getDocument(uri);
      if (!document) {
        return null;
      }

      const allLines = document.getText().split('\n');
      const startLine = params.range.start.line;
      const endLine = Math.min(params.range.end.line, allLines.length - 1);
      if (startLine > endLine) return null;

      const { endIndentLevel: entryIndent } = this.indentLines(
        allLines.slice(0, startLine),
        0,
        params.options
      );
      const selected = allLines.slice(startLine, endLine + 1);
      const { lines: formattedSelection } = this.indentLines(
        selected,
        entryIndent,
        params.options
      );

      if (formattedSelection.join('\n') === selected.join('\n')) {
        return null; // No changes within the selection
      }

      return [
        {
          range: {
            start: { line: startLine, character: 0 },
            end: { line: endLine, character: allLines[endLine]!.length },
          },
          newText: formattedSelection.join('\n'),
        },
      ];
    } catch (error) {
      this.connection.console.error(
        `Error formatting range: ${error instanceof Error ? error.message : String(error)}`
      );
      return null;
    }
  }

  /**
   * Re-indents `lines`, entering at `indentLevel` and reporting the level it
   * leaves at — so a caller can resume formatting partway through a
   * document at the depth the lines before it actually reached.
   */
  private indentLines(
    lines: readonly string[],
    indentLevel: number,
    options: FormattingOptions
  ): IndentedLines {
    const formatted: string[] = [];
    const indentString = options.insertSpaces
      ? ' '.repeat(options.tabSize || 2)
      : '\t';

    for (const line of lines) {
      const trimmed = line.trim();

      // Skip empty lines
      if (!trimmed) {
        formatted.push('');
        continue;
      }

      // Decrease indent for closing braces
      if (trimmed.startsWith('}')) {
        indentLevel = Math.max(0, indentLevel - 1);
      }

      // Add indentation
      const indented = indentString.repeat(indentLevel) + trimmed;
      formatted.push(indented);

      // Increase indent after opening braces
      if (trimmed.endsWith('{')) {
        indentLevel++;
      }
    }

    return { lines: formatted, endIndentLevel: indentLevel };
  }
}
