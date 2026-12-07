/**
 * PCL Language Server - Server Capabilities
 *
 * Defines what features the LSP server supports
 */

import {
  TextDocumentSyncKind,
  CompletionOptions,
  ServerCapabilities,
} from 'vscode-languageserver/node.js';

import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from './semantic-tokens-legend';

/**
 * Get server capabilities configuration
 */
export function getServerCapabilities(): ServerCapabilities {
  return {
    // Document synchronization
    textDocumentSync: {
      openClose: true,
      change: TextDocumentSyncKind.Incremental,
      save: {
        includeText: false,
      },
    },

    // Code completion
    completionProvider: {
      resolveProvider: true,
      triggerCharacters: ['.', ':', '@', '{', '[', ' '],
    } as CompletionOptions,

    // Hover information
    hoverProvider: true,

    // Go to definition
    definitionProvider: true,

    // Find references
    referencesProvider: true,

    // Document symbols (outline)
    documentSymbolProvider: true,

    // Workspace symbols (search)
    workspaceSymbolProvider: true,

    // Code actions: quick fixes only. The refactoring and source actions this
    // used to advertise produced empty or non-compiling edits and were removed.
    codeActionProvider: {
      codeActionKinds: ['quickfix'],
    },

    // Rename symbol
    renameProvider: {
      prepareProvider: true,
    },

    // Document formatting
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,

    // Semantic tokens: contextual classification a TextMate grammar cannot
    // make (a bare word is a persona name, a risk level or a decider keyword
    // only in context). Handled in `semantic-tokens.ts`, wired in
    // `server.ts`; `full.delta` and `range` both have real handlers.
    semanticTokensProvider: {
      legend: {
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      },
      full: {
        delta: true,
      },
      range: true,
    },

    // Folding ranges
    foldingRangeProvider: true,

    // Workspace features
    workspace: {
      workspaceFolders: {
        supported: true,
        changeNotifications: true,
      },
    },
  };
}
