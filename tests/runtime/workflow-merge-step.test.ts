/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the workflow `merge(mode)` step
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `LANGUAGE.md` taught `(Reviewer1 || Reviewer2) -> merge(consensus)`, and the
 * executor answered every merge step with "as a step it is a pass-through":
 * the step returned the parallel block's array unchanged, whatever the mode.
 * Declared-inert, under a documented name.
 *
 * It now merges the block before it with the **same** rule a team applies
 * (`src/runtime/merge.ts`), and the modes whose rule needs what a step output
 * does not carry are refused at compile time and at run time.
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { createRuntime } from '../../src/runtime';
import {
  appendText,
  compareText,
  consensusText,
} from '../../src/runtime/merge';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const CAST = `persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
persona Next { intent: "next" }
`;

function program(source: string) {
  const parsed = parseAnalysed(`${CAST}\n${source}`);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

async function run(source: string, script: Script) {
  const runtime = createRuntime();
  const provider = new ScriptedProvider({ script });
  runtime.setDefaultProvider(provider);
  runtime.load(program(source), hostVouched());
  const result = await runtime.runWorkflow('W', 'task');
  return { result, provider };
}

function diagnostics(source: string) {
  const ast = parseAnalysed(`${CAST}\n${source}`);
  if (!ast.ok) throw new Error('parseAnalysed() is expected to return Ok');
  const result = analyze(ast.value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0]!,
  }));
}

const ANSWERS: Script = {
  A: [{ content: 'yes' }],
  B: [{ content: 'no' }],
  C: [{ content: 'Yes ' }],
};

// ═══════════════════════════════════════════════════════════════════════════════
//                               WHAT IT DOES
// ═══════════════════════════════════════════════════════════════════════════════

describe('merge(mode) merges the block before it, with the team rule', () => {
  it('consensus: every output under one header, in the order written', async () => {
    const { result } = await run(
      `workflow W { steps: (A || B) -> merge(consensus) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe(consensusText(['yes', 'no']));
  });

  it('append: every output, labelled by the persona that gave it', async () => {
    const { result } = await run(
      `workflow W { steps: (A || B) -> merge(append) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe(
      appendText([
        { label: 'A', content: 'yes' },
        { label: 'B', content: 'no' },
      ])
    );
    expect(result.ok && result.value).toBe('[A]\nyes\n\n---\n\n[B]\nno');
  });

  it('compare: side by side, and no confidence nobody produced', async () => {
    const { result } = await run(
      `workflow W { steps: (A || B) -> merge(compare) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe(
      compareText([
        { label: 'A', content: 'yes' },
        { label: 'B', content: 'no' },
      ])
    );
    expect(result.ok && String(result.value)).not.toContain('confidence');
  });

  it('vote: the answer most branches gave, case and spacing ignored', async () => {
    const { result } = await run(
      `workflow W { steps: (A || B || C) -> merge(vote) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe('yes');
  });

  it('vote: a tie goes to the earliest branch written', async () => {
    const { result } = await run(
      `workflow W { steps: (B || A) -> merge(vote) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe('no');
  });

  it('random: one of the outputs, the same one on every run', async () => {
    const first = await run(
      `workflow W { steps: (A || B || C) -> merge(random) }`,
      ANSWERS
    );
    const second = await run(
      `workflow W { steps: (A || B || C) -> merge(random) }`,
      ANSWERS
    );
    expect(['yes', 'no', 'Yes ']).toContain(
      first.result.ok && first.result.value
    );
    expect(second.result).toEqual(first.result);
  });

  it('passes the merged text on to the next step', async () => {
    const { result, provider } = await run(
      `workflow W { steps: (A || B) -> merge(append) -> Next }`,
      { ...ANSWERS, Next: [{ content: 'done' }] }
    );
    expect(result.ok && result.value).toBe('done');
    const next = provider.requests.find((r) => r.persona === 'Next')!;
    expect(next.prompt).toContain('[A]\nyes');
    expect(next.prompt).toContain('[B]\nno');
  });

  it('merges an accumulate block too', async () => {
    const { result } = await run(
      `workflow W { steps: (A >>> B) -> merge(append) }`,
      ANSWERS
    );
    expect(result.ok && result.value).toBe('[A]\nyes\n\n---\n\n[B]\nno');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                             WHAT IT REFUSES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a merge step that cannot apply is refused at compile time', () => {
  for (const mode of [
    'primary',
    'majority',
    'weighted',
    'dissent',
    'roundrobin',
    'chain',
    'debate',
  ]) {
    it(`refuses merge(${mode})`, () => {
      expect(
        diagnostics(`workflow W { steps: (A || B) -> merge(${mode}) }`)
      ).toEqual([
        {
          code: ErrorCode.SEMANTIC_MERGE_STEP_MODE_NOT_APPLICABLE,
          message: expect.stringContaining(
            `merge(${mode}) cannot merge step outputs`
          ),
        },
      ]);
    });
  }

  it('refuses a merge step with no block before it', () => {
    for (const steps of ['A -> merge(consensus)', 'merge(consensus)']) {
      expect(diagnostics(`workflow W { steps: ${steps} }`)).toEqual([
        {
          code: ErrorCode.SEMANTIC_MERGE_STEP_WITHOUT_BLOCK,
          message:
            'merge(consensus) has nothing to merge: it must follow a parallel or accumulate block',
        },
      ]);
    }
  });

  it('refuses team options on a step merge (E_SEMANTIC_102)', () => {
    const [only] = diagnostics(
      `workflow W { steps: (A || B) -> merge({ mode: consensus, topic: "x" }) }`
    );
    expect(only?.code).toBe(ErrorCode.SEMANTIC_MERGE_STEP_MODE_NOT_APPLICABLE);
  });

  it('accepts the five modes right after a block', () => {
    for (const mode of ['consensus', 'append', 'compare', 'vote', 'random']) {
      expect(
        diagnostics(`workflow W { steps: (A || B) -> merge(${mode}) -> Next }`)
      ).toEqual([]);
    }
  });
});

describe('the runtime refuses the same, for an AST that skipped analysis', () => {
  itByHost(
    'refuses a team-only mode before any output is passed on',
    async () => {
      const { result } = await run(
        `workflow W { steps: (A || B) -> merge(primary) -> Next }`,
        ANSWERS
      );
      expect(!result.ok && result.error).toBeInstanceOf(
        WorkflowConfigurationError
      );
      expect(!result.ok && result.error.message).toContain(
        'a workflow step applies consensus, append, compare, vote, random'
      );
    }
  );

  itByHost(
    'refuses a merge with nothing to merge instead of passing its input through',
    async () => {
      const { result } = await run(
        `workflow W { steps: A -> merge(consensus) }`,
        {
          A: [{ content: 'yes' }],
        }
      );
      expect(!result.ok && result.error.message).toContain(
        'has nothing to merge'
      );
    }
  );
});
