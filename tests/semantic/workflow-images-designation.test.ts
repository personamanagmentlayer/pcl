/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `images: [ … ]` in a workflow (ADR-064 Amendment A1), compile side
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The parser branch is proven reachable by the AST kind it produces, and the
 * word stays contextual: outside a workflow, and in a workflow when no ":"
 * follows it, it is what it was. Every refusal asserts its code and span.
 * Whether a designated step can see images is the host's providers', known
 * only at run time — tests/runtime/workflow-images-per-step.test.ts.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const CAST = `persona Describe { intent: "describe" }
persona Write { intent: "write" }
persona Doctor { intent: "diagnose" }
persona Safe { intent: "answer safely" }
persona Judge { intent: "judge" }
team Pair { members: [Describe, Write] merge: append }
router Pick {
  rules: [ { topic: "photo", route: Describe } ]
  fallback: Write
}
workflow Inner { steps: Describe }
`;

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function diagnostics(source: string) {
  const program = parsed(source);
  expect(program.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(program.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message,
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

/** 1-based line and column of the first occurrence of `needle`. */
function at(source: string, needle: string) {
  const index = source.indexOf(needle);
  if (index < 0) throw new Error(`"${needle}" not in source`);
  const before = source.slice(0, index).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

const workflow = (body: string) => `${CAST}
workflow W {
${body}
}
`;

describe('parsing images:', () => {
  it('produces a WorkflowImagesDeclaration with each reference, not a property', () => {
    const program = parsed(
      workflow('  images: [Describe, Mod::Look, Pick,]\n  steps: Describe')
    );
    expect(program.errors).toEqual([]);
    const decl = program.program.statements.find(
      (s): s is AST.WorkflowDeclaration =>
        s.kind === 'WorkflowDeclaration' && s.id.name === 'W'
    )!;
    const member = decl.body.members[0] as AST.WorkflowImagesDeclaration;
    expect(member.kind).toBe('WorkflowImagesDeclaration');
    expect(member.recipients.map((r) => r.ref.type)).toEqual([
      'id',
      'qualified',
      'id',
    ]);
  });

  it('stays contextual: "images" is an identifier everywhere else', () => {
    const program = parsed(`persona images { intent: "a persona called images" }
workflow W { steps: images }`);
    expect(program.errors).toEqual([]);
  });

  it('refuses a glued spawn instead of dropping its count (3xName was read as xName)', () => {
    const glued = parsed(workflow('  images: [3xDescribe]\n  steps: Describe'));
    expect(glued.errors.map((e) => e.message.split('\n')[0])).toContainEqual(
      expect.stringContaining(
        '"3xDescribe" reads as the number 3 and the name "xDescribe": write a spawn with spaces, 3 x Describe'
      )
    );
    // The same reference parser reads a step: its count was dropped there too.
    const step = parsed(`persona D { intent: "d" }
workflow W { steps: 3 D }`);
    expect(step.errors.map((e) => e.message.split('\n')[0])).toContainEqual(
      expect.stringContaining('Expected "x" after the spawn count 3')
    );
  });

  it('refuses a value that is not a list, at parse time', () => {
    const program = parsed(workflow('  images: Describe\n  steps: Describe'));
    expect(program.errors.map((e) => e.message.split('\n')[0])).toContainEqual(
      expect.stringContaining('Expected a list after "images:"')
    );
  });
});

describe('analyzing images:', () => {
  it('accepts every head the workflow invokes directly', () => {
    const source =
      workflow(`  images: [Describe, Pair, Pick, Inner, Doctor, Safe]
  request { topic: "photo" }
  on_failure: escalate(Doctor, 1)
  fallback: Safe
  steps: Describe -> Pair -> route(Pick) -> Inner :: Write`);
    expect(diagnostics(source)).toEqual([]);
  });

  it('E_SEMANTIC_185: a name the workflow does not invoke, with the names it does', () => {
    const source = workflow('  images: [Judge]\n  steps: Describe -> Write');
    const errors = diagnostics(source);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      code: ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT,
      ...at(source, 'Judge]'),
    });
    expect(errors[0]!.message).toContain('"Judge"');
    expect(errors[0]!.message).toContain('"Describe", "Write"');
  });

  it('E_SEMANTIC_185: a router target names its router', () => {
    const source = workflow(`  images: [Describe]
  request { topic: "photo" }
  steps: route(Pick) -> Safe`);
    const errors = diagnostics(source);
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT,
    ]);
    expect(errors[0]!.message).toContain(
      'reached only through route(Pick): designate the router, images: [Pick]'
    );
  });

  it('E_SEMANTIC_185: an approval decider is never handed images', () => {
    const source = workflow(`  images: [Judge]
  steps: Describe -> approval("check", 10m, agent(Judge)) -> Write`);
    const errors = diagnostics(source).filter(
      (e) => e.code === ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain('decides an approval(...)');
  });

  it('E_SEMANTIC_185: an empty list, a name twice, a spawn', () => {
    const empty = workflow('  images: []\n  steps: Describe');
    expect(diagnostics(empty)).toEqual([
      expect.objectContaining({
        code: ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT,
        ...at(empty, 'images'),
      }),
    ]);

    const twice = workflow('  images: [Describe, Describe]\n  steps: Describe');
    const twiceErrors = diagnostics(twice);
    expect(twiceErrors).toHaveLength(1);
    expect(twiceErrors[0]!.message).toContain('"Describe" twice');

    const spawn = workflow('  images: [3 x Describe]\n  steps: Describe');
    const spawnErrors = diagnostics(spawn);
    expect(spawnErrors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT,
    ]);
    expect(spawnErrors[0]!.message).toContain('a spawn');
  });

  it('E_SEMANTIC_017: images: declared twice', () => {
    const source = workflow(
      '  images: [Describe]\n  images: [Write]\n  steps: Describe -> Write'
    );
    expect(diagnostics(source).map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
    ]);
  });

  it('resolves a module path like the step it designates', () => {
    const source = `module Review {
  export persona Critic { intent: "critique" }
}
persona Write { intent: "write" }
workflow W {
  images: [Review::Critic]
  steps: Review::Critic -> Write
}
`;
    expect(diagnostics(source)).toEqual([]);
  });
});
