/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a team resolves its members whatever the line order
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured 2026-12-20 before the fix: `team T { members: [P] primary: P }`
 * written above `persona P` was "E_SEMANTIC_002 Primary persona P is not a team
 * member" — the team's type was built in source order, so it held no P, and
 * the primary check read that type. `primary: M::P` with `members: [M::P]` was
 * refused in any order: the check compared the type's name `P` with the path
 * written. A team listed as a member was accepted although the runtime refuses
 * it; it is now E_SEMANTIC_232 (user decision, 2026-12-20). Each assertion
 * reads `value.errors`: `analyze()` answers ok with its diagnostics.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { describe, expect, it } from 'vitest';

import { parse } from '../../src/parser';
import { analyze, PersonaType, TeamType } from '../../src/semantic';
import type { AnalysisResult } from '../../src/semantic';

function analysed(source: string): AnalysisResult {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

function codes(source: string): string[] {
  return analysed(source).errors.map(
    (error) =>
      `${error.code} ${source.slice(error.span!.start.offset, error.span!.end.offset)}`
  );
}

function team(source: string, name: string): TeamType {
  const type = analysed(source).symbols.lookup(name)?.type;
  if (!(type instanceof TeamType)) throw new Error(`${name} is not a team`);
  return type;
}

const P = 'persona P { intent: "p" }';
const Q = 'persona Q { intent: "q" }';

describe('a team resolves members declared below it', () => {
  it.each([
    ['a persona', [P], 'team T { members: [P] primary: P }'],
    ['a spawned persona', [P], 'team T { members: [2 x P] primary: P }'],
    [
      'two teams sharing personas',
      ['team Inner { members: [P] primary: P }', P, Q],
      'team Outer { members: [P, Q] primary: Q }',
    ],
  ])('%s: both orders give the same result', (_what, others, teamDecl) => {
    const below = [teamDecl, ...others].join('\n');
    const above = [...others, teamDecl].join('\n');
    expect(codes(below)).toEqual([]);
    expect(codes(above)).toEqual([]);
  });

  it('the team type holds the forward members and the primary', () => {
    const source = `team T { members: [P, Q] primary: Q }\n${P}\n${Q}`;
    const type = team(source, 'T');
    expect(type.members.map((member) => member.name)).toEqual(['P', 'Q']);
    expect(type.members.every((m) => m instanceof PersonaType)).toBe(true);
    expect(type.primary?.name).toBe('Q');
  });

  it('a refused team member is not carried by the team type', () => {
    const source = `team Outer { members: [Inner, Q] }\nteam Inner { members: [P] }\n${P}\n${Q}`;
    const outer = team(source, 'Outer');
    expect(outer.members.map((member) => member.name)).toEqual(['Q']);
  });

  it('a team inside a module resolves a file-level persona written below the module', () => {
    const source = `module M { team T { members: [P] primary: P } }\n${P}`;
    expect(codes(source)).toEqual([]);
  });

  it('a module persona shadows a file-level one of the same name', () => {
    const source = `module M { team T { members: [P] primary: P }\n persona P { intent: "inner" } }\n${P}`;
    expect(codes(source)).toEqual([]);
  });

  it('the module persona is the member even when the file-level one was collected first', () => {
    const source = `${P}\nmodule M { export team T { members: [P] primary: P }\n export persona P { intent: "inner" } }`;
    const result = analysed(source);
    expect(result.errors).toEqual([]);
    const inner = result.symbols.lookup('M::P')?.type;
    const outer = result.symbols.lookup('P')?.type;
    const type = result.symbols.lookup('M::T')?.type;
    if (!(type instanceof TeamType)) throw new Error('M::T is not a team');
    expect(inner).toBeInstanceOf(PersonaType);
    expect(inner).not.toBe(outer);
    expect(type.members[0]).toBe(inner);
    expect(type.primary).toBe(inner);
  });

  it.each([
    [
      'above',
      `module M { export ${P} }\nteam T { members: [M::P] primary: M::P }`,
    ],
    [
      'below',
      `team T { members: [M::P] primary: M::P }\nmodule M { export ${P} }`,
    ],
  ])(
    'a qualified primary that is a member is accepted, module %s',
    (_o, source) => {
      expect(codes(source)).toEqual([]);
    }
  );

  it('a persona declared twice is still a duplicate when a team collected it ahead', () => {
    const source = `team T { members: [P] }\npersona P { intent: "one" }\npersona P { intent: "two" }`;
    expect(codes(source)).toEqual([
      'E_SEMANTIC_104 persona P { intent: "two" }',
    ]);
  });
});

describe('the refusals keep their code and span in either order', () => {
  it.each([
    ['team first', `team T { members: [P] primary: Q }\n${P}\n${Q}`],
    ['team last', `${P}\n${Q}\nteam T { members: [P] primary: Q }`],
  ])('a primary that is not a member is E_SEMANTIC_002 (%s)', (_o, source) => {
    expect(codes(source)).toEqual(['E_SEMANTIC_002 Q']);
  });

  it('a qualified primary naming a persona the members do not list is E_SEMANTIC_002', () => {
    const source = `module M { export ${P}\n export ${Q} }\nteam T { members: [M::P] primary: M::Q }`;
    expect(codes(source)).toEqual(['E_SEMANTIC_002 M::Q']);
  });

  it.each([
    [
      'team first',
      `team Outer { members: [Inner, Q] primary: Inner }\nteam Inner { members: [P] }\n${P}\n${Q}`,
    ],
    [
      'team last',
      `${P}\n${Q}\nteam Inner { members: [P] }\nteam Outer { members: [Inner, Q] primary: Inner }`,
    ],
  ])(
    'a team as member and primary: E_SEMANTIC_232 at the member, E_TYPE_001 at the primary (%s)',
    (_o, source) => {
      const found = analysed(source).errors;
      const at = (e: (typeof found)[number]): number => e.span!.start.offset;
      expect(
        found.map(
          (e) =>
            `${e.code} ${source.slice(e.span!.start.offset, e.span!.end.offset)}`
        )
      ).toEqual(['E_SEMANTIC_232 Inner', 'E_TYPE_001 Inner']);
      expect(at(found[0]!)).toBe(source.indexOf('[Inner') + 1);
      expect(at(found[1]!)).toBe(source.indexOf('primary: Inner') + 9);
      expect(found[1]!.message).toContain('Inner is a team, not a persona');
    }
  );

  it('an unknown member is E_TYPE_002 and its suggestion assumes no line order', () => {
    const source = 'team T { members: [Ghost] primary: Ghost }';
    const found = analysed(source).errors;
    expect(found.map((e) => e.code)).toEqual(['E_TYPE_002', 'E_TYPE_002']);
    for (const error of found) expect(error.message).not.toContain('before');
  });
});

describe('a team member that is a team is refused (E_SEMANTIC_232)', () => {
  it.each([
    [
      'team first',
      `team Outer { members: [Inner, Q] }\nteam Inner { members: [P] }\n${P}\n${Q}`,
    ],
    [
      'team last',
      `${P}\n${Q}\nteam Inner { members: [P] }\nteam Outer { members: [Inner, Q] }`,
    ],
  ])('at the member, with its reason and fix (%s)', (_o, source) => {
    const found = analysed(source).errors;
    expect(found.map((e) => e.code)).toEqual(['E_SEMANTIC_232']);
    const error = found[0]!;
    expect(error.span!.start.offset).toBe(source.indexOf('[Inner') + 1);
    expect(source.slice(error.span!.start.offset, error.span!.end.offset)).toBe(
      'Inner'
    );
    expect(error.message).toContain(
      'Inner is a team, not a persona — nested teams are not supported'
    );
    expect(error.message).toContain("list Inner's members in team Outer");
  });

  it('a qualified team member is refused the same way', () => {
    const source = `module M { export team Inner { members: [P] }\n export ${P} }\nteam Outer { members: [M::Inner] }`;
    expect(codes(source)).toEqual(['E_SEMANTIC_232 M::Inner']);
  });

  it('a team that lists itself is refused at the reference', () => {
    const source = `${P}\nteam T { members: [P, T] }`;
    expect(codes(source)).toEqual(['E_SEMANTIC_232 T']);
  });

  it('a cycle of teams is refused at each member that is a team, once each', () => {
    const source = 'team A { members: [B] }\nteam B { members: [A] }';
    expect(codes(source)).toEqual(['E_SEMANTIC_232 B', 'E_SEMANTIC_232 A']);
  });

  it('a team stays a valid workflow step', () => {
    const source = `${P}\nteam T { members: [P] }\nworkflow W { steps: T }`;
    expect(codes(source)).toEqual([]);
  });
});
