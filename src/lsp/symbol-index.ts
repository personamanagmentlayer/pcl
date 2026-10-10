/**
 * PCL Language Server — reading the analyzer's symbol table
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * Why this module exists
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `AnalysisResult.symbols` is a **`SymbolTable` instance**, not a record. Four
 * features read it with `Object.entries(analysis.symbols)` and
 * `symbol.location`, and both are wrong:
 *
 *   - `Object.entries` on the instance yields its two own fields,
 *     `currentScope` and `globalScope`. Each is a `Scope`, which carries a
 *     public `kind` (the string `'Global'`), so the entries look enough like
 *     symbols to pass a truthiness check and nothing threw.
 *   - A `Symbol` carries `span`, never `location`. Every read of
 *     `symbol.location.line` was `undefined`.
 *
 * Measured on 2026-10-10 against `pub persona Reviewer { … }`:
 * `Object.keys(analysis.symbols)` is `['currentScope', 'globalScope']`, and
 * `getAllSymbols()` returns `Reviewer` (kind `persona`, span line 1 column 5)
 * next to the nine builtin types. So go-to-definition, the document outline
 * and symbol hover answered nothing for every document ever opened, and
 * completion offered two items named `currentScope` and `globalScope` — words
 * that appear in no PCL file and that the parser refuses as a reference.
 *
 * Everything that needs the document's symbols goes through here, so the
 * mistake has one place to be made and one place to be fixed.
 */

import { AnalysisResult, Symbol as PCLSymbol } from '../semantic';

/** A symbol of the open document, with a span that points into it. */
export interface IndexedSymbol {
  readonly name: string;
  /** Analyzer symbol kind: `persona`, `team`, `workflow`, `variable`, … */
  readonly kind: string;
  readonly exported: boolean;
  /** `false` for a `const`; `undefined` when the analyzer did not say. */
  readonly mutable?: boolean;
  /** 0-based line, as the Language Server Protocol counts them. */
  readonly line: number;
  /** 0-based character. */
  readonly character: number;
  readonly symbol: PCLSymbol;
}

/**
 * The builtin types (`String`, `Int`, …) are in the global scope with a span of
 * line 0, column 0 — they are declared by the analyzer, not by the document.
 * The analyzer's spans are 1-based, so line 0 cannot come from any source text:
 * it is the marker for "not written anywhere". Keeping them would put an
 * outline entry at the LSP position line `-1`.
 */
function isWrittenInSource(symbol: PCLSymbol): boolean {
  return (
    symbol.span !== undefined &&
    symbol.span.start.line >= 1 &&
    symbol.span.start.column >= 1
  );
}

/**
 * Every symbol of the analysed document, in declaration order.
 *
 * Builtins are excluded: see {@link isWrittenInSource}. The order is the
 * analyzer's insertion order, which is the order the declarations appear in the
 * file — two runs of the same document give the same list.
 */
export function indexSymbols(
  analysis: AnalysisResult | undefined
): IndexedSymbol[] {
  if (!analysis?.symbols?.getAllSymbols) {
    return [];
  }

  const indexed: IndexedSymbol[] = [];

  for (const [name, symbol] of analysis.symbols.getAllSymbols()) {
    if (!isWrittenInSource(symbol)) {
      continue;
    }

    indexed.push({
      name,
      kind: String(symbol.kind),
      exported: symbol.exported === true,
      mutable: symbol.mutable,
      line: symbol.span!.start.line - 1,
      character: symbol.span!.start.column - 1,
      symbol,
    });
  }

  return indexed;
}

/** The document symbol of that exact name, or `undefined`. */
export function findSymbol(
  analysis: AnalysisResult | undefined,
  name: string
): IndexedSymbol | undefined {
  return indexSymbols(analysis).find((entry) => entry.name === name);
}
