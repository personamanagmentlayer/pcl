/**
 * ═══════════════════════════════════════════════════════════════════════════
 * An in-memory LSP client, speaking the real protocol to the real server
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every provider in `src/lsp` had been tested only through a hand-made mock
 * document manager, and five of them — definition, document symbols, hover,
 * diagnostics, formatting — were never loaded at all. A mock cannot catch the
 * defect that mattered: those providers read `analysis.symbols` as a record,
 * and the real analyzer hands them a `SymbolTable` instance.
 *
 * So the harness is the real thing: `PCLLanguageServer` over a pair of
 * `PassThrough` streams, driven by a real protocol client. No port is bound,
 * no process is spawned, nothing is mocked, and the responses asserted are the
 * ones an editor receives.
 *
 * `exit` is never sent: the server's exit handler calls `process.exit(0)`.
 */

import { PassThrough } from 'node:stream';

import {
  createProtocolConnection,
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  Diagnostic,
  DocumentSymbol,
  DefinitionRequest,
  DocumentFormattingRequest,
  DocumentSymbolRequest,
  CodeAction,
  CodeActionRequest,
  Command,
  CompletionRequest,
  CompletionItem,
  CompletionResolveRequest,
  DocumentRangeFormattingRequest,
  FoldingRange,
  FoldingRangeRequest,
  Hover,
  HoverRequest,
  InitializeRequest,
  InitializedNotification,
  InitializeResult,
  Location,
  PublishDiagnosticsNotification,
  PrepareRenameRequest,
  Range,
  ReferencesRequest,
  RenameRequest,
  SemanticTokens,
  SemanticTokensDelta,
  SemanticTokensDeltaRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
  ShutdownRequest,
  StreamMessageReader,
  StreamMessageWriter,
  SymbolInformation,
  TextEdit,
  WorkspaceEdit,
  WorkspaceSymbolRequest,
  createConnection,
} from 'vscode-languageserver/node.js';

import { PCLLanguageServer } from '../../src/lsp/server';

export interface LspSession {
  readonly initializeResult: InitializeResult;
  /** Open a document and resolve once its diagnostics have been published. */
  open(uri: string, text: string): Promise<Diagnostic[]>;
  /** Replace a document's whole text and resolve on the next publish. */
  change(uri: string, text: string): Promise<Diagnostic[]>;
  close(uri: string): Promise<void>;
  completion(
    uri: string,
    line: number,
    character: number
  ): Promise<CompletionItem[]>;
  hover(uri: string, line: number, character: number): Promise<Hover | null>;
  definition(
    uri: string,
    line: number,
    character: number
  ): Promise<Location | Location[] | null>;
  references(
    uri: string,
    line: number,
    character: number
  ): Promise<Location[] | null>;
  documentSymbols(uri: string): Promise<DocumentSymbol[] | null>;
  formatting(
    uri: string,
    options?: { tabSize: number; insertSpaces: boolean }
  ): Promise<TextEdit[] | null>;
  codeActions(
    uri: string,
    range: Range,
    diagnostics?: Diagnostic[]
  ): Promise<Array<Command | CodeAction> | null>;
  prepareRename(
    uri: string,
    line: number,
    character: number
  ): Promise<{ range: Range; placeholder: string } | Range | null>;
  rename(
    uri: string,
    line: number,
    character: number,
    newName: string
  ): Promise<WorkspaceEdit | null>;
  semanticTokens(uri: string): Promise<SemanticTokens | null>;
  semanticTokensDelta(
    uri: string,
    previousResultId: string
  ): Promise<SemanticTokens | SemanticTokensDelta | null>;
  semanticTokensRange(
    uri: string,
    range: Range
  ): Promise<SemanticTokens | null>;
  rangeFormatting(
    uri: string,
    range: Range,
    options?: { tabSize: number; insertSpaces: boolean }
  ): Promise<TextEdit[] | null>;
  workspaceSymbol(query: string): Promise<SymbolInformation[] | null>;
  foldingRanges(uri: string): Promise<FoldingRange[] | null>;
  resolveCompletionItem(item: CompletionItem): Promise<CompletionItem>;
  dispose(): Promise<void>;
}

/** Start a server and a client wired to each other over memory streams. */
export async function startLspSession(): Promise<LspSession> {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();

  const serverConnection = createConnection(
    new StreamMessageReader(clientToServer),
    new StreamMessageWriter(serverToClient)
  );
  const server = new PCLLanguageServer(serverConnection);
  server.start();

  const client = createProtocolConnection(
    new StreamMessageReader(serverToClient),
    new StreamMessageWriter(clientToServer)
  );

  /** Diagnostics are published asynchronously; waiters are keyed by URI. */
  const waiters = new Map<string, Array<(d: Diagnostic[]) => void>>();

  client.onNotification(PublishDiagnosticsNotification.type, (params) => {
    const pending = waiters.get(params.uri);
    if (pending) {
      waiters.delete(params.uri);
      for (const resolve of pending) resolve(params.diagnostics);
    }
  });
  // The server logs through window/logMessage; swallow it rather than letting
  // an unhandled notification warning reach the test output.
  client.onNotification('window/logMessage', () => undefined);
  client.listen();

  const nextDiagnostics = (uri: string): Promise<Diagnostic[]> =>
    new Promise((resolve) => {
      const pending = waiters.get(uri) ?? [];
      pending.push(resolve);
      waiters.set(uri, pending);
    });

  const initializeResult = (await client.sendRequest(InitializeRequest.type, {
    processId: null,
    rootUri: null,
    capabilities: {},
    workspaceFolders: null,
  } as never)) as InitializeResult;
  await client.sendNotification(InitializedNotification.type, {});

  let version = 0;

  return {
    initializeResult,

    async open(uri, text) {
      const published = nextDiagnostics(uri);
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: 'pcl', version: ++version, text },
      });
      return published;
    },

    async change(uri, text) {
      const published = nextDiagnostics(uri);
      await client.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri, version: ++version },
        contentChanges: [{ text }],
      });
      return published;
    },

    async close(uri) {
      await client.sendNotification(DidCloseTextDocumentNotification.type, {
        textDocument: { uri },
      });
    },

    completion: (uri, line, character) =>
      client
        .sendRequest(CompletionRequest.type, {
          textDocument: { uri },
          position: { line, character },
        })
        .then((result) =>
          Array.isArray(result) ? result : (result?.items ?? [])
        ),

    hover: (uri, line, character) =>
      client.sendRequest(HoverRequest.type, {
        textDocument: { uri },
        position: { line, character },
      }),

    definition: (uri, line, character) =>
      client.sendRequest(DefinitionRequest.type, {
        textDocument: { uri },
        position: { line, character },
      }) as Promise<Location | Location[] | null>,

    references: (uri, line, character) =>
      client.sendRequest(ReferencesRequest.type, {
        textDocument: { uri },
        position: { line, character },
        context: { includeDeclaration: true },
      }),

    documentSymbols: (uri) =>
      client.sendRequest(DocumentSymbolRequest.type, {
        textDocument: { uri },
      }) as Promise<DocumentSymbol[] | null>,

    formatting: (uri, options = { tabSize: 2, insertSpaces: true }) =>
      client.sendRequest(DocumentFormattingRequest.type, {
        textDocument: { uri },
        options,
      }),

    codeActions: (uri, range, diagnostics = []) =>
      client.sendRequest(CodeActionRequest.type, {
        textDocument: { uri },
        range,
        context: { diagnostics },
      }),

    prepareRename: (uri, line, character) =>
      client.sendRequest(PrepareRenameRequest.type, {
        textDocument: { uri },
        position: { line, character },
      }) as Promise<{ range: Range; placeholder: string } | Range | null>,

    rename: (uri, line, character, newName) =>
      client.sendRequest(RenameRequest.type, {
        textDocument: { uri },
        position: { line, character },
        newName,
      }),

    semanticTokens: (uri) =>
      client.sendRequest(SemanticTokensRequest.type, {
        textDocument: { uri },
      }),

    semanticTokensDelta: (uri, previousResultId) =>
      client.sendRequest(SemanticTokensDeltaRequest.type, {
        textDocument: { uri },
        previousResultId,
      }),

    semanticTokensRange: (uri, range) =>
      client.sendRequest(SemanticTokensRangeRequest.type, {
        textDocument: { uri },
        range,
      }),

    rangeFormatting: (
      uri,
      range,
      options = { tabSize: 2, insertSpaces: true }
    ) =>
      client.sendRequest(DocumentRangeFormattingRequest.type, {
        textDocument: { uri },
        range,
        options,
      }),

    workspaceSymbol: (query) =>
      client.sendRequest(WorkspaceSymbolRequest.type, {
        query,
      }) as Promise<SymbolInformation[] | null>,

    foldingRanges: (uri) =>
      client.sendRequest(FoldingRangeRequest.type, {
        textDocument: { uri },
      }),

    resolveCompletionItem: (item) =>
      client.sendRequest(CompletionResolveRequest.type, item),

    async dispose() {
      // Shutdown clears the diagnostics debounce timers, so no handle is left
      // behind to keep the worker alive. `exit` is deliberately not sent.
      await client.sendRequest(ShutdownRequest.type, undefined);
      client.dispose();
      clientToServer.destroy();
      serverToClient.destroy();
    },
  };
}

/** `code:line:character` for every diagnostic, the comparable form. */
export function fingerprint(diagnostics: Diagnostic[]): string[] {
  return diagnostics
    .map(
      (d) =>
        `${d.code ?? '<no code>'}:${d.range.start.line}:${d.range.start.character}-${d.range.end.line}:${d.range.end.character}`
    )
    .sort();
}
