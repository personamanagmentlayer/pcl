/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Diagnostic Reporting
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Renders parser and semantic diagnostics with their source context. Every
 * diagnostic goes to stderr so that command output on stdout stays usable in
 * pipelines.
 */

import type { PCLError } from '../../types';
import { color } from './colors';

export type DiagnosticSeverity = 'error' | 'warning';

export interface DiagnosticSet {
  readonly errors: readonly PCLError[];
  readonly warnings: readonly PCLError[];
}

const SUGGESTION_SEPARATOR = '\n\nSuggestion: ';

/**
 * Formats one diagnostic: header, source excerpt with a marker under the
 * reported span (columns are 1-based), then the suggestion if any.
 */
export function formatDiagnostic(
  diagnostic: PCLError,
  severity: DiagnosticSeverity,
  source: string,
  filename: string
): string {
  const accent = severity === 'error' ? 'red' : 'yellow';
  const [headline, ...suggestionParts] =
    diagnostic.message.split(SUGGESTION_SEPARATOR);
  const suggestion = suggestionParts.join(SUGGESTION_SEPARATOR);

  let output = `${color(accent, `${severity}[${diagnostic.code}]`)}: ${headline}\n`;

  const span = diagnostic.span;
  const lines = source.split('\n');
  if (span && span.start.line >= 1 && span.start.line <= lines.length) {
    const { line, column } = span.start;
    output += `${color('cyan', ' --> ')}${filename}:${line}:${column}\n`;
    output += `${color('cyan', '  |')}\n`;

    const first = Math.max(1, line - 2);
    const last = Math.min(lines.length, line + 2);
    for (let current = first; current <= last; current++) {
      const gutter = `${current.toString().padStart(4)} |`;
      const content = lines[current - 1] ?? '';
      if (current !== line) {
        output += `${color('dim', gutter)} ${content}\n`;
        continue;
      }
      output += `${color('cyan', gutter)} ${content}\n`;
      const width =
        span.end.line === line ? Math.max(1, span.end.column - column) : 1;
      output += `${color('cyan', '     |')} ${' '.repeat(Math.max(0, column - 1))}${color(accent, '^'.repeat(width))}\n`;
    }

    output += `${color('cyan', '  |')}\n`;
  }

  if (suggestion) {
    output += `${color('cyan', '  = help:')} ${suggestion}\n`;
  }

  return output;
}

/** A file of a loaded program, as `reportLoadedDiagnostics` reads it. */
export interface DiagnosedFile extends DiagnosticSet {
  readonly source: string;
  readonly display: string;
}

/**
 * Prints the diagnostics of every file of a loaded program (ADR-037 D4), each
 * against its own source: an error in an imported file is shown in that file,
 * with that file's lines.
 */
export function reportLoadedDiagnostics(files: readonly DiagnosedFile[]): void {
  for (const file of files) {
    reportDiagnostics(file, file.source, file.display);
  }
}

/** Prints every error, then every warning, to stderr. */
export function reportDiagnostics(
  diagnostics: DiagnosticSet,
  source: string,
  filename: string
): void {
  for (const error of diagnostics.errors) {
    console.error(formatDiagnostic(error, 'error', source, filename));
  }
  for (const warning of diagnostics.warnings) {
    console.error(formatDiagnostic(warning, 'warning', source, filename));
  }
}
