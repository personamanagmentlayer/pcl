/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: break and continue (E_SEMANTIC_022)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The grammar accepts `break` and `continue` so the diagnostic can point at the
 * keyword, but nothing can execute them: inside a workflow they are
 * `E_SEMANTIC_022`, and as statements they are refused with the rest of the
 * imperative surface (`E_SEMANTIC_063`, ADR-025 D2). Both are rejected at
 * analysis time rather than at execution time.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const PERSONAS = `
persona Author { intent: "Write" }
persona Critic { intent: "Critique" }
`;

function analyzeSource(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) {
    throw new Error('parse() is expected to return Ok');
  }
  expect(parsed.value.errors).toEqual([]);

  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) {
    throw new Error('analyze() is expected to return Ok');
  }
  return analysis.value;
}

const analyzeSteps = (steps: string) =>
  analyzeSource(`${PERSONAS}\nworkflow W {\n  steps: ${steps}\n}`);

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

describe('Loop control statements', () => {
  describe('inside a workflow', () => {
    it.each([
      ['break', 'break'],
      ['continue', 'continue'],
    ])(
      'rejects %s and names the declarative alternative',
      (_label, keyword) => {
        const { errors } = analyzeSteps(`loop (Author -> ${keyword}) times 3`);

        expect(codes(errors)).toContain(
          ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
        );
        expect(headlines(errors)).toContainEqual(
          expect.stringContaining(`'${keyword}' has no meaning in a workflow`)
        );

        const reported = errors.find(
          (e) => e.code === ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
        );
        expect(reported?.message).toContain('loop Body until <condition>');
      }
    );

    it('locates the keyword rather than the whole workflow', () => {
      const source = `${PERSONAS}\nworkflow W {\n  steps: loop (Author -> break) times 3\n}`;
      const { errors } = analyzeSource(source);

      const reported = errors.find(
        (e) => e.code === ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
      );
      const span = reported?.span;
      expect(span).toBeDefined();
      expect(source.slice(span!.start.offset, span!.end.offset)).toBe('break');
    });

    it('still accepts the bounded forms it points to', () => {
      for (const steps of [
        'loop (Author -> Critic) times 3',
        'loop (Author -> Critic) until result.approved',
        'loop (Author -> Critic) while result.pending',
      ]) {
        const { errors } = analyzeSteps(steps);
        expect(codes(errors)).not.toContain(
          ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
        );
      }
    });
  });

  /**
   * Statement-level `break` and `continue` used to receive `E_SEMANTIC_022`
   * from a loop-depth tracker that accepted them inside a `for` or `while`
   * body — a body nothing ever ran. ADR-025 D2 refuses the statement forms
   * outright as `E_SEMANTIC_063`, so `022` is now the workflow's code alone.
   * Its labelled arm went with the tracker; what remains asserted here is
   * that the label still parses for every casing (an all-uppercase label is a
   * `PERSONA_ID`, and was once dropped into `Unknown identifier: OUTER`).
   */
  describe('as a statement', () => {
    it.each(['break', 'continue'])(
      'refuses a top-level %s as an imperative construct, not as loop control',
      (keyword) => {
        const source = keyword;
        const { errors } = analyzeSource(source);

        expect(codes(errors)).toEqual([
          ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
        ]);
        expect(headlines(errors)).toEqual([
          expect.stringContaining(`'${keyword}' is not part of PCL`),
        ]);
        expect(errors[0].message).toContain('<->(N)');
        const span = errors[0].span!;
        expect(source.slice(span.start.offset, span.end.offset)).toBe(keyword);
      }
    );

    it.each([
      ['break', 'outer'],
      ['break', 'OUTER'],
      ['break', 'Outer'],
      ['continue', 'outer'],
      ['continue', 'OUTER'],
      ['continue', 'Outer'],
    ])('keeps the label of %s %s inside the refused span', (keyword, label) => {
      const source = `${keyword} ${label}`;
      const { errors } = analyzeSource(source);

      // One refusal, and no `Unknown identifier` for a dropped label.
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
      ]);
      const span = errors[0].span!;
      expect(source.slice(span.start.offset, span.end.offset)).toBe(source);
    });

    it.each(['outer', 'OUTER'])(
      'refuses a statement loop labelled %s once, not once per statement inside it',
      (label) => {
        const source = `loop ${label} {
  break
}`;
        const { errors, warnings } = analyzeSource(source);

        expect(codes(errors)).toEqual([
          ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
        ]);
        expect(warnings).toEqual([]);
        const span = errors[0].span!;
        expect(source.slice(span.start.offset, span.end.offset)).toBe(source);
      }
    );
  });
});
