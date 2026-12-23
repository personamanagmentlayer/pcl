/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Tests: Bounded Feedback Loops (<->) and Related Disambiguation
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parse()` always returns Ok and collects errors: these tests assert the
 * produced AST and diagnostics, never `result.ok` alone.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { ErrorCode } from '../../src/types';

function parseSource(source: string) {
  const result = parse(source);
  if (!result.ok) {
    throw new Error('parse() is expected to return Ok with collected errors');
  }
  return result.value;
}

function parseSteps(steps: string) {
  const parsed = parseSource(`workflow W {\n  steps: ${steps}\n}`);
  const workflow = parsed.program.statements.find(
    (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
  );
  const stepsDecl = workflow?.body.members.find(
    (m): m is AST.WorkflowStepsDeclaration =>
      m.kind === 'WorkflowStepsDeclaration'
  );
  return {
    steps: stepsDecl?.steps,
    errors: parsed.errors,
    warnings: parsed.warnings,
  };
}

function asFeedbackLoop(
  expr: AST.WorkflowExpression | undefined
): AST.WorkflowBidirectionalExpr {
  expect(expr?.kind).toBe('WorkflowBidirectionalExpr');
  return expr as AST.WorkflowBidirectionalExpr;
}

function personaName(expr: AST.WorkflowExpression): string {
  expect(expr.kind).toBe('WorkflowPersonaRef');
  const ref = (expr as AST.WorkflowPersonaRef).ref.ref;
  if (ref.type !== 'id') {
    throw new Error(`Expected a simple persona reference, got ${ref.type}`);
  }
  return ref.id.name;
}

describe('Feedback loop (<->) bounds', () => {
  describe('canonical form A <->(N) B', () => {
    it('attaches the bound to the operator', () => {
      const { steps, errors, warnings } = parseSteps(
        'Developer <->(5) Reviewer'
      );
      const loop = asFeedbackLoop(steps);

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
      expect(personaName(loop.left)).toBe('Developer');
      expect(personaName(loop.right)).toBe('Reviewer');
      expect(loop.maxIterations?.value).toBe(5);
    });

    it('supports grouped operands on both sides', () => {
      const { steps, errors } = parseSteps('(A ~> B) <->(3) (C -> D)');
      const loop = asFeedbackLoop(steps);

      expect(errors).toEqual([]);
      expect(loop.left.kind).toBe('WorkflowAsyncPipeExpr');
      expect(loop.right.kind).toBe('WorkflowSequenceExpr');
      expect(loop.maxIterations?.value).toBe(3);
    });

    it('does not mistake a grouped right operand for a bound', () => {
      const { steps, errors } = parseSteps('A <-> (B -> C)');
      const loop = asFeedbackLoop(steps);

      expect(errors).toEqual([]);
      expect(loop.right.kind).toBe('WorkflowSequenceExpr');
      expect(loop.maxIterations).toBeNull();
    });

    it('parses a bounded loop nested in other operators', () => {
      const { steps, errors } = parseSteps(
        'Prepare >>> (Buyer <->(20) Seller) -> Finalize'
      );

      expect(errors).toEqual([]);
      expect(steps?.kind).toBe('WorkflowAccumulateExpr');
      const sequence = (steps as AST.WorkflowAccumulateExpr)
        .steps[1] as AST.WorkflowSequenceExpr;
      const loop = asFeedbackLoop(sequence.steps[0]);
      expect(personaName(loop.right)).toBe('Seller');
      expect(loop.maxIterations?.value).toBe(20);
    });

    it('leaves a missing bound to the semantic analyzer', () => {
      const { steps, errors } = parseSteps('A <-> B');

      expect(errors).toEqual([]);
      expect(asFeedbackLoop(steps).maxIterations).toBeNull();
    });

    it('parses negative and fractional bounds so their range is checked semantically', () => {
      expect(
        asFeedbackLoop(parseSteps('A <->(-1) B').steps).maxIterations
      ).toMatchObject({ value: -1, raw: '-1' });
      expect(
        asFeedbackLoop(parseSteps('A <->(2.5) B').steps).maxIterations?.value
      ).toBe(2.5);
    });

    it('accepts parenthesized chained loops', () => {
      const { steps, errors } = parseSteps('(A <->(3) B) <->(2) C');
      const outer = asFeedbackLoop(steps);

      expect(errors).toEqual([]);
      expect(outer.maxIterations?.value).toBe(2);
      expect(asFeedbackLoop(outer.left).maxIterations?.value).toBe(3);
    });
  });

  describe('deprecated postfix form A <-> B (N)', () => {
    it('accepts a bound after a persona id with a deprecation warning', () => {
      const { steps, errors, warnings } = parseSteps('A <-> B (5)');

      expect(errors).toEqual([]);
      expect(asFeedbackLoop(steps).maxIterations?.value).toBe(5);
      expect(warnings.map((w) => w.code)).toEqual([
        ErrorCode.PARSE_DEPRECATED_SYNTAX,
      ]);
      expect(warnings[0].message).toContain('A <->(5) B');
      expect(warnings[0].span?.start.line).toBe(2);
    });

    it('does not read "Name (N)" as a call that loses the bound', () => {
      const { steps, errors, warnings } = parseSteps('Buyer <-> Seller (20)');
      const loop = asFeedbackLoop(steps);

      expect(errors).toEqual([]);
      expect(personaName(loop.right)).toBe('Seller');
      expect(loop.maxIterations?.value).toBe(20);
      expect(warnings.map((w) => w.code)).toEqual([
        ErrorCode.PARSE_DEPRECATED_SYNTAX,
      ]);
    });

    it.each(['A <->(3) B (4)', 'A <->(3) Seller (4)'])(
      'rejects a bound written in both positions: %s',
      (source) => {
        const { steps, errors } = parseSteps(source);

        expect(steps).toBeUndefined();
        expect(errors[0].message).toContain('Iteration bound specified twice');
        expect(errors[0].span?.start.line).toBe(2);
      }
    );
  });

  describe('unsupported forms', () => {
    it('requires parentheses around chained loops', () => {
      const { steps, errors } = parseSteps('A <-> B <-> C');

      expect(steps).toBeUndefined();
      expect(errors[0].message).toContain(
        'Chained "<->" operators are ambiguous'
      );
    });

    it('rejects convergence conditions', () => {
      const { steps, errors } = parseSteps('A <->(until: converged) B');

      expect(steps).toBeUndefined();
      expect(errors[0].message).toContain(
        'Convergence conditions are not supported'
      );
    });
  });
});

describe('Composition operator (::) and qualified references', () => {
  it('parses "X :: (A -> B)" as a composition', () => {
    const { steps, errors } = parseSteps('Extract :: (Transform -> Load)');

    expect(errors).toEqual([]);
    expect(steps?.kind).toBe('WorkflowComposeExpr');
    const compose = steps as AST.WorkflowComposeExpr;
    expect(compose.workflows).toHaveLength(2);
    expect((compose.workflows[1] as AST.WorkflowExpression).kind).toBe(
      'WorkflowSequenceExpr'
    );
  });

  it('parses a multi-line composition followed by a group', () => {
    const { steps, errors } = parseSteps(
      'SecurityCheck ::\n    (FetchData ~> ValidateSchema) >>>\n    (Transform <->(5) QualityReview) ->\n    Store'
    );

    expect(errors).toEqual([]);
    expect(steps?.kind).toBe('WorkflowComposeExpr');
  });

  it('still parses qualified persona references', () => {
    const { steps, errors } = parseSteps('std::Reviewer -> Approver');

    expect(errors).toEqual([]);
    const first = (steps as AST.WorkflowSequenceExpr)
      .steps[0] as AST.WorkflowPersonaRef;
    expect(first.ref.ref.type).toBe('qualified');
    if (first.ref.ref.type === 'qualified') {
      expect(first.ref.ref.path.parts.map((p) => p.name)).toEqual([
        'std',
        'Reviewer',
      ]);
    }
  });
});

describe('Constraint comparison operators', () => {
  it('parses the matches operator', () => {
    const parsed = parseSource(
      'persona P {\n  name: "bob"\n  constraints { name matches "b.*" }\n}'
    );

    expect(parsed.errors).toEqual([]);
    const persona = parsed.program.statements[0] as AST.PersonaDeclaration;
    const block = persona.body.members.find(
      (m): m is AST.ConstraintBlock => m.kind === 'ConstraintBlock'
    );
    expect(block?.items[0]).toMatchObject({
      kind: 'ExprConstraint',
      op: 'matches',
    });
  });
});
