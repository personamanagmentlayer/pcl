/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Refusal for backend operations that are not implemented
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The SQL backends' query and version operations are unbuilt. They used to
 * answer `Ok([])`, `Ok(0)` and `Ok(null)`, which is indistinguishable from an
 * empty registry: `pcl registry list` printed nothing and exited zero while the
 * artefacts sat in the database, and `RegistryManager.stats()` reported a total
 * of 0. An operation that cannot answer must refuse, not answer "none".
 *
 * The refusal names the backend, the operation and what the caller can do, so
 * the failure is actionable rather than a bare `NOT_IMPLEMENTED`.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/unimplemented
 */

import type { PCLError } from '../../types';

/** Backends whose query layer is unbuilt. */
export type UnbuiltBackend = 'SQLite' | 'PostgreSQL';

/**
 * The error a query or version operation returns when the backend cannot
 * perform it.
 *
 * `code` stays `NOT_IMPLEMENTED` — the vocabulary a caller already switches on —
 * and the message carries the backend and the operation so a log line is enough
 * to tell which call refused.
 */
export function notImplemented(
  backend: UnbuiltBackend,
  operation: string
): PCLError {
  return {
    code: 'NOT_IMPLEMENTED',
    message:
      `The ${backend} registry backend does not implement ${operation}: ` +
      'its query and version layer is unbuilt. Use the JSON-file or memory ' +
      'backend for queries, versions and search until it lands.',
    span: {
      start: { line: 0, column: 0, offset: 0 },
      end: { line: 0, column: 0, offset: 0 },
    },
  };
}
