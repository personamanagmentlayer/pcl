/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Tests: Guards That Decide a Name Follows a Keyword
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Five guards decided whether a name follows a keyword by testing
 * `=== TokenType.IDENTIFIER`, while the parser they guard (`parseIdentifier`)
 * also accepts PERSONA_ID — which is how the lexer classifies any
 * all-uppercase word. `WEB_SEARCH` is the natural spelling for a tool id, and
 * `OUTER` for a loop label, so the narrow test dropped exactly the names
 * authors write. One cause, three user-visible outcomes, all asserted here.
 *
 * With a narrower guard (`=== TokenType.IDENTIFIER`) the declaration fell
 * through to an expression statement and disappeared from the program, so the
 * analyzer then reported E_SEMANTIC_042 "unknown capability" for a name the
 * file had just declared. Changing one letter made the same file compile.
 *
 * `parse()` always returns Ok and collects errors: these tests assert the
 * produced AST and the diagnostics, never `result.ok` alone.
 */

import { describe, expect, it } from 'vitest';
import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';

function parseSource(source: string) {
  const result = parse(source);
  if (!result.ok) {
    throw new Error('parse() is expected to return Ok with collected errors');
  }
  return result.value;
}

function capabilityNames(source: string): string[] {
  const parsed = parseSource(source);
  expect(parsed.errors).toEqual([]);
  return parsed.program.statements
    .filter(
      (s): s is AST.CapabilityDeclaration => s.kind === 'CapabilityDeclaration'
    )
    .map((s) => s.id.name);
}

function declarationOf(name: string): string {
  return [
    `capability ${name} {`,
    '  input { query: String }',
    '  output { result: String }',
    '}',
    'persona Agent {',
    '  intent: "answer questions"',
    `  capabilities: [${name}]`,
    '}',
    '',
  ].join('\n');
}

describe('capability declarations accept every identifier spelling', () => {
  // The lexer sends an all-uppercase word through as PERSONA_ID, so each of
  // these used to vanish from the program while the mixed-case spelling of the
  // very same file parsed cleanly.
  it.each([
    ['all uppercase with an underscore', 'WEB_SEARCH'],
    ['all uppercase', 'SEARCH'],
    ['a single uppercase letter', 'S'],
    ['a two-letter acronym', 'DB'],
    ['uppercase with a digit', 'OCR2'],
  ])('parses a capability named %s', (_label, name) => {
    expect(capabilityNames(declarationOf(name))).toEqual([name]);
  });

  it.each([
    ['mixed case', 'Web_search'],
    ['lower case', 'search'],
    ['camel case', 'webSearch'],
  ])('still parses a capability named %s', (_label, name) => {
    expect(capabilityNames(declarationOf(name))).toEqual([name]);
  });

  it('produces no diagnostics for an all-uppercase capability a persona uses', () => {
    const parsed = parseSource(declarationOf('WEB_SEARCH'));

    expect(parsed.errors).toEqual([]);
    expect(parsed.program.statements.map((s) => s.kind)).toEqual([
      'CapabilityDeclaration',
      'PersonaDeclaration',
    ]);
  });
});

describe('a name after a keyword accepts every identifier spelling', () => {
  // The same narrowness sat on five guards, with three different user-visible
  // outcomes. These two are the ones a reader meets: a label the analyzer means
  // to refuse, and a loop whose brace the author was blamed for omitting.
  it('keeps an all-uppercase break label, so the analyzer can refuse it', () => {
    const parsed = parseSource('while (true) {\n  break OUTER;\n}\n');
    expect(parsed.errors).toEqual([]);

    const whileStmt = parsed.program.statements.find(
      (s): s is AST.WhileStatement => s.kind === 'WhileStatement'
    );
    const body = whileStmt?.body as AST.BlockStatement | undefined;
    const breakStmt = body?.statements.find(
      (s): s is AST.BreakStatement => s.kind === 'BreakStatement'
    );

    // Dropped, the label never reached the analyzer and the author was told
    // "Unknown identifier: OUTER" instead of "Labelled 'break' is not
    // supported" — a diagnostic about the wrong thing entirely.
    expect(breakStmt?.label?.name).toBe('OUTER');
  });

  it.each([
    ['lower case', 'outer'],
    ['all uppercase', 'OUTER'],
    ['mixed case', 'Outer'],
  ])('parses `loop %s { … }` as a loop statement', (_label, name) => {
    const parsed = parseSource(`loop ${name} {\n  break;\n}\n`);

    // `loop OUTER {` used to produce two diagnostics — `Expected "{"` for the
    // brace that is right there, then `Unexpected token: RBRACE` — and no
    // statement at all.
    expect(parsed.errors).toEqual([]);
    expect(parsed.program.statements.map((s) => s.kind)).toEqual([
      'LoopStatement',
    ]);
  });
});

describe('`capability` stays a contextual word', () => {
  it('reads `capability:` inside a persona as a property, not a declaration', () => {
    const parsed = parseSource(
      [
        'persona P {',
        '  intent: "x"',
        '  capability: "a plain property value"',
        '}',
        '',
      ].join('\n')
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });

  it('keeps `capabilities:` disambiguated by the token after the colon', () => {
    // `[` is the PCL construct; `{` is the ARAL manifest mapping. A file and a
    // document have to decide the same way, so both must parse.
    const asList = parseSource(declarationOf('TOOL'));
    const asMapping = parseSource(
      [
        'persona P {',
        '  intent: "x"',
        '  capabilities: {',
        '    autonomy_level: "supervised"',
        '  }',
        '}',
        '',
      ].join('\n')
    );

    expect(asList.errors).toEqual([]);
    expect(asMapping.errors).toEqual([]);
    expect(asList.program.statements.map((s) => s.kind)).toEqual([
      'CapabilityDeclaration',
      'PersonaDeclaration',
    ]);
    expect(asMapping.program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });
});
