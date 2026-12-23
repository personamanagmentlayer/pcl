/**
 * A call written as a workflow step — `steps: A -> Name(x)` — is refused by the
 * analyzer (E_SEMANTIC_063, ADR-025 D2).
 *
 * It used to analyse with no diagnostic at all, even when `Name` was declared
 * nowhere, and then fail at run time in the executor ("not supported by the
 * runtime"). The legacy postfix bound `A <-> B (3)`, which the parser first
 * reads as the call `B(3)`, is undone by the parser and stays accepted.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

function diagnosticsOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const spanText = (source: string, error: PCLError): string =>
  source.slice(error.span!.start.offset, error.span!.end.offset);

describe('a call written as a workflow step', () => {
  it.each([
    ['in a sequence', 'A -> Foo(1) -> B', 'Foo(1)'],
    ['alone', 'Summarize(input)', 'Summarize(input)'],
    ['as a parallel branch', 'A || Fetch("x", 2)', 'Fetch("x", 2)'],
    ['inside a bounded loop', 'loop Refine(1) times 2', 'Refine(1)'],
  ])('is refused with E_SEMANTIC_063 %s', (_site, steps, text) => {
    const source = `${PERSONAS}workflow W { steps: ${steps} }`;
    const { errors } = diagnosticsOf(source);
    const refused = errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED
    );

    expect(refused).toHaveLength(1);
    expect(spanText(source, refused[0]!)).toBe(text);
    expect(refused[0]!.message).toContain(
      "'call step Name(…)' is not part of PCL"
    );
    // The fix is carried in the message: PCLError has no separate field for it.
    expect(refused[0]!.message).toContain('capabilities: [name]');
  });

  it('leaves the legacy postfix bound A <-> B (3) to its deprecation warning', () => {
    const source = `${PERSONAS}workflow W { steps: A <-> B (3) }`;
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.warnings.map((w) => w.code)).toEqual([
      ErrorCode.PARSE_DEPRECATED_SYNTAX,
    ]);
    const { errors } = diagnosticsOf(source);
    expect(
      errors.filter(
        (e) => e.code === ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED
      )
    ).toEqual([]);
  });

  it('leaves gate(), route(), approval() and merge() steps alone', () => {
    const source = `${PERSONAS}
router R { rules: [ { topic: "x", route: A } ] fallback: B }
workflow W {
  gates { tests: "typescript.test" }
  request { topic: "x" }
  steps: A -> gate(tests) -> route(R) -> approval("ship it", 30m, role("release-manager")) -> (A || B) -> merge(consensus)
}`;
    const { errors } = diagnosticsOf(source);
    expect(
      errors.filter(
        (e) => e.code === ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED
      )
    ).toEqual([]);
  });
});
