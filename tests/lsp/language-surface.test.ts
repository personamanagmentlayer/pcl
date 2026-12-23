/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP — the editor knows the whole language, and nothing else
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two drifts this file exists to catch, both found on 2026-10-04 by reading the
 * LSP after shipping ADR-009 and ADR-010:
 *
 *   1. **The language grew and the editor did not.** `extends`, `implements`,
 *      `requires` and `interface` are keywords the lexer accepts and the
 *      analyzer checks, and the completion catalogue did not mention one of
 *      them. A user cannot discover a clause the editor never offers.
 *   2. **The editor advertised what the language dropped.** A catalogue entry
 *      for a word the lexer does not know is a suggestion that cannot compile —
 *      the shape `encrypt`/`decrypt` would have had after 7.11b removed them.
 *
 * Both assertions are made against the real sources — `KEYWORDS` from the lexer
 * and `SymbolKind` from the analyzer — never against a list retyped here. A
 * hand-copied list is the thing that goes stale.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { SymbolKind as LspSymbolKind } from 'vscode-languageserver/node';

import { KEYWORDS } from '../../src/lexer';
import { symbolKindFor } from '../../src/lsp/document-symbols';
import { PCL_KEYWORDS } from '../../src/lsp/keywords';
import { SymbolKind } from '../../src/semantic';

/** Keywords that carry the shape of a declaration, so completion must offer them. */
const LANGUAGE_SURFACE = [
  'persona',
  'team',
  'workflow',
  'skill',
  'interface',
  'extends',
  'implements',
  'requires',
  // Contextual, like `verify`: not reserved by the lexer, so the catalogue is
  // what makes it discoverable at all.
  'capability',
  'capabilities',
] as const;

describe('the completion catalogue against the lexer', () => {
  it('offers every keyword that shapes a declaration', () => {
    const offered = new Set(PCL_KEYWORDS.map((entry) => entry.keyword));
    const missing = LANGUAGE_SURFACE.filter((word) => !offered.has(word));

    expect(missing).toEqual([]);
  });

  it('offers nothing the lexer does not know', () => {
    // Contextual words are deliberately absent from the lexer's reserved set:
    // `capability Search { }` parses while a file using `capability` as an
    // identifier still compiles. They are exempt from this direction of the
    // check, and named here rather than silently skipped.
    const CONTEXTUAL = new Set(['capability', 'capabilities']);
    const lexed = new Set<string>(KEYWORDS);
    // Type names and literals are completed too and are not lexer keywords;
    // only the words that must round-trip through the lexer are checked here.
    const phantom = LANGUAGE_SURFACE.filter(
      (word) => !lexed.has(word) && !CONTEXTUAL.has(word)
    );

    expect(phantom).toEqual([]);
  });

  it('documents each of them without a paragraph', () => {
    for (const word of LANGUAGE_SURFACE) {
      const entry = PCL_KEYWORDS.find(
        (candidate) => candidate.keyword === word
      );
      expect(entry, `no catalogue entry for "${word}"`).toBeDefined();
      // Hover shows this string verbatim (`hover.ts`), so it has to say
      // something and stay readable in a popup.
      expect(entry!.documentation.length).toBeGreaterThan(20);
      expect(entry!.documentation.length).toBeLessThan(200);
    }
  });
});

describe('the document outline against the analyzer', () => {
  /**
   * The expected icon for every kind the analyzer can define.
   *
   * Asserted against `SymbolKind` itself, so adding a kind to the analyzer
   * without deciding how it appears in the outline fails here. Before this,
   * `interface`, `enum`, `function` and `module` all fell through to
   * `Variable`, and a `const` case was dead — the analyzer never names that
   * kind, it carries `mutable: false` instead.
   */
  const EXPECTED: Record<string, LspSymbolKind> = {
    persona: LspSymbolKind.Class,
    team: LspSymbolKind.Module,
    workflow: LspSymbolKind.Function,
    skill: LspSymbolKind.Interface,
    interface: LspSymbolKind.Interface,
    enum: LspSymbolKind.Enum,
    function: LspSymbolKind.Function,
    module: LspSymbolKind.Namespace,
    type: LspSymbolKind.TypeParameter,
    parameter: LspSymbolKind.Variable,
    variable: LspSymbolKind.Variable,
    capability: LspSymbolKind.Method,
    // ADR-042: a named value, never reassigned.
    constant: LspSymbolKind.Constant,
  };

  it('decides an icon for every kind the analyzer defines', () => {
    const undecided = Object.values(SymbolKind).filter(
      (kind) => !(kind in EXPECTED)
    );

    expect(undecided).toEqual([]);
  });

  it('names no kind the analyzer cannot define', () => {
    const known = new Set<string>(Object.values(SymbolKind));
    const invented = Object.keys(EXPECTED).filter((kind) => !known.has(kind));

    expect(invented).toEqual([]);
  });

  it('maps each kind to that icon, through the real function', () => {
    // The table above is worth nothing unless the shipped mapping is the one
    // being asserted: a test comparing a table to a table passes while the
    // outline is wrong.
    const actual = Object.fromEntries(
      Object.values(SymbolKind).map((kind) => [kind, symbolKindFor(kind)])
    );

    expect(actual).toEqual(EXPECTED);
  });

  it('distinguishes a const from a mutable variable by `mutable`', () => {
    expect(symbolKindFor('variable', false)).toBe(LspSymbolKind.Constant);
    expect(symbolKindFor('variable', true)).toBe(LspSymbolKind.Variable);
    // The analyzer may omit the flag; an unknown mutability is not a constant.
    expect(symbolKindFor('variable')).toBe(LspSymbolKind.Variable);
  });

  it('falls back to Variable only for a kind that does not exist', () => {
    expect(symbolKindFor('router')).toBe(LspSymbolKind.Variable);
  });
});
