/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — literal types, compile side
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `docs/api/SEMANTIC.md` showed `status: "success" | "failure" | "pending"` and
 * `LANGUAGE.md` said literal types did not parse — and they did not: the
 * `LiteralType` node existed and nothing built it. Implemented, not deleted:
 * a string, integer or boolean literal is a type, alone or in a union with any
 * type, and the analyzer reads it.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const PERSONA = 'persona A { intent: "a" }\n';

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function diagnostics(source: string) {
  const value = parsed(PERSONA + source);
  expect(value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0],
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

/** 1-based position of the `nth` occurrence of `needle` in PERSONA + source. */
function at(source: string, needle: string, nth = 0) {
  const full = PERSONA + source;
  let index = -1;
  for (let i = 0; i <= nth; i++) index = full.indexOf(needle, index + 1);
  const before = full.slice(0, index).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

describe('the parser builds literal types', () => {
  it('reads strings, integers and booleans, alone and in unions with any type', () => {
    const value = parsed(
      'type Status = "success" | "failure" | "pending"\ntype Code = 200 | 404\ntype On = true\ntype Limit = "auto" | Int'
    );
    expect(value.errors).toEqual([]);
    const kinds = (value.program.statements as AST.TypeDeclaration[]).map(
      (s) =>
        s.type.kind === 'UnionType'
          ? s.type.types.map((t) => t.kind)
          : [s.type.kind]
    );
    expect(kinds).toEqual([
      ['LiteralType', 'LiteralType', 'LiteralType'],
      ['LiteralType', 'LiteralType'],
      ['LiteralType'],
      ['LiteralType', 'TypeReference'],
    ]);
  });

  it('refuses a float literal type, at the literal, naming the fix', () => {
    const value = parsed('type F = 1.5\npersona After { intent: "x" }');
    expect(value.errors.map((e) => [e.code, e.span?.start.column])).toEqual([
      [ErrorCode.PARSE_INVALID_SYNTAX, 10],
    ]);
    expect(value.errors[0]!.message).toContain(
      'A literal type is a string, an integer or a boolean'
    );
    expect(value.program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });

  it('leaves a persona property value an expression, not a type', () => {
    // `status: "a"` in a persona is a value; only a type position reads a type.
    const value = parsed('persona B { intent: "x"\n tone: direct }');
    expect(value.errors).toEqual([]);
  });
});

describe('a literal written twice in one union (E_SEMANTIC_104)', () => {
  it('is refused at the second occurrence', () => {
    const source = 'type K = "a" | "b" | "a"';
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        message: 'Union lists the literal "a" twice',
        ...at(source, '"a"', 2),
      },
    ]);
  });

  it('tells "1" from 1: two literals, two JSON values', () => {
    expect(diagnostics('type K = "1" | 1')).toEqual([]);
  });
});

describe('a comparison a literal set decides (E_TYPE_003)', () => {
  const workflow = (when: string) =>
    `workflow W {\n  input: { status: "success" | "failure" }\n  when: ${when}\n  steps: A\n}`;

  it('refuses a literal outside the set, at the literal', () => {
    const source = workflow('input.status == "succes"');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.TYPE_NOT_ASSIGNABLE,
        message:
          '"succes" is not assignable to "success" | "failure": the comparison never holds',
        ...at(source, '"succes"'),
      },
    ]);
  });

  it('refuses it on either side and for !=', () => {
    expect(diagnostics(workflow('"succes" != input.status'))[0]!.code).toBe(
      ErrorCode.TYPE_NOT_ASSIGNABLE
    );
  });

  it('refuses a literal of another type', () => {
    expect(diagnostics(workflow('input.status == 3'))[0]!.code).toBe(
      ErrorCode.TYPE_NOT_ASSIGNABLE
    );
  });

  it('accepts a member of the set', () => {
    expect(diagnostics(workflow('input.status == "success"'))).toEqual([]);
  });

  it('accepts any literal against an open type', () => {
    expect(
      diagnostics(
        'workflow W {\n  input: { status: String }\n  when: input.status == "anything"\n  steps: A\n}'
      )
    ).toEqual([]);
  });
});

describe('capability shapes carry literal sets', () => {
  it('accepts a literal set as a field, input and output', () => {
    expect(
      diagnostics(
        'capability Classify {\n  input { mode: "fast" | "deep", retries: 0 | 1 | 2 }\n  output { label: "spam" | "ham", final: true }\n}'
      )
    ).toEqual([]);
  });

  it('accepts a fn whose signature names a literal alias', () => {
    const errors = diagnostics(
      'type Label = "spam" | "ham"\nfn classify(text: String) -> { label: Label }'
    ).map((e) => e.code);
    // The fn has no implementation file in a test: that is the only refusal.
    expect(errors).toEqual([ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION]);
  });

  it('refuses a union of a literal and an open type: no schema carries it', () => {
    expect(
      diagnostics(
        'capability C {\n  input { limit: "auto" | Int }\n  output { ok: Bool }\n}'
      ).map((e) => e.code)
    ).toEqual([ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE]);
  });
});
