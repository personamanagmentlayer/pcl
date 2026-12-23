/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `Map`, `Set`, `Tuple`, `Option`, `Result` are types (ADR-072)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The five names were reserved words refused as `E_TYPE_002 Unknown type`,
 * while the documentation announced them. Each is now a type, defined by its
 * expansion, with the constraints of ADR-072 — one refusal probe per code,
 * asserting the code and the position an editor underlines.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { inputTypeReader } from '../../src/compose/capability-desugar';
import { checkInput } from '../../src/compose/input-type';
import { parse } from '../../src/parser';
import {
  analyze,
  ArrayType,
  BuiltinTypes,
  MapType,
  ObjectType,
  OptionType,
  ResultType,
  SetType,
  TupleType,
  type Type,
} from '../../src/semantic';
import type { PCLError } from '../../src/types';

function errorsOf(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  // A constant nobody reads is E_SEMANTIC_064: not what these cases are about.
  return analysis.value.errors.filter((e) => e.code !== 'E_SEMANTIC_064');
}

/** `[code, line:column, first line of the message]` of each error. */
function at(source: string): [string, string, string][] {
  return errorsOf(source).map((e) => [
    e.code,
    `${e.span?.start.line}:${e.span?.start.column}`,
    e.message.split('\n')[0]!,
  ]);
}

describe('the five forms are accepted', () => {
  it.each([
    'type M = Map<String, Int>',
    'type M = Map<"a" | "b", Int>',
    'type S = Set<String>',
    'type S = Set<Int | Bool>',
    'enum Lang { Python, Go }\ntype S = Set<Lang>',
    'type T = Tuple<String, Int>',
    `type T = Tuple<${Array(16).fill('Int').join(', ')}>`,
    'type O = Option<String>',
    'type O = Option<{ a: Int }>',
    'type R = Result<{ id: String }, String>',
    'type D<K extends String, V> = Map<K, V>\ntype E = D<String, Int>',
    'type U<T extends String | Int> = Set<T>\ntype V = U<String>',
    'type Box<T> = { v: Option<T> }\ntype B = Box<String>',
  ])('%s', (source) => {
    expect(errorsOf(source)).toEqual([]);
  });

  it('no longer reports any of the five as an unknown type', () => {
    for (const name of [
      'Map<String, Int>',
      'Set<Int>',
      'Tuple<Int, Int>',
      'Option<Int>',
      'Result<Int, String>',
    ]) {
      expect(errorsOf(`type X = ${name}`).map((e) => e.code)).not.toContain(
        'E_TYPE_002'
      );
    }
  });
});

describe('E_SEMANTIC_210 — a Map key is a string', () => {
  it.each([
    ['type M = Map<Int, String>', '1:14', 'Map key type Int is not a string'],
    [
      'type M = Map<{ a: Int }, String>',
      '1:14',
      'Map key type { a: Int } is not a string',
    ],
    [
      'type M = Map<"a" | 1, String>',
      '1:14',
      'Map key type "a" | 1 is not a string',
    ],
    ['type D<K, V> = Map<K, V>', '1:20', 'Map key type K is not a string'],
  ])('%s', (source, position, message) => {
    expect(at(source)).toEqual([['E_SEMANTIC_210', position, message]]);
    expect(errorsOf(source)[0]!.message).toContain(
      'Array<{ key: K, value: V }>'
    );
  });
});

describe('an enum key is its member names (ADR-043 D7, F-U4)', () => {
  it.each([
    'enum Lang { Python, Go }\ntype M = Map<Lang, Int>',
    // Members with integer values: the keys are still the names, strings.
    'enum N { A = 1, B = 2 }\ntype M = Map<N, Int>',
    'enum Lang { Python, Go }\ntype L = Lang\ntype M = Map<L, Int>',
    'enum Channel { Email, Sms = "text" }\ntype S = Set<Channel>',
  ])('%s is accepted', (source) => {
    expect(errorsOf(source)).toEqual([]);
  });

  it('a workflow input keyed by an enum checks each key as a name, never a value', () => {
    const parsed = parse(
      'enum Channel { Email, Sms = "text" }\npersona A { intent: "a" }\nworkflow W {\n  input: Map<Channel, Int>\n  steps: A\n}'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const workflow = parsed.value.program.statements.find(
      (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
    )!;
    const reading = inputTypeReader(parsed.value.program.statements).workflow(
      workflow
    );
    if (reading === null || !reading.ok) throw new Error('expected a reading');
    expect(checkInput(reading.type, { Sms: 1, Email: 2 })).toEqual([]);
    expect(checkInput(reading.type, { text: 1 })).toEqual([
      '"input" holds a field its type does not declare',
    ]);
  });
});

describe('E_SEMANTIC_211 — a Set element compares as a JSON scalar', () => {
  it.each([
    ['type S = Set<Float>', 'Float'],
    ['type S = Set<Any>', 'Any'],
    ['type S = Set<{ a: Int }>', '{ a: Int }'],
    ['type S = Set<Array<Int>>', 'Array<Int>'],
    ['type S = Set<Option<Int>>', 'Option<Int>'],
    ['type S = Set<Int | Float>', 'Int | Float'],
    ['type U<T> = Set<T>', 'T'],
  ])('%s', (source, shown) => {
    expect(at(source)).toEqual([
      [
        'E_SEMANTIC_211',
        source.startsWith('type U') ? '1:17' : '1:14',
        `Set element type ${shown} cannot be compared for uniqueness`,
      ],
    ]);
  });
});

describe('E_SEMANTIC_212 — a tuple holds 2 to 16 elements, in either spelling', () => {
  it('Tuple<A> is refused, naming the element type as the fix', () => {
    expect(at('type T = Tuple<String>')).toEqual([
      [
        'E_SEMANTIC_212',
        '1:10',
        'A tuple holds 2 to 16 elements; this Tuple has 1',
      ],
    ]);
    expect(errorsOf('type T = Tuple<String>')[0]!.message).toContain(
      'Array<T>'
    );
  });

  it('Tuple of 17 is refused, naming an object type as the fix', () => {
    const source = `type T = Tuple<${Array(17).fill('Int').join(', ')}>`;
    expect(at(source)).toEqual([
      [
        'E_SEMANTIC_212',
        '1:10',
        'A tuple holds 2 to 16 elements; this Tuple has 17',
      ],
    ]);
    expect(errorsOf(source)[0]!.message).toContain(
      'object type with named fields'
    );
  });

  it('[A, B, …] of 17 is held to the same bound', () => {
    const source = `type T = [${Array(17).fill('Int').join(', ')}]`;
    expect(at(source)).toEqual([
      [
        'E_SEMANTIC_212',
        '1:10',
        'A tuple holds 2 to 16 elements; this one has 17',
      ],
    ]);
  });

  it('[A, B, …] of 16 passes', () => {
    expect(errorsOf(`type T = [${Array(16).fill('Int').join(', ')}]`)).toEqual(
      []
    );
  });
});

describe('E_SEMANTIC_213 — Option of a type that admits null', () => {
  it.each([
    ['type O = Option<Option<String>>', 'Option<Option<String>>'],
    ['type O = Option<Any>', 'Option<Any>'],
    ['type O = Option<Unknown>', 'Option<Unknown>'],
    ['type O = Option<Int | Option<String>>', 'Option<Int | Option<String>>'],
  ])('%s', (source, shown) => {
    expect(at(source)).toEqual([
      [
        'E_SEMANTIC_213',
        '1:17',
        `${shown} wraps a type that already admits null`,
      ],
    ]);
  });

  it('is checked after substitution, at the reference that supplies the argument (D7)', () => {
    expect(
      at('type Box<T> = { v: Option<T> }\ntype B = Box<Option<String>>')
    ).toEqual([
      [
        'E_SEMANTIC_213',
        '2:10',
        'Option<Option<String>> wraps a type that already admits null',
      ],
    ]);
  });
});

describe('E_SEMANTIC_214 — Void or Never as an argument', () => {
  it.each([
    [
      'type O = Option<Void>',
      '1:17',
      'Option cannot hold Void: it names the absence of a value',
    ],
    [
      'type R = Result<Never, String>',
      '1:17',
      'Result cannot hold Never: it names the absence of a value',
    ],
    [
      'type M = Map<String, Void>',
      '1:22',
      'Map cannot hold Void: it names the absence of a value',
    ],
  ])('%s', (source, position, message) => {
    expect(at(source)).toEqual([['E_SEMANTIC_214', position, message]]);
  });

  it('through a generic alias, at the reference', () => {
    expect(at('type Box<T> = { v: Option<T> }\ntype B = Box<Void>')).toEqual([
      [
        'E_SEMANTIC_214',
        '2:10',
        'Option<T> is given Void, which names the absence of a value',
      ],
    ]);
  });
});

describe('E_SEMANTIC_103 — arity of the five', () => {
  it.each([
    [
      'type R = Result<String>',
      'Result takes 2 type arguments, got 1',
      'Result<T, E> — the error type is written',
    ],
    [
      'type M = Map<String>',
      'Map takes 2 type arguments, got 1',
      'Write Map<K, V>',
    ],
    [
      'type O = Option<String, Int>',
      'Option takes one type argument, got 2',
      'Write Option<T>',
    ],
    [
      'type S = Set<String, Int>',
      'Set takes one type argument, got 2',
      'Write Set<T>',
    ],
  ])('%s', (source, message, fix) => {
    expect(at(source)).toEqual([['E_SEMANTIC_103', '1:10', message]]);
    expect(errorsOf(source)[0]!.message).toContain(fix);
  });
});

describe('E_SEMANTIC_104 — the six built-in names are not declared (D10)', () => {
  it.each([
    ['type Result = String', 'Result'],
    ['type Array<T> = { x: T }', 'Array'],
    ['type Map = String', 'Map'],
    ['enum Set { A, B }', 'Set'],
    ['interface Option { name: String }', 'Option'],
    ['type Tuple = Int', 'Tuple'],
  ])('%s', (source, name) => {
    const found = at(source);
    expect(found[0]).toEqual([
      'E_SEMANTIC_104',
      source.startsWith('interface') ? '1:11' : '1:6',
      `'${name}' is a built-in type and cannot be declared`,
    ]);
    expect(errorsOf(source)[0]!.message).toContain(
      `Rename it: ${name} is a built-in type`
    );
  });
});

describe('E_TYPE_001 — a typed constant is checked strictly (D1)', () => {
  it.each([
    ['const X: String = null', '"X" is null, expected String'],
    [
      'const X: { a: Int } = { a: 1, b: 2 }',
      '"X" holds a field its type does not declare',
    ],
    ['const X: Set<Int> = [1, 2, 1]', '"X[2]" repeats item 0'],
    ['const X: Map<String, Int> = { a: "x" }', '"X.a" is string, expected Int'],
    [
      'const X: Map<"python" | "go", Int> = { python: 1, rust: 2 }',
      '"X" holds a field its type does not declare',
    ],
    [
      'const X: Result<Int, String> = { ok: false, value: 3 }',
      '"X.error" is missing',
    ],
    [
      'const X: Tuple<Int, String> = [1, "a", 2]',
      '"X" is an array of 3, expected [Int, String]',
    ],
  ])('%s', (source, violation) => {
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_001']);
    expect(errors[0]!.message).toContain(violation);
  });

  it.each([
    'const X: Option<String> = null',
    'const X: Option<String> = "a"',
    'const X: [Int, String] = [1, "a"]',
    'const X: Tuple<Int, String> = [1, "a"]',
    'const X: Set<Int> = [1, 2, 3]',
    'const X: Set<Int | String> = [1, "1"]',
    'const X: Map<String, Int> = { a: 1, b: 2 }',
    'const X: Map<"python" | "go", Int> = { python: 1 }',
    'const X: Result<Int, String> = { ok: true, value: 3 }',
    'const X: Result<Int, String> = { ok: false, error: "no" }',
  ])('accepts %s', (source) => {
    expect(errorsOf(source)).toEqual([]);
  });

  it('names the written type, not only its expansion', () => {
    const errors = errorsOf(
      'type Keys = "python" | "go"\nconst X: Map<Keys, Int> = { rust: 2 }'
    );
    expect(errors[0]!.message).toContain(
      "Constant 'X' is declared Map<Keys, Int>"
    );
  });
});

describe('a capability field carries the five, each with one JSON Schema (ADR-072 D2, T3)', () => {
  const capability = (type: string): string =>
    `enum Lang { Python, Go }\ntype Label = { color: String }\ncapability C {\n  input { x: ${type} }\n  output { y: ${type} }\n}\npersona P {\n  intent: "p"\n  capabilities: [C]\n}`;

  it.each([
    'Set<String>',
    'Set<Lang>',
    'Map<String, Int>',
    'Map<"a" | "b", Int>',
    'Map<Lang, Label>',
    'Option<String>',
    'Option<Label>',
    'Tuple<String, Int>',
    '[String, Int]',
    'Result<Int, String>',
    'Array<Option<{ a: Map<String, Set<Int>> }>>',
  ])('%s is accepted in an input and a result', (type) => {
    expect(at(capability(type))).toEqual([]);
  });

  // Each form broken by its own rule is said with the rule's code, at the
  // part to fix — never as "a tool schema cannot carry it" (E_SEMANTIC_043).
  it.each([
    ['Map<Int, Int>', 'E_SEMANTIC_210', 18, 'Map key type Int is not a string'],
    [
      'Set<Float>',
      'E_SEMANTIC_211',
      18,
      'Set element type Float cannot be compared for uniqueness',
    ],
    [
      'Tuple<String>',
      'E_SEMANTIC_212',
      14,
      'A tuple holds 2 to 16 elements; this Tuple has 1',
    ],
    [
      'Option<Option<Int>>',
      'E_SEMANTIC_213',
      21,
      'Option<Option<Int>> wraps a type that already admits null',
    ],
    ['Map<String>', 'E_SEMANTIC_103', 14, 'Map takes 2 type arguments, got 1'],
    [
      'Array<Map<Int, Int>>',
      'E_SEMANTIC_210',
      24,
      'Map key type Int is not a string',
    ],
  ])(
    '%s is refused as %s, in the input and the result',
    (type, code, column, message) => {
      expect(at(capability(type))).toEqual([
        [code, `4:${column}`, message],
        [code, `5:${column + 1}`, message],
      ]);
    }
  );

  it('a part of a form no tool schema carries is named by its path', () => {
    expect(at(capability('Map<String, Any>'))).toEqual([
      [
        'E_SEMANTIC_043',
        '4:26',
        'Capability "C" field "x.<key>" has a type a tool schema cannot carry',
      ],
      [
        'E_SEMANTIC_043',
        '5:27',
        'Capability "C" field "y.<key>" has a type a tool schema cannot carry',
      ],
    ]);
  });

  it('a resource inside a form is ungoverned, Option included: null is no path for a policy to decide', () => {
    const errors = errorsOf(capability('Option<Path<read>>'));
    expect(errors.map((e) => [e.code, e.message.split('\n')[0]])).toEqual([
      [
        'E_SEMANTIC_043',
        'Capability "C" field "x" is a resource type inside a nested shape',
      ],
      [
        'E_SEMANTIC_043',
        'Capability "C" result field "y" is a resource type inside a nested shape',
      ],
    ]);
  });
});

describe('assignability is structural, with a direction (D4)', () => {
  const Int = BuiltinTypes.Int;
  const field = (type: Type) =>
    new Map([['a', { name: 'a', type, optional: false, readonly: false }]]);

  it('a Set is assignable to an Array, never the reverse', () => {
    expect(new SetType(Int).isAssignableTo(new ArrayType(Int))).toBe(true);
    expect(new ArrayType(Int).isAssignableTo(new SetType(Int))).toBe(false);
    expect(new TupleType([Int, Int]).isAssignableTo(new SetType(Int))).toBe(
      false
    );
  });

  it('an object of compatible fields is assignable to a Map, never the reverse', () => {
    const map = new MapType(BuiltinTypes.String, Int);
    expect(new ObjectType(field(Int)).isAssignableTo(map)).toBe(true);
    expect(new ObjectType(field(BuiltinTypes.String)).isAssignableTo(map)).toBe(
      false
    );
    expect(map.isAssignableTo(new ObjectType(field(Int)))).toBe(false);
  });

  it('null is a value of Option<T>, Any and Unknown — never of T', () => {
    const option = new OptionType(BuiltinTypes.String);
    expect(BuiltinTypes.Null.isAssignableTo(option)).toBe(true);
    expect(BuiltinTypes.String.isAssignableTo(option)).toBe(true);
    expect(BuiltinTypes.Null.isAssignableTo(BuiltinTypes.String)).toBe(false);
    expect(BuiltinTypes.Null.isAssignableTo(BuiltinTypes.Unknown)).toBe(true);
    expect(option.isAssignableTo(BuiltinTypes.String)).toBe(false);
  });

  it('a Result is its two branches, and prints as written', () => {
    const result = new ResultType(Int, BuiltinTypes.String);
    expect(result.toString()).toBe('Result<Int, String>');
    expect(result.members).toHaveLength(2);
    expect(new OptionType(Int).toString()).toBe('Option<Int>');
    expect(new MapType(BuiltinTypes.String, Int).toString()).toBe(
      'Map<String, Int>'
    );
    expect(new SetType(Int).toString()).toBe('Set<Int>');
  });
});
