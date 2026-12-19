/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: Workflow Iteration Bounds and Operand Resolution
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const PERSONAS = `
persona Author { intent: "Write" }
persona Critic { intent: "Critique" }
persona Editor { intent: "Edit" }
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

const analyzeSteps = (steps: string, declarations = '') =>
  analyzeSource(
    `${PERSONAS}${declarations}\nworkflow W {\n  steps: ${steps}\n}`
  );

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

describe('Workflow iteration bounds', () => {
  describe('feedback loops (<->)', () => {
    it('rejects a loop without a bound and suggests the fix', () => {
      const { errors } = analyzeSteps('Author <-> Critic');

      expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
      expect(errors[0].message).toContain('A <->(3) B');
    });

    it.each([1, 3, 100])('accepts the bound %i', (bound) => {
      const { errors, warnings } = analyzeSteps(`Author <->(${bound}) Critic`);

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it.each(['0', '101', '2.5', '-1'])('rejects the bound %s', (bound) => {
      const { errors } = analyzeSteps(`Author <->(${bound}) Critic`);

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
      ]);
    });

    it('accepts the deprecated postfix bound', () => {
      expect(analyzeSteps('Author <-> Critic (4)').errors).toEqual([]);
    });

    it.each([
      ['a sequence', 'Editor -> (Author <-> Critic)'],
      ['a parallel branch', 'Editor || (Author <-> Critic)'],
      ['an accumulation', 'Editor >>> (Author <-> Critic)'],
      ['an async pipe', 'Editor ~> (Author <-> Critic)'],
      ['a composition', 'Editor :: (Author <-> Critic)'],
      ['a counted loop', 'loop (Author <-> Critic) times 2'],
    ])('checks a loop nested in %s', (_, steps) => {
      expect(codes(analyzeSteps(steps).errors)).toEqual([
        ErrorCode.SEMANTIC_UNBOUNDED_ITERATION,
      ]);
    });
  });

  describe('operand resolution', () => {
    it.each(['Ghost <->(2) Critic', 'Author ~> Ghost', 'Author >>> Ghost'])(
      'reports an unknown persona in "%s"',
      (steps) => {
        expect(headlines(analyzeSteps(steps).errors)).toEqual([
          'Unknown persona: Ghost',
        ]);
      }
    );

    it('accepts workflows as operands of a composition', () => {
      const { errors } = analyzeSteps(
        'Drafting :: (Editor -> Author)',
        '\nworkflow Drafting {\n  steps: Author <->(2) Critic\n}'
      );

      expect(errors).toEqual([]);
    });

    it('rejects workflows used as ordinary steps', () => {
      const { errors } = analyzeSteps(
        'Drafting -> Editor',
        '\nworkflow Drafting {\n  steps: Author <->(2) Critic\n}'
      );

      expect(headlines(errors)).toEqual(['Drafting is not a persona or team']);
    });
  });

  describe('counted loops', () => {
    it('rejects a count above the runtime cap', () => {
      const { errors } = analyzeSteps('loop Author times 500');

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
      ]);
      expect(errors[0].message).toContain('Invalid loop count 500');
    });

    it('accepts the maximum count', () => {
      expect(analyzeSteps('loop Author times 100').errors).toEqual([]);
    });

    it('refuses a zero count as an invalid bound, not a warning', () => {
      const { errors, warnings } = analyzeSteps('loop Author times 0');

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
      ]);
      expect(warnings).toEqual([]);
    });

    it('accepts the minimum count', () => {
      expect(analyzeSteps('loop Author times 1').errors).toEqual([]);
    });
  });
});
