/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what the analyzer refuses about a team body
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Six codes in the team family — `E_SEMANTIC_001` duplicate member,
 * `002` primary outside the members, `003` quorum, `004` circular reference
 * (since 2026-12-20 `232`, a member that is a team, which subsumes it),
 * `009` conflict order, and the zero-spawn case of `005` — were emitted by
 * `src/semantic/index.ts` and asserted by **nothing**. `validateTeamQuorum`
 * (`src/semantic/index.ts:4018`) and `validateTeamConflict` (`:4057`) were cold
 * functions: a quorum that exceeds the member count would have reached the
 * runtime, where a quorum is what decides whether a team answer stands.
 *
 * Each probe asserts the code, the span and the actionable part of the message.
 *
 * On spans, measured 2026-10-10: the member-level rules (001, 002, 005) carry
 * the span of the **offending reference**, which is what an author needs. The
 * clause-level rules (003, 004, 009) carry `decl.span` — the team's first line
 * — so the author is pointed at `team T {` rather than at the `quorum:` or
 * `conflict:` clause that is wrong. The assertions below record that as it is;
 * it is a diagnostic-quality defect, not a behavioural one, and tightening the
 * span is a change to `src/semantic` these tests would then catch.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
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

function offsetOf(source: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let n = 0; n < occurrence; n += 1) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) {
      throw new Error(`fixture has no occurrence ${occurrence} of ${needle}`);
    }
  }
  return index;
}

describe('the members list', () => {
  it('refuses a member named twice, pointing at the second occurrence', () => {
    const source = `${PERSONAS}team T { members: [Alpha, Alpha] }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_DUPLICATE_MEMBER]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Alpha', 3));
    expect(errors[0].message).toContain(`Duplicate team member 'Alpha'`);
    expect(errors[0].message).toContain('Remove the duplicate occurrence');
  });

  it('accepts the same persona spawned several times, which is not a duplicate name', () => {
    expect(
      analysisOf(`${PERSONAS}team T { members: [2 x Alpha, Beta] }`).errors
    ).toEqual([]);
  });

  /**
   * A spawn of zero contributes no member. It is a warning rather than an
   * error because the team still has a well-defined membership — but a silent
   * one would make a team quietly smaller than it reads.
   */
  it('warns that a zero spawn puts no instance in the team', () => {
    const source = `${PERSONAS}team T { members: [0 x Alpha, Beta] }`;
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_UNREACHABLE_CODE]);
    expect(warnings[0].span?.start.offset).toBe(offsetOf(source, '0 x Alpha'));
    expect(warnings[0].message).toContain(
      `Spawn count is 0: no instance of 'Alpha' will join the team`
    );
    expect(warnings[0].message).toContain('Use a positive count');
  });
});

describe('primary names a member', () => {
  it('refuses a primary that is not in the members list, and names the ones that are', () => {
    const source = `${PERSONAS}team T { members: [Alpha]  primary: Beta }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_PRIMARY]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Beta', 2));
    expect(errors[0].message).toContain(
      'Primary persona Beta is not a team member'
    );
    expect(errors[0].message).toContain('available members: Alpha');
  });

  it('accepts a primary drawn from the members', () => {
    expect(
      analysisOf(`${PERSONAS}team T { members: [Alpha, Beta]  primary: Beta }`)
        .errors
    ).toEqual([]);
  });
});

describe('a quorum has to be reachable', () => {
  it('refuses a required count above the member count', () => {
    const source = `${PERSONAS}team T { members: [Alpha]  quorum: 3/4 }`;
    const { errors, warnings } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_QUORUM]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'team T'));
    expect(errors[0].message).toContain('Quorum 3/4 exceeds member count 1');
    expect(errors[0].message).toContain('Change quorum to at most 1/4');

    // The same file also trips the total check; both are about one clause.
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_INVALID_QUORUM]);
  });

  it('refuses a required count above the declared total', () => {
    const source = `${PERSONAS}team T { members: [Alpha, Beta]  quorum: 2/1 }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_QUORUM]);
    expect(errors[0].message).toContain(
      'Quorum required 2 cannot exceed total 1'
    );
    expect(errors[0].message).toContain('Change quorum to 1/1 for unanimity');
  });

  /**
   * A total above the member count is only a warning: the required count is
   * still reachable, so the team can still answer. It is reported because the
   * declared total no longer describes the team.
   */
  it('warns when only the total exceeds the member count', () => {
    const source = `${PERSONAS}team T { members: [Alpha, Beta]  quorum: 2/3 }`;
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_INVALID_QUORUM]);
    expect(warnings[0].message).toContain(
      'Quorum total 3 exceeds member count 2'
    );
  });

  it('accepts a quorum that matches the team', () => {
    const { errors, warnings } = analysisOf(
      `${PERSONAS}team T { members: [Alpha, Beta]  quorum: 2/2 }`
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe('a conflict order covers the members and nothing else', () => {
  it('refuses an order that names a non-member', () => {
    const source = `${PERSONAS}team T { members: [Alpha]  conflict: Alpha > Beta }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_CONFLICT_ORDER]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'team T'));
    expect(errors[0].message).toContain(
      'Conflict resolution order includes non-members: Beta'
    );
    expect(errors[0].message).toContain('Remove Beta from conflict order');
  });

  /**
   * A member missing from the order is a warning: the order still resolves,
   * with the omitted members last. The suggestion spells the full order out so
   * the author can paste it.
   */
  it('warns about a member the order omits, and spells the full order', () => {
    const source = `${PERSONAS}team T { members: [Alpha, Beta]  conflict: Alpha }`;
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_CONFLICT_ORDER]);
    expect(warnings[0].message).toContain(
      'Members not in conflict resolution order: Beta'
    );
    expect(warnings[0].message).toContain('conflict: Alpha > Beta');
  });

  it('accepts an order that lists every member', () => {
    const { errors, warnings } = analysisOf(
      `${PERSONAS}team T { members: [Alpha, Beta]  conflict: Alpha > Beta }`
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

/**
 * A team's members are personas (E_SEMANTIC_232, user decision 2026-12-20):
 * the runtime runs personas and has no execution for a team inside a team.
 * Refusing the member where it is written refuses every cycle of teams too —
 * the separate cycle pass that answered E_SEMANTIC_004 on `team T {` is gone,
 * and the code now names workflow composition cycles only.
 */
describe('a team member cannot be a team', () => {
  it('refuses a team that lists itself, at the reference', () => {
    const source = `${PERSONAS}team T { members: [Alpha, T] }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_NESTED_TEAM]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'T]'));
    expect(errors[0].message).toContain(
      'T is a team, not a persona — nested teams are not supported'
    );
  });

  it('refuses a cycle through another team at each team member, once each', () => {
    const source = `${PERSONAS}team T1 { members: [Alpha, T2] }\nteam T2 { members: [Beta, T1] }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_NESTED_TEAM,
      ErrorCode.SEMANTIC_NESTED_TEAM,
    ]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'T2]'));
    expect(errors[1].span?.start.offset).toBe(offsetOf(source, 'T1]'));
  });

  it('refuses a team nested in another team without a cycle', () => {
    const source = `${PERSONAS}team Inner { members: [Alpha] }\nteam Outer { members: [Beta, Inner] }`;
    const { errors } = analysisOf(source);

    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_NESTED_TEAM]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Inner]'));
    expect(errors[0].message).toContain(
      "list Inner's members in team Outer instead, or name Inner as its own step in a workflow"
    );
  });
});
