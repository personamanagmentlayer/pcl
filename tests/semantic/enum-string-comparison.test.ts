/**
 * A String-typed value compared with an enum is refused (ADR-043 D7, F-U4):
 * a run carries a member's NAME, while a String may carry any text — the
 * member's value among them, which never matches. E_TYPE_001 on the
 * comparison, symmetric, its message repeating no value.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ENUM =
  'enum Channel { Email, Sms = "text" }\npersona A { intent: "a" }\n';

function workflow(input: string, when: string): string {
  return `${ENUM}workflow W {\n  input: ${input}\n  when: ${when}\n  steps: A\n}\n`;
}

/** Each error as `code written-span | message`. */
function errorsOf(
  source: string
): { code: string; text: string; message: string }[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error) => ({
    code: error.code,
    text: source.slice(error.span!.start.offset, error.span!.end.offset),
    message: error.message,
  }));
}

const fix = (declaration: string) =>
  `Declare the field as Channel (${declaration}): a run carries the member's name, and a String field may carry any text`;

describe('E_TYPE_001 — a String value compared with an enum', () => {
  it.each([
    [
      'member on the right',
      '{ c: String }',
      'input.c == Channel.Sms',
      'input: { c: Channel }',
    ],
    [
      'member on the left',
      '{ c: String }',
      'Channel.Sms != input.c',
      'input: { c: Channel }',
    ],
    [
      'an Option<String> field',
      '{ c: Option<String> }',
      'input.c == Channel.Email',
      'input: { c: Channel }',
    ],
    [
      'an input that is a String',
      'String',
      'input == Channel.Sms',
      'input: Channel',
    ],
  ])('%s is refused on the comparison', (_label, input, when, declaration) => {
    const errors = errorsOf(workflow(input, when));
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `E_TYPE_001 ${when}`,
    ]);
    expect(errors[0]!.message).toContain(fix(declaration));
    expect(errors[0]!.message).not.toContain('"text"');
    expect(errors[0]!.message).not.toContain('Sms');
  });

  it('a String field compared with an enum-typed field is refused alike', () => {
    const errors = errorsOf(
      workflow('{ a: Channel, b: String }', 'input.a == input.b')
    );
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      'E_TYPE_001 input.a == input.b',
    ]);
    expect(errors[0]!.message).toContain(fix('input: { b: Channel }'));
  });

  it.each([
    ['an enum-typed field', '{ c: Channel }', 'input.c == Channel.Sms'],
    [
      'a member on the left of an enum field',
      '{ c: Channel }',
      'Channel.Sms != input.c',
    ],
    ['an untyped input', 'Any', 'input == Channel.Sms'],
    ['a String field compared with text', '{ c: String }', 'input.c == "Sms"'],
  ])('%s is accepted', (_label, input, when) => {
    expect(errorsOf(workflow(input, when))).toEqual([]);
  });

  it('a literal compared with an enum stays M2, never this refusal', () => {
    const errors = errorsOf(workflow('{ c: Channel }', 'input.c == "text"'));
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_003']);
    expect(errors[0]!.message).not.toContain('String value is compared');
  });
});
