/**
 * PCL Language Server - Document Manager
 *
 * Manages document lifecycle and synchronization
 */

import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  Connection,
  TextDocumentChangeEvent,
  TextDocuments,
} from 'vscode-languageserver/node.js';

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadProgramFile } from '../loader/program-loader';
import { parse } from '../parser';
import { analyze } from '../semantic';
import type { PCLError } from '../types';
import { DocumentCache } from './document-cache';
import { DocumentInfo } from './types';

/**
 * Document manager handles document lifecycle and parsing
 */
export class DocumentManager {
  private documents: TextDocuments<TextDocument>;
  private cache: DocumentCache;
  private diagnosticsCallback?: (uri: string) => void;
  private documentClosedCallback?: (uri: string) => void;
  /**
   * For each analysed document, the real paths of the files it imports,
   * transitively (ADR-037 D9): a change to one of them re-analyses it.
   */
  private readonly closures = new Map<string, ReadonlySet<string>>();
  /**
   * Diagnostics of files an open document imports and that are not open
   * themselves, by URI: an error in a library file is shown in that file.
   */
  private readonly importedDiagnostics = new Map<
    string,
    {
      readonly errors: readonly PCLError[];
      readonly warnings: readonly PCLError[];
    }
  >();

  constructor(
    private connection: Connection,
    maxCachedDocuments: number = 100
  ) {
    this.cache = new DocumentCache(maxCachedDocuments);
    this.documents = new TextDocuments(TextDocument);
    this.setupHandlers();
  }

  /**
   * Set callback for diagnostics updates
   */
  onDiagnosticsNeeded(callback: (uri: string) => void): void {
    this.diagnosticsCallback = callback;
  }

  /**
   * Notified once a document closes, after its cache entry is dropped.
   * Providers that keep their own per-document state (the semantic tokens
   * builder, which must outlive a single request to answer deltas) use this
   * to release it — otherwise it would outlive the editor's session with
   * the document.
   */
  onDocumentClosed(callback: (uri: string) => void): void {
    this.documentClosedCallback = callback;
  }

  /**
   * Set up document event handlers
   */
  private setupHandlers(): void {
    // A `.pcl` changed on disk, open or not (the client watches `**/*.pcl`):
    // the documents that import it are re-analysed (ADR-037 D9).
    this.connection.onDidChangeWatchedFiles(async (params) => {
      for (const change of params.changes) {
        this.importedDiagnostics.delete(change.uri);
        await this.reanalyseDependents(realPathOf(change.uri));
      }
    });

    // Document opened
    this.documents.onDidOpen((event) => {
      this.connection.console.log(`Document opened: ${event.document.uri}`);
      this.onDocumentOpen(event);
    });

    // Document changed
    this.documents.onDidChangeContent((event) => {
      this.connection.console.log(`Document changed: ${event.document.uri}`);
      this.onDocumentChange(event);
    });

    // Document saved
    this.documents.onDidSave((event) => {
      this.connection.console.log(`Document saved: ${event.document.uri}`);
      this.onDocumentSave(event);
    });

    // Document closed
    this.documents.onDidClose((event) => {
      this.connection.console.log(`Document closed: ${event.document.uri}`);
      this.onDocumentClose(event);
    });

    // Listen to document notifications
    this.documents.listen(this.connection);
  }

  /**
   * Handle document open
   */
  private async onDocumentOpen(
    event: TextDocumentChangeEvent<TextDocument>
  ): Promise<void> {
    await this.parseAndAnalyze(event.document);
  }

  /**
   * Handle document change
   */
  private async onDocumentChange(
    event: TextDocumentChangeEvent<TextDocument>
  ): Promise<void> {
    await this.parseAndAnalyze(event.document);
    await this.reanalyseDependents(realPathOf(event.document.uri));
  }

  /**
   * Re-analyses every open document whose imports reach `file` (ADR-037 D9):
   * an edit to a library, open or on disk, is seen by its importers.
   */
  async reanalyseDependents(file: string | null): Promise<void> {
    if (file === null) return;
    for (const document of this.documents.all()) {
      if (this.closures.get(document.uri)?.has(file)) {
        await this.parseAndAnalyze(document);
      }
    }
  }

  /** Diagnostics of a file that is not open, found through an import. */
  getImportedDiagnostics(uri: string):
    | {
        readonly errors: readonly PCLError[];
        readonly warnings: readonly PCLError[];
      }
    | undefined {
    return this.importedDiagnostics.get(uri);
  }

  /**
   * Handle document save
   */
  private async onDocumentSave(
    event: TextDocumentChangeEvent<TextDocument>
  ): Promise<void> {
    // Re-parse on save to ensure cache is up to date
    await this.parseAndAnalyze(event.document);
  }

  /**
   * Handle document close
   */
  private onDocumentClose(event: TextDocumentChangeEvent<TextDocument>): void {
    // Remove from cache
    this.cache.delete(event.document.uri);
    this.closures.delete(event.document.uri);
    this.documentClosedCallback?.(event.document.uri);
  }

  /**
   * Parse and analyze a document
   */
  private async parseAndAnalyze(document: TextDocument): Promise<void> {
    const uri = document.uri;
    const text = document.getText();

    try {
      // Parse the document
      const parseResult = parse(text, {
        source: uri,
      });

      const docInfo: DocumentInfo = {
        document,
        timestamp: Date.now(),
      };

      if (parseResult.ok) {
        docInfo.ast = parseResult.value.program;
        // `parse()` answers ok **with** its diagnostics; they are carried so
        // the diagnostics provider can publish them. Dropping them here is
        // what left `persona {{{` unmarked in the editor.
        docInfo.parseErrors = parseResult.value.errors;
        docInfo.parseWarnings = parseResult.value.warnings;

        // `pcl check`'s loader, on the editor's text (ADR-037 D9): imports
        // resolved from the file's directory, each imported file analysed
        // for itself, and an open buffer read instead of the disk. The
        // project the document sits in implements its `fn`, exactly as
        // `pcl check` asks it (ADR-026 D5) — or the editor and the command
        // line would disagree about the same file. A document with no local
        // path has no project and nothing to import from: it is analysed
        // alone, its `fn` and `import` refused — what `pcl check` would say
        // once it is saved outside a project.
        if (parseResult.value.errors.length === 0) {
          this.analyse(uri, text, parseResult.value.warnings.length, docInfo);
        }
      } else {
        docInfo.parseErrors = parseResult.error;
      }

      // Update cache
      this.cache.set(uri, docInfo);

      this.connection.console.log(
        `Parsed document: ${uri} (AST: ${docInfo.ast ? 'OK' : 'FAIL'}, Analysis: ${docInfo.analysis ? 'OK' : 'FAIL'})`
      );

      // Trigger diagnostics update
      if (this.diagnosticsCallback) {
        this.diagnosticsCallback(uri);
      }
    } catch (error) {
      this.connection.console.error(
        `Error parsing document ${uri}: ${error instanceof Error ? error.message : String(error)}`
      );

      // Still trigger diagnostics to show the error
      if (this.diagnosticsCallback) {
        this.diagnosticsCallback(uri);
      }
    }
  }

  private analyse(
    uri: string,
    text: string,
    parseWarnings: number,
    docInfo: DocumentInfo
  ): void {
    const path = localPathOf(uri);
    if (path === null) {
      const analysisResult = analyze(docInfo.ast!, { source: uri });
      if (analysisResult.ok) docInfo.analysis = analysisResult.value;
      this.closures.set(uri, new Set());
      return;
    }

    const loaded = loadProgramFile(path, text, {
      display: path,
      read: (real) => this.openText(real),
    });
    const { entry } = loaded;
    docInfo.program = loaded.program;
    docInfo.analysis = {
      symbols: entry.symbols ?? analyzeAlone(docInfo, uri),
      errors: [...entry.errors],
      // The loader carries the parse warnings first; the editor already
      // shows them from `parseWarnings`.
      warnings: entry.warnings.slice(parseWarnings),
    };

    const imported = loaded.files.filter((file) => file !== entry);
    this.closures.set(uri, new Set(imported.map((file) => file.file)));
    for (const file of imported) {
      const importedUri = pathToFileURL(file.file).href;
      if (this.documents.get(importedUri)) continue; // open: its own analysis
      this.importedDiagnostics.set(importedUri, {
        errors: file.errors,
        warnings: file.warnings,
      });
      this.diagnosticsCallback?.(importedUri);
    }
  }

  /** The text of an open document at real path `real`, if one is open. */
  private openText(real: string): string | undefined {
    for (const document of this.documents.all()) {
      if (realPathOf(document.uri) === real) return document.getText();
    }
    return undefined;
  }

  /**
   * Get document by URI
   */
  getDocument(uri: string): TextDocument | undefined {
    return this.documents.get(uri);
  }

  /**
   * Get document info (including parsed AST and analysis)
   */
  getDocumentInfo(uri: string): DocumentInfo | undefined {
    return this.cache.get(uri);
  }

  /**
   * Get all open documents
   */
  getAllDocuments(): TextDocument[] {
    return this.documents.all();
  }

  /**
   * Check if document is cached
   */
  hasDocument(uri: string): boolean {
    return this.cache.has(uri);
  }

  /**
   * Force re-parse of a document
   */
  async refreshDocument(uri: string): Promise<void> {
    const document = this.getDocument(uri);
    if (document) {
      await this.parseAndAnalyze(document);
    }
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): { size: number; maxSize: number } {
    return this.cache.getStats();
  }

  /**
   * Clear document cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Applies `pcl.maxCachedDocuments` from the client's initialization
   * options (ADR-034), evicting immediately if the new limit is lower.
   */
  setMaxCachedDocuments(maxSize: number): void {
    this.cache.setMaxSize(maxSize);
  }
}

/**
 * The directory a document's project is looked for from, or null when the URI
 * names no local file: an unsaved buffer, another scheme, or a `file:` URL the
 * platform cannot turn into a path (`file:///x.pcl` has no drive on Windows,
 * and `fileURLToPath` throws). Null means no project — every `fn` is refused,
 * the fail-closed reading — never an exception that would leave the document
 * without any diagnostics at all.
 */
function localPathOf(uri: string): string | null {
  if (!uri.startsWith('file:')) return null;
  try {
    return resolve(fileURLToPath(uri));
  } catch {
    return null;
  }
}

/** The real path of a document's file, or its path when it is not on disk. */
function realPathOf(uri: string): string | null {
  const path = localPathOf(uri);
  if (path === null) return null;
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The symbols of a document whose project could not be used (its manifest is
 * broken, reported as itself): analysed alone, so navigation still works.
 */
function analyzeAlone(docInfo: DocumentInfo, uri: string) {
  const result = analyze(docInfo.ast!, { source: uri });
  if (!result.ok) throw new Error(`analysis of ${uri} failed`);
  return result.value.symbols;
}
