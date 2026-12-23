/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the `loop` construct, parallel width, and a constant zero divisor
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/semantic/workflow-iteration-bounds.test.ts` covers the feedback
 * operator `<->` thoroughly and the counted loop partially. It does not touch
 * the `while` / `until` forms at all, so `E_SEMANTIC_006` (infinite loop) and
 * two of the four `E_SEMANTIC_005` (unreachable body) branches were emitted by
 * nothing in the suite, as were `E_SEMANTIC_008` (parallel width) and
 * `E_SEMANTIC_010` (constant zero divisor).
 *
 * The bounded-iteration guarantee is the one that makes the worst-case number
 * of model calls knowable before a run, so it is checked **at its edges**:
 * the floor, the ceiling, one below, one above, and a non-integer.
 *
 * Severity is part of the contract here and is asserted as such. A missing
 * bound is an **error** — the cost of a run would be unknown. A loop that
 * cannot run, or one whose condition is a constant, is a **warning** — the
 * worst case is still bounded, but the file does not say what the author
 * meant.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, WORKFLOW_ITERATION_LIMITS } from '../../src/types';
import type { PCLError } from '../../src/types';

const PERSONAS =
  'persona Alpha { intent: "a" }\npersona Beta { intent: "b" }\n';

function analysisOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(
    parsed.value.errors.map((error) => error.message),
    'the parser accepts the file; the refusal under test belongs to the analyzer'
  ).toEqual([]);

  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

/** A workflow whose single step is `steps`, with Alpha and Beta in scope. */
function workflow(steps: string): string {
  return `${PERSONAS}workflow W {\n  steps: ${steps}\n}`;
}

/** Where the steps expression begins — the span every loop rule reports. */
function stepsOffset(source: string): number {
  const marker = 'steps: ';
  return source.indexOf(marker) + marker.length;
}

describe('every iterative construct carries a bound', () => {
  it('matches the documented range, so a changed limit breaks this test first', () => {
    expect(WORKFLOW_ITERATION_LIMITS).toEqual({ min: 1, max: 100 });
  });

  it('refuses a bare `loop` and names every form that would bound it', () => {
    const source = workflow('loop Alpha');
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
    expect(errors[0].span?.start.offset).toBe(stepsOffset(source));
    expect(errors[0].message).toContain(
      `Unbounded loop: 'loop' requires 'times N', 'while', 'until' or 'for'`
    );
  });

  it.each([
    ['the floor', WORKFLOW_ITERATION_LIMITS.min],
    ['the ceiling', WORKFLOW_ITERATION_LIMITS.max],
    ['a count inside the range', 7],
  ])('accepts %s (%i) with no diagnostic at all', (_label, count) => {
    const { errors, warnings } = analysisOf(
      workflow(`loop Alpha times ${count}`)
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['above the ceiling', '101'],
    ['far above the ceiling', '500'],
    ['a non-integer', '2.5'],
  ])('refuses a count %s (%s), naming the range', (_label, count) => {
    const source = workflow(`loop Alpha times ${count}`);
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND]);
    expect(errors[0].span?.start.offset).toBe(source.indexOf(count));
    expect(errors[0].message).toContain(`Invalid loop count ${count}`);
    expect(errors[0].message).toContain(
      `expected an integer between ${WORKFLOW_ITERATION_LIMITS.min} and ${WORKFLOW_ITERATION_LIMITS.max}`
    );
  });

  /**
   * Zero is below the floor and refused like any other count outside it: a
   * loop that runs zero times is a step that silently passes its input
   * through — a configuration mistake, not a bounded loop. It is an error,
   * no longer an unreachable-code warning, and the fix says to remove it.
   */
  it('refuses a count of zero as out of range, at the count', () => {
    const source = workflow('loop Alpha times 0');
    const { errors, warnings } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND]);
    expect(warnings).toEqual([]);
    expect(errors[0].span?.start.offset).toBe(source.indexOf('0'));
    expect(errors[0].span?.end.offset).toBe(source.indexOf('0') + 1);
    expect(errors[0].message.split('\n')[0]).toBe(
      'Invalid loop count 0: expected an integer between 1 and 100 — a loop that runs zero times never runs its body'
    );
    expect(errors[0].message).toContain('Remove the loop');
  });
});

describe('a constant loop condition says the loop is not what the author meant', () => {
  it('warns that `while true` may never stop, and offers the counted form', () => {
    const source = workflow('loop Alpha while true');
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_INFINITE_LOOP]);
    expect(warnings[0].span?.start.offset).toBe(stepsOffset(source));
    expect(warnings[0].message).toContain(
      'Potential infinite loop: while condition is always true'
    );
    expect(warnings[0].message).toContain(
      `use 'loop N times' for bounded iteration`
    );
  });

  it('warns that `until false` may never stop', () => {
    const { errors, warnings } = analysisOf(workflow('loop Alpha until false'));

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_INFINITE_LOOP]);
    expect(warnings[0].message).toContain(
      'Potential infinite loop: until condition is always false'
    );
  });

  it('warns that a `while false` body never runs', () => {
    const { errors, warnings } = analysisOf(workflow('loop Alpha while false'));

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_UNREACHABLE_CODE]);
    expect(warnings[0].message).toContain('while condition is always false');
  });

  it('warns that an `until true` body never runs', () => {
    const { errors, warnings } = analysisOf(workflow('loop Alpha until true'));

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_UNREACHABLE_CODE]);
    expect(warnings[0].message).toContain('until condition is already true');
  });

  it('says nothing about a condition it cannot decide from the file', () => {
    const { errors, warnings } = analysisOf(
      workflow('loop Alpha while result')
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

/**
 * `checkWorkflowExpression` is one switch over the workflow operators, and a
 * bound is only guaranteed if **every** arm recurses. `workflow-iteration-bounds`
 * checks six arms (`->`, `||`, `>>>`, `~>`, `::`, `loop`); the choice and group
 * arms were reached by nothing, which is the shape of defect that left six
 * `skill` body branches unreachable for months in this codebase.
 */
describe('a missing bound is found through every operator arm', () => {
  it.each([
    ['a choice branch', 'Gamma | (Alpha <-> Beta)'],
    ['a group', '((Alpha <-> Beta))'],
    ['an async pipe target', 'Gamma ~> (Alpha <-> Beta)'],
    ['a choice inside a sequence', 'Gamma -> (Beta | (Alpha <-> Beta))'],
  ])('refuses an unbounded feedback loop nested in %s', (_label, steps) => {
    const { errors } = analysisOf(
      `${PERSONAS}persona Gamma { intent: "g" }\nworkflow W {\n  steps: ${steps}\n}`
    );

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
    expect(errors[0].message).toContain(
      `Unbounded feedback loop: '<->' requires an explicit maximum number of rounds`
    );
  });

  it('accepts the same shapes once the loop carries its bound', () => {
    const { errors } = analysisOf(
      `${PERSONAS}persona Gamma { intent: "g" }\nworkflow W {\n  steps: Gamma | (Alpha <->(3) Beta)\n}`
    );

    expect(errors).toEqual([]);
  });
});

/**
 * Which of `E_SEMANTIC_005` and `006` fires is decided by
 * `evaluateConstantCondition`, so the folding itself is the guarantee: a form
 * it cannot fold produces no diagnostic at all, and a form it folds the wrong
 * way produces the opposite one.
 */
describe('the conditions the analyzer can decide from the file', () => {
  it.each([
    ['a negated false', '!false'],
    ['a parenthesized true', '(true)'],
    ['a non-zero number', '1'],
    ['a non-empty string', '"yes"'],
    ['a conjunction of truths', 'true && true'],
    ['a disjunction reaching a truth', 'false || true'],
    ['an equality that holds', 'true == true'],
  ])('folds %s to always-true', (_label, condition) => {
    const { errors, warnings } = analysisOf(
      workflow(`loop Alpha while ${condition}`)
    );

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_INFINITE_LOOP]);
  });

  it.each([
    ['a negated true', '!true'],
    ['a zero', '0'],
    ['an empty string', '""'],
    ['a null', 'null'],
    ['a conjunction with a falsehood', 'true && false'],
    ['an inequality that does not hold', 'true != true'],
  ])('folds %s to always-false', (_label, condition) => {
    const { errors, warnings } = analysisOf(
      workflow(`loop Alpha while ${condition}`)
    );

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_UNREACHABLE_CODE]);
  });
});

describe('parallel width', () => {
  function branches(count: number): string {
    const names = Array.from({ length: count }, (_, i) => `Worker${i}`);
    return (
      names.map((name) => `persona ${name} { intent: "x" }`).join('\n') +
      `\nworkflow W {\n  steps: ${names.join(' || ')}\n}`
    );
  }

  it('accepts ten parallel branches', () => {
    const { errors, warnings } = analysisOf(branches(10));

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  /**
   * Eleven is a judgment about readability, not a bound on cost, so it is a
   * warning. The threshold is asserted from both sides: a test that only
   * checked eleven would pass on a rule that fired at two.
   */
  it('warns above ten, counts them, and suggests the sequential form', () => {
    const source = branches(11);
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_TOO_MANY_BRANCHES]);
    expect(warnings[0].span?.start.offset).toBe(stepsOffset(source));
    expect(warnings[0].message).toContain('Too many parallel branches (11)');
    expect(warnings[0].message).toContain('sequential processing with ->');
  });
});

/**
 * The vehicle is a workflow condition. A `let` carried these cases until it
 * was refused whole (`E_SEMANTIC_064`, ADR-025 D2); an enum initializer did
 * until an enum value had to be a literal (`E_SEMANTIC_134`). A condition is
 * an expression the analyzer still infers, which is where a constant divisor
 * can still be written.
 */
const condition = (expression: string): string =>
  `persona P { intent: "x" }
workflow W { input: { n: Int } when: ${expression} steps: P }`;

describe('a constant zero divisor', () => {
  it('warns on division by a literal zero', () => {
    const source = condition('input.n / 0 > 1');
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_DIVISION_BY_ZERO]);
    expect(warnings[0].span?.start.offset).toBe(source.indexOf('input.n / 0'));
    expect(warnings[0].message).toContain(
      'Division by zero: this expression is always invalid'
    );
    expect(warnings[0].message).toContain('Use a non-zero divisor');
  });

  it('warns on modulo by a literal zero, naming the operation', () => {
    const { errors, warnings } = analysisOf(condition('input.n % 0 == 1'));

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_DIVISION_BY_ZERO]);
    expect(warnings[0].message).toContain(
      'Modulo by zero: this expression is always invalid'
    );
  });

  it('says nothing about a non-zero divisor', () => {
    const { errors, warnings } = analysisOf(condition('input.n / 2 > 1'));

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  /**
   * Regression guard. An expression inferred in more than one analyzer pass
   * reported every diagnostic on the inference path once per pass, as enum
   * initializers once did. The assertions above
   * use `toEqual([code])` precisely so that a return of the duplication fails
   * them; this one states the property directly.
   */
  it('reports one finding once, not once per analyzer pass', () => {
    const { warnings } = analysisOf(condition('input.n / 0 > 1'));

    expect(warnings).toHaveLength(1);
  });
});
