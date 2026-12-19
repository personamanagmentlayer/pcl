/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what an `experiment` refuses at compile time (ADR-067 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every refusal is decidable from the file: E_SEMANTIC_196 (malformed),
 * E_SEMANTIC_197 (shares), and the router codes an experiment shares —
 * 048 (unknown target), 053 (route(E)), 055 (two arms, one target), 104
 * (a name taken). Each test compares the exact code and the full span.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

const PERSONAS = `persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B]  merge: consensus }
`;

function refusals(
  source: string
): { code: string; span: string; message: string }[] {
  const parsed = parse(PERSONAS + source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error: PCLError) => ({
    code: error.code,
    // Lines counted from the experiment's own first line.
    span: `${error.span!.start.line - 3}:${error.span!.start.column}-${error.span!.end.line - 3}:${error.span!.end.column}`,
    message: error.message.split('\n')[0]!,
  }));
}

const experiment = (body: string) => `experiment E {\n${body}\n}`;
const ARMS = '  arms { x: A 50%  y: B 50% }';

describe('a well-formed experiment', () => {
  it.each([
    ['personas', ARMS],
    ['a team and a persona', '  arms { x: T 12.5%  y: B 87.5% }'],
    ['eight arms', ''],
  ])('is accepted with %s', (label, arms) => {
    const body =
      label === 'eight arms'
        ? `persona C { intent: "c" }\npersona D { intent: "d" }\npersona F { intent: "f" }\npersona G { intent: "g" }\npersona H { intent: "h" }\npersona I { intent: "i" }\n` +
          experiment(
            '  assign_by: caller\n  seed: "s"\n  arms { a: A 12.5%  b: B 12.5%  c: C 12.5%  d: D 12.5%  f: F 12.5%  g: G 12.5%  h: H 12.5%  i: I 12.5% }'
          )
        : experiment(`  assign_by: caller\n  seed: "s"\n${arms}`);
    expect(refusals(body)).toEqual([]);
  });

  it('accepts a constant as its seed', () => {
    expect(
      refusals(
        `const Seed = "2026-12"\n` +
          experiment(`  assign_by: caller\n  seed: Seed\n${ARMS}`).replace(
            /\n/,
            '\n'
          )
      ).map((r) => r.code)
    ).toEqual([]);
  });

  it('may be the target of a router, and of route(E)', () => {
    expect(
      refusals(
        experiment(`  assign_by: caller\n  seed: "s"\n${ARMS}`) +
          '\nrouter R { rules: [ { topic: "x", route: E } ] fallback: A }' +
          '\nworkflow W { input: String  steps: route(E) -> route(R) }'
      )
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_196 — an experiment that cannot assign', () => {
  it('refuses a missing assign_by, at the name', () => {
    expect(refusals(experiment(`  seed: "s"\n${ARMS}`))).toEqual([
      {
        code: 'E_SEMANTIC_196',
        span: '1:12-1:13',
        message:
          'Experiment "E": it declares no assign_by: whom it assigns is the point of an experiment',
      },
    ]);
  });

  it('refuses a unit other than caller — a request field would let a caller choose its arm', () => {
    expect(
      refusals(experiment(`  assign_by: topic\n  seed: "s"\n${ARMS}`))
    ).toEqual([
      {
        code: 'E_SEMANTIC_196',
        span: '2:14-2:19',
        message: 'Experiment "E": "topic" is not a unit it can assign by',
      },
    ]);
  });

  it.each([
    ['no seed', '', '1:12-1:13', 'it declares no seed'],
    ['an empty seed', '  seed: ""', '3:9-3:11', 'its seed is empty'],
    [
      'a seed of 65 characters',
      `  seed: "${'s'.repeat(65)}"`,
      '3:9-3:76',
      'its seed is longer than 64 characters',
    ],
    ['a number', '  seed: 2026', '3:9-3:13', 'its seed is not a string'],
  ])('refuses %s', (_, seed, span, message) => {
    const refused = refusals(
      experiment(
        `  assign_by: caller\n${seed === '' ? '' : `${seed}\n`}${ARMS}`
      ).replace('\n\n', '\n')
    );
    expect(refused).toEqual([
      { code: 'E_SEMANTIC_196', span, message: `Experiment "E": ${message}` },
    ]);
  });

  it.each([
    [
      'one arm',
      '  arms { x: A 100% }',
      'it declares 1 arm, and an experiment has 2 to 8',
    ],
  ])('refuses %s', (_, arms, message) => {
    expect(
      refusals(experiment(`  assign_by: caller\n  seed: "s"\n${arms}`)).map(
        (r) => [r.code, r.message]
      )
    ).toEqual([['E_SEMANTIC_196', `Experiment "E": ${message}`]]);
  });

  it.each([
    [
      'a bare number',
      '  arms { x: A 50  y: B 50% }',
      '4:15-4:17',
      'the arm "x" has the bare number 50',
    ],
    [
      'no share',
      '  arms { x: A  y: B 50% }',
      '4:10-4:14',
      'the arm "x" has no share',
    ],
    [
      'three decimals',
      '  arms { x: A 33.333%  y: B 66.667% }',
      '4:15-4:22',
      'the share of "x" is 33.333%, and a share is above 0% with at most two decimals',
    ],
  ])('refuses %s', (_, arms, span, message) => {
    const refused = refusals(
      experiment(`  assign_by: caller\n  seed: "s"\n${arms}`)
    );
    expect(refused[0]).toEqual({
      code: 'E_SEMANTIC_196',
      span,
      message: `Experiment "E": ${message}`,
    });
  });

  it('refuses an arm named twice', () => {
    expect(
      refusals(
        experiment(
          '  assign_by: caller\n  seed: "s"\n  arms { x: A 50%  x: B 50% }'
        )
      ).map((r) => [r.code, r.message])
    ).toEqual([
      ['E_SEMANTIC_196', 'Experiment "E": the arm "x" is declared twice'],
    ]);
  });

  it('refuses a member written twice, at the second one', () => {
    expect(
      refusals(
        experiment(`  assign_by: caller\n  seed: "s"\n  seed: "t"\n${ARMS}`)
      )
    ).toEqual([
      {
        code: 'E_SEMANTIC_196',
        span: '4:3-4:12',
        message:
          'Experiment "E": seed is declared twice, and only one can apply',
      },
    ]);
  });

  it.each([
    ['a spawn', '3 x A', 'targets a spawn'],
    ['a router', 'R', 'targets "R", which is a router'],
    ['an experiment', 'F', 'targets "F", which is an experiment'],
  ])('refuses an arm targeting %s', (_, target, message) => {
    const refused = refusals(
      'router R { rules: [ { topic: "t", route: A } ] fallback: B }\n' +
        'experiment F { assign_by: caller  seed: "f"  arms { p: A 50%  q: B 50% } }\n' +
        experiment(
          `  assign_by: caller\n  seed: "s"\n  arms { x: ${target} 50%  y: B 50% }`
        )
    );
    expect(refused.map((r) => r.code)).toEqual(['E_SEMANTIC_196']);
    expect(refused[0]!.message).toContain(message);
  });
});

describe('E_SEMANTIC_197 — shares that do not add up to 100%', () => {
  it.each([
    ['110%', '  arms { x: A 60%  y: B 50% }'],
    ['99.99%', '  arms { x: A 50%  y: B 49.99% }'],
  ])('refuses shares adding up to %s', (total, arms) => {
    expect(
      refusals(experiment(`  assign_by: caller\n  seed: "s"\n${arms}`))
    ).toEqual([
      {
        code: 'E_SEMANTIC_197',
        span: '4:3-4:' + String(arms.length + 1),
        message: `Experiment "E": its shares add up to ${total}, not 100%`,
      },
    ]);
  });
});

describe('the codes an experiment shares with a router', () => {
  it('E_SEMANTIC_048 — an arm targeting nothing declared', () => {
    expect(
      refusals(
        experiment(
          '  assign_by: caller\n  seed: "s"\n  arms { x: Ghost 50%  y: B 50% }'
        )
      ).map((r) => [r.code, r.span])
    ).toEqual([['E_SEMANTIC_048', '4:13-4:18']]);
  });

  it('E_SEMANTIC_055 — two arms targeting one persona compare nothing', () => {
    expect(
      refusals(
        experiment(
          '  assign_by: caller\n  seed: "s"\n  arms { x: A 50%  y: A 50% }'
        )
      ).map((r) => [r.code, r.span])
    ).toEqual([['E_SEMANTIC_055', '4:23-4:24']]);
  });

  it('E_SEMANTIC_104 — a name taken by a persona', () => {
    expect(
      refusals(
        `experiment A { assign_by: caller  seed: "s"  arms { x: A 50%  y: B 50% } }`
      ).map((r) => r.code)
    ).toContain('E_SEMANTIC_104');
  });

  it('E_SEMANTIC_053 — route() of something that dispatches nothing names both kinds', () => {
    const refused = refusals('workflow W { input: String  steps: route(A) }');
    expect(refused.map((r) => r.code)).toEqual(['E_SEMANTIC_053']);
    expect(refused[0]!.message).toContain(
      'is not a declared router or experiment'
    );
  });
});
