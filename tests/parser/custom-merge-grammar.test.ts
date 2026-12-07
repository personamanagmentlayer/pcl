/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the `custom(Name)` merge form parses into its own node (ADR-028 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Before ADR-028, `merge: custom(Synth)` was a parse error ("Expected property
 * name") and `merge: custom` became a built-in mode named "custom" that the
 * analyzer then called unknown. The node now exists, and it parses every
 * malformed spelling too — the refusal belongs to the analyzer, which can say
 * what to write instead of "Unexpected token".
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';

function mergeOf(merge: string): AST.MergeModeNode {
  const parsed = parse(
    `persona A { intent: "a" }\nteam T {\n  members: [A]\n  merge: ${merge}\n}\n`
  );
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const team = parsed.value.program.statements.find(
    (s): s is AST.TeamDeclaration => s.kind === 'TeamDeclaration'
  )!;
  const declaration = team.body.members.find(
    (m): m is AST.TeamMergeDeclaration => m.kind === 'TeamMergeDeclaration'
  )!;
  return declaration.mode;
}

describe('merge: custom(Name)', () => {
  it('names the strategy as an identifier, with its span', () => {
    const mode = mergeOf('custom(Synthesize)');
    expect(mode).toMatchObject({
      kind: 'CustomMergeMode',
      mode: 'custom',
      argumentCount: 1,
      strategy: { kind: 'Identifier', name: 'Synthesize' },
    });
    const strategy = (mode as AST.CustomMergeModeNode).strategy!;
    expect(strategy.span.start).toMatchObject({ line: 4, column: 17 });
    // The node spans `custom(…)` whole, the parenthesis included.
    expect(mode.span.start).toMatchObject({ line: 4, column: 10 });
    expect(mode.span.end.column).toBeGreaterThan(strategy.span.end.column);
  });

  it.each(['SYNTH', 'synth_v2', '_Merge'])(
    'accepts %s as a strategy name',
    (name) => {
      expect(mergeOf(`custom(${name})`)).toMatchObject({
        kind: 'CustomMergeMode',
        strategy: { name },
      });
    }
  );

  it.each([
    ['custom', 0],
    ['custom()', 0],
    ['custom(A, B)', 2],
    ['custom(A, B, C)', 3],
  ])('counts the arguments of %s', (merge, count) => {
    expect(mergeOf(merge)).toMatchObject({
      kind: 'CustomMergeMode',
      argumentCount: count,
    });
  });

  it('keeps the first name of several, so the refusal can quote it', () => {
    expect(mergeOf('custom(A, B)')).toMatchObject({ strategy: { name: 'A' } });
  });

  it.each(['custom("Synth")', 'custom(a.b)', 'custom(f(x))', 'custom([A])'])(
    'parses %s with no strategy, for the analyzer to refuse',
    (merge) => {
      expect(mergeOf(merge)).toMatchObject({
        kind: 'CustomMergeMode',
        strategy: null,
        argumentCount: 1,
      });
    }
  );

  it('reports an unclosed parenthesis', () => {
    const parsed = parse(
      'persona A { intent: "a" }\nteam T {\n  members: [A]\n  merge: custom(Synth\n}\n'
    );
    if (!parsed.ok) {
      expect(parsed.error.length).toBeGreaterThan(0);
      return;
    }
    expect(parsed.value.errors.length).toBeGreaterThan(0);
  });

  it('leaves a built-in mode a simple mode', () => {
    expect(mergeOf('consensus')).toEqual({
      kind: 'SimpleMergeMode',
      mode: 'consensus',
      span: expect.anything(),
    });
  });

  it('parses inside a workflow merge step, for the analyzer to refuse there', () => {
    const parsed = parse(
      'persona A { intent: "a" }\nworkflow W { steps: A -> merge(custom(Synth)) }\n'
    );
    if (!parsed.ok) throw new Error('parse is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const text = JSON.stringify(parsed.value.program);
    expect(text).toContain('"kind":"WorkflowMergeExpr"');
    expect(text).toContain('"kind":"CustomMergeMode"');
  });
});
