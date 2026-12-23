/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a team has no property, a skill has one (E_SEMANTIC_139, E_SEMANTIC_140)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The team and skill counterparts of E_SEMANTIC_138. Measured before the
 * change (2026-12-08): `team T { members: [A, B]  seniority: "lead" }` compiled
 * with an E_SEMANTIC_021 warning and nothing read the property; on a skill,
 * `seniority`, `version` and `y: Int = 3` compiled with no diagnostic at all,
 * and the JSON target wrote them as keys the skill document reader refuses
 * (E_PARSE_011), so the export did not re-import.
 *
 * A team is its clauses; no reader consumes a team property, so the
 * vocabulary is empty. A skill is its members and two properties,
 * `description` and `frontmatter` — the SKILL.md fields `pcl skill export`
 * and the document targets carry, which PCL never applies.
 *
 * Each refusal is asserted by code and span. A clause or member written twice
 * is refused too: every export kept one of the two, and the runtime the other
 * or both.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { parseSource } from '../../src/loader';
import { ErrorCode, type PCLError } from '../../src/types';

function diagnostics(source: string): {
  errors: PCLError[];
  warnings: PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: [...analysis.value.errors],
    warnings: [...analysis.value.warnings],
  };
}

function only(source: string, code: string): PCLError {
  const { errors } = diagnostics(source);
  expect(errors.map((error) => error.code)).toEqual([code]);
  return errors[0]!;
}

function at(error: PCLError): [number, number] {
  if (error.span === undefined) throw new Error(`${error.code} has no span`);
  return [error.span.start.line, error.span.start.column];
}

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

/** `team T` after the two personas: its body starts on line 4. */
const team = (body: string): string =>
  `${PERSONAS}team T {\n  members: [A, B]\n  ${body}\n}\n`;

/** `skill S` on line 1: its second member is on line 3. */
const skill = (body: string): string =>
  `skill S {\n  instructions: "do"\n  ${body}\n}\n`;

describe('E_SEMANTIC_139 — a property on a team', () => {
  it('refuses a custom property at its name, with no warning beside it', () => {
    const { errors, warnings } = diagnostics(team('seniority: "lead"'));
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY, [5, 3]],
    ]);
    expect(warnings).toEqual([]);
    expect(errors[0]!.message).toContain(
      'Team "T" declares "seniority", which nothing reads'
    );
    expect(errors[0]!.message).toContain('A team has no properties');
    expect(errors[0]!.message).toContain('// comment');
  });

  it('refuses a typed property once, without a type diagnostic beside it', () => {
    expect(
      at(only(team('y: Nope = 3'), ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY))
    ).toEqual([5, 3]);
  });

  it.each(['description: "d"', 'version: "1.0.0"', 'name: "Board"'])(
    'refuses registry metadata: %s',
    (line) => {
      only(team(line), ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY);
    }
  );

  it('names the nearest clause', () => {
    expect(
      only(team('quorom: 2'), ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY).message
    ).toContain('did you mean "quorum"?');
  });

  it.each([
    ['personas: [A, B]', 'Write members: [A, B]'],
    ['coordinator: A', 'Write primary: A'],
    ['mergeMode: debate', 'Write merge: debate'],
    ['conflictOrder: "A"', 'Write conflict: A > B'],
    ['delegates: "x"', 'Write a block: delegate { subject: Member }'],
    ['rounds: 3', 'Write merge: debate(rounds: 3)'],
    ['config: 1', 'A team has no config block: write its clauses directly'],
  ])('names the clause an older spelling meant: %s', (line, fix) => {
    const error = only(team(line), ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY);
    expect(error.message).toContain(fix);
    expect(at(error)).toEqual([5, 3]);
  });

  it('refuses the v1.0.0 team body that produced a team with no members', () => {
    const { errors } = diagnostics(
      `${PERSONAS}team CODE_REVIEW_TEAM {\n  personas: [A, B]\n  coordinator: A\n  mergeMode: consensus\n}\n`
    );
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY, [4, 3]],
      [ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY, [5, 3]],
      [ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY, [6, 3]],
    ]);
  });

  it('accepts every clause, its hooks and its risk', () => {
    // Each clause under a mode that reads it: `primary:` under `merge: primary`
    // alone, `weights { }` under `merge: weighted`, `topic:` under `merge:
    // debate` (E_SEMANTIC_081, E_SEMANTIC_058).
    expect(
      diagnostics(
        `capability merging { input { team: String, responses: Int } output { ok: Bool } }\n` +
          `persona A { intent: "a" capabilities: [merging] }\n` +
          `persona B { intent: "b" capabilities: [merging] }\n` +
          `team T {\n  members: [A, B]\n  primary: A\n  merge: primary\n  quorum: 1/2\n` +
          `  conflict: A > B\n  delegate { security: A }\n` +
          `  timeout: 45s\n  risk: high because "settles payments"\n  @beforeMerge(merging)\n}\n` +
          `team W {\n  members: [A, B]\n  merge: weighted\n  conflict: A > B\n  weights { A: 0.7  B: 0.3 }\n}\n` +
          `team D {\n  members: [A, B]\n  merge: debate(rounds: 2)\n  topic: "the plan"\n}\n`
      ).errors
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_001 — a team clause written twice', () => {
  /**
   * Two clean bodies, since no mode reads all three of `primary:`, `conflict:`
   * and `topic:` (E_SEMANTIC_081): `merge: primary` reads the first two,
   * `merge: debate` the third. The repeated clause follows the body.
   */
  const LEAD = [
    'primary: A',
    'merge: primary',
    'quorum: 1/2',
    'conflict: A > B',
    'delegate { security: A }',
    'timeout: 45s',
  ];
  const DEBATE = [
    'merge: debate',
    'quorum: 1/2',
    'delegate { security: A }',
    'topic: "the plan"',
    'timeout: 45s',
  ];

  it.each([
    ['primary', 'primary: B', LEAD],
    ['merge', 'merge: debate(rounds: 2)', DEBATE],
    ['quorum', 'quorum: 2/2', LEAD],
    ['conflict', 'conflict: B > A', LEAD],
    ['delegate', 'delegate { billing: B }', LEAD],
    ['topic', 'topic: "again"', DEBATE],
    ['timeout', 'timeout: 10s', DEBATE],
  ])('refuses a second %s at the second', (clause, line, body) => {
    const source =
      `${PERSONAS}team T {\n  members: [A, B]\n` +
      `${body.map((l) => `  ${l}\n`).join('')}  ${line}\n}\n`;
    const error = only(source, ErrorCode.SEMANTIC_DUPLICATE_MEMBER);
    // `team T` is line 3, `members:` line 4, the body from line 5.
    expect(at(error)).toEqual([5 + body.length, 3]);
    expect(error.message).toContain(`Team "T" declares ${clause} twice`);
  });

  it('refuses a second members list, beside the member it repeats', () => {
    const { errors } = diagnostics(
      `${PERSONAS}team T {
  members: [A]
  members: [B]
}
`
    );
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_DUPLICATE_MEMBER, [5, 3]],
    ]);
    expect(errors[0]!.message).toContain('Team "T" declares members twice');
  });

  it('refuses a second weights block', () => {
    const error = only(
      `${PERSONAS}team T {\n  members: [A, B]\n  merge: weighted\n  weights { A: 0.7 }\n  weights { B: 0.3 }\n}\n`,
      ErrorCode.SEMANTIC_DUPLICATE_MEMBER
    );
    expect(at(error)).toEqual([7, 3]);
    expect(error.message).toContain('with every entry in it');
  });
});

describe('E_SEMANTIC_140 — a skill property other than description', () => {
  it('refuses a custom property at its name, with no warning beside it', () => {
    const { errors, warnings } = diagnostics(skill('seniority: "lead"'));
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY, [3, 3]],
    ]);
    expect(warnings).toEqual([]);
    expect(errors[0]!.message).toContain(
      'Skill "S" declares "seniority", which nothing reads'
    );
    expect(errors[0]!.message).toContain(
      'and two properties, description and frontmatter'
    );
  });

  it('refuses a typed property once, without a type diagnostic beside it', () => {
    expect(
      at(only(skill('y: Nope = 3'), ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY))
    ).toEqual([3, 3]);
  });

  it.each(['version: "1.0.0"', 'author: "Ada"', 'license: "MIT"', 'name: "s"'])(
    'refuses SKILL.md frontmatter, saying where it lives: %s',
    (line) => {
      expect(
        only(skill(line), ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY).message
      ).toContain(
        `is SKILL.md frontmatter: write it inside frontmatter: { ${line.split(':')[0]}: … }`
      );
    }
  );

  it('names the nearest member or property', () => {
    expect(
      only(skill('descripton: "x"'), ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY)
        .message
    ).toContain('did you mean "description"?');
    expect(
      only(skill('categry: "x"'), ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY)
        .message
    ).toContain('did you mean "category"?');
  });

  it('refuses a member written as a property, naming its form', () => {
    const error = only(
      skill('verify: "output.no-secrets"'),
      ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY
    );
    expect(at(error)).toEqual([3, 3]);
    expect(error.message).toContain("'verify' is a member with its own form");
    expect(error.message).toContain('verify { name: "verifier.id" }');
  });

  it('accepts description and every member', () => {
    expect(
      diagnostics(
        `skill S {\n  description: "Careful review"\n  instructions: "State what you verified."\n` +
          `  items: ["review"]\n  category: "quality"\n  tools: ["doc.read"]\n  dependencies: ["git"]\n` +
          `  examples: [{ description: "e", code: "x" }]\n  constraints { "Never guess" -> honest }\n` +
          `  constraints { "Cite sources" }\n  verify { honest: "output.no-guess" }\n}\n`
      ).errors
    ).toEqual([]);
  });
});

describe('a skill description is a string, stated once', () => {
  it.each([
    ['a number', 'description: 3', [3, 16]],
    ['a type with no value', 'description: String', [3, 3]],
  ])('refuses %s', (_case, line, position) => {
    const error = only(skill(line), ErrorCode.SEMANTIC_TYPE_MISMATCH);
    expect(error.message).toContain('a description that is not a string');
    expect(at(error)).toEqual(position);
  });

  it('refuses the optional marker (E_SEMANTIC_106)', () => {
    const error = only(
      skill('description?: "x"'),
      ErrorCode.SEMANTIC_MODIFIER_REFUSED
    );
    expect(at(error)).toEqual([3, 3]);
  });
});

describe('E_SEMANTIC_104 — a skill member written twice', () => {
  const FULL =
    `skill S {\n  description: "d"\n  instructions: "do"\n  items: ["i"]\n  category: "c"\n` +
    `  tools: ["t"]\n  dependencies: ["d"]\n  examples: [{ description: "e", code: "c" }]\n` +
    `  verify { a: "output.a" }\n  constraints { "one" }\n`;

  it.each([
    ['description', 'description: "again"', [11, 3]],
    ['instructions', 'instructions: "again"', [11, 3]],
    ['items', 'items: ["z"]', [11, 3]],
    ['category', 'category: "c2"', [11, 3]],
    ['tools', 'tools: ["t2"]', [11, 3]],
    ['dependencies', 'dependencies: ["d2"]', [11, 3]],
    ['examples', 'examples: [{ description: "e2", code: "c2" }]', [11, 3]],
    ['verify', 'verify { b: "output.b" }', [11, 3]],
  ])('refuses a second %s at the second', (key, line, position) => {
    const error = only(
      `${FULL}  ${line}\n}\n`,
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION
    );
    expect(error.message).toContain(`Skill "S" declares '${key}' twice`);
    expect(at(error)).toEqual(position);
  });

  it('accepts a second constraints block: every reader composes both', () => {
    expect(diagnostics(`${FULL}  constraints { "two" }\n}\n`).errors).toEqual(
      []
    );
  });
});

describe('a document is held to the same vocabulary', () => {
  it.each([
    [
      'a team key outside the schema',
      {
        personas: { A: { intent: 'a' } },
        teams: { T: { members: ['A'], seniority: 'lead' } },
      },
    ],
    [
      'a skill key outside the schema',
      { skills: { S: { instructions: 'x', version: '1.0.0' } } },
    ],
  ])('refuses %s at read', (_case, document) => {
    const read = parseSource(JSON.stringify(document), { format: 'json' });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_UNKNOWN_FIELD,
    ]);
  });
});
