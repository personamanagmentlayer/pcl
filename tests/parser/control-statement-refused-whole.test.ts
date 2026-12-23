/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a control statement is refused whole, whatever its blocks hold
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `if (x) { tone: formal }` in a persona body gave `E_PARSE_001 Unexpected
 * token: KEYWORD` on `tone`: the block was read as statements, and a persona
 * property is none. The analyzer refuses a control statement whole without
 * descending into it (E_SEMANTIC_063, ADR-025 D2), so its blocks are now read
 * as balanced braces. An `else` with no `if` and a `switch (…) { … }` have no
 * node: the parser refuses them with the same words.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

interface Found {
  parse: [string, number, number][];
  analyze: [string, number, number][];
  messages: string[];
}

function diagnose(source: string): Found {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const where = (e: {
    code: string;
    span?: { start: { line: number; column: number } };
  }): [string, number, number] => [
    e.code,
    e.span?.start.line ?? 0,
    e.span?.start.column ?? 0,
  ];
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    parse: parsed.value.errors.map(where),
    analyze: analysis.value.errors.map(where),
    messages: [...parsed.value.errors, ...analysis.value.errors].map(
      (e) => e.message
    ),
  };
}

const inPersona = (statement: string): string =>
  `persona A {\n  intent: "a"\n  ${statement}\n  depth: nonsense\n}\n`;

// `depth: nonsense` after the statement proves the rest of the body still reads.
const DEPTH = ['E_SEMANTIC_007', 4, 10] as [string, number, number];

describe('a control statement in a persona body', () => {
  it.each([
    ['if (x) { tone: formal }', 'if'],
    ['if tone == "formal" { depth: thorough } else { depth: shallow }', 'if'],
    ['if (x) { tone: formal } else if (y) { tone: casual }', 'if'],
    ['while (x) { if (y) { tone: formal } }', 'while'],
    ['try { tone: formal } catch (e) { tone: casual }', 'try/catch'],
  ])('%s is E_SEMANTIC_063 at its keyword', (statement, construct) => {
    const found = diagnose(inPersona(statement));
    expect(found.parse).toEqual([]);
    expect(found.analyze).toEqual([['E_SEMANTIC_063', 3, 3], DEPTH]);
    expect(found.messages[0]).toContain(`'${construct}' is not part of PCL`);
    expect(found.messages[0]).toContain(
      construct === 'try/catch'
        ? 'retry { max_attempts: 3 }'
        : 'if <condition> then A else B'
    );
  });

  it.each([
    ['else { tone: formal }', 'else'],
    ['else if (x) { tone: formal } else { tone: casual }', 'else'],
    ['switch (x) { case 1: tone: formal }', 'switch'],
  ])('%s is refused by the parser with the same words', (statement, word) => {
    const found = diagnose(inPersona(statement));
    expect(found.parse).toEqual([['E_SEMANTIC_063', 3, 3]]);
    expect(found.analyze).toEqual([DEPTH]);
    expect(found.messages[0]).toContain(`'${word}' is not part of PCL`);
  });

  it('switch and else stay property names where a property is written', () => {
    for (const property of ['switch: true', 'else: "x"']) {
      const found = diagnose(inPersona(property));
      expect(found.parse).toEqual([]);
      expect(found.analyze.map(([code]) => code).sort()).toEqual([
        'E_SEMANTIC_007',
        'E_SEMANTIC_138',
      ]);
    }
  });
});

describe('at the top of a file', () => {
  it.each([
    ['if (x) { tone: formal }', 'analyze'],
    ['else { }', 'parse'],
    ['switch (x) { case 1: tone: formal }', 'parse'],
  ])('%s is E_SEMANTIC_063 at 1:1, reported by %s', (statement, phase) => {
    const found = diagnose(
      `${statement}\npersona A {\n  intent: "a"\n  depth: nonsense\n}\n`
    );
    const refusal = ['E_SEMANTIC_063', 1, 1];
    expect(found.parse).toEqual(phase === 'parse' ? [refusal] : []);
    expect(found.analyze).toEqual(
      phase === 'parse' ? [DEPTH] : [refusal, DEPTH]
    );
  });
});

describe('an unclosed block is still a parse error', () => {
  it('reports the missing brace', () => {
    const parsed = parse(
      'persona A {\n  intent: "a"\n  if (x) { tone: formal\n}\n'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.code)).toEqual(['E_PARSE_002']);
  });
});
