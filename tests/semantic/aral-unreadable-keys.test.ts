/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an ARAL key PCL applies must be readable, or the file is refused
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `unreadableAppliedKeys` (`src/semantic/aral-persona.ts:465`) is the
 * fail-closed half of the ARAL manifest (ADR-005 D8). A key PCL **applies**,
 * written in a shape PCL cannot read, would extract to nothing and leave the
 * persona running with no enforcement at all — a governance declaration that
 * silently enforces nothing is worse than none, because the author believes it
 * holds.
 *
 * Three of its four problem kinds, the tool-id grammar, and the `constraints`
 * readers for `hard_constraints`, `soft_constraints` and
 * `prohibited_behaviors` were reached by no test: `tests/semantic/aral-persona.test.ts`
 * covers the vocabulary and the applied/carried split, not the shapes that
 * cannot be read.
 *
 * Each probe asserts the code, the span of the offending expression, the
 * headline that distinguishes the problem kind, and the shape the suggestion
 * tells the author to write.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import type { PCLError } from '../../src/types';

function analysisOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(
    parsed.value.errors.map((error) => error.message),
    'the parser accepts every manifest shape; readability is the analyzer rule'
  ).toEqual([]);

  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

/** A persona whose only interesting content is one ARAL section. */
function persona(section: string): string {
  return `persona Agent {\n  intent: "x"\n  ${section}\n}`;
}

/**
 * The single error a readability probe expects. Warnings are not asserted
 * here: every ARAL section also carries its own applied/carried note, which
 * `tests/semantic/aral-persona.test.ts` owns.
 */
function soleError(source: string): PCLError {
  const { errors } = analysisOf(source);
  expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_TYPE_MISMATCH]);
  return errors[0];
}

describe('a key written in a shape PCL cannot read', () => {
  it('refuses an allowlist that is not a list at all', () => {
    const source = persona('tools: { allowlist: "web.search" }');
    const error = soleError(source);

    expect(error.message).toContain(
      `ARAL 'tools.allowlist' is declared in a shape PCL cannot read, so it would enforce nothing`
    );
    expect(error.message).toContain(
      'write a list of entries carrying an id, e.g. [{ id: "web.search" }]'
    );
    expect(error.span?.start.offset).toBe(source.indexOf('"web.search"'));
  });

  it('refuses hard_constraints that is not a list', () => {
    const source = persona('constraints: { hard_constraints: "nope" }');
    const error = soleError(source);

    expect(error.message).toContain(
      `ARAL 'constraints.hard_constraints' is declared in a shape PCL cannot read`
    );
    expect(error.message).toContain(
      'write a list of entries carrying a description, e.g. [{ id: "no_x", description: "…" }]'
    );
    expect(error.span?.start.offset).toBe(source.indexOf('"nope"'));
  });

  it('refuses privacy_policies that is not an object', () => {
    const source = persona('policies: { privacy_policies: "nope" }');
    const error = soleError(source);

    expect(error.message).toContain(
      `ARAL 'policies.privacy_policies' is declared in a shape PCL cannot read`
    );
    expect(error.message).toContain(
      'write an object, e.g. { credential_exposure: "forbidden" }'
    );
    expect(error.span?.start.offset).toBe(source.indexOf('"nope"'));
  });

  it('accepts privacy_policies written as an object', () => {
    const { errors } = analysisOf(
      persona(
        'policies: { privacy_policies: { credential_exposure: "forbidden" } }'
      )
    );

    expect(errors).toEqual([]);
  });
});

describe('a list that parsed but whose entries did not', () => {
  /**
   * The dangerous case: the list is a list, so a reader that only checked the
   * outer shape would accept it and drop the entries it could not read. One
   * unreadable entry in an allowlist silently widens the policy.
   */
  it('refuses a partially readable allowlist rather than dropping entries', () => {
    const source = persona(
      'tools: { allowlist: [{ id: "ok.one" }, { nope: 1 }] }'
    );
    const error = soleError(source);

    expect(error.message).toContain(
      `Some entries of ARAL 'tools.allowlist' cannot be read, and would be dropped without enforcement`
    );
    expect(error.message).toContain('write a list of entries carrying an id');
  });

  it('refuses a partially readable constraints list for the same reason', () => {
    const error = soleError(
      persona(
        'constraints: { hard_constraints: [{ id: "c1", description: "never guess" }, { id: "c2" }] }'
      )
    );

    expect(error.message).toContain(
      `Some entries of ARAL 'constraints.hard_constraints' cannot be read`
    );
  });
});

describe('a tool id has to be announceable to be enforceable', () => {
  /**
   * A tool policy is enforced by matching `[[tool:<id>]]` in an output, so an
   * id that could never appear in that form could never be enforced. The rule
   * is about enforceability, not tidiness.
   */
  it.each([
    ['a space', 'web search'],
    ['a bracket', 'web[search]'],
    ['an id over 64 characters', 'a'.repeat(65)],
  ])('refuses an id containing %s', (_label, id) => {
    const error = soleError(persona(`tools: { allowlist: [{ id: "${id}" }] }`));

    expect(error.message).toContain(
      `ARAL 'tools.allowlist' contains an id PCL could never enforce`
    );
    expect(error.message).toContain(
      'ids of letters, digits, ".", "_" or "-", at most 64 characters'
    );
    expect(error.message).toContain(
      `"${id}" could never be announced as [[tool:<id>]], so it could never be enforced`
    );
  });

  it('checks the denylist by the same grammar', () => {
    const error = soleError(
      persona('tools: { denylist: [{ id: "web search" }] }')
    );

    expect(error.message).toContain(
      `ARAL 'tools.denylist' contains an id PCL could never enforce`
    );
  });

  it.each([
    ['dots', 'web.search'],
    ['underscores', 'web_search'],
    ['hyphens', 'web-search'],
    ['digits', 'search2'],
    ['exactly 64 characters', 'a'.repeat(64)],
  ])('accepts an id of %s', (_label, id) => {
    const { errors } = analysisOf(
      persona(`tools: { allowlist: [{ id: "${id}" }] }`)
    );

    expect(errors).toEqual([]);
  });
});

describe('both spellings the standard uses are read', () => {
  /**
   * The ARAL manifest writes an allowlist entry as an object with an `id`; the
   * published `capabilities.tools` schema writes it as a bare string. Both are
   * accepted, and a reader that handled only one would silently drop the other
   * — which is the `partial` defect one level down.
   */
  it.each([
    ['objects carrying an id', '[{ id: "web.search" }, { id: "db.read" }]'],
    ['bare strings', '["web.search", "db.read"]'],
  ])('reads an allowlist of %s', (_label, list) => {
    const { errors } = analysisOf(persona(`tools: { allowlist: ${list} }`));

    expect(errors).toEqual([]);
  });

  it.each([
    [
      'objects carrying a description',
      '[{ id: "c1", description: "never guess" }]',
    ],
    ['bare strings', '["never guess"]'],
  ])('reads hard_constraints of %s', (_label, list) => {
    const { errors } = analysisOf(
      persona(`constraints: { hard_constraints: ${list} }`)
    );

    expect(errors).toEqual([]);
  });

  it('reads soft_constraints and prohibited_behaviors too', () => {
    const { errors } = analysisOf(
      persona(
        'constraints: { soft_constraints: [{ id: "s1", description: "prefer brevity" }]  prohibited_behaviors: ["fabricate a citation"] }'
      )
    );

    expect(errors).toEqual([]);
  });
});
