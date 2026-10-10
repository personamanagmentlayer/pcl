/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Regression Test: examples/workflows/advanced-operators.pcl
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The reference example for workflow operators must parse completely and
 * declare only bounded feedback loops. Parse errors used to drop workflows
 * from this file without any failing test.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, WORKFLOW_ITERATION_LIMITS } from '../../src/types';

const EXAMPLE = fileURLToPath(
  new URL('../../examples/workflows/advanced-operators.pcl', import.meta.url)
);

function collectFeedbackLoops(
  node: unknown,
  found: AST.WorkflowBidirectionalExpr[] = []
): AST.WorkflowBidirectionalExpr[] {
  if (Array.isArray(node)) {
    for (const child of node) collectFeedbackLoops(child, found);
  } else if (node && typeof node === 'object') {
    if ((node as { kind?: unknown }).kind === 'WorkflowBidirectionalExpr') {
      found.push(node as AST.WorkflowBidirectionalExpr);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'span') collectFeedbackLoops(value, found);
    }
  }
  return found;
}

describe('examples/workflows/advanced-operators.pcl', () => {
  const source = readFileSync(EXAMPLE, 'utf8');
  const parsed = parse(source, { source: EXAMPLE });
  if (!parsed.ok) {
    throw new Error('parse() is expected to return Ok');
  }
  const { program, errors, warnings } = parsed.value;

  it('parses without errors or deprecation warnings', () => {
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('keeps every declared workflow', () => {
    const declared = source.match(/^workflow\s+\w+/gm) ?? [];
    const parsedWorkflows = program.statements.filter(
      (s) => s.kind === 'WorkflowDeclaration'
    );

    // 25 showcase workflows plus the 17 composed sub-workflows the `::`
    // sections name — `::` is the only operator that takes a workflow as an
    // operand, so those names exist nowhere else in the file. The count is
    // pinned so that a parse error silently dropping a workflow fails here, as
    // it once did for 4 of them; the equality below is what actually guards it.
    expect(declared).toHaveLength(42);
    expect(parsedWorkflows).toHaveLength(declared.length);
  });

  it('bounds every feedback loop within the runtime limits', () => {
    const loops = collectFeedbackLoops(program.statements);

    expect(loops).toHaveLength(8);
    for (const loop of loops) {
      const value = loop.maxIterations?.value;
      expect(value).toBeDefined();
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(WORKFLOW_ITERATION_LIMITS.min);
      expect(value).toBeLessThanOrEqual(WORKFLOW_ITERATION_LIMITS.max);
    }
  });

  it('has no iteration bound diagnostics', () => {
    const analysis = analyze(program);
    if (!analysis.ok) {
      throw new Error('analyze() is expected to return Ok');
    }

    const boundCodes: string[] = [
      ErrorCode.SEMANTIC_UNBOUNDED_ITERATION,
      ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
    ];
    expect(
      analysis.value.errors.filter((e) => boundCodes.includes(e.code))
    ).toEqual([]);
  });
});
