/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: break and continue (E_SEMANTIC_022)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The grammar accepts `break` and `continue` so the diagnostic can point at the
 * keyword, but nothing can execute them: a workflow is declarative, and a
 * statement-level one outside a loop has no enclosing loop to act on. Both are
 * rejected at analysis time rather than at execution time.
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

  describe('as a statement', () => {
    it.each(['break', 'continue'])('rejects a top-level %s', (keyword) => {
      const { errors } = analyzeSource(keyword);

      expect(codes(errors)).toContain(
        ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
      );
      expect(headlines(errors)).toContainEqual(
        expect.stringContaining(`'${keyword}' is outside a loop`)
      );
    });

    it.each(['break', 'continue'])(
      'accepts %s inside a while body',
      (keyword) => {
        const { errors } = analyzeSource(
          `fn scan(limit) {\n  while (limit > 0) {\n    ${keyword}\n  }\n}`
        );
        expect(codes(errors)).not.toContain(
          ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
        );
      }
    );

    it.each(['break', 'continue'])(
      'rejects %s in a function whose enclosing loop is outside it',
      (keyword) => {
        const { errors } = analyzeSource(
          `fn outer(n) {\n  while (n > 0) {\n    ${keyword}\n  }\n}\n` +
            `fn inner(n) {\n  ${keyword}\n}`
        );
        expect(
          codes(errors).filter(
            (c) => c === ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
          )
        ).toHaveLength(1);
      }
    );

    it('closes the loop scope again after the body', () => {
      const { errors } = analyzeSource(
        `fn scan(n) {\n  while (n > 0) {\n    break\n  }\n  continue\n}`
      );
      expect(
        codes(errors).filter(
          (c) => c === ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL
        )
      ).toHaveLength(1);
      expect(headlines(errors)).toContainEqual(
        expect.stringContaining("'continue' is outside a loop")
      );
    });
  });

  /**
   * The third arm of `E_SEMANTIC_022`, reached by nothing until 2026-10-10.
   *
   * `checkLoopControl` (`src/semantic/index.ts:2436`) returns after the
   * `loopDepth === 0` arm, so a labelled `break` is only reported as *labelled*
   * when it sits inside a loop — outside one it is reported as outside a loop,
   * and the label is never mentioned. Both precedences are asserted here, so
   * the two arms cannot be confused for one another.
   *
   * The label was also **dropped by the parser** for an all-uppercase name
   * (`PERSONA_ID`, not `IDENTIFIER`), which made this arm unreachable for
   * `break OUTER` while looking covered: the author got
   * `E_TYPE_001 Unknown identifier: OUTER` instead of the refusal the analyzer
   * means to give. Fixed in `src/parser/index.ts` by the contextual-name guard
   * sweep; the casings below keep it fixed from this side.
   */
  describe('a labelled break or continue', () => {
    it.each([
      ['break', 'outer'],
      ['break', 'OUTER'],
      ['break', 'Outer'],
      ['continue', 'outer'],
      ['continue', 'OUTER'],
      ['continue', 'Outer'],
    ])('rejects %s with the label %s, naming the label', (keyword, label) => {
      const source = `fn scan(n) {\n  while (n > 0) {\n    ${keyword} ${label}\n  }\n}`;
      const { errors } = analyzeSource(source);

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL,
      ]);
      expect(headlines(errors)).toEqual([
        `Labelled '${keyword}' is not supported`,
      ]);
      expect(errors[0].message).toContain(
        `Remove the label '${label}': ${keyword} applies to the innermost enclosing loop`
      );

      // The span covers the keyword and its label, not the enclosing function.
      const span = errors[0].span;
      expect(span).toBeDefined();
      expect(source.slice(span!.start.offset, span!.end.offset)).toBe(
        `${keyword} ${label}`
      );
    });

    /**
     * Outside a loop the first arm wins. A probe that only checked for
     * `E_SEMANTIC_022` would pass here on the wrong arm, so the headline is
     * asserted exactly.
     */
    it.each(['break', 'continue'])(
      'reports a labelled %s outside a loop as outside a loop, not as labelled',
      (keyword) => {
        const { errors } = analyzeSource(`${keyword} OUTER`);

        expect(codes(errors)).toEqual([
          ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL,
        ]);
        expect(headlines(errors)).toEqual([`'${keyword}' is outside a loop`]);
        expect(errors[0].message).not.toContain('Labelled');
      }
    );

    /**
     * `loop OUTER { … }` used to produce two parse errors and no statement at
     * all. It now parses, and its body is a loop scope — so the unlabelled
     * `break` inside it is accepted, for either casing of the label.
     */
    it.each(['outer', 'OUTER'])(
      'accepts an unlabelled break inside a loop labelled %s',
      (label) => {
        const { errors, warnings } = analyzeSource(
          `loop ${label} {\n  break\n}`
        );

        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
      }
    );
  });
});
