/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a property's declared type is a type, and its value has that type
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `y: Int = "nope"` and `helper: Helperzz` analyzed clean in a persona, a team
 * and a skill, while the same unknown name in a `type` alias or a workflow
 * `input` was E_TYPE_002. The annotation was never resolved and the value never
 * compared with it. These cases pin both, with the one deliberate exception: an
 * untyped bare name is a word (`tone: friendly`), not a reference.
 *
 * The parser half — a property with no value, and a duration written as a
 * value — is pinned in `tests/parser/parser-error-recovery.test.ts` and below.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

/**
 * A persona property is one something reads (E_SEMANTIC_138): the properties
 * these cases type are declared by an interface the persona implements. Its
 * members are optional, so the interface asks nothing and the persona's own
 * annotation is what gets checked.
 */
const FIELDS =
  '\ninterface Fields { y?: String\n x?: String\n both?: String\n value?: String\n helper?: String\n map?: String\n final?: Bool }';

function withFields(source: string): string {
  return /persona [TP] \{/.test(source)
    ? source.replace(/persona ([TP]) \{/g, 'persona $1 implements Fields {') +
        FIELDS
    : source;
}

function analysisOf(written: string) {
  const source = withFields(written);
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const at = (source: string, error: PCLError): string =>
  `${error.code}:${source.slice(error.span!.start.offset, error.span!.end.offset)}`;

/** The first persona's properties, typed through the AST, not a cast. */
function propertiesOf(program: AST.Program): AST.PropertyDeclaration[] {
  const persona = program.statements[0];
  if (persona?.kind !== 'PersonaDeclaration') {
    throw new Error('expected a persona first');
  }
  return persona.body.members.filter(
    (member): member is AST.PropertyDeclaration =>
      member.kind === 'PropertyDeclaration'
  );
}

const errorsOf = (written: string): string[] => {
  const source = withFields(written);
  return analysisOf(written).errors.map((e) => at(source, e));
};

describe('a typed property value is checked against its type', () => {
  it.each([
    ['a string into Int', 'y: Int = "nope"', '"nope"'],
    ['a float into Int — no narrowing', 'y: Int = 3.14', '3.14'],
    ['a number into String — no coercion', 'y: String = 3', '3'],
    ['a string into Bool', 'y: Bool = "true"', '"true"'],
  ])('refuses %s (E_TYPE_003)', (_case, member, value) => {
    const source = `persona T {\n ${member}\n}`;
    expect(errorsOf(source)).toEqual([
      `${ErrorCode.TYPE_NOT_ASSIGNABLE}:${value}`,
    ]);
    expect(analysisOf(source).errors[0]!.message).toContain('converts nothing');
  });

  it.each([
    ['an Int', 'y: Int = 3'],
    ['an Int into Float — widening', 'y: Float = 3'],
    ['a member of a union', 'y: String | Int = 3'],
    ['an object into its shape', 'y: { a: Int } = { a: 1 }'],
  ])('accepts %s', (_case, member) => {
    expect(errorsOf(`persona T {\n ${member}\n}`)).toEqual([]);
  });

  it('accepts an object into an intersection of interfaces', () => {
    expect(
      errorsOf(
        'interface A { x: Int }\ninterface B { y: String }\npersona T {\n both: A & B = { x: 1, y: "t" }\n}'
      )
    ).toEqual([]);
  });

  it('resolves a sibling property, and checks its type', () => {
    expect(errorsOf('persona T {\n x: Int = 1\n y: Float = x\n}')).toEqual([]);
    expect(errorsOf('persona T {\n x: Float = 1.5\n y: Int = x\n}')).toEqual([
      `${ErrorCode.TYPE_NOT_ASSIGNABLE}:x`,
    ]);
  });

  it('reports an unknown name under a declared type (E_TYPE_002)', () => {
    expect(
      errorsOf('persona T {\n value: String = undefined_variable\n}')
    ).toEqual([`${ErrorCode.TYPE_UNKNOWN}:undefined_variable`]);
  });

  it('refuses a team or skill property by its name, once (E_SEMANTIC_139, 140)', () => {
    // Nothing reads either property, so its value is not checked as well: a
    // second diagnostic would be about a value no reader would ever see.
    expect(
      errorsOf(
        'persona A { intent: "x" }\nteam T { members: [A]\n y: Int = "no" }'
      )
    ).toEqual([`${ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY}:y`]);
    expect(errorsOf('skill S { instructions: "x"\n y: Int = "no" }')).toEqual([
      `${ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY}:y`,
    ]);
  });

  it('reports a refused value once, not again as a mismatch', () => {
    expect(errorsOf('persona T {\n y: Int = a ? 1 : 2\n}')).toEqual([
      `${ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED}:a ? 1 : 2`,
    ]);
  });

  /**
   * Without a type, a bare name is a word, as every enum-valued property is
   * written (`tone: friendly`). `value = word` and `value: word` produce the
   * same tree, so refusing one would refuse `tone = friendly`.
   */
  it('keeps a bare word of a closed vocabulary a word, and refuses any other (ADR-042 D3)', () => {
    // `tone: friendly` is a word of the tone vocabulary. An untyped property
    // that takes no vocabulary reads a bare name as a constant or nothing:
    // a free word there would change meaning the day a constant of that
    // name is declared.
    expect(errorsOf('persona T {\n tone: friendly\n}')).toEqual([]);
    expect(
      errorsOf('persona T {\n tone: friendly\n value = some_word\n}')
    ).toEqual([`${ErrorCode.TYPE_UNKNOWN}:some_word`]);
    expect(
      errorsOf(
        'const some_word = "w"\npersona T {\n tone: friendly\n value = some_word\n}'
      )
    ).toEqual([]);
  });
});

describe('a property annotation is resolved like any other type', () => {
  it.each([['an unknown name', 'helper: Helperzz = 1', 'Helperzz']])(
    'reports %s (E_TYPE_002)',
    (_case, member, name) => {
      expect(errorsOf(`persona T {\n ${member}\n}`)).toEqual([
        `${ErrorCode.TYPE_UNKNOWN}:${name}`,
      ]);
    }
  );

  it('resolves Map<String, Int> and checks the value against it (ADR-072)', () => {
    // Map was a reserved word refused as E_TYPE_002 until ADR-072: it is a
    // type now, so the value is what is refused.
    expect(errorsOf('persona T {\n map: Map<String, Int> = 1\n}')).toEqual([
      `${ErrorCode.TYPE_NOT_ASSIGNABLE}:1`,
    ]);
    expect(
      errorsOf('persona T {\n map: Map<String, Int> = { a: 1, b: 2 }\n}')
    ).toEqual([]);
  });

  it('agrees with a type alias and a workflow input', () => {
    for (const source of [
      'type X = Helperzz',
      'workflow W { input: Helperzz }',
      'persona T {\n helper: Helperzz = 1\n}',
    ]) {
      expect(errorsOf(source)).toEqual([`${ErrorCode.TYPE_UNKNOWN}:Helperzz`]);
    }
  });

  it('resolves a type or a persona declared later in the file', () => {
    expect(
      errorsOf(
        'persona T {\n helper: Helper = { a: 1 }\n}\ntype Helper = { a: Int }'
      )
    ).toEqual([]);
  });

  it('reports an unknown name in a member access value', () => {
    expect(errorsOf('persona T {\n helper: nothere.Helper\n}')).toEqual([
      `${ErrorCode.TYPE_UNKNOWN}:nothere`,
    ]);
  });

  it('reads an uppercase vocabulary word as the value it is (ADR-042 D3)', () => {
    // `output_format: ADR` was parsed as the type `ADR` with no value and
    // refused; in a persona body a bare name with no `=` is a value.
    expect(
      analysisOf('persona T {\n output_format: ADR\n}').errors.map(
        (e) => e.code
      )
    ).toEqual([]);
  });
});

describe('a duration is read wherever a value is written', () => {
  const member = (source: string) => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    return propertiesOf(parsed.value.program);
  };

  it.each([
    ['100ms', 100, 'ms'],
    ['30s', 30, 's'],
    ['5 m', 5, 'm'],
  ])('reads `b: %s` as one duration', (written, value, unit) => {
    const members = member(`persona T {\n b: ${written}\n}`);
    expect(members.map((m) => m.name.name)).toEqual(['b']);
    expect(members[0]!.initializer).toMatchObject({
      kind: 'DurationLiteral',
      value,
      unit,
    });
  });

  it('keeps a unit-named property on the next line a property', () => {
    const members = member('persona T {\n max: 5\n d: "x"\n}');
    expect(members.map((m) => m.name.name)).toEqual(['max', 'd']);
    expect(members[0]!.initializer).toMatchObject({ kind: 'NumberLiteral' });
  });

  it('keeps `d: …` on the same line a property', () => {
    const members = member('persona T { max: 5 d: "x" }');
    expect(members.map((m) => m.name.name)).toEqual(['max', 'd']);
  });

  it('never takes a unit from the next line', () => {
    // `ms` alone on the next line is a property with no value, reported as
    // such — not the unit of the number above it.
    const source = 'persona T {\n x: 5\n ms\n}';
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => at(source, e))).toEqual([
      `${ErrorCode.PARSE_INVALID_SYNTAX}:ms`,
    ]);
    expect(propertiesOf(parsed.value.program)[0]!.initializer).toMatchObject({
      kind: 'NumberLiteral',
      value: 5,
    });
  });
});

describe('a property with no value is refused at the name', () => {
  it.each([
    ['a persona', 'persona T { intent }', 'intent'],
    [
      'a team',
      'persona A { intent: "x" }\nteam T { members: [A]\n strategy }',
      'strategy',
    ],
    ['a skill', 'skill S { instructions: "x"\n level }', 'level'],
  ])('in %s (E_PARSE_003)', (_where, source, name) => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const { errors } = parsed.value;
    expect(errors.map((e) => at(source, e))).toEqual([
      `${ErrorCode.PARSE_INVALID_SYNTAX}:${name}`,
    ]);
    expect(errors[0]!.message).toContain(`Write \`${name}: value\``);
    // Reported without throwing: the declaration is still in the program.
    expect(parsed.value.program.statements.length).toBeGreaterThan(0);
  });
});

/**
 * E_SEMANTIC_106 walked top-level declarations only, so a modifier on a body
 * member — `priv mut counter: Int = 0` in a persona — analyzed clean. In a
 * team or a skill body the modifier was not even parsed as one: `static` was
 * read as a property named `static`.
 */
describe('a modifier on a body member is refused (E_SEMANTIC_106)', () => {
  const IMPLEMENTED = {
    resolve: (name: string) => [`/p/capabilities/${name}.ts`],
    candidates: () => [],
  };

  const codesAt = (written: string): string[] => {
    const source = withFields(written);
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
    const analysis = analyze(parsed.value.program, {
      capabilityImplementations: IMPLEMENTED,
    });
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return analysis.value.errors.map((e) => at(source, e));
  };

  it('on a team property, beside the property itself (E_SEMANTIC_139)', () => {
    expect(
      codesAt(
        'persona A { intent: "x" }\nteam T { members: [A]\n static note: String = "x" }'
      )
    ).toEqual([
      `${ErrorCode.SEMANTIC_MODIFIER_REFUSED}:static`,
      `${ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY}:note`,
    ]);
  });

  it('on a skill property', () => {
    // `description`, the one property a skill has (E_SEMANTIC_140).
    expect(
      codesAt('skill S { instructions: "x"\n final description: "d" }')
    ).toEqual([`${ErrorCode.SEMANTIC_MODIFIER_REFUSED}:final`]);
  });
  // A nested persona property is no longer a site: the nested persona is
  // refused at parse (E_SEMANTIC_126, ADR-039) and dropped with its body.

  it('still reads `final:` as a property name, not a modifier', () => {
    expect(codesAt('persona P { intent: "x"\n final: true }')).toEqual([]);
  });

  it('leaves a persona fn modifier to the fn signature check (E_SEMANTIC_065)', () => {
    expect(
      codesAt(
        'persona P { intent: "x"\n static fn f(x: String) -> { y: String }\n}'
      ).map((entry) => entry.split(':')[0])
    ).toEqual([ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE]);
  });
});
