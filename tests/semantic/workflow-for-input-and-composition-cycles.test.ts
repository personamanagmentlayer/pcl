/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — two refusals the runtime made and the compiler did not
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * 1. `loop Step for item in input` where the workflow's declared `input:`
 *    admits no list: a non-list fails the loop (`'loop … for' expects a
 *    list`), a list fails the run's input check (ADR-043 D7) — no input can
 *    run the workflow, and `pcl check` used to pass it. Now `E_TYPE_001`, at
 *    the iterable.
 * 2. A workflow composition cycle (`A :: …` in B, `B :: …` in A): the runtime
 *    refuses it before the first call (`Workflow composition cycle: …`), the
 *    analyzer accepted it with no diagnostic. Now `E_SEMANTIC_004`, at the
 *    reference that closes the cycle, with the chain named.
 *
 * Each refusal is asserted by exact code, span and message; each accepted
 * neighbour by the absence of any diagnostic.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

function analysisOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

/** Offsets of the `occurrence`-th `text` in `source` (1-based). */
function spanOf(source: string, text: string, occurrence = 1) {
  let at = -1;
  for (let i = 0; i < occurrence; i += 1) at = source.indexOf(text, at + 1);
  if (at < 0) throw new Error(`'${text}' not found`);
  return { start: at, end: at + text.length };
}

const offsets = (error: PCLError) => ({
  start: error.span?.start.offset,
  end: error.span?.end.offset,
});

/** The message's first line: the rendered suggestion follows it. */
const headline = (error: PCLError) => error.message.split('\n')[0];

const STEP = 'persona FilterItem { intent: "Filter" }\n';

describe("loop … for over the workflow's declared input", () => {
  it('refuses an input whose alias is not a list, naming the alias and its type', () => {
    const source = `${STEP}type RawItems = String
workflow FilterWithContinue {
  input: RawItems
  steps: loop FilterItem for item in input
}`;
    const { errors, warnings } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.TYPE_MISMATCH]);
    expect(warnings).toEqual([]);
    expect(offsets(errors[0])).toEqual(spanOf(source, 'input', 2));
    expect(headline(errors[0])).toBe(
      "'loop … for' iterates over a list, but 'input' is RawItems (String) by workflow FilterWithContinue's input: no input can run this workflow — a non-list fails the loop, a list fails the input check"
    );
    expect(errors[0].message).toContain('input: Array<String>');
  });

  it('refuses a field of the input that is not a list, at the field chain', () => {
    const source = `${STEP}workflow W {
  input: { items: String }
  steps: loop FilterItem for item in input.items
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.TYPE_MISMATCH]);
    expect(offsets(errors[0])).toEqual(spanOf(source, 'input.items'));
    expect(errors[0].message).toContain("'input.items' is String");
  });

  it('reads `result` as the same value in a for iterable, through a parallel branch', () => {
    const source = `${STEP}workflow W {
  input: Bool
  steps: (loop FilterItem for item in result) || FilterItem
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.TYPE_MISMATCH]);
    expect(offsets(errors[0])).toEqual(spanOf(source, 'result'));
  });

  it('reports a field the input does not declare once, as E_TYPE_004', () => {
    const source = `${STEP}workflow W {
  input: { items: Array<String> }
  steps: loop FilterItem for item in input.itemz
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.TYPE_MISSING_PROPERTY]);
    expect(offsets(errors[0])).toEqual(spanOf(source, 'itemz'));
  });

  it.each([
    ['a list alias', 'type RawItems = Array<String>\n', 'RawItems', 'input'],
    ['a list field', '', '{ items: Array<String> }', 'input.items'],
    [
      'a union one member of which is a list',
      '',
      'String | Array<String>',
      'input',
    ],
    ['a tuple', '', '[String, Int]', 'input'],
  ])('accepts %s', (_label, declarations, inputType, iterable) => {
    const { errors, warnings } = analysisOf(`${STEP}${declarations}workflow W {
  input: ${inputType}
  steps: loop FilterItem for item in ${iterable}
}`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('accepts a workflow that declares no input', () => {
    const { errors } = analysisOf(`${STEP}workflow W {
  steps: loop FilterItem for item in input
}`);
    expect(errors).toEqual([]);
  });

  it("leaves a loop fed by a previous step's output alone: its type is not declared", () => {
    const { errors } = analysisOf(`${STEP}workflow W {
  input: Int
  steps: FilterItem -> loop FilterItem for item in input
}`);
    expect(errors).toEqual([]);
  });
});

describe('workflow composition cycles', () => {
  const P = 'persona P { intent: "x" }\n';

  it('refuses a cycle through three workflows once, at the reference that closes it', () => {
    const source = `${P}workflow A {
  steps: B :: P
}
workflow B {
  steps: P -> (C :: P)
}
workflow C {
  steps: A :: P
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_CIRCULAR_REFERENCE]);
    expect(headline(errors[0])).toBe(
      'Workflow composition cycle: A :: B :: C :: A'
    );
    // The `A` of C's steps — the only `A :: P` in the file — and only it.
    const closing = spanOf(source, 'A :: P').start;
    expect(offsets(errors[0])).toEqual({ start: closing, end: closing + 1 });
    expect(errors[0].message).toContain('Remove the reference to A from C');
  });

  it('refuses a workflow that composes itself', () => {
    const source = `${P}workflow Self {
  steps: Self :: P
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_CIRCULAR_REFERENCE]);
    expect(headline(errors[0])).toBe(
      'Workflow composition cycle: Self :: Self'
    );
    expect(offsets(errors[0])).toEqual(spanOf(source, 'Self', 2));
  });

  it('refuses a two-workflow cycle written with an expression operand', () => {
    const source = `${P}workflow A {
  steps: B :: (P -> P)
}
workflow B {
  steps: A :: (P -> P)
}`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_CIRCULAR_REFERENCE]);
    expect(headline(errors[0])).toBe('Workflow composition cycle: A :: B :: A');
  });

  it('accepts a composition graph that shares a workflow without a cycle', () => {
    const { errors } = analysisOf(`${P}workflow A {
  steps: B :: P
}
workflow B {
  steps: C :: P
}
workflow C {
  steps: P
}
workflow D {
  steps: A :: (B :: C)
}`);
    expect(errors).toEqual([]);
  });
});
