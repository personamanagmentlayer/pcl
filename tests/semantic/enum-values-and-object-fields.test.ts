/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an enum value is a literal, an object type lists fields
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two silent readings, each found while making types survive a document
 * round trip:
 *
 * - `enum E { a = 1 + 2 }` was read by the analyzer as `a = "a"`: any
 *   initializer that was not a literal fell back to the member's name. It is
 *   refused now (E_SEMANTIC_134), and `-1` — a literal written with a sign —
 *   is read as -1.
 * - `type F = { f(x: String): Int }` parsed a method into an object type and
 *   the analyzer skipped it: the shape compiled as `{}`. An object type lists
 *   fields only, and the parser refuses the rest (E_PARSE_003).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

function analysed(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors;
}

function parseErrors(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value.errors;
}

describe('E_SEMANTIC_134 — an enum value is a literal', () => {
  it.each([
    ['1 + 2', 14, 19],
    ['[1]', 14, 17],
    ['other', 14, 19],
  ])('refuses `a = %s` at the initializer', (initializer, start, end) => {
    const errors = analysed(`enum E { a = ${initializer}, b }`);
    expect(errors).toHaveLength(1);
    const [error] = errors;
    expect(error!.code).toBe(ErrorCode.SEMANTIC_ENUM_VALUE_NOT_LITERAL);
    expect(error!.message).toContain(
      "Enum member 'E.a' has a value that is not a"
    );
    expect(error!.message).toContain('Suggestion:');
    expect(error!.span?.start).toMatchObject({ line: 1, column: start });
    expect(error!.span?.end).toMatchObject({ line: 1, column: end });
  });

  it('accepts string, integer, negative integer and boolean values', () => {
    expect(
      analysed('enum E { a, b = "text", c = 3, d = -1, f = true }')
    ).toEqual([]);
  });

  it('a string compared with an enum is refused, the member being the one spelling (F-U4)', () => {
    const errors = analysed(`
      enum Level { low = 1, high = -1 }
      persona P { intent: "x" }
      workflow W {
        input: { level: Level }
        when: input.level == "high"
        steps: P
      }
    `);
    // "high" is a member's name written as a string: refused as a type
    // mismatch, Level.high named as the fix (ADR-043 D7, F-U4 M2).
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.TYPE_MISMATCH,
    ]);
    expect(errors[0]!.message).toContain('Write Level.high');
  });
});

describe('an enum may be named before it is declared, as an alias may', () => {
  it.each([
    ['a type alias', 'type A = { c: C }'],
    ['an interface property', 'interface I { c: C }'],
    [
      'a workflow input',
      'persona P { intent: "x" }\nworkflow W { input: { c: C } steps: P }',
    ],
    ['an exported alias', 'export type A = { c: C }'],
  ])('%s naming an enum declared further down', (_, before) => {
    expect(analysed(`${before}\nenum C { x, y }`)).toEqual([]);
  });

  it('reports a duplicate enum once, at the second declaration', () => {
    const errors = analysed('enum C { x }\nenum C { y }');
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
    ]);
    expect(errors[0]!.span?.start).toMatchObject({ line: 2, column: 1 });
  });

  it('an exported enum is collected once', () => {
    expect(analysed('type A = { c: C }\nexport enum C { x, y }')).toEqual([]);
  });
});

describe('E_PARSE_003 — an object type lists fields only', () => {
  it('refuses a method signature at the member', () => {
    const errors = parseErrors('type F = { body: String, f(x: String): Int }');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe(ErrorCode.PARSE_INVALID_SYNTAX);
    expect(errors[0]!.message).toContain(
      'A method signature, `f(…)`, is not a member of an object type at 1:26'
    );
    expect(errors[0]!.message).toContain('PCL has no methods');
    expect(errors[0]!.span?.start).toMatchObject({ line: 1, column: 26 });
  });

  it('refuses a fn member at the member', () => {
    const errors = parseErrors('type F = { fn f(x: String) -> Int }');
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_INVALID_SYNTAX,
    ]);
    expect(errors[0]!.message).toContain('A method signature, `f(…)`');
  });

  it('refuses an index signature after a field, at the member', () => {
    const errors = parseErrors('type M = { a: String, [k: String]: Int }');
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_INVALID_SYNTAX,
    ]);
    expect(errors[0]!.message).toContain(
      'An index signature is not a member of an object type at 1:23'
    );
    expect(errors[0]!.span?.start).toMatchObject({ line: 1, column: 23 });
  });

  it('names a leading index signature as one, not as a mapped type', () => {
    const errors = parseErrors('type M = { [k: String]: Int }');
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_INVALID_SYNTAX,
    ]);
    expect(errors[0]!.message).toContain(
      'An index signature is not a PCL type at 1:10'
    );
    expect(parseErrors('type M = { [K in Keys]: Int }')[0]!.message).toContain(
      'A mapped type is not a PCL type at 1:10'
    );
  });

  it('leaves the interface body to E_SEMANTIC_131', () => {
    expect(parseErrors('interface I { search(q: String): String }')).toEqual(
      []
    );
  });
});
