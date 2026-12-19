/**
 * PCL Language Server - Diagnostics Provider
 *
 * Provides real-time diagnostics (errors and warnings)
 */

import {
  Connection,
  Diagnostic,
  DiagnosticSeverity,
} from 'vscode-languageserver/node.js';

import { DocumentManager } from './document-manager';
import {
  convertErrorsToDiagnostics,
  createGenericDiagnostic,
} from './error-converter';

/**
 * Diagnostics provider manages diagnostic publishing
 */
export class DiagnosticsProvider {
  private diagnosticsTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private connection: Connection,
    private documentManager: DocumentManager,
    private debounceMs: number = 300
  ) {}

  /**
   * Applies `pcl.diagnosticsDebounce` from the client's initialization
   * options (ADR-034). Affects the next edit's debounce timer; a timer
   * already pending keeps the delay it was scheduled with.
   */
  setDebounceMs(debounceMs: number): void {
    this.debounceMs = debounceMs;
  }

  /**
   * Publish diagnostics for a document
   */
  async publishDiagnostics(uri: string): Promise<void> {
    // Clear existing timer for this document
    const existingTimer = this.diagnosticsTimers.get(uri);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Debounce diagnostic publishing
    const timer = setTimeout(() => {
      this.diagnosticsTimers.delete(uri);
      this.computeAndPublishDiagnostics(uri);
    }, this.debounceMs);

    this.diagnosticsTimers.set(uri, timer);
  }

  /**
   * Compute and publish diagnostics immediately (no debounce)
   */
  private async computeAndPublishDiagnostics(uri: string): Promise<void> {
    const diagnostics: Diagnostic[] = [];

    try {
      const docInfo = this.documentManager.getDocumentInfo(uri);

      if (!docInfo) {
        // Not open: a file an open document imports carries the diagnostics
        // its own analysis found (ADR-037 D9); anything else is cleared.
        const imported = this.documentManager.getImportedDiagnostics(uri);
        this.connection.sendDiagnostics({
          uri,
          diagnostics: imported
            ? [
                ...convertErrorsToDiagnostics(
                  imported.errors,
                  DiagnosticSeverity.Error
                ),
                ...convertErrorsToDiagnostics(
                  imported.warnings,
                  DiagnosticSeverity.Warning
                ),
              ]
            : [],
        });
        return;
      }

      // Parse diagnostics.
      //
      // This used to read `parseResult.error`, and only when `docInfo.ast` was
      // missing. Both conditions are unreachable in practice: the parser
      // recovers, so it answers `ok: true` with an AST **and** its diagnostics
      // in `value.errors`. The editor therefore showed nothing at all for a
      // file `pcl check` refused — the documented API trap, shipped.
      diagnostics.push(
        ...convertErrorsToDiagnostics(
          docInfo.parseErrors ?? [],
          DiagnosticSeverity.Error
        ),
        ...convertErrorsToDiagnostics(
          docInfo.parseWarnings ?? [],
          DiagnosticSeverity.Warning
        )
      );

      // Semantic diagnostics. Severity comes from which array the diagnostic
      // is in, as `pcl check` prints it — a `PCLError` carries no severity.
      if (docInfo.analysis) {
        diagnostics.push(
          ...convertErrorsToDiagnostics(
            docInfo.analysis.errors,
            DiagnosticSeverity.Error
          ),
          ...convertErrorsToDiagnostics(
            docInfo.analysis.warnings,
            DiagnosticSeverity.Warning
          )
        );
      }

      // Sort diagnostics by position (line, then character)
      diagnostics.sort((a, b) => {
        if (a.range.start.line !== b.range.start.line) {
          return a.range.start.line - b.range.start.line;
        }
        return a.range.start.character - b.range.start.character;
      });

      // Publish diagnostics
      this.connection.sendDiagnostics({ uri, diagnostics });

      this.connection.console.log(
        `Published ${diagnostics.length} diagnostic(s) for ${uri}`
      );
    } catch (error) {
      this.connection.console.error(
        `Error computing diagnostics for ${uri}: ${error instanceof Error ? error.message : String(error)}`
      );

      // Publish error diagnostic
      diagnostics.push(
        createGenericDiagnostic(
          `Internal error: ${error instanceof Error ? error.message : String(error)}`,
          DiagnosticSeverity.Error
        )
      );
      this.connection.sendDiagnostics({ uri, diagnostics });
    }
  }

  /**
   * Clear diagnostics for a document
   */
  clearDiagnostics(uri: string): void {
    // Clear timer
    const timer = this.diagnosticsTimers.get(uri);
    if (timer) {
      clearTimeout(timer);
      this.diagnosticsTimers.delete(uri);
    }

    // Clear diagnostics
    this.connection.sendDiagnostics({ uri, diagnostics: [] });
  }

  /**
   * Refresh diagnostics for all open documents
   */
  async refreshAll(): Promise<void> {
    const documents = this.documentManager.getAllDocuments();
    for (const document of documents) {
      await this.publishDiagnostics(document.uri);
    }
  }

  /**
   * Clear all diagnostic timers
   */
  dispose(): void {
    for (const timer of this.diagnosticsTimers.values()) {
      clearTimeout(timer);
    }
    this.diagnosticsTimers.clear();
  }
}
