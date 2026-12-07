/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a type is written out, never computed (E_PARSE_003)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The parser built `KeyofType`, `TypeofType` and `InferType`, and the AST also
 * declared `ConditionalType`, `MappedType` and `TemplateLiteralType` that
 * nothing built. The analyzer resolved all six to `Any`: `input: keyof Config`
 * read as a precise type and accepted anything — the declared-inert pattern
 * that `FunctionType` was removed for.
 *
 * Each is now refused where it is written, with the construct's span, a
 * message that names the declarative replacement, and recovery at the next
 * declaration. The six AST nodes are gone, so no consumer can come back.
 */

import { parse } from '../../src/parser';
import { ErrorCode } from '../../src/types';

const AFTER = '\npersona After { intent: "survives" }';

function refusal(source: string) {
  const result = parse(source + AFTER);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return {
    errors: result.value.errors.map((e) => ({
      code: e.code,
      message: e.message,
      start: e.span?.start.column,
      end: e.span?.end.column,
      line: e.span?.start.line,
    })),
    declarations: result.value.program.statements.map((s) =>
      'id' in s && s.id ? (s.id as { name: string }).name : s.kind
    ),
  };
}

/** 1-based column of `needle` in the first line, and of its end. */
function columns(source: string, needle: string) {
  const index = source.indexOf(needle);
  return { start: index + 1, end: index + needle.length + 1 };
}

describe.each([
  [
    'keyof',
    'type K = keyof Config',
    'keyof Config',
    '`keyof` is not a PCL type operator',
    'an `enum` listing them',
  ],
  [
    'typeof',
    'type T = typeof defaults',
    'typeof defaults',
    '`typeof` is not a PCL type operator',
    'explicit `type` alias or object type',
  ],
  [
    'infer',
    'type U = infer V',
    'infer V',
    '`infer` is not a PCL type operator',
    'declare the type explicitly',
  ],
  [
    'conditional',
    'type E<T> = T extends Base ? Yes : No',
    'T extends Base ? Yes : No',
    'A conditional type is not a PCL type',
    'its own explicit `type` alias',
  ],
  [
    'mapped',
    'type M = { [K in Keys]: String }',
    '{ [',
    'A mapped type is not a PCL type',
    'one field per key',
  ],
  [
    'template literal',
    'type N = `on${String}`',
    '`on${',
    'A template literal type is not a PCL type',
    'an `enum` of the exact values',
  ],
])('%s', (_, source, construct, sentence, replacement) => {
  const { errors, declarations } = refusal(source);

  it('is refused with E_PARSE_003 on the construct', () => {
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      code: ErrorCode.PARSE_INVALID_SYNTAX,
      line: 1,
      ...columns(source, construct),
    });
  });

  it('names the construct and the declarative replacement', () => {
    expect(errors[0]!.message).toContain(sentence);
    expect(errors[0]!.message).toContain(
      'A PCL type is written out, never computed from another.'
    );
    expect(errors[0]!.message).toContain(replacement);
  });

  it('recovers at the next declaration', () => {
    expect(declarations).toEqual(['After']);
  });
});

describe('the same refusal where a type annotates a workflow', () => {
  it('refuses `input: keyof X` and keeps the next declaration', () => {
    const source = 'workflow W {\n  input: keyof Config\n  steps: After\n}';
    const { errors, declarations } = refusal(source);
    expect(errors.map((e) => [e.code, e.line, e.start])).toEqual([
      [ErrorCode.PARSE_INVALID_SYNTAX, 2, 10],
    ]);
    expect(declarations).toContain('After');
  });
});

describe('what stays legal', () => {
  it('leaves `extends` in an inheritance clause alone', () => {
    const result = parse(
      'persona Base { intent: "b" }\npersona Child extends Base { intent: "c" }'
    );
    if (!result.ok) throw new Error('parse() is expected to return Ok');
    expect(result.value.errors).toEqual([]);
  });

  it('leaves an object type and a union of written-out types alone', () => {
    const result = parse(
      'type Shape = { name: String, size: Int }\ntype Mode = String | Int'
    );
    if (!result.ok) throw new Error('parse() is expected to return Ok');
    expect(result.value.errors).toEqual([]);
  });
});
