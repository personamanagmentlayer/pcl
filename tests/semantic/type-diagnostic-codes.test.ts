/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every type diagnostic names its own code
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The analyzer's `error()` defaulted its code to `E_TYPE_001` (Type Mismatch),
 * so every call that forgot one reported a mismatch: "Unknown type: Map",
 * "Cannot export 'Nope'", "Duplicate declaration: A", "Unknown persona" in a
 * workflow step — the same code as in a team member was `E_TYPE_002` (measured
 * 2026-10-17). The code now has no default, and each condition has one:
 *
 * | condition                                   | code             |
 * | ------------------------------------------- | ---------------- |
 * | a value or operator of the wrong type       | `E_TYPE_001`     |
 * | a name nothing declares                     | `E_TYPE_002`     |
 * | an argument its parameter does not accept   | `E_TYPE_003`     |
 * | a member the type does not declare          | `E_TYPE_004`     |
 * | the wrong number of (type) arguments        | `E_SEMANTIC_103` |
 * | two declarations of one name                | `E_SEMANTIC_104` |
 *
 * `E_TYPE_003` and `E_TYPE_004` were emitted only from branches nothing
 * reached. They are reached now where the language has the case: a workflow
 * condition is typed against what the evaluator provides — the declared
 * `input` of a `when`, and the built-in functions with their signatures.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

function errorsOf(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors;
}

function spanText(source: string, error: PCLError): string {
  return source.slice(error.span!.start.offset, error.span!.end.offset);
}

function only(source: string, code: string, message: string, text: string) {
  const errors = errorsOf(source);
  expect(errors.map((e) => e.code)).toEqual([code]);
  expect(errors[0]!.message).toContain(message);
  expect(errors[0]!.message).toContain('Suggestion:');
  expect(spanText(source, errors[0]!)).toBe(text);
}

describe('E_TYPE_002 — a name nothing declares', () => {
  it.each([
    [
      'an unknown type',
      'type M = Mapping<String, Int>',
      'Unknown type: Mapping',
      'Mapping',
    ],
    [
      'an export of nothing',
      'export { Nope }',
      "Cannot export 'Nope': symbol not found",
      'Nope',
    ],
    [
      'an unknown workflow step',
      'workflow W {\n  steps: Nobody\n}',
      'Unknown persona: Nobody',
      'Nobody',
    ],
    [
      'an unknown team member',
      'team T {\n  members: [Ghost]\n}',
      'Unknown persona: Ghost',
      'Ghost',
    ],
    [
      'an unknown identifier in a computed value',
      'persona P {\n  intent: "p"\n  constraints {\n    max_tokens <= base\n  }\n  max_tokens: 100\n}',
      'Unknown identifier: base',
      'base',
    ],
  ])('%s', (_case, source, message, text) => {
    only(source, 'E_TYPE_002', message, text);
  });
});

describe('E_SEMANTIC_104 — two declarations of one name', () => {
  it.each([
    ['persona', 'persona A { intent: "a" }\npersona A { intent: "b" }'],
    ['type', 'type T = String\ntype T = Int'],
    [
      'team',
      'persona P { intent: "p" }\nteam X { members: [P] }\nteam X { members: [P] }',
    ],
  ])('refuses a second %s', (_kind, source) => {
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_104']);
    expect(errors[0]!.message).toMatch(/Duplicate (\w+ )?declaration/);
    expect(errors[0]!.message).toContain('Rename one of the two declarations');
  });
});

describe('E_TYPE_001 — a value of the wrong type', () => {
  it('refuses a numeric operator on a string field', () => {
    const source =
      'persona P {\n  intent: "p"\n  style: "terse"\n  constraints {\n    style <= 3\n  }\n}';
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toContain('E_TYPE_001');
    expect(errors.find((e) => e.code === 'E_TYPE_001')!.message).toContain(
      "Operator '<=' cannot be used with field 'style'"
    );
  });

  it('refuses a team member that names something other than a persona', () => {
    const source =
      'type Shape = { a: String }\nteam T {\n  members: [Shape]\n}';
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_001']);
    expect(errors[0]!.message).toContain('Shape is not a persona');
    expect(errors[0]!.message).toContain('Only personas can be team members');
  });
});

describe('E_TYPE_004 — a member the type does not declare', () => {
  it('refuses a constraint on a field the persona does not declare', () => {
    only(
      'persona P {\n  intent: "p"\n  constraints {\n    foo <= 3\n  }\n}',
      'E_TYPE_004',
      'Constraint references unknown field: foo',
      'foo <= 3'
    );
  });

  it("refuses a read of a field the `when` input's declared type lacks", () => {
    const source =
      'type Request = { topic: String }\npersona P { intent: "p" }\n' +
      'workflow W {\n  input: Request\n  when: input.topci == "billing"\n  steps: P\n}';
    only(
      source,
      'E_TYPE_004',
      "Property 'topci' does not exist on type { topic: String }",
      'topci'
    );
    expect(errorsOf(source)[0]!.message).toContain('The type declares: topic');
  });

  it('accepts a read of a declared field', () => {
    expect(
      errorsOf(
        'persona P { intent: "p" }\n' +
          'workflow W {\n  input: { topic: String }\n  when: input.topic == "billing"\n  steps: P\n}'
      )
    ).toEqual([]);
  });

  it('does not type a `when` whose workflow declares no input', () => {
    expect(
      errorsOf(
        'persona P { intent: "p" }\nworkflow W {\n  when: input.anything == 1\n  steps: P\n}'
      )
    ).toEqual([]);
  });

  it("does not type a step condition's input: it is the previous step's output", () => {
    expect(
      errorsOf(
        'persona P { intent: "p" }\npersona Q { intent: "q" }\n' +
          'workflow W {\n  input: { topic: String }\n' +
          '  steps: P -> if (input.score > 3) then Q\n}'
      )
    ).toEqual([]);
  });
});

describe('E_TYPE_003 / E_SEMANTIC_103 — a call to a condition function', () => {
  const workflow = (condition: string) =>
    'persona P { intent: "p" }\n' +
    `workflow W {\n  input: { n: Int, tags: Array<String> }\n  when: ${condition}\n  steps: P\n}`;

  it('refuses an argument the function does not accept, at the argument', () => {
    const source = workflow('length(input.n) > 2');
    only(
      source,
      'E_TYPE_003',
      "Argument type 'Int' is not assignable to parameter type 'String | Array<Any>'",
      'input.n'
    );
  });

  it('accepts an argument the function does accept', () => {
    expect(errorsOf(workflow('length(input.tags) > 2'))).toEqual([]);
  });

  it.each([
    [
      'too many',
      'length(input.tags, input.tags) > 2',
      'Expected 1 argument, got 2',
    ],
    ['too few', 'isNull()', 'Expected 1 argument, got 0'],
  ])('refuses %s arguments', (_case, condition, message) => {
    const errors = errorsOf(workflow(condition));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0]!.message).toContain(message);
  });

  it('sees nothing of the file in a condition: a persona is not a value there', () => {
    // Refused once, by the vocabulary check, and not typed a second time.
    const errors = errorsOf(workflow('P == 1'));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_019']);
  });
});
