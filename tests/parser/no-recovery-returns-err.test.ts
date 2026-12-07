/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Without recovery, the parser returns Err; it never throws
 *
 * `parse(src, { errorRecovery: false })` threw the first refusal — a plain
 * PCLError object, not an Error — out of an API whose contract is a Result.
 * Every public parse entry point goes through `Parser.parse()`, so each is held
 * here: none throws, each answers Err with the refusal.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import * as Public from '../../src';
import {
  parse,
  parseExpression,
  parseProgram,
  parseType,
  parseWorkflowSteps,
  Parser,
} from '../../src/parser';
import { parseSource } from '../../src/loader';

const BROKEN_WORKFLOW = 'workflow W {\n steps: [A, B]\n}';
const NO_RECOVERY = { errorRecovery: false } as const;

describe('errorRecovery: false returns the refusal', () => {
  const cases: [string, () => unknown][] = [
    ['parse', () => parse(BROKEN_WORKFLOW, NO_RECOVERY)],
    [
      'parse (package entry point)',
      () => Public.parse(BROKEN_WORKFLOW, NO_RECOVERY),
    ],
    ['parseProgram', () => parseProgram(BROKEN_WORKFLOW, NO_RECOVERY)],
    ['Parser#parse', () => new Parser(BROKEN_WORKFLOW, NO_RECOVERY).parse()],
    ['parseExpression', () => parseExpression('1 +', NO_RECOVERY)],
    ['parseType', () => parseType('Map<', NO_RECOVERY)],
    ['parseWorkflowSteps', () => parseWorkflowSteps('A ->', NO_RECOVERY)],
  ];

  it.each(cases)('%s answers Err without throwing', (_, call) => {
    let result: { ok: boolean; error?: { code: string }[] } | undefined;
    expect(() => {
      result = call() as typeof result;
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.error?.length).toBeGreaterThan(0);
    expect(result?.error?.[0].code).toMatch(/^E_PARSE_/);
  });

  it('carries the first refusal with its position', () => {
    const result = parse(BROKEN_WORKFLOW, NO_RECOVERY);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toHaveLength(1);
    expect(result.error[0]).toMatchObject({
      code: 'E_PARSE_001',
      span: { start: { line: 2, column: 9 } },
    });
  });

  it('leaves recovery, the default, answering Ok with the diagnostics', () => {
    const result = parse(BROKEN_WORKFLOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.errors.map((e) => e.code)).toEqual(['E_PARSE_001']);
    }
  });

  it('parses a valid file the same with or without recovery', () => {
    const source = 'persona A { intent: "x" }';
    const strict = parse(source, NO_RECOVERY);
    expect(strict.ok).toBe(true);
    if (strict.ok) expect(strict.value.errors).toEqual([]);
  });

  it('parseSource, the loader entry point, answers a Result too', () => {
    expect(() => parseSource(BROKEN_WORKFLOW)).not.toThrow();
    const result = parseSource(BROKEN_WORKFLOW);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.errors.length).toBeGreaterThan(0);
  });
});

/**
 * The entry points that return a value **without** its diagnostics answer
 * `Err` when there is any: returning the part that parsed dropped the errors,
 * and `transpile()` emitted a document missing the persona that failed.
 */
describe('an entry point without diagnostics fails closed', () => {
  // Alice fails to parse; Bob does. The output must not be "Bob alone".
  const HALF_BROKEN =
    'persona Alice {\n  intent: "a" <<<SYNTAX ERROR>>>\n}\npersona Bob { intent: "b" }';

  it('parseProgram answers Err with the errors, under recovery too', () => {
    const result = parseProgram(HALF_BROKEN);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map((e) => e.code)).toEqual(['E_PARSE_001']);
    expect(result.error[0].span?.start).toMatchObject({ line: 2, column: 17 });
  });

  it('transpile emits nothing for a file that did not parse, in every target', () => {
    for (const target of ['json', 'yaml', 'markdown', 'prompt', 'typescript']) {
      const result = Public.transpile(HALF_BROKEN, { target } as never);
      expect(result.ok, target).toBe(false);
      if (!result.ok) {
        expect(
          result.error.map((e) => e.code),
          target
        ).toEqual(['E_PARSE_001']);
      }
    }
  });

  it('transpile still emits a file that parsed', () => {
    const result = Public.transpile('persona Bob { intent: "b" }', {
      target: 'json',
    } as never);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toContain('Bob');
  });

  it('parseProgram answers Ok only for a program with no error', () => {
    const result = parseProgram('persona Bob { intent: "b" }');
    if (!result.ok) {
      throw new Error(result.error.map((e) => e.message).join('; '));
    }
    expect(result.value.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });

  it('parseExpression refuses an expression followed by what does not parse', () => {
    // `1) persona {` parses as the expression `1`, then fails: answering `1`
    // would drop the rest of what was written.
    const result = parseExpression('1) persona {');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error[0].code).toMatch(/^E_PARSE_/);
  });

  it('parseType refuses a type followed by what does not parse', () => {
    const result = parseType('String\npersona {');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error[0].code).toMatch(/^E_PARSE_/);
  });
});
