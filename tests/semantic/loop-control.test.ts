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
});
