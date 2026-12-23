/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The lexer names the fault where it is, once
 *
 * Three defects, each held here with its exact diagnostic:
 *
 * - "Unexpected character" named the character *after* the offending one
 *   (`T€st` reported 's'), and split a character outside the BMP into two
 *   halves;
 * - a bad escape in a closed string stopped the string scan, so the rest of
 *   the string was read as code and its closing quote as the opening of an
 *   unterminated string — two diagnostics for one fault;
 * - `$` was accepted in identifiers, against LANGUAGE.md
 *   (`Identifier ::= [a-zA-Z_][a-zA-Z0-9_]*`).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { tokenize, TokenType } from '../../src/lexer';

/** `code@line:column first-line` for every diagnostic of `source`. */
function diagnostics(source: string): string[] {
  const result = tokenize(source);
  if (result.ok) return [];
  return result.error.map(
    (error) =>
      `${error.code}@${error.span!.start.line}:${error.span!.start.column} ${error.message.split('\n')[0]}`
  );
}

describe('an unexpected character is named at its own column', () => {
  it('names the character itself, not the next one', () => {
    expect(diagnostics('persona T€st { intent: "x" }')).toEqual([
      "E_PARSE_003@1:10 Unexpected character: '€'",
    ]);
  });

  it('spans exactly that character', () => {
    const result = tokenize('persona T€st');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error[0].span).toMatchObject({
      start: { line: 1, column: 10, offset: 9 },
      end: { line: 1, column: 11, offset: 10 },
    });
  });

  it('names a character outside the BMP whole, once', () => {
    // 😀 is two UTF-16 units; its low half is not a second fault.
    expect(diagnostics('persona T😀st')).toEqual([
      "E_PARSE_003@1:10 Unexpected character: '😀'",
    ]);
    const result = tokenize('persona T😀st');
    if (result.ok) throw new Error('lexed');
    expect(
      result.error[0].span!.end.offset - result.error[0].span!.start.offset
    ).toBe(2);
  });

  it('names each of several, at its own column', () => {
    expect(diagnostics('a Тест')).toEqual([
      "E_PARSE_003@1:3 Unexpected character: 'Т'",
      "E_PARSE_003@1:4 Unexpected character: 'е'",
      "E_PARSE_003@1:5 Unexpected character: 'с'",
      "E_PARSE_003@1:6 Unexpected character: 'т'",
    ]);
  });

  it('keeps characters outside the BMP inside strings', () => {
    const result = tokenize('"✅ 🚀"');
    expect(result.ok && result.value[0].value).toBe('✅ 🚀');
  });
});

describe('a bad escape is one diagnostic, and the string goes on', () => {
  it('reports only the escape in a closed string', () => {
    // At the backslash, and naming no character of the string (ADR-076 C6).
    expect(diagnostics('persona T { intent: "a\\qb" }')).toEqual([
      expect.stringMatching(
        /^E_PARSE_004@1:23 Unknown escape sequence\. Valid/
      ),
    ]);
    expect(
      diagnostics('persona Test { intent: "invalid \\x escape" }')
    ).toEqual([
      'E_PARSE_004@1:33 Invalid hex escape sequence: \\x takes exactly two hexadecimal digits',
    ]);
  });

  it('lexes what follows the string as it would without the fault', () => {
    // A second fault after the string is found, at its own place: the scanner
    // did not lose its position.
    expect(diagnostics('x: "a\\qb" y: €')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:6 /),
      "E_PARSE_003@1:14 Unexpected character: '€'",
    ]);
  });

  it('reports every bad escape of one string', () => {
    expect(diagnostics('"\\q\\w"')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:2 Unknown escape sequence\./),
      expect.stringMatching(/^E_PARSE_004@1:4 Unknown escape sequence\./),
    ]);
  });

  it('still reports a string that is really unterminated', () => {
    expect(diagnostics('"a\\qb')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:3 /),
      'E_PARSE_005@1:1 Unterminated string literal',
    ]);
  });

  it('does the same in a template, before and after a substitution', () => {
    expect(diagnostics('`a\\qb` x: €')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:3 /),
      "E_PARSE_003@1:11 Unexpected character: '€'",
    ]);
    expect(diagnostics('`${a}\\qb` x: €')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:6 /),
      "E_PARSE_003@1:14 Unexpected character: '€'",
    ]);
  });

  it('keeps line numbers after an escaped line break', () => {
    expect(diagnostics('"a\\\nb"\n€')).toEqual([
      expect.stringMatching(/^E_PARSE_004@1:1 /),
      "E_PARSE_003@3:1 Unexpected character: '€'",
    ]);
  });
});

describe('`$` is not an identifier character', () => {
  it('refuses it, with the grammar and the place `$` belongs', () => {
    const result = tokenize('persona T$x');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toHaveLength(1);
    expect(result.error[0].code).toBe('E_PARSE_003');
    expect(result.error[0].span!.start.column).toBe(10);
    expect(result.error[0].message).toContain("Unexpected character: '$'");
    expect(result.error[0].message).toContain('[a-zA-Z_][a-zA-Z0-9_]*');
    expect(result.error[0].message).toContain('${name}');
  });

  it('refuses it at the start of a word', () => {
    expect(diagnostics('$name')).toEqual([
      "E_PARSE_003@1:1 Unexpected character: '$'",
    ]);
  });

  it('still opens a substitution inside a template, and is text in a string', () => {
    const template = tokenize('`a ${b} c`');
    expect(template.ok).toBe(true);
    if (template.ok) {
      expect(template.value.map((t) => t.type)).toContain(
        TokenType.TEMPLATE_HEAD
      );
    }
    const text = tokenize('"^/srv/x\\\\.md$"');
    expect(text.ok && text.value[0].value).toBe('^/srv/x\\.md$');
  });

  it('accepts the documented identifier alphabet', () => {
    const result = tokenize('_a1 B_2 c');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        result.value.filter((t) => t.type !== TokenType.EOF).map((t) => t.value)
      ).toEqual(['_a1', 'B_2', 'c']);
    }
  });
});
