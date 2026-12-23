/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A team body is read, or it says it was not (ADR-024)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two defects, one cause: the team loader handled no `PropertyDeclaration` at
 * all, and `TeamConfig.weights` had no file spelling.
 *
 * A body of `personas:`, `coordinator:`, `mergeMode:`, `weights:` and
 * `config:` — the exact shape the v1.0.0 documentation taught — compiled
 * clean, emitted `{"id": "CODE_REVIEW_TEAM"}` and produced a team with no
 * members. Six declarations, zero diagnostics.
 *
 * And `merge: weighted` declared in a file loaded an **empty** weight map, so
 * every member fell back to a weight of 1 and the mode was `majority` under
 * another name. Declared and inert, with nothing saying so.
 */

import { generate } from '../../src/codegen';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import { parseAnalysed } from '../helpers/analysed';

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function check(team: string) {
  const result = analyze(program(PERSONAS + team));
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: result.value.errors,
    warnings: result.value.warnings,
    codes: result.value.errors.map((e) => e.code),
    warnCodes: result.value.warnings.map((w) => w.code),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                         NOTHING IS DISCARDED IN SILENCE
// ═══════════════════════════════════════════════════════════════════════════════

describe('a team property is refused (E_SEMANTIC_139)', () => {
  it('refuses every key of the shape the old documentation taught', () => {
    const { codes, warnings } = check(`team CODE_REVIEW_TEAM {
      personas: [A, B]
      coordinator: A
      mergeMode: "debate"
      config: { rounds: 3 }
    }`);

    expect(codes).toEqual([
      ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
      ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
      ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
      ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
    ]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['personas: [A, B]', 'members: [A, B]'],
    ['coordinator: A', 'primary: A'],
    ['mergeMode: "debate"', 'merge: debate'],
    ['conflictOrder: "A"', 'conflict: A > B'],
  ])('tells the author what to write instead of %s', (written, expected) => {
    const { errors } = check(`team T { members: [A, B] ${written} }`);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain(expected);
  });

  it('leaves the keys a team really reads alone', () => {
    const { errors, warnings } = check(`team T {
      members: [A, B]
      primary: A
      merge: primary
      quorum: 2/2
      conflict: A > B
      delegate { security: A }
    }`);
    // `merge: primary` because it is the mode that reads both `primary:` and
    // `conflict:`; under `consensus` they are reported unread (E_SEMANTIC_081).
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                    `merge: weighted` HAS SOMETHING TO WEIGH
// ═══════════════════════════════════════════════════════════════════════════════

describe('weights { }', () => {
  const WEIGHTED =
    'team T { members: [A, B] merge: weighted weights { A: 0.6  B: 0.4 } }';

  it('compiles, and reaches the runtime', () => {
    expect(check(WEIGHTED).errors).toEqual([]);

    const runtime = createRuntime({});
    runtime.load(program(PERSONAS + WEIGHTED));
    const team = runtime.getTeam('T');
    expect(team).toBeDefined();
    // Before this, a declared `merge: weighted` loaded an empty map.
    expect([...team!.getState().config.weights.entries()]).toEqual([
      ['A', 0.6],
      ['B', 0.4],
    ]);
  });

  it('is carried by the JSON target', () => {
    const json = JSON.parse(
      generate(program(PERSONAS + WEIGHTED), { target: 'json' })
    ) as { teams: Record<string, { weights?: Record<string, number> }> };
    expect(json.teams.T!.weights).toEqual({ A: 0.6, B: 0.4 });
  });

  it('is carried by the Markdown target', () => {
    const markdown = generate(program(PERSONAS + WEIGHTED), {
      target: 'markdown',
    });
    // The one document a person reads must say what the mode weighs.
    expect(markdown).toContain('A: 0.6');
    expect(markdown).toContain('B: 0.4');
  });

  it('refuses a merge by weight with nothing to weigh', () => {
    // It silently was `majority`: every member defaulted to 1.
    const { codes, errors } = check(
      'team T { members: [A, B] merge: weighted }'
    );
    expect(codes).toEqual([ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER]);
    expect(errors[0]!.message).toContain('declares no weights');
  });

  it('refuses weights with no merge to apply them', () => {
    const { codes } = check(
      'team T { members: [A, B] merge: debate weights { A: 0.6  B: 0.4 } }'
    );
    expect(codes).toEqual([ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER]);
  });

  it.each([
    [
      'a persona that is not a member',
      'team T { members: [A] merge: weighted weights { A: 0.6  B: 0.4 } }',
    ],
    [
      'a member left unweighted, which would default to 1',
      'team T { members: [A, B] merge: weighted weights { A: 0.6 } }',
    ],
    [
      'a weight of 0, which can never win',
      'team T { members: [A, B] merge: weighted weights { A: 0  B: 1 } }',
    ],
    [
      'the same member weighted twice',
      'team T { members: [A, B] merge: weighted weights { A: 0.6  A: 0.3  B: 0.1 } }',
    ],
  ])('refuses %s', (_label, source) => {
    expect(check(source).codes).toContain(
      ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID
    );
  });
});
