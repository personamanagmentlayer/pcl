/**
 * PCL Language Server
 *
 * Main entry point for the LSP server
 *
 * @shebang #!/usr/bin/env node
 */

import { argv } from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  InitializeParams,
  InitializeResult,
  SemanticTokens,
  SemanticTokensDelta,
  SemanticTokensDeltaParams,
  SemanticTokensParams,
  SemanticTokensRangeParams,
} from 'vscode-languageserver/node.js';

import { getServerCapabilities } from './capabilities';
import { CodeActionProvider } from './code-actions';
import { CompletionProvider } from './completion';
import { createLSPConnection } from './connection';
import { DefinitionProvider } from './definition';
import { DiagnosticsProvider } from './diagnostics';
import { DocumentManager } from './document-manager';
import { DocumentSymbolsProvider } from './document-symbols';
import { FormattingProvider } from './formatting';
import { HoverProvider } from './hover';
import { ReferencesProvider } from './references';
import { RenameProvider } from './rename';
import { SemanticTokensProvider } from './semantic-tokens';
import { ServerConfig } from './types';
import { packageVersion } from '../package-version.js';

/**
 * PCL Language Server
 */
export class PCLLanguageServer {
  private readonly config: ServerConfig = {
    trace: false,
    maxCachedDocuments: 100,
    diagnosticsDebounce: 300,
  };

  private readonly documentManager: DocumentManager;
  private readonly diagnosticsProvider: DiagnosticsProvider;
  private readonly completionProvider: CompletionProvider;
  private readonly hoverProvider: HoverProvider;
  private readonly definitionProvider: DefinitionProvider;
  private readonly referencesProvider: ReferencesProvider;
  private readonly documentSymbolsProvider: DocumentSymbolsProvider;
  private readonly formattingProvider: FormattingProvider;
  private readonly codeActionProvider: CodeActionProvider;
  private readonly renameProvider: RenameProvider;
  private readonly semanticTokensProvider: SemanticTokensProvider;

  constructor(private readonly connection = createLSPConnection()) {
    this.documentManager = new DocumentManager(
      this.connection,
      this.config.maxCachedDocuments
    );

    this.diagnosticsProvider = new DiagnosticsProvider(
      this.connection,
      this.documentManager,
      this.config.diagnosticsDebounce
    );

    this.completionProvider = new CompletionProvider(
      this.connection,
      this.documentManager
    );

    this.hoverProvider = new HoverProvider(
      this.connection,
      this.documentManager
    );

    this.definitionProvider = new DefinitionProvider(
      this.connection,
      this.documentManager
    );

    this.referencesProvider = new ReferencesProvider(
      this.connection,
      this.documentManager
    );

    this.documentSymbolsProvider = new DocumentSymbolsProvider(
      this.connection,
      this.documentManager
    );

    this.formattingProvider = new FormattingProvider(
      this.connection,
      this.documentManager
    );

    this.codeActionProvider = new CodeActionProvider((uri) =>
      this.documentManager.getDocument(uri)?.getText()
    );

    this.renameProvider = new RenameProvider();
    this.semanticTokensProvider = new SemanticTokensProvider();

    // Set up diagnostics callback
    this.documentManager.onDiagnosticsNeeded((uri) => {
      this.diagnosticsProvider.publishDiagnostics(uri);
    });

    // The semantic tokens builder is per-document state (needed for
    // deltas); release it once the editor closes the document.
    this.documentManager.onDocumentClosed((uri) => {
      this.semanticTokensProvider.dispose(uri);
    });

    this.setupHandlers();
  }

  /**
   * Set up LSP request/notification handlers
   */
  private setupHandlers(): void {
    // Initialize
    this.connection.onInitialize(this.onInitialize.bind(this));

    // Initialized
    this.connection.onInitialized(this.onInitialized.bind(this));

    // Completion
    this.connection.onCompletion(
      this.completionProvider.provideCompletions.bind(this.completionProvider)
    );

    // Hover
    this.connection.onHover(
      this.hoverProvider.provideHover.bind(this.hoverProvider)
    );

    // Definition
    this.connection.onDefinition(
      this.definitionProvider.provideDefinition.bind(this.definitionProvider)
    );

    // References
    this.connection.onReferences(
      this.referencesProvider.provideReferences.bind(this.referencesProvider)
    );

    // Document Symbols
    this.connection.onDocumentSymbol(
      this.documentSymbolsProvider.provideDocumentSymbols.bind(
        this.documentSymbolsProvider
      )
    );

    // Formatting
    this.connection.onDocumentFormatting(
      this.formattingProvider.provideFormatting.bind(this.formattingProvider)
    );

    // Code Actions
    this.connection.onCodeAction(async (params) => {
      return this.codeActionProvider.provideCodeActions(params);
    });

    // Prepare Rename
    this.connection.onPrepareRename(async (params) => {
      const document = this.documentManager.getDocument(
        params.textDocument.uri
      );
      if (!document) return null;
      return this.renameProvider.prepareRename(params, document.getText());
    });

    // Rename
    this.connection.onRenameRequest(async (params) => {
      const document = this.documentManager.getDocument(
        params.textDocument.uri
      );
      if (!document) return null;

      // Get all workspace files (simplified - would use workspace folders in real implementation)
      const workspaceFiles = new Map<string, string>();
      // NOTE: Workspace file enumeration not yet implemented
      // Future: Use workspace folders API to gather all PCL files

      return this.renameProvider.rename(
        params,
        document.getText(),
        workspaceFiles
      );
    });

    // Semantic tokens
    this.connection.languages.semanticTokens.on((params) =>
      this.onSemanticTokensFull(params)
    );
    this.connection.languages.semanticTokens.onDelta((params) =>
      this.onSemanticTokensDelta(params)
    );
    this.connection.languages.semanticTokens.onRange((params) =>
      this.onSemanticTokensRange(params)
    );

    // Shutdown
    this.connection.onShutdown(this.onShutdown.bind(this));

    // Exit
    this.connection.onExit(this.onExit.bind(this));
  }

  /**
   * Handle initialize request
   */
  private onInitialize(params: InitializeParams): InitializeResult {
    this.connection.console.info('PCL Language Server initializing...');

    // Log client info
    if (params.clientInfo) {
      this.connection.console.info(
        `Client: ${params.clientInfo.name} ${params.clientInfo.version || ''}`
      );
    }

    // Log workspace folders
    if (params.workspaceFolders) {
      this.connection.console.info(
        `Workspace folders: ${params.workspaceFolders.length}`
      );
    }

    // Get capabilities
    const capabilities = getServerCapabilities();

    return {
      capabilities,
      serverInfo: {
        name: 'PCL Language Server',
        version: packageVersion(),
      },
    };
  }

  /**
   * Handle initialized notification
   */
  private onInitialized(): void {
    this.connection.console.info(
      'PCL Language Server initialized successfully'
    );

    // Log cache configuration
    const stats = this.documentManager.getCacheStats();
    this.connection.console.info(
      `Document cache: ${stats.size}/${stats.maxSize} documents`
    );
  }

  /**
   * Handle `textDocument/semanticTokens/full`
   */
  private onSemanticTokensFull(params: SemanticTokensParams): SemanticTokens {
    const uri = params.textDocument.uri;
    return this.semanticTokensProvider.provideFull(
      uri,
      this.documentManager.getDocumentInfo(uri)?.ast
    );
  }

  /**
   * Handle `textDocument/semanticTokens/full/delta`
   */
  private onSemanticTokensDelta(
    params: SemanticTokensDeltaParams
  ): SemanticTokens | SemanticTokensDelta {
    const uri = params.textDocument.uri;
    return this.semanticTokensProvider.provideDelta(
      uri,
      params.previousResultId,
      this.documentManager.getDocumentInfo(uri)?.ast
    );
  }

  /**
   * Handle `textDocument/semanticTokens/range`
   */
  private onSemanticTokensRange(
    params: SemanticTokensRangeParams
  ): SemanticTokens {
    const uri = params.textDocument.uri;
    return this.semanticTokensProvider.provideRange(
      params.range,
      this.documentManager.getDocumentInfo(uri)?.ast
    );
  }

  /**
   * Handle shutdown request
   */
  private onShutdown(): void {
    this.connection.console.info('PCL Language Server shutting down...');
    // Clean up timers
    this.diagnosticsProvider.dispose();
  }

  /**
   * Handle exit notification
   */
  private onExit(): void {
    this.connection.console.info('PCL Language Server exited');
    process.exit(0);
  }

  /**
   * Get document manager
   */
  getDocumentManager(): DocumentManager {
    return this.documentManager;
  }

  /**
   * Get diagnostics provider
   */
  getDiagnosticsProvider(): DiagnosticsProvider {
    return this.diagnosticsProvider;
  }

  /**
   * Get completion provider
   */
  getCompletionProvider(): CompletionProvider {
    return this.completionProvider;
  }

  /**
   * Get hover provider
   */
  getHoverProvider(): HoverProvider {
    return this.hoverProvider;
  }

  /**
   * Start the language server
   */
  start(): void {
    this.connection.console.info('Starting PCL Language Server...');
    this.connection.listen();
  }
}

/**
 * Start the server when this file is the process entry point.
 *
 * This was `if (require.main === module)`. Neither name exists in an ES
 * module, and the package is `"type": "module"` built `--format esm` only:
 * esbuild rewrites `require` to its shim but leaves `module` alone, so the
 * built file evaluated to `ReferenceError: module is not defined` — measured
 * 2026-10-10, at `dist/lsp/server.js:3230`. That throws while the module is
 * being evaluated, so the `pcl-lsp` binary could not start **and** importing
 * `src/lsp/index.ts` (which re-exports `PCLLanguageServer` from here) crashed
 * with it. Vitest's CJS shims hid both.
 *
 * `argv[1]` is absent when the module is imported by something else, which is
 * every test and every library consumer.
 */
const entryPoint = argv[1] ? pathToFileURL(argv[1]).href : null;
if (entryPoint !== null && import.meta.url === entryPoint) {
  const server = new PCLLanguageServer();
  server.start();
}
