/**
 * Only a binary operator continues an expression.
 *
 * The precedence table the Pratt loop reads also ranks prefix and postfix
 * tokens, so `a ! b`, `a ~ b` and `a ?[ b` used to parse as a BinaryExpression
 * whose operator is not an `AST.BinaryOperator` — a node outside its own type.
 * And `**`, documented by the lexer as right-associative, was parsed left to
 * right.
 */

import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import { ErrorCode } from '../../src/types';

function valueOf(value: string): {
  readonly errors: readonly { code: string; offset: number }[];
  readonly initializer: AST.Expression | null;
  readonly source: string;
} {
  const source = `persona Z {\n  intent: "z"\n  max_tokens: ${value}\n}`;
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  // A refused body is dropped whole by statement-level recovery.
  const persona = parsed.value.program.statements[0] as
    | AST.PersonaDeclaration
    | undefined;
  const property = persona?.body.members.find(
    (m): m is AST.PropertyDeclaration =>
      m.kind === 'PropertyDeclaration' && m.name.name === 'max_tokens'
  );
  return {
    errors: parsed.value.errors.map((e) => ({
      code: e.code,
      offset: e.span!.start.offset,
    })),
    initializer: property?.initializer ?? null,
    source,
  };
}

describe('binary expression continuation', () => {
  it.each(['!', '~', '?['])(
    'a %s b is not a binary expression: the parse stops at the operator',
    (operator) => {
      const { errors, source } = valueOf(`a ${operator} b`);
      expect(errors[0]).toEqual({
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        offset: source.indexOf(` ${operator} `) + 1,
      });
    }
  );

  it('** is right-associative: 2 ** 3 ** 2 is 2 ** (3 ** 2)', () => {
    const { errors, initializer } = valueOf('2 ** 3 ** 2');
    expect(errors).toEqual([]);
    expect(initializer).toMatchObject({
      kind: 'BinaryExpression',
      operator: '**',
      left: { kind: 'NumberLiteral', value: 2 },
      right: {
        kind: 'BinaryExpression',
        operator: '**',
        left: { kind: 'NumberLiteral', value: 3 },
        right: { kind: 'NumberLiteral', value: 2 },
      },
    });
  });

  it('every other binary operator stays left-associative: 8 - 4 - 2 is (8 - 4) - 2', () => {
    const { errors, initializer } = valueOf('8 - 4 - 2');
    expect(errors).toEqual([]);
    expect(initializer).toMatchObject({
      kind: 'BinaryExpression',
      operator: '-',
      left: { kind: 'BinaryExpression', operator: '-' },
      right: { kind: 'NumberLiteral', value: 2 },
    });
  });
});
