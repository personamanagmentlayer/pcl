/**
 * PCL Language Server — folding ranges
 *
 * `foldingRangeProvider: true` was advertised in `capabilities.ts` with no
 * handler registered for it — "Fold All" in an editor sent
 * `textDocument/foldingRange` and got `-32601 method not handled`. A fold
 * candidate here is any declaration or body block whose span covers more
 * than one line: a persona, team, workflow, skill, module, interface, enum,
 * capability, router or state machine declaration, and the `{ }` body each
 * of them opens. That is additive structure a TextMate grammar already
 * brace-matches reasonably well; this does not attempt comment or
 * region folding, which would need the token stream this provider does not
 * have.
 */

import type { Program } from '../ast';
import type { Span } from '../types';
import {
  FoldingRange,
  FoldingRangeKind,
  FoldingRangeParams,
} from 'vscode-languageserver/node.js';

import { DocumentManager } from './document-manager';

/** A node this walker recognises: anything with `kind` and `span`. */
interface AnyNode {
  readonly kind: string;
  readonly span: Span;
  readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AnyNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind: unknown }).kind === 'string' &&
    'span' in value
  );
}

/** A declaration or the body block it opens — the two shapes worth folding. */
const FOLDABLE_KIND = /(Declaration|Body)$/;

function foldingRangeOf(node: AnyNode): FoldingRange | null {
  if (!FOLDABLE_KIND.test(node.kind)) return null;
  const startLine = node.span.start.line - 1;
  const endLine = node.span.end.line - 1;
  if (endLine <= startLine) return null; // single-line: nothing to fold

  return {
    startLine,
    endLine,
    kind: FoldingRangeKind.Region,
  };
}

/** Recurses into every array and every AST node reachable from `value`. */
function collect(value: unknown, out: FoldingRange[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out);
    return;
  }
  if (!isNode(value)) return;

  const range = foldingRangeOf(value);
  if (range) out.push(range);

  for (const key of Object.keys(value)) {
    if (key === 'kind' || key === 'span') continue;
    collect(value[key], out);
  }
}

function computeFoldingRanges(program: Program): FoldingRange[] {
  const out: FoldingRange[] = [];
  collect(program, out);

  // A declaration and the body block it opens span the same lines (`persona
  // X {` to the matching `}`), so both would otherwise produce the same
  // fold; one entry per distinct extent is enough for an editor to act on.
  const seen = new Set<string>();
  return out.filter((range) => {
    const key = `${range.startLine}:${range.endLine}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Folding range provider handles textDocument/foldingRange requests
 */
export class FoldingRangeProvider {
  constructor(private documentManager: DocumentManager) {}

  async provideFoldingRanges(
    params: FoldingRangeParams
  ): Promise<FoldingRange[] | null> {
    const ast = this.documentManager.getDocumentInfo(
      params.textDocument.uri
    )?.ast;
    if (!ast) return null;

    const ranges = computeFoldingRanges(ast);
    return ranges.length > 0 ? ranges : null;
  }
}
