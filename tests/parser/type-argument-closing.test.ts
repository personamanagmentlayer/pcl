/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `>>` closes two type-argument lists
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The lexer reads `>>`, `>>>`, `>=` and `>>=` as one operator token: it cannot
 * know it is inside a type. `type A = Array<Array<Int>>` therefore failed with
 * `Expected ">"` (measured 2026-10-17): the inner list consumed the whole `>>`
 * and the outer one waited for a `>` that never came. The parser now splits a
 * compound token where a `>` closes a type list, in every type position — a
 * `type` alias, a `fn` signature, a capability field, a type-parameter list.
 *
 * The analyzer may still refuse what parses (a nested Array is not a shape a
 * tool schema carries, `E_SEMANTIC_043` / `E_SEMANTIC_065`): this suite pins
 * the parse, and the spans the analyzer reports against.
 */

import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function aliasType(source: string): AST.TypeNode {
  const decl = programOf(source).statements[0] as AST.TypeDeclaration;
  expect(decl.kind).toBe('TypeDeclaration');
  return decl.type;
}

function text(source: string, node: AST.ASTNode): string {
  return source.slice(node.span.start.offset, node.span.end.offset);
}

/** The element types of `Array<Array<…>>`, outermost first. */
function nesting(node: AST.TypeNode): string[] {
  const names: string[] = [];
  let current: AST.TypeNode | undefined = node;
  while (current?.kind === 'TypeReference') {
    const ref = current as AST.TypeReference;
    names.push(ref.typeName.parts.map((p) => p.name).join('::'));
    current = ref.typeArguments[0];
  }
  return names;
}

describe('a compound `>` token closing type-argument lists', () => {
  it('splits `>>` in a type alias', () => {
    const source = 'type Grid = Array<Array<Int>>';
    const type = aliasType(source);

    expect(nesting(type)).toEqual(['Array', 'Array', 'Int']);
    expect(text(source, type)).toBe('Array<Array<Int>>');
    const inner = (type as AST.TypeReference).typeArguments[0]!;
    expect(text(source, inner)).toBe('Array<Int>');
  });

  it('splits `>>>` in a type alias', () => {
    const source = 'type Cube = Array<Array<Array<Int>>>';
    const type = aliasType(source);

    expect(nesting(type)).toEqual(['Array', 'Array', 'Array', 'Int']);
    expect(text(source, type)).toBe('Array<Array<Array<Int>>>');
  });

  it('splits `>=` after a type-parameter list', () => {
    const source = 'type Box<T>= { value: T }';
    const decl = programOf(source).statements[0] as AST.TypeDeclaration;

    expect(decl.typeParameters.map((p) => p.name.name)).toEqual(['T']);
    expect(decl.type.kind).toBe('ObjectType');
  });

  it('splits `>>` closing a constraint inside a type-parameter list', () => {
    const decl = programOf('type Rows<T extends Array<String>> = { rows: T }')
      .statements[0] as AST.TypeDeclaration;

    expect(decl.typeParameters).toHaveLength(1);
    expect(nesting(decl.typeParameters[0]!.constraint!)).toEqual([
      'Array',
      'String',
    ]);
  });

  it('parses nested arguments in a fn signature', () => {
    const program = programOf(
      'fn scan(grid: Array<Array<Int>>) -> { rows: Array<Array<String>> }'
    );
    expect(program.statements).toHaveLength(1);
  });

  it('parses nested arguments in capability fields', () => {
    const program = programOf(
      'capability Lookup {\n' +
        '  input { grid: Array<Array<Int>> }\n' +
        '  output { rows: Array<Array<Array<String>>> }\n' +
        '}'
    );
    expect(program.statements[0]!.kind).toBe('CapabilityDeclaration');
  });

  it('still reads `>>` as a shift outside a type', () => {
    const program = programOf(
      'persona P {\n  intent: "p"\n  max_tokens: 1 >> 2\n}'
    );
    const persona = program.statements[0] as AST.PersonaDeclaration;
    const property = persona.body.members.find(
      (m) =>
        m.kind === 'PropertyDeclaration' &&
        (m as AST.PropertyDeclaration).name.name === 'max_tokens'
    ) as AST.PropertyDeclaration;
    const value = property.initializer as AST.BinaryExpression;
    expect(value.kind).toBe('BinaryExpression');
    expect(value.operator).toBe('>>');
  });

  it('refuses a type list with no closing `>`, saying what it expected', () => {
    const parsed = parse('type A = Array<Int');
    const errors = parsed.ok ? parsed.value.errors : parsed.error;

    expect(errors.map((e) => e.code)).toEqual(['E_PARSE_002']);
    expect(errors[0]!.message).toContain(
      'Expected ">" to close the type arguments'
    );
  });
});

/**
 * The `[]` suffix was read after a type *name* only: `(String | Int)[]`
 * failed on its `[` (reported 2026-10-17), and so did `{ a: Int }[]`.
 * It now follows every type atom — and no longer follows a name in a clause
 * that takes one, where `extends Base[]` used to come back as an array.
 */
describe('the array suffix follows any type atom', () => {
  it.each([
    ['a parenthesized union', 'type A = (String | Int)[]', 'ParenthesizedType'],
    ['an object shape', 'type B = { a: Int }[]', 'ObjectType'],
    ['a generic reference', 'type D = Array<Int>[]', 'TypeReference'],
    ['an array', 'type C = String[][]', 'ArrayType'],
  ])('after %s', (_case, source, element) => {
    const type = aliasType(source) as AST.ArrayType;

    expect(type.kind).toBe('ArrayType');
    expect(type.elementType.kind).toBe(element);
    expect(text(source, type)).toBe(source.slice('type X = '.length));
  });

  it('is not part of a name an `extends` clause takes', () => {
    const parsed = parse(
      'persona B { intent: "b" }\npersona A extends B[] { intent: "a" }'
    );
    const errors = parsed.ok ? parsed.value.errors : parsed.error;
    expect(errors.map((e) => e.code)).toEqual(['E_PARSE_001']);
  });
});

/**
 * `(x: Int) -> String` built a `FunctionType` whose parameters were thrown
 * away — a node that lied about the source, and that nothing could consume:
 * a function is not a value in PCL, and a tool schema cannot carry one. It is
 * refused at parse time now (E_PARSE_003), from the `(` to the arrow.
 */
describe('a function type is refused', () => {
  it.each([
    ['->', 'type F = (x: Int) -> String', '(x: Int) ->'],
    ['=>', 'type F = (x: Int) => String', '(x: Int) =>'],
    ['no parameter', 'type F = () -> String', '() ->'],
    [
      'a field',
      'type G = { cb: (a: String, b: Int) -> Bool }',
      '(a: String, b: Int) ->',
    ],
  ])('with %s', (_case, source, text) => {
    const parsed = parse(source);
    const errors = parsed.ok ? parsed.value.errors : parsed.error;

    expect(errors.map((e) => e.code)).toEqual(['E_PARSE_003']);
    expect(errors[0]!.message).toContain('A function type is not a PCL type');
    expect(errors[0]!.message).toContain('Suggestion:');
    const span = errors[0]!.span!;
    expect(source.slice(span.start.offset, span.end.offset)).toBe(text);
  });

  it('keeps a parenthesized type that no arrow follows', () => {
    expect(aliasType('type P = (String | Int)').kind).toBe('ParenthesizedType');
  });

  it('recovers at the next declaration', () => {
    const parsed = parse(
      'persona P { intent: "p" }\ntype F = (x: Int) -> String\npersona Q { intent: "q" }'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.code)).toEqual(['E_PARSE_003']);
    expect(
      parsed.value.program.statements.map(
        (s) => (s as AST.PersonaDeclaration).id.name
      )
    ).toEqual(['P', 'Q']);
  });
});
