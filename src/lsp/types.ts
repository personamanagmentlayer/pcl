/**
 * PCL Language Server - Type Definitions
 *
 * Common types used throughout the LSP implementation
 */

import { TextDocument } from 'vscode-languageserver-textdocument';
import { Program } from '../ast';
import { AnalysisResult } from '../semantic';
import { PCLError } from '../types';

/**
 * Cached document information
 */
export interface DocumentInfo {
  /** The text document */
  document: TextDocument;
  /** Parsed AST (if parsing succeeded) */
  ast?: Program;
  /** Semantic analysis result (if analysis succeeded) */
  analysis?: AnalysisResult;
  /**
   * Diagnostics the parser produced.
   *
   * `parse()` answers `ok: true` **with** its diagnostics in `value.errors`,
   * so a result that carries an AST can carry parse errors too. They are kept
   * here because the diagnostics provider used to look for them only on the
   * `!ok` branch, which recovery makes unreachable: `persona {{{` showed no
   * squiggle at all in the editor while `pcl check` reported E_PARSE_001.
   */
  parseErrors?: readonly PCLError[];
  /** Diagnostics the parser raised as warnings. */
  parseWarnings?: readonly PCLError[];
  /**
   * The program the runtime would load for a document that is a file: it and
   * everything it imports, `fn` rewritten (ADR-037 D7). What an inherited
   * capability resolves against (ADR-040); absent for a buffer with no path,
   * which is read alone.
   */
  program?: Program;
  /** Last parse/analysis timestamp */
  timestamp: number;
}

/**
 * LSP server configuration
 */
export interface ServerConfig {
  /**
   * `pcl.trace.server`, as the client forwards it (`off` | `messages` |
   * `verbose`) — not whether tracing is on, but how much of it. Gates the
   * server's own extra startup/diagnostics detail logs; the LSP protocol
   * trace itself is `vscode-languageclient`'s own concern, driven by the
   * same setting through its built-in `<clientId>.trace.server` mechanism.
   */
  trace?: 'off' | 'messages' | 'verbose';
  /** Maximum number of cached documents */
  maxCachedDocuments?: number;
  /** Debounce time for diagnostics (ms) */
  diagnosticsDebounce?: number;
}

/**
 * A position as the Language Server Protocol counts them: **0-based** lines and
 * characters.
 *
 * Distinct from `Position` in `src/types`, which is 1-based, as a compiler
 * diagnostic is written. One name for both is a conversion someone forgets.
 */
export interface LspPosition {
  line: number;
  character: number;
}

/**
 * Range type
 */
export interface Range {
  start: LspPosition;
  end: LspPosition;
}
