/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — generic `type` aliases: parameters in scope, arity, substitution
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `type Box<T> = { value: T }` parsed and then reported `Unknown type: T`
 * (measured 2026-10-17): the parameters were never put in scope. A reference
 * `Box<String>` was wrapped rather than instantiated, and its arity was never
 * checked. Now:
 *
 *  - the parameters are in scope inside the body, and only there;
 *  - each reference is checked for its arity (`E_SEMANTIC_103`) and each
 *    argument against its parameter's constraint (`E_TYPE_003`);
 *  - a reference instantiates the body by substitution, so `Box<String>` *is*
 *    `{ value: String }` to every later check — which the workflow `when`
 *    tests below observe through a member read.
 *
 * ADR-026 is unchanged: a `fn` signature may not name a generic alias, and the
 * refusal now says that generic is the reason.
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

/** A workflow whose `when` reads `input.<path>` against the declared input. */
function readingInput(types: string, input: string, condition: string): string {
  return (
    `${types}\npersona P { intent: "p" }\n` +
    `workflow W {\n  input: ${input}\n  when: ${condition}\n  steps: P\n}\n`
  );
}

describe('type parameters are in scope inside the alias', () => {
  it('resolves a parameter used in the body', () => {
    expect(errorsOf('type Box<T> = { value: T }')).toEqual([]);
  });

  it('resolves a parameter inside nested structure', () => {
    expect(
      errorsOf('type Pair<A, B> = { first: A, rest: Array<B>, either: A | B }')
    ).toEqual([]);
  });

  it('does not leak a parameter outside its alias', () => {
    const source = 'type Box<T> = { value: T }\ntype Loose = T';
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_002']);
    expect(errors[0]!.message).toContain('Unknown type: T');
    expect(spanText(source, errors[0]!)).toBe('T');
  });

  it('shadows an outer name of the same spelling', () => {
    expect(
      errorsOf(
        'persona T { intent: "t" }\ntype Box<T> = { value: T }\ntype B = Box<Int>'
      )
    ).toEqual([]);
  });

  it('refuses a duplicated parameter', () => {
    const errors = errorsOf('type P<A, A> = { a: A }');
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_104']);
    expect(errors[0]!.message).toContain("Duplicate type parameter 'A'");
  });
});

describe('a reference instantiates the alias by substitution', () => {
  it('substitutes the argument into the body', () => {
    const source = readingInput(
      'type Box<T> = { value: T }',
      'Box<{ topic: String }>',
      'input.value.topci == "billing"'
    );
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_004']);
    expect(errors[0]!.message).toContain(
      "Property 'topci' does not exist on type { topic: String }"
    );
    expect(spanText(source, errors[0]!)).toBe('topci');
  });

  it('accepts the field the instantiated type declares', () => {
    expect(
      errorsOf(
        readingInput(
          'type Box<T> = { value: T }',
          'Box<{ topic: String }>',
          'input.value.topic == "billing"'
        )
      )
    ).toEqual([]);
  });

  it('substitutes through an alias that instantiates another', () => {
    const errors = errorsOf(
      readingInput(
        'type Box<T> = { value: T }\ntype Rows<A> = Box<Array<A>>',
        'Rows<Int>',
        'length(input.value) > 1 && input.nope == 1'
      )
    );
    // `length(input.value)` type-checks: the value is Array<Int>.
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_004']);
    expect(errors[0]!.message).toContain('{ value: Array<Int> }');
  });

  it('fills an omitted trailing argument from its default', () => {
    const errors = errorsOf(
      readingInput(
        'type Page<A, B = Array<A>> = { head: A, rest: B }',
        'Page<String>',
        'length(input.rest) > 0 && input.tail == 1'
      )
    );
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_004']);
    expect(errors[0]!.message).toContain(
      '{ head: String, rest: Array<String> }'
    );
  });
});

describe('E_SEMANTIC_103 — arity is checked at each reference', () => {
  it.each([
    ['no argument', 'type Box<T> = { value: T }\ntype B = Box', 'Box', 0],
    [
      'two arguments for one parameter',
      'type Box<T> = { value: T }\ntype B = Box<String, Int>',
      'Box<String, Int>',
      2,
    ],
  ])('refuses %s', (_case, source, text, given) => {
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0]!.message).toContain(
      `'Box' takes 1 type argument, got ${given}`
    );
    expect(errors[0]!.message).toContain('Write Box<T>');
    expect(spanText(source, errors[0]!)).toBe(text);
  });

  it('states a range when some parameters have defaults', () => {
    const errors = errorsOf(
      'type Page<A, B = String> = { a: A, b: B }\ntype X = Page'
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0]!.message).toContain("'Page' takes 1 to 2 type arguments");
  });

  it('refuses type arguments on a type that has no parameters', () => {
    for (const source of [
      'type S = String\ntype B = S<Int>',
      'type B = String<Int>',
    ]) {
      const errors = errorsOf(source);
      expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
      expect(errors[0]!.message).toContain('takes no type arguments, got 1');
    }
  });

  it('refuses Array with other than one element type', () => {
    const errors = errorsOf('type B = Array<String, Int>');
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0]!.message).toContain('exactly one element type, got 2');
  });

  it('refuses a parameter without a default after one with a default', () => {
    const source = 'type P<A = String, B> = { a: A, b: B }';
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0]!.message).toContain(
      "Type parameter 'B' has no default but follows 'A'"
    );
    expect(spanText(source, errors[0]!)).toBe('B');
  });
});

describe('E_TYPE_003 — an argument must satisfy its constraint', () => {
  it('refuses an argument outside the constraint, at the argument', () => {
    const source =
      'type Labelled<T extends String> = { label: T }\ntype Bad = Labelled<Int>';
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_003']);
    expect(errors[0]!.message).toContain(
      "Type argument 'Int' does not satisfy the constraint 'String' of 'T' in 'Labelled'"
    );
    expect(spanText(source, errors[0]!)).toBe('Int');
  });

  it('accepts an argument within the constraint', () => {
    expect(
      errorsOf(
        'type Labelled<T extends String> = { label: T }\ntype Ok = Labelled<String>'
      )
    ).toEqual([]);
  });
});

describe('ADR-026 — a fn signature may not name a generic alias', () => {
  it('says that generic is the reason', () => {
    const errors = errorsOf(
      'type Box<T> = { value: T }\nfn wrap(x: Box<String>) -> { ok: Bool }'
    ).filter((e) => e.code === 'E_SEMANTIC_065');

    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain(
      '"Box" is a generic type, and a tool schema has no type parameters'
    );
    expect(errors[0]!.message).toContain(
      'Declare the shape without parameters'
    );
  });

  it('says so through a plain alias that instantiates a generic one', () => {
    const errors = errorsOf(
      'type Box<T> = { value: T }\ntype Boxed = Box<String>\n' +
        'fn wrap(x: Boxed) -> { ok: Bool }'
    ).filter((e) => e.code === 'E_SEMANTIC_065');

    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain('"wrap" names "Boxed"');
    expect(errors[0]!.message).toContain('"Box" is a generic type');
  });
});
