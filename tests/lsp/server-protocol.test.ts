/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The PCL language server, driven over the real protocol
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * What this file is for, in one sentence: **an editor must never see something
 * the compiler would not say, and must never stop answering.**
 *
 * The defects it was written against were all found on 2026-10-10 by driving
 * the server rather than a mock of it:
 *
 *   1. `analysis.symbols` is a `SymbolTable` instance, and four providers read
 *      it as a record with `Object.entries` plus a `symbol.location` field that
 *      a `Symbol` does not have. Go-to-definition, the document outline and
 *      symbol hover answered nothing for every document ever opened, and
 *      completion offered two items named `currentScope` and `globalScope` —
 *      the analyzer's own fields, identifiers that appear in no PCL file.
 *   2. Completion fired inside string literals: `insideString` was computed in
 *      the completion context and never consulted.
 *
 * Positions are asserted exactly, because an off-by-one in the 1-based to
 * 0-based conversion is the whole class of bug these features have.
 */

import { DiagnosticSeverity, SymbolKind } from 'vscode-languageserver/node.js';

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { fingerprint, startLspSession, type LspSession } from './harness';
import { packageVersion } from '../../src/package-version';

/** One persona, one team, one workflow — every outline kind in one file. */
const DOCUMENT = [
  'pub persona Reviewer {',
  '  intent: "Review a patch for security"',
  '  tone: rigorous',
  '  depth: thorough',
  '}',
  '',
  'persona Writer {',
  '  intent: "Write the report"',
  '}',
  '',
  'team Pair {',
  '  members: [Reviewer, Writer]',
  '  primary: Reviewer',
  '  merge: primary',
  '}',
  '',
].join('\n');

const URI = 'file:///fixtures/agreement.pcl';

describe('the language server over the protocol', () => {
  let session: LspSession;

  beforeAll(async () => {
    session = await startLspSession();
  });

  afterAll(async () => {
    await session.dispose();
  });

  it('advertises exactly the features it has handlers for', () => {
    const capabilities = session.initializeResult.capabilities;

    // Advertising a capability with no handler makes the editor send requests
    // that time out. Each of these is wired in `server.ts:setupHandlers`.
    expect(capabilities.completionProvider).toBeDefined();
    expect(capabilities.hoverProvider).toBe(true);
    expect(capabilities.definitionProvider).toBe(true);
    expect(capabilities.referencesProvider).toBe(true);
    expect(capabilities.documentSymbolProvider).toBe(true);
    expect(capabilities.documentFormattingProvider).toBe(true);
    expect(capabilities.codeActionProvider).toBeDefined();
    expect(capabilities.renameProvider).toEqual({ prepareProvider: true });
    expect(capabilities.semanticTokensProvider).toBeDefined();
    expect(capabilities.workspaceSymbolProvider).toBe(true);
    expect(capabilities.documentRangeFormattingProvider).toBe(true);
    expect(capabilities.foldingRangeProvider).toBe(true);
    expect(
      (capabilities.completionProvider as { resolveProvider?: boolean })
        .resolveProvider
    ).toBe(true);
    expect(session.initializeResult.serverInfo?.name).toBe(
      'PCL Language Server'
    );
    // The package's version, not the literal '1.0.0' it used to report.
    expect(session.initializeResult.serverInfo?.version).toBe(packageVersion());
  });

  describe('diagnostics', () => {
    it('publishes nothing for a document the compiler accepts', async () => {
      const diagnostics = await session.open(URI, DOCUMENT);
      expect(diagnostics).toEqual([]);
    });

    it('publishes exactly what the compiler reports, code and span', async () => {
      // The agreement that matters: an editor squiggle and `pcl check` must
      // name the same code over the same characters. Asserted against
      // parse+analyze run here, not against a list typed into the test — a
      // retyped list goes stale the next time a span moves.
      const broken = [
        'persona Bad {',
        '  intent: "x"',
        '  tone: zzz',
        '  depth: deeep',
        '}',
        '',
      ].join('\n');
      const uri = 'file:///fixtures/broken.pcl';

      const published = await session.open(uri, broken);

      const parsed = parse(broken, { source: uri });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const analysed = analyze(parsed.value.program, { source: uri });
      expect(analysed.ok).toBe(true);
      if (!analysed.ok) return;

      // The API trap: `analyze` answers ok with its diagnostics in `errors`.
      const compilerDiagnostics = [
        ...analysed.value.errors,
        ...analysed.value.warnings,
      ];
      expect(compilerDiagnostics.length).toBeGreaterThan(0);

      const expected = compilerDiagnostics
        .map(
          (error) =>
            `${error.code}:${error.span!.start.line - 1}:${error.span!.start.column - 1}-${error.span!.end.line - 1}:${error.span!.end.column - 1}`
        )
        .sort();

      expect(fingerprint(published)).toEqual(expected);
      expect(published.every((d) => d.source === 'pcl')).toBe(true);

      // And the codes are the real ones, not "something went wrong".
      // Both vocabularies report under the same code; what matters is that it
      // is the compiler's own and appears once per offending property.
      expect(published.map((d) => d.code)).toEqual([
        'E_SEMANTIC_007',
        'E_SEMANTIC_007',
      ]);
      await session.close(uri);
    });

    it('separates a warning from an error by severity', async () => {
      // A one-source providers { } block says no more than provider: does:
      // E_SEMANTIC_057, a warning. (A temperature the runtime would drop is
      // E_SEMANTIC_021, an error since ADR-048.)
      const uri = 'file:///fixtures/warned.pcl';
      const published = await session.open(
        uri,
        'persona P {\n  intent: "x"\n  providers { anthropic }\n}\n'
      );

      const warnings = published.filter(
        (d) => d.severity === DiagnosticSeverity.Warning
      );
      expect(warnings.map((d) => d.code)).toEqual(['E_SEMANTIC_057']);
      expect(
        published.filter((d) => d.severity === DiagnosticSeverity.Error)
      ).toEqual([]);
      await session.close(uri);
    });

    it('reports a parse error on a document that does not parse', async () => {
      const uri = 'file:///fixtures/unparseable.pcl';
      const published = await session.open(uri, 'persona {{{ \n');

      expect(published.length).toBeGreaterThan(0);
      expect(
        published.every((d) => typeof d.code === 'string' && d.code !== '')
      ).toBe(true);
      // Ranges stay inside the protocol's non-negative domain even when the
      // compiler had no span to give.
      for (const diagnostic of published) {
        expect(diagnostic.range.start.line).toBeGreaterThanOrEqual(0);
        expect(diagnostic.range.start.character).toBeGreaterThanOrEqual(0);
      }
      await session.close(uri);
    });

    it('clears diagnostics once the document is fixed', async () => {
      const uri = 'file:///fixtures/fixed.pcl';
      const broken = await session.open(
        uri,
        'persona P {\n  intent: "x"\n  tone: zzz\n}\n'
      );
      expect(broken.length).toBeGreaterThan(0);

      const fixed = await session.change(
        uri,
        'persona P {\n  intent: "x"\n  tone: direct\n}\n'
      );
      expect(fixed).toEqual([]);
      await session.close(uri);
    });

    it('answers every request on an empty document without throwing', async () => {
      const uri = 'file:///fixtures/empty.pcl';
      await session.open(uri, '');

      await expect(session.completion(uri, 0, 0)).resolves.toBeInstanceOf(
        Array
      );
      await expect(session.hover(uri, 0, 0)).resolves.toBeNull();
      await expect(session.definition(uri, 0, 0)).resolves.toBeNull();
      await expect(session.references(uri, 0, 0)).resolves.toBeNull();
      await expect(session.documentSymbols(uri)).resolves.toBeNull();
      await expect(session.formatting(uri)).resolves.toBeNull();
      await session.close(uri);
    });

    it('stays responsive on a document that does not parse', async () => {
      // An editor sends requests continuously while a file is half-typed. Not
      // one of them may throw, hang, or return a malformed position.
      const uri = 'file:///fixtures/half-typed.pcl';
      await session.open(uri, 'persona Reviewer {\n  intent: "Rev\n  tone:\n');

      const completions = await session.completion(uri, 2, 8);
      expect(Array.isArray(completions)).toBe(true);

      // A request must resolve, not reject: a rejected request is what an
      // editor reports as "the language server crashed".
      const hover = await session.hover(uri, 0, 13);
      expect(hover === null || typeof hover === 'object').toBe(true);
      const definition = await session.definition(uri, 0, 13);
      expect(definition === null || typeof definition === 'object').toBe(true);
      const edits = await session.formatting(uri);
      expect(edits === null || Array.isArray(edits)).toBe(true);
      const symbols = await session.documentSymbols(uri);
      expect(symbols === null || Array.isArray(symbols)).toBe(true);
      await session.close(uri);
    });
  });

  describe('the document outline', () => {
    it('lists every declaration of the document, at its own position', async () => {
      const symbols = await session.documentSymbols(URI);

      // Before the fix this was `null` for every document in existence: the
      // provider iterated the SymbolTable instance's own fields.
      expect(symbols).not.toBeNull();
      expect(
        symbols!.map((symbol) => ({
          name: symbol.name,
          kind: symbol.kind,
          line: symbol.range.start.line,
          character: symbol.range.start.character,
        }))
      ).toEqual([
        {
          name: 'Reviewer',
          kind: SymbolKind.Class,
          line: 0,
          character: 4,
        },
        { name: 'Writer', kind: SymbolKind.Class, line: 6, character: 0 },
        { name: 'Pair', kind: SymbolKind.Module, line: 10, character: 0 },
      ]);
    });

    it('lists no symbol the document does not declare', async () => {
      const symbols = await session.documentSymbols(URI);
      const names = symbols!.map((symbol) => symbol.name);

      // The analyzer's internals, which the outline used to be made of.
      expect(names).not.toContain('currentScope');
      expect(names).not.toContain('globalScope');
      // The builtin types live in the same symbol table with a span of line 0,
      // which is not a position in any document; including them would put an
      // outline entry at the LSP line -1.
      expect(names).not.toContain('String');
      expect(names).not.toContain('Int');
      for (const symbol of symbols!) {
        expect(symbol.range.start.line).toBeGreaterThanOrEqual(0);
      }
    });

    it('gives the same outline twice for the same document', async () => {
      const first = await session.documentSymbols(URI);
      const second = await session.documentSymbols(URI);
      expect(second).toEqual(first);
    });
  });

  describe('go to definition', () => {
    it('jumps from a member reference to the persona declaration', async () => {
      // `members: [Reviewer, Writer]`, on `Reviewer`.
      const location = await session.definition(URI, 11, 14);

      expect(location).not.toBeNull();
      // The declaration's **name**, Reviewer in `pub persona Reviewer {`:
      // the range used to start at the declaration and run for the name's
      // length, covering `persona ` instead (ADR-041 D12 resolves names).
      expect(location).toEqual({
        uri: URI,
        range: {
          start: { line: 0, character: 12 },
          end: { line: 0, character: 20 },
        },
      });
    });

    it('answers nothing on a word that declares nothing', async () => {
      // `intent`, a property name, is not a symbol.
      await expect(session.definition(URI, 1, 4)).resolves.toBeNull();
      // Whitespace: no word at all.
      await expect(session.definition(URI, 5, 0)).resolves.toBeNull();
    });
  });

  describe('hover', () => {
    it('documents a keyword with the catalogue text', async () => {
      const hover = await session.hover(URI, 0, 5); // `persona`

      expect(hover).not.toBeNull();
      const value = (hover!.contents as { value: string }).value;
      expect(value).toContain('**persona**');
      expect(hover!.range).toEqual({
        start: { line: 0, character: 4 },
        end: { line: 0, character: 11 },
      });
    });

    it('documents a declared symbol', async () => {
      const hover = await session.hover(URI, 10, 6); // `Pair`

      expect(hover).not.toBeNull();
      const value = (hover!.contents as { value: string }).value;
      expect(value).toContain('**Pair**');
      expect(value).toContain('team');
    });

    it('documents a property with the text the language reference carries', async () => {
      const hover = await session.hover(URI, 13, 4); // `merge`

      expect(hover).not.toBeNull();
      const value = (hover!.contents as { value: string }).value;
      expect(value).toContain('**merge**');
      // The merge modes of the language, not the five invented ones.
      expect(value).toContain('`consensus`');
      expect(value).not.toContain('FirstComplete');
    });

    it('documents the persona settings every example writes, not just `merge`', async () => {
      // `intent`, `tone` and `depth` had no entry in `PROPERTY_DOCS` at all:
      // hovering the single most common persona property answered nothing.
      const intent = await session.hover(URI, 1, 4); // `intent`
      expect(intent).not.toBeNull();
      expect((intent!.contents as { value: string }).value).toContain(
        '**intent**'
      );

      const tone = await session.hover(URI, 2, 4); // `tone`
      expect(tone).not.toBeNull();
      const toneValue = (tone!.contents as { value: string }).value;
      expect(toneValue).toContain('**tone**');
      // The closed vocabulary itself, not a description of it in the abstract.
      expect(toneValue).toContain('`direct`');

      const depth = await session.hover(URI, 3, 4); // `depth`
      expect(depth).not.toBeNull();
      const depthValue = (depth!.contents as { value: string }).value;
      expect(depthValue).toContain('**depth**');
      expect(depthValue).toContain('`thorough`');
    });

    it('documents a type name, including the four the catalogue omits', async () => {
      // `TYPE_DOCS` and `getTypeDocumentation` had no consumer anywhere in
      // src or tests: documentation written for a popup that never asked for
      // it. These four names appear in no keyword catalogue entry.
      const uri = 'file:///fixtures/types.pcl';
      await session.open(
        uri,
        'type Reviewers = Array<Persona>\npersona P { intent: "x" }\n'
      );

      const persona = await session.hover(uri, 0, 24); // `Persona`
      expect(persona).not.toBeNull();
      const personaText = (persona!.contents as { value: string }).value;
      expect(personaText).toContain('**Persona** `(type)`');
      expect(personaText).toContain('`persona` keyword');

      // And a type that *is* in the catalogue shows the richer entry, not the
      // one-line one.
      const array = await session.hover(uri, 0, 18); // `Array`
      const arrayText = (array!.contents as { value: string }).value;
      expect(arrayText).toContain('**Array**');
      expect(arrayText).toContain('["a", "b", "c"]');
      await session.close(uri);
    });

    it('answers nothing at the edges and inside the whitespace', async () => {
      // Start of file is a word (`pub`), so pick a position that is not.
      await expect(session.hover(URI, 5, 0)).resolves.toBeNull(); // blank line
      await expect(session.hover(URI, 4, 0)).resolves.toBeNull(); // `}` alone
      // Past the last line of the document.
      await expect(session.hover(URI, 500, 0)).resolves.toBeNull();
      // Past the end of a line.
      await expect(session.hover(URI, 0, 999)).resolves.toBeNull();
    });

    it('resolves a word from a cursor inside it, not only at its start', async () => {
      const atStart = await session.hover(URI, 0, 4);
      const inside = await session.hover(URI, 0, 8);
      const atEnd = await session.hover(URI, 0, 11);

      expect(inside).toEqual(atStart);
      expect(atEnd).toEqual(atStart);
    });
  });

  describe('references', () => {
    it('finds the declaration and every mention of a persona', async () => {
      const locations = await session.references(URI, 0, 13); // `Reviewer`

      expect(locations).not.toBeNull();
      expect(locations).toEqual([
        {
          uri: URI,
          range: {
            start: { line: 0, character: 12 },
            end: { line: 0, character: 20 },
          },
        },
        {
          uri: URI,
          range: {
            start: { line: 11, character: 12 },
            end: { line: 11, character: 20 },
          },
        },
        {
          uri: URI,
          range: {
            start: { line: 12, character: 11 },
            end: { line: 12, character: 19 },
          },
        },
      ]);
    });

    it('matches whole words only', async () => {
      const uri = 'file:///fixtures/prefix.pcl';
      await session.open(
        uri,
        'persona Rev {\n  intent: "x"\n}\n\npersona Reviewer {\n  intent: "y"\n}\n'
      );

      const locations = await session.references(uri, 0, 9); // `Rev`
      expect(locations).toEqual([
        {
          uri,
          range: {
            start: { line: 0, character: 8 },
            end: { line: 0, character: 11 },
          },
        },
      ]);
      await session.close(uri);
    });
  });

  describe('completion', () => {
    it('offers the document’s own declarations and nothing invented', async () => {
      const items = await session.completion(URI, 9, 0);
      const labels = items.map((item) => item.label);

      expect(labels).toContain('Reviewer');
      expect(labels).toContain('Writer');
      expect(labels).toContain('Pair');
      // The analyzer's internals, offered until 2026-10-10.
      expect(labels).not.toContain('currentScope');
      expect(labels).not.toContain('globalScope');
    });

    it('offers nothing inside a string literal', async () => {
      // Inside `intent: "Review a patch for security"`.
      const items = await session.completion(URI, 1, 20);
      expect(items).toEqual([]);
    });

    it('is deterministic for the same document and position', async () => {
      const first = await session.completion(URI, 9, 0);
      const second = await session.completion(URI, 9, 0);
      expect(second).toEqual(first);
    });

    it('offers a tone vocabulary that the compiler then accepts', async () => {
      const uri = 'file:///fixtures/tones.pcl';
      await session.open(uri, 'persona P {\n  intent: "x"\n  tone: \n}\n');

      const items = await session.completion(uri, 2, 8);
      const offered = items
        .filter((item) => item.detail === 'Value for tone')
        .map((item) => item.label);

      expect(offered.length).toBeGreaterThan(0);

      // Every offered value compiles. This is the assertion the shipped
      // `tone: rigorous` defect would have failed.
      for (const tone of offered) {
        const source = `persona P {\n  intent: "x"\n  tone: ${tone}\n}\n`;
        const parsed = parse(source, { source: 'offered.pcl' });
        expect(parsed.ok, `tone: ${tone} does not parse`).toBe(true);
        if (!parsed.ok) continue;
        const analysed = analyze(parsed.value.program, {
          source: 'offered.pcl',
        });
        expect(analysed.ok).toBe(true);
        if (!analysed.ok) continue;
        expect(
          analysed.value.errors.map((error) => error.code),
          `the editor offers "tone: ${tone}" and the analyzer refuses it`
        ).toEqual([]);
      }
      await session.close(uri);
    });
  });

  describe('code actions', () => {
    it('answers a list for a range the editor asks about', async () => {
      const actions = await session.codeActions(URI, {
        start: { line: 0, character: 0 },
        end: { line: 4, character: 1 },
      });

      // The handler is wired in `server.ts`; an unwired capability answers
      // nothing and the editor's lightbulb never appears.
      expect(Array.isArray(actions)).toBe(true);
    });

    it('answers a list, not a rejection, on a document that does not parse', async () => {
      const uri = 'file:///fixtures/actions-broken.pcl';
      await session.open(uri, 'persona {{{\n');

      const actions = await session.codeActions(uri, {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 10 },
      });
      expect(actions === null || Array.isArray(actions)).toBe(true);
      await session.close(uri);
    });

    it('answers for a document the server never opened', async () => {
      const actions = await session.codeActions('file:///never-opened.pcl', {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      });
      expect(actions === null || Array.isArray(actions)).toBe(true);
    });
  });

  describe('rename', () => {
    it('offers the declaration name as the placeholder', async () => {
      const prepared = await session.prepareRename(URI, 0, 13); // `Reviewer`

      expect(prepared).not.toBeNull();
      expect(prepared).toMatchObject({ placeholder: 'Reviewer' });
    });

    it('refuses to rename something that is not a declaration', async () => {
      // A property name is not a renameable symbol, and neither is whitespace.
      await expect(session.prepareRename(URI, 1, 4)).resolves.toBeNull();
      await expect(session.prepareRename(URI, 5, 0)).resolves.toBeNull();
    });

    it('answers a workspace edit for the document it was asked about', async () => {
      const edit = await session.rename(URI, 0, 13, 'Auditor');

      expect(edit).not.toBeNull();
      const changes = edit!.changes ?? {};
      expect(Object.keys(changes)).toEqual([URI]);
      expect(changes[URI].length).toBeGreaterThan(0);
      // Every edit replaces the old name with the new one, nothing else.
      for (const textEdit of changes[URI]) {
        expect(textEdit.newText).toBe('Auditor');
      }
    });

    it('answers nothing for a document the server never opened', async () => {
      await expect(
        session.rename('file:///never-opened.pcl', 0, 0, 'X')
      ).resolves.toBeNull();
      await expect(
        session.prepareRename('file:///never-opened.pcl', 0, 0)
      ).resolves.toBeNull();
    });

    it('reaches a reference in another open document, not only the one it was invoked in', async () => {
      const mainUri = 'file:///fixtures/rename-cross-file-main.pcl';
      const otherUri = 'file:///fixtures/rename-cross-file-other.pcl';
      await session.open(
        mainUri,
        'persona CrossFileTarget {\n  intent: "x"\n}\n'
      );
      await session.open(
        otherUri,
        'team T {\n  members: [CrossFileTarget]\n}\n'
      );

      const edit = await session.rename(mainUri, 0, 13, 'RenamedTarget');

      expect(edit).not.toBeNull();
      const changes = edit!.changes ?? {};
      // Both files changed: the declaration in the one the rename was
      // invoked from, and the reference in the other open document —
      // `onRenameRequest` used to pass an empty workspace map, so `otherUri`
      // never appeared here no matter how many other documents were open.
      expect(Object.keys(changes).sort()).toEqual([mainUri, otherUri].sort());
      expect(changes[otherUri].map((e) => e.newText)).toEqual([
        'RenamedTarget',
      ]);

      await session.close(mainUri);
      await session.close(otherUri);
    });
  });

  describe('workspace symbols', () => {
    it('finds a declaration by name across open documents', async () => {
      const uri = 'file:///fixtures/workspace-symbol-target.pcl';
      await session.open(uri, 'persona UniqueSymbolXyz {\n  intent: "x"\n}\n');

      const results = await session.workspaceSymbol('UniqueSymbolXyz');
      expect(results).not.toBeNull();
      const match = results!.find((s) => s.name === 'UniqueSymbolXyz');
      expect(match).toMatchObject({
        name: 'UniqueSymbolXyz',
        location: { uri, range: { start: { line: 0 } } },
      });
      await session.close(uri);
    });

    it('matches case-insensitively, by substring', async () => {
      const uri = 'file:///fixtures/workspace-symbol-case.pcl';
      await session.open(
        uri,
        'persona CaseInsensitiveTarget {\n  intent: "x"\n}\n'
      );

      const results = await session.workspaceSymbol('insensitive');
      expect(results!.some((s) => s.name === 'CaseInsensitiveTarget')).toBe(
        true
      );
      await session.close(uri);
    });

    it('answers nothing for a query matching no open document', async () => {
      const results = await session.workspaceSymbol(
        'NoSuchSymbolAnywhere12345'
      );
      expect(results).toBeNull();
    });
  });

  describe('folding ranges', () => {
    it('folds a multi-line declaration', async () => {
      const ranges = await session.foldingRanges(URI);

      expect(ranges).not.toBeNull();
      // `pub persona Reviewer { … }`: lines 0 to 4.
      const reviewerFold = ranges!.find((r) => r.startLine === 0);
      expect(reviewerFold).toBeDefined();
      expect(reviewerFold!.endLine).toBe(4);
    });

    it('answers nothing for a document with no multi-line block', async () => {
      const uri = 'file:///fixtures/folding-none.pcl';
      await session.open(uri, 'persona P { intent: "x" }\n');

      expect(await session.foldingRanges(uri)).toBeNull();
      await session.close(uri);
    });
  });

  describe('range formatting', () => {
    it('reindents only the selected line, leaving the rest untouched', async () => {
      const uri = 'file:///fixtures/range-format.pcl';
      await session.open(
        uri,
        ['persona P {', 'intent: "x"', '  tone: direct', '}', ''].join('\n')
      );

      const edits = await session.rangeFormatting(uri, {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 0 },
      });

      expect(edits).not.toBeNull();
      expect(edits).toHaveLength(1);
      expect(edits![0]!.newText).toBe('  intent: "x"');
      // Only line 1's range — the already-correct `tone: direct` on line 2
      // is untouched, unlike full-document formatting.
      expect(edits![0]!.range).toEqual({
        start: { line: 1, character: 0 },
        end: { line: 1, character: 'intent: "x"'.length },
      });
      await session.close(uri);
    });

    it('answers nothing when the selection is already correctly indented', async () => {
      const uri = 'file:///fixtures/range-format-clean.pcl';
      await session.open(
        uri,
        ['persona P {', '  intent: "x"', '}', ''].join('\n')
      );

      const edits = await session.rangeFormatting(uri, {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 0 },
      });
      expect(edits).toBeNull();
      await session.close(uri);
    });
  });

  describe('the document manager', () => {
    it('forgets a document once it is closed', async () => {
      const uri = 'file:///fixtures/transient.pcl';
      await session.open(uri, DOCUMENT);
      expect(await session.documentSymbols(uri)).not.toBeNull();

      await session.close(uri);
      // The cache entry is dropped on close; a provider that still answered
      // would be serving a document the editor no longer has.
      expect(await session.documentSymbols(uri)).toBeNull();
    });

    it('re-analyses on every change, not only on the first open', async () => {
      const uri = 'file:///fixtures/reanalysed.pcl';
      await session.open(uri, 'persona One {\n  intent: "x"\n}\n');
      expect((await session.documentSymbols(uri))!.map((s) => s.name)).toEqual([
        'One',
      ]);

      await session.change(uri, 'persona Two {\n  intent: "x"\n}\n');
      expect((await session.documentSymbols(uri))!.map((s) => s.name)).toEqual([
        'Two',
      ]);
      await session.close(uri);
    });
  });
});

describe('a second server instance', () => {
  it('starts, serves and shuts down without leaving the first one behind', async () => {
    // Two servers over two stream pairs: the handles are per-connection, so a
    // provider holding module-level state would cross over here.
    const other = await startLspSession();
    try {
      const uri = 'file:///fixtures/second-server.pcl';
      await other.open(uri, DOCUMENT);
      expect((await other.documentSymbols(uri))!.map((s) => s.name)).toEqual([
        'Reviewer',
        'Writer',
        'Pair',
      ]);
    } finally {
      await other.dispose();
    }
  });
});
