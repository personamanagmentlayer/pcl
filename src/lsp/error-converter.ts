/**
 * PCL Language Server - Error Converter
 *
 * Converts PCL errors to LSP diagnostics
 */

import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node.js';
import { PCLError } from '../types';

/**
 * Convert one PCL diagnostic to an LSP diagnostic.
 *
 * Severity is a **parameter**, because a `PCLError` does not carry one: the
 * compiler separates severities by which array the diagnostic is in
 * (`errors` vs `warnings`), exactly as `pcl check` prints them. This function
 * used to read `error.severity === 'warning'` off a field the type does not
 * declare and no producer sets, so the test was dead and every warning —
 * E_SEMANTIC_021 among them — reached the editor as a red error while
 * `pcl check` called it a warning.
 */
export function convertErrorToDiagnostic(
  error: PCLError,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): Diagnostic {
  // Create diagnostic with fallback for missing span
  const diagnostic: Diagnostic = {
    severity,
    // LSP is 0-indexed, PCL is 1-indexed. `Math.max(0, ...)` is not
    // cosmetic: a diagnostic the compiler produced without a real position
    // carries line 0, and `0 - 1` is a range an editor rejects outright.
    range: error.span
      ? {
          start: {
            line: Math.max(0, error.span.start.line - 1),
            character: Math.max(0, error.span.start.column - 1),
          },
          end: {
            line: Math.max(0, error.span.end.line - 1),
            character: Math.max(0, error.span.end.column - 1),
          },
        }
      : {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
        },
    message: error.message,
    source: 'pcl',
  };

  // Add error code if available
  if (error.code) {
    diagnostic.code = error.code;
  }

  // The structured facts the compiler attached (`kind`, `name`, the origin).
  // LSP clients hand `data` back unchanged in a code-action request, which is
  // how a quick fix learns what the diagnostic is about without reading its
  // sentence.
  if (error.details) {
    diagnostic.data = { ...error.details };
  }

  return diagnostic;
}

/**
 * Convert an array of PCL diagnostics of one severity.
 *
 * `errors.map(convertErrorToDiagnostic)` is deliberately not written: `map`
 * passes the index as the second argument, which would become the severity.
 */
export function convertErrorsToDiagnostics(
  errors: readonly PCLError[],
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): Diagnostic[] {
  return errors.map((error) => convertErrorToDiagnostic(error, severity));
}

/**
 * Create a diagnostic for a parse error (when no span is available)
 */
export function createGenericDiagnostic(
  message: string,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): Diagnostic {
  return {
    severity,
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
    message,
    source: 'pcl',
  };
}
