/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a value checked against `Map`, `Set`, `Tuple`, `Option`, `Result`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-072 D1: the verifier a workflow input is checked by (`checkInput`)
 * knows the five forms, strictly — a `Set` item repeated is refused, never
 * dropped; `1` is not `"1"`; a key outside a `Map`'s enum is refused; a
 * `Result` is discriminated by `ok`; nothing is coerced. A refusal names a
 * path and a type, never the value. Then the same, through a real run.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { inputTypeReader } from '../../src/compose/capability-desugar';
import { checkInput, inputTypeSource } from '../../src/compose/input-type';
import { admitsEveryText } from '../../src/compose/state-machine';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime } from '../../src/runtime';
import { admitsList } from '../../src/semantic/loop-iterable';
import { parseAnalysed } from '../helpers/analysed';

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

/** The input type `type T = …` denotes, read as a workflow input would be. */
function typeOf(declaration: string) {
  const statements = program(
    `enum Lang { Python, Go }\n${declaration}`
  ).statements;
  const alias = statements.find(
    (s): s is AST.TypeDeclaration => s.kind === 'TypeDeclaration'
  )!;
  const reading = inputTypeReader(statements).node(alias.type, alias);
  if (!reading.ok) throw new Error(reading.message);
  return reading.type;
}

describe('Set<T>', () => {
  const tags = typeOf('type T = Set<String>');

  it('admits distinct items', () => {
    expect(checkInput(tags, ['a', 'b'])).toEqual([]);
  });

  it('refuses a repeated item, naming its index and the first one, never the value', () => {
    const violations = checkInput(tags, ['secret', 'b', 'secret']);
    expect(violations).toEqual([
      '"input[2]" repeats item 0: a Set<String> holds each value once',
    ]);
    expect(violations.join()).not.toContain('secret');
  });

  it('compares as typed JSON: 1 and "1" are two items', () => {
    expect(checkInput(typeOf('type T = Set<Int | String>'), [1, '1'])).toEqual(
      []
    );
  });

  it('refuses what is not an array, and an item of the wrong type', () => {
    expect(checkInput(tags, 'a')).toEqual([
      '"input" is string, expected Set<String>',
    ]);
    expect(checkInput(tags, ['a', 3])).toEqual([
      '"input[1]" is number, expected String',
    ]);
  });
});

describe('Map<K, V>', () => {
  it('a String key admits any key, each value checked', () => {
    const counts = typeOf('type T = Map<String, Int>');
    expect(checkInput(counts, { a: 1, b: 2 })).toEqual([]);
    expect(checkInput(counts, { a: '1' })).toEqual([
      '"input.a" is string, expected Int',
    ]);
    expect(checkInput(counts, ['a'])).toEqual([
      '"input" is an array, expected Map<String, Int>',
    ]);
  });

  it('literal keys are each optional, and no other key is admitted', () => {
    const byLang = typeOf('type T = Map<"python" | "go", Int>');
    expect(checkInput(byLang, {})).toEqual([]);
    expect(checkInput(byLang, { python: 1 })).toEqual([]);
    const violations = checkInput(byLang, { python: 1, Rust: 2 });
    expect(violations).toEqual([
      '"input" holds a field its type does not declare',
    ]);
    expect(violations.join()).not.toContain('Rust');
  });
});

describe('Option<T>', () => {
  const maybe = typeOf('type T = Option<Int>');

  it('admits null and a T, nothing else, and coerces nothing', () => {
    expect(checkInput(maybe, null)).toEqual([]);
    expect(checkInput(maybe, 3)).toEqual([]);
    expect(checkInput(maybe, '3')).toEqual(['"input" is string, expected Int']);
  });

  it('a field Option<T> may be null, but its key is still required (D6)', () => {
    const shape = typeOf('type T = { a: Option<Int>, b?: Int }');
    expect(checkInput(shape, { a: null })).toEqual([]);
    expect(checkInput(shape, {})).toEqual([
      '"input.a" is missing (expected Option<Int>)',
    ]);
    expect(checkInput(shape, { a: 1, b: null })).toEqual([
      '"input.b" is null, expected Int',
    ]);
  });
});

describe('Tuple<A, B>', () => {
  const pair = typeOf('type T = Tuple<String, Int>');

  it('checks each position and the length', () => {
    expect(checkInput(pair, ['a', 1])).toEqual([]);
    expect(checkInput(pair, [1, 'a'])).toEqual([
      '"input[0]" is number, expected String',
      '"input[1]" is string, expected Int',
    ]);
    expect(checkInput(pair, ['a', 1, 2])).toEqual([
      '"input" is an array of 3, expected [String, Int]',
    ]);
  });
});

describe('Result<T, E>', () => {
  const outcome = typeOf('type T = Result<Int, String>');

  it('admits each branch with its own field', () => {
    expect(checkInput(outcome, { ok: true, value: 1 })).toEqual([]);
    expect(checkInput(outcome, { ok: false, error: 'no' })).toEqual([]);
  });

  it('refuses a branch carrying the other branch’s field, and a missing ok', () => {
    expect(checkInput(outcome, { ok: false, value: 1 })).toEqual([
      '"input.error" is missing (expected String)',
      '"input" holds a field its type does not declare',
    ]);
    expect(checkInput(outcome, { value: 1 })).toEqual([
      '"input" is object, expected Result<Int, String> — an object whose ok is true or false',
    ]);
    expect(checkInput(outcome, { ok: 'true', value: 1 })).toEqual([
      '"input" is object, expected Result<Int, String> — an object whose ok is true or false',
    ]);
  });
});

describe('the forms are spelled as written (D4)', () => {
  it.each([
    ['type T = Map<String, Int>', 'Map<String, Int>'],
    ['type T = Map<"python" | "go", Int>', 'Map<"python" | "go", Int>'],
    ['type T = Set<String>', 'Set<String>'],
    ['type T = Option<{ a: Int }>', 'Option<{ a: Int }>'],
    ['type T = Result<Int, String>', 'Result<Int, String>'],
    ['type T = Tuple<String, Int>', '[String, Int]'],
  ])('%s', (declaration, shown) => {
    expect(inputTypeSource(typeOf(declaration))).toBe(shown);
  });
});

describe('the consumers of an input type read the new forms', () => {
  it('a Set, or an Option of a list, is iterable by loop … for; a Map and a Result are not', () => {
    expect(admitsList(typeOf('type T = Set<String>'))).toBe(true);
    expect(admitsList(typeOf('type T = Option<Array<String>>'))).toBe(true);
    expect(admitsList(typeOf('type T = Map<String, Int>'))).toBe(false);
    expect(admitsList(typeOf('type T = Result<Int, String>'))).toBe(false);
  });

  it('Option<String> admits every text, for a state machine runner', () => {
    expect(admitsEveryText(typeOf('type T = Option<String>'))).toBe(true);
    expect(admitsEveryText(typeOf('type T = Set<String>'))).toBe(false);
  });
});

describe('through a real run (ADR-043 D7)', () => {
  const SOURCE = `persona A { intent: "a" }
workflow W {
  input: { tags: Set<String>, counts: Map<String, Int>, note: Option<String> }
  steps: A
}`;

  it('refuses before step 1 an input with a repeated Set item', async () => {
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'ok' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(program(SOURCE));
    const refused = await runtime.runWorkflow('W', {
      tags: ['a', 'a'],
      counts: {},
      note: null,
    });
    expect(
      (refused as unknown as { error: { code: string; message: string } }).error
    ).toMatchObject({ code: 'WORKFLOW_INPUT_REFUSED' });
    expect(provider.requests).toEqual([]);
  });

  it('runs a conforming input', async () => {
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'ok' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(program(SOURCE));
    const run = await runtime.runWorkflow('W', {
      tags: ['a', 'b'],
      counts: { a: 1 },
      note: null,
    });
    expect((run as unknown as { error?: unknown }).error).toBeUndefined();
    expect(provider.requests).toHaveLength(1);
  });
});
