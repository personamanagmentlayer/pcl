/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `fn` signature reads like the shape it becomes (ADR-026 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `output { note: String?, total: Int }` was the only place a shape could be
 * written with commas and a trailing `?`. A `fn` signature becomes such a
 * shape, so its parameters and its `-> { … }` — and a `type` naming one — read
 * the same way. Before this, `depth: Int?` was a parse error and
 * `{ a: String, b: Int }` stopped at the comma.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';

function statements(source: string): readonly AST.Statement[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program.statements;
}

describe('a trailing `?` on a parameter type marks it optional', () => {
  it('at the top level', () => {
    const [fn] = statements('fn f(a: String, b: Int?) -> { ok: Bool }') as [
      AST.FunctionDeclaration,
    ];
    expect(fn.parameters.map((p) => p.optional)).toEqual([false, true]);
  });

  it('in a persona body', () => {
    const [persona] = statements(
      'persona P {\n  intent: "x"\n  fn f(a: String, b: Int?) -> { ok: Bool }\n}'
    ) as [AST.PersonaDeclaration];
    const method = persona.body.members.find(
      (member) => member.kind === 'MethodDeclaration'
    ) as AST.MethodDeclaration;
    expect(method.parameters.map((p) => p.optional)).toEqual([false, true]);
  });

  it('keeps the older `b?: Int` spelling', () => {
    const [fn] = statements('fn f(b?: Int) -> { ok: Bool }') as [
      AST.FunctionDeclaration,
    ];
    expect(fn.parameters[0].optional).toBe(true);
  });
});

describe('an object type separates its members with commas', () => {
  it('in a return type, with optional members', () => {
    const [fn] = statements(
      'fn f() -> { threats: Array<String>, score: Int, note: String? }'
    ) as [AST.FunctionDeclaration];
    const shape = fn.returnType as AST.ObjectType;
    expect(
      shape.members.map((member) => {
        const property = member as AST.PropertySignature;
        return `${(property.name as AST.Identifier).name}${property.optional ? '?' : ''}`;
      })
    ).toEqual(['threats', 'score', 'note?']);
  });

  it('in a `type` alias, and still without them', () => {
    const [withCommas, withoutCommas] = statements(
      'type A = { a: String, b: Int }\ntype B = {\n  a: String\n  b: Int\n}'
    ) as [AST.TypeDeclaration, AST.TypeDeclaration];
    expect((withCommas.type as AST.ObjectType).members).toHaveLength(2);
    expect((withoutCommas.type as AST.ObjectType).members).toHaveLength(2);
  });
});
