/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Every workflow operator reaches every target
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A target that cannot represent a step does not report it: it writes one word
 * where the order of execution should be. Until 2026-10-10 `~>`, `>>>` and `::`
 * fell through to `{ type: 'unknown' }` in JSON, to `type: unknown` in YAML, to
 * `[Unknown: WorkflowAsyncPipeExpr]` in the Mermaid diagram, and to **nothing at
 * all** in the TypeScript step list — so `pcl gen` on the file that exists to
 * demonstrate those operators emitted an artefact with no steps in it, and said
 * nothing.
 *
 * The property here is therefore not "the output mentions the operator" but the
 * stronger pair: every operator a program can declare is represented in each
 * target, and the word `unknown` never appears in a step graph. The second half
 * is what fails when a new operator is added to the grammar and forgotten here.
 *
 * Reachability was established by probe before anything below was asserted:
 * `A :: B` between two bare names parses as the *qualified reference* `A::B`,
 * not as a composition, so the compose fixture parenthesises its operands.
 * `WorkflowGroupExpr` and `WorkflowTransformExpr` have no producer in the
 * parser at all and are deliberately absent from the matrix.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYAML } from 'yaml';
import { parse } from '../../src/parser';
import {
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import type * as AST from '../../src/ast';

const CAST = `
persona A { intent: "a" }
persona B { intent: "b" }
`;

/** One workflow per operator, each spelled the way a program can reach it. */
const OPERATORS: { label: string; kind: string; steps: string }[] = [
  { label: 'sequence', kind: 'WorkflowSequenceExpr', steps: 'A -> B' },
  { label: 'parallel', kind: 'WorkflowParallelExpr', steps: 'A || B' },
  { label: 'choice', kind: 'WorkflowChoiceExpr', steps: 'A | B' },
  { label: 'async pipe', kind: 'WorkflowAsyncPipeExpr', steps: 'A ~> B' },
  { label: 'accumulate', kind: 'WorkflowAccumulateExpr', steps: 'A >>> B' },
  { label: 'feedback', kind: 'WorkflowBidirectionalExpr', steps: 'A <->(3) B' },
  {
    label: 'compose',
    kind: 'WorkflowComposeExpr',
    steps: '(A -> B) :: (A || B)',
  },
  {
    label: 'conditional',
    kind: 'WorkflowConditionalExpr',
    steps: 'if (iteration > 1) then A else B',
  },
  { label: 'loop', kind: 'WorkflowLoopExpr', steps: 'loop A times 5' },
  // Bare, because `(A || B) -> merge(consensus)` is a *sequence* whose last
  // step is the merge: the top-level kind would be WorkflowSequenceExpr, and
  // the nested form is covered by the parallel row.
  { label: 'merge', kind: 'WorkflowMergeExpr', steps: 'merge(consensus)' },
];

function programOf(steps: string): AST.Program {
  const source = `${CAST}\nworkflow W {\n  steps: ${steps}\n}\n`;
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** The `steps` of the single workflow a fixture declares, as the JSON target writes it. */
function jsonSteps(steps: string): Record<string, unknown> {
  const document = JSON.parse(generateJSON(programOf(steps))) as {
    workflows: { W: { steps: Record<string, unknown> } };
  };
  return document.workflows.W.steps;
}

/** Every `type:` in a step graph, at any depth. */
function stepTypes(node: unknown, found: string[] = []): string[] {
  if (node === null || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const item of node) stepTypes(item, found);
    return found;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.type === 'string') found.push(record.type);
  for (const value of Object.values(record)) stepTypes(value, found);
  return found;
}

describe('the parser really produces each operator the matrix claims', () => {
  // Asserted before the targets are, because a fixture that quietly parsed as
  // something else would make every row below pass against the wrong node.
  it.each(OPERATORS.map((o) => [o.label, o.steps, o.kind] as const))(
    '%s is a %s',
    (_label, steps, kind) => {
      const program = programOf(steps);
      const workflow = program.statements.find(
        (statement) => statement.kind === 'WorkflowDeclaration'
      ) as AST.WorkflowDeclaration;
      const declaration = workflow.body.members.find(
        (member) => member.kind === 'WorkflowStepsDeclaration'
      ) as AST.WorkflowStepsDeclaration;

      expect(declaration.steps.kind).toBe(kind);
    }
  );
});

describe('no target writes "unknown" where a step belongs', () => {
  it.each(OPERATORS.map((o) => [o.label, o.steps] as const))(
    '%s survives JSON',
    (_label, steps) => {
      const graph = jsonSteps(steps);

      expect(stepTypes(graph)).not.toContain('unknown');
      expect(stepTypes(graph).length).toBeGreaterThan(0);
    }
  );

  it.each(OPERATORS.map((o) => [o.label, o.steps] as const))(
    '%s survives YAML',
    (_label, steps) => {
      const emitted = generateYAML(programOf(steps));

      expect(emitted).not.toContain('type: unknown');
      // Parsed, not grepped: the YAML target writes its step graph by hand, and
      // a graph that is not valid YAML is not a document anybody can re-read.
      const document = parseYAML(emitted) as {
        workflows: { W: { steps: Record<string, unknown> } };
      };
      expect(stepTypes(document.workflows.W.steps).length).toBeGreaterThan(0);
    }
  );

  it.each(OPERATORS.map((o) => [o.label, o.steps] as const))(
    '%s survives the Markdown diagram',
    (_label, steps) => {
      const emitted = generateMarkdown(programOf(steps));

      // The old default printed the AST's own node name into a document meant
      // for a reader.
      expect(emitted).not.toContain('Unknown:');
      expect(emitted).toContain('```mermaid');
    }
  );

  it.each(OPERATORS.map((o) => [o.label, o.steps] as const))(
    '%s contributes a step to the TypeScript config',
    (_label, steps) => {
      const emitted = generateTypeScript(programOf(steps));
      const line = emitted
        .split('\n')
        .map((text) => text.trim())
        .find((text) => text.startsWith('steps: ['));

      // `steps: []` was the old output for four of these ten operators: a
      // generated config that named no step while the runtime ran two.
      expect(line).toBeDefined();
      expect(line).not.toBe('steps: [],');
    }
  );
});

describe('what the step graph says about each operator', () => {
  it('names the async pipe and both of its sides', () => {
    expect(jsonSteps('A ~> B')).toEqual({
      type: 'async-pipe',
      left: { type: 'persona', ref: 'A' },
      right: { type: 'persona', ref: 'B' },
    });
  });

  it('collects the accumulated steps in declaration order', () => {
    // `>>>` runs every step on the same input: the order is the declared order,
    // and a serialiser that reordered them would change which result is first
    // in the collected list.
    expect(jsonSteps('A >>> B >>> A')).toEqual({
      type: 'accumulate',
      steps: [
        { type: 'persona', ref: 'A' },
        { type: 'persona', ref: 'B' },
        { type: 'persona', ref: 'A' },
      ],
    });
  });

  it('keeps each composed component whole, in order', () => {
    expect(jsonSteps('(A -> B) :: (A || B)')).toEqual({
      type: 'compose',
      workflows: [
        {
          type: 'sequence',
          steps: [
            { type: 'persona', ref: 'A' },
            { type: 'persona', ref: 'B' },
          ],
        },
        {
          type: 'parallel',
          branches: [
            { type: 'persona', ref: 'A' },
            { type: 'persona', ref: 'B' },
          ],
        },
      ],
    });
  });

  it('carries the feedback bound, which is what makes the loop legal', () => {
    expect(jsonSteps('A <->(3) B')).toMatchObject({
      type: 'feedback',
      maxIterations: 3,
    });
  });
});

describe('the bound and the condition survive YAML', () => {
  // Both were written by the JSON target and dropped by the YAML one, so the
  // two documents of a single workflow described different executions.
  it('writes a counted loop with its count', () => {
    const document = parseYAML(generateYAML(programOf('loop A times 5'))) as {
      workflows: { W: { steps: { loopType: string; count: number } } };
    };

    expect(document.workflows.W.steps.loopType).toBe('times');
    expect(document.workflows.W.steps.count).toBe(5);
  });

  it('writes an until loop with the condition that ends it', () => {
    const document = parseYAML(
      generateYAML(programOf('loop A until isEmpty(result)'))
    ) as { workflows: { W: { steps: Record<string, unknown> } } };

    expect(document.workflows.W.steps.loopType).toBe('until');
    expect(document.workflows.W.steps.condition).toBe('isEmpty(result)');
  });

  it('writes a for loop with its variable and its iterable', () => {
    const document = parseYAML(
      generateYAML(programOf('loop A for item in input'))
    ) as { workflows: { W: { steps: Record<string, unknown> } } };

    expect(document.workflows.W.steps).toMatchObject({
      loopType: 'for',
      variable: 'item',
      iterable: 'input',
    });
  });

  it('writes the condition that chooses a conditional branch', () => {
    const document = parseYAML(
      generateYAML(programOf('if (iteration > 1) then A else B'))
    ) as { workflows: { W: { steps: Record<string, unknown> } } };

    expect(document.workflows.W.steps.condition).toBe('(iteration > 1)');
    expect(document.workflows.W.steps.then).toEqual({
      type: 'persona',
      ref: 'A',
    });
    expect(document.workflows.W.steps.else).toEqual({
      type: 'persona',
      ref: 'B',
    });
  });

  it('carries the feedback bound, as JSON already did', () => {
    const document = parseYAML(generateYAML(programOf('A <->(7) B'))) as {
      workflows: { W: { steps: Record<string, unknown> } };
    };

    expect(document.workflows.W.steps.type).toBe('feedback');
    expect(document.workflows.W.steps.maxIterations).toBe(7);
  });
});

describe('the Mermaid diagram shows the mechanism, not the node name', () => {
  const diagram = (steps: string) => generateMarkdown(programOf(steps));

  it('dots the async edge, because the right side does not wait', () => {
    expect(diagram('A ~> B')).toContain('-.->|async|');
  });

  it('draws accumulation as a fan-out into a collector', () => {
    const emitted = diagram('A >>> B');

    expect(emitted).toContain('((Each))');
    expect(emitted).toContain('[/Collect/]');
  });

  it('puts the bound on the feedback edge', () => {
    // A feedback loop drawn without its bound reads as an unbounded one, which
    // is the single thing this language will not let anyone declare.
    expect(diagram('A <->(4) B')).toContain('|at most 4|');
  });
});

describe('the shipped operator example compiles to five usable artefacts', () => {
  // This file exists to demonstrate every operator. Before 2026-10-10 four of
  // the seven it advertises emitted `unknown`, which no test noticed because no
  // test generated anything from it.
  const source = readFileSync(
    resolve(__dirname, '../../examples/workflows/advanced-operators.pcl'),
    'utf8'
  );

  function example(): AST.Program {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse is expected to return Ok');
    expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
    return parsed.value.program;
  }

  it('emits a JSON step graph with no unknown node anywhere', () => {
    const document = JSON.parse(generateJSON(example())) as {
      workflows: Record<string, unknown>;
    };

    expect(Object.keys(document.workflows).length).toBeGreaterThan(10);
    expect(stepTypes(document.workflows)).not.toContain('unknown');
  });

  it('emits YAML that re-parses, with no unknown node', () => {
    const emitted = generateYAML(example());

    expect(emitted).not.toContain('type: unknown');
    const document = parseYAML(emitted) as {
      workflows: Record<string, unknown>;
    };
    expect(stepTypes(document.workflows)).not.toContain('unknown');
  });

  it('emits Markdown with no AST node name in it', () => {
    expect(generateMarkdown(example())).not.toContain('Unknown:');
  });

  it('emits a TypeScript config whose every workflow names a step', () => {
    const empty = generateTypeScript(example())
      .split('\n')
      .filter((line) => line.trim() === 'steps: [],');

    expect(empty).toEqual([]);
  });
});

describe('emission is byte-stable', () => {
  // Determinism is the property every other guarantee in this project rests
  // on: a diff of two generated artefacts must show a change of input, never a
  // change of map or key order.
  const source = readFileSync(
    resolve(__dirname, '../../examples/workflows/advanced-operators.pcl'),
    'utf8'
  );

  it.each([
    ['JSON', generateJSON],
    ['YAML', generateYAML],
    ['TypeScript', generateTypeScript],
    ['Markdown', generateMarkdown],
  ] as const)(
    '%s emits the same bytes twice from one program',
    (_label, emit) => {
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse is expected to return Ok');

      expect(emit(parsed.value.program)).toBe(emit(parsed.value.program));
    }
  );

  it.each([
    ['JSON', generateJSON],
    ['YAML', generateYAML],
    ['TypeScript', generateTypeScript],
    ['Markdown', generateMarkdown],
  ] as const)(
    '%s emits the same bytes from two parses of one source',
    (_label, emit) => {
      // A separate parse, so nothing can be memoised on the AST: the node
      // identities differ and the bytes must not.
      const first = parse(source);
      const second = parse(source);
      if (!first.ok || !second.ok)
        throw new Error('parse is expected to return Ok');

      expect(emit(first.value.program)).toBe(emit(second.value.program));
    }
  );
});
