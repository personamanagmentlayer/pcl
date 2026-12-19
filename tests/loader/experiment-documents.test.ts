/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an experiment survives a document (ADR-067 D6, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `generateJSON` and `generateYAML` write `experiments`, and the loader reads
 * it back: the arms as a list in declaration order, each share as the text it
 * was written as — `12.5%` is never a float — and a constant seed as a
 * `{ template }` that folds to the same text. Read → write → read is a fixed
 * point, and the plan the runtime assigns by is the same before and after.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { readExperiment } from '../../src/compose/experiment';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const SOURCE = `persona WelcomeV1 { intent: "a" }
persona WelcomeV2 { intent: "b" }
const Seed = "2026-12"
experiment Onboarding {
  assign_by: caller
  seed: Seed
  arms { treatment: WelcomeV2 12.5%  control: WelcomeV1 87.5% }
}
experiment Literal {
  assign_by: caller
  seed: "a, b: c"
  arms { a: WelcomeV1 50%  b: WelcomeV2 50% }
}
router Desk { rules: [ { topic: "x", route: Onboarding } ] fallback: WelcomeV1 }
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function reread(document: string, file: string): AST.Program {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([]);
  return result.value.program;
}

/** The plans the runtime assigns by, after the fold, without spans. */
function plans(program: AST.Program): unknown {
  return JSON.parse(
    JSON.stringify(
      programAsLoaded(program)
        .statements.filter(
          (s): s is AST.ExperimentDeclaration =>
            s.kind === 'ExperimentDeclaration'
        )
        .map((decl) => readExperiment(decl).plan),
      (key, value) => (key === 'span' ? undefined : value)
    )
  );
}

const TARGETS = [
  ['JSON', generateJSON, 'program.json'],
  ['YAML', generateYAML, 'program.yaml'],
] as const;

describe('an experiment in a program document', () => {
  const program = programOf(SOURCE);

  it('compiles', () => {
    const analysis = analyze(program);
    expect(analysis.ok && analysis.value.errors).toEqual([]);
  });

  it.each(TARGETS)('%s re-reads to the same plans', (_label, emit, file) => {
    const back = reread(emit(program), file);
    expect(plans(back)).toEqual(plans(program));
    const analysis = analyze(back);
    expect(analysis.ok && analysis.value.errors).toEqual([]);
  });

  it.each(TARGETS)(
    '%s: write → read → write is a fixed point',
    (_l, emit, file) => {
      const first = emit(program);
      expect(emit(reread(first, file))).toBe(first);
    }
  );

  it('writes the arms as a list in declaration order, each share as text', () => {
    const json = JSON.parse(generateJSON(program));
    expect(json.experiments.Onboarding.arms).toEqual([
      { name: 'treatment', target: 'WelcomeV2', share: '12.5%' },
      { name: 'control', target: 'WelcomeV1', share: '87.5%' },
    ]);
    expect(json.experiments.Onboarding.seed).toEqual({ template: '${Seed}' });
    expect(json.experiments.Literal.seed).toBe('a, b: c');
  });

  it('refuses a share written as a number', () => {
    const result = parseSource(
      JSON.stringify({
        personas: { A: { intent: 'a' }, B: { intent: 'b' } },
        experiments: {
          E: {
            assign_by: 'caller',
            seed: 's',
            arms: [
              { name: 'x', target: 'A', share: 50 },
              { name: 'y', target: 'B', share: '50%' },
            ],
          },
        },
      }),
      { file: 'program.json' }
    );
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    expect(result.value.errors.map((e) => e.message.split('\n')[0])).toContain(
      '"arms[0].share" must be a percentage written as text'
    );
  });
});
