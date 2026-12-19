/**
 * PCL — a pinned table reference in a document, both ways (ADR-067 D1,
 * ADR-006 D6).
 *
 * `table("./policies/x.json", sha256: "…")` is written
 * `{ "table": { "path": "./policies/x.json", "sha256": "…" } }` — the
 * reference, never the table's text: the reader reads the file from the
 * project again, through the same channel as a `.pcl` does, and the pin is
 * checked the same way. Exactly two keys; anything else is refused rather
 * than dropped.
 *
 * @module @pcl/loader/pinned-table-document
 */

import type * as AST from '../ast';
import type { Span } from '../types';
import type { DocValue } from './document';
import type { PlainObject } from './writer';

export function pinnedTableToPlain(
  reference: AST.PinnedTableReference
): PlainObject {
  return { path: reference.path.value, sha256: reference.sha256.value };
}

/** `{ "table": { … } }`, the spelling a document gives a pinned table. */
export function isPinnedTableDocument(value: DocValue): boolean {
  return (
    value.kind === 'map' &&
    value.entries.length === 1 &&
    value.entries[0]!.key === 'table'
  );
}

/**
 * The reference `{ "table": { "path": …, "sha256": … } }` carries, or null
 * after reporting what is wrong — named by `label`, never quoting a value.
 */
export function pinnedTableFromDocument(
  value: DocValue,
  label: string,
  report: (message: string, span: Span) => void
): AST.PinnedTableReference | null {
  const shape = `${label} is { "table": { "path": "./policies/x.json", "sha256": "…" } }`;
  if (!isPinnedTableDocument(value) || value.kind !== 'map') {
    report(shape, value.span);
    return null;
  }
  const inner = value.entries[0]!.value;
  if (
    inner.kind !== 'map' ||
    inner.entries.length !== 2 ||
    !inner.entries.some((e) => e.key === 'path') ||
    !inner.entries.some((e) => e.key === 'sha256')
  ) {
    report(shape, inner.span);
    return null;
  }
  const literal = (key: 'path' | 'sha256'): AST.StringLiteral | null => {
    const entry = inner.entries.find((e) => e.key === key)!;
    if (
      entry.value.kind !== 'scalar' ||
      typeof entry.value.value !== 'string'
    ) {
      report(`${label}.${key} must be a string`, entry.value.span);
      return null;
    }
    return {
      kind: 'StringLiteral',
      value: entry.value.value,
      raw: JSON.stringify(entry.value.value),
      span: entry.value.span,
    };
  };
  const path = literal('path');
  const sha256 = literal('sha256');
  if (path === null || sha256 === null) return null;
  return {
    kind: 'PinnedTableReference',
    path,
    sha256,
    text: null,
    file: null,
    span: value.span,
  };
}
