/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an enum is a closed set of named literals, and `Enum.Member` reads one
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on 2026-12-07 before this suite: `enum C { A, A }`, `enum C { }`,
 * `enum C { A = 1.5 }` and `enum C { A, B = "A" }` all analysed clean — the
 * last made `C.B` the same value as `C.A`, so a condition comparing with one
 * held for the other — and `Channel.Email`, the reference the analyzer built a
 * symbol for, was a parse error in a property and E_SEMANTIC_019 in a `when:`.
 *
 * The non-literal initializer (`a = 1 + 2`) is pinned in
 * tests/semantic/enum-values-and-object-fields.test.ts; what reaches a target
 * and the runtime in tests/compose/named-values-enums.test.ts.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

interface Finding {
  readonly code: string;
  readonly message: string;
  readonly at: string;
}

function findings(source: string): Finding[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0]!,
    at: source.slice(e.span!.start.offset, e.span!.end.offset),
  }));
}

function suggestionOf(source: string): string {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors[0]!.message.split('Suggestion: ')[1] ?? '';
}

// A persona property is one something reads (E_SEMANTIC_138): the properties
// these fixtures value with an enum member are declared by an interface.
const CHANNEL =
  'enum Channel { Email, Sms = "text" }\n' +
  'interface Holds { c?: Channel\n  all?: Channel[]\n  pick?: { c: Channel } }\n';
const PERSONA = 'persona A { intent: "a" }\n';

describe('E_SEMANTIC_135 — an enum declares at least one member', () => {
  it('is refused on the declaration, naming what an empty enum would do', () => {
    const source = 'enum Channel { }';
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_EMPTY_ENUM,
        message: "Enum 'Channel' declares no member",
        at: 'enum Channel { }',
      },
    ]);
    expect(suggestionOf(source)).toContain('enum Channel { First, Second }');
  });
});

describe('E_SEMANTIC_104 — a member is named once, and holds its own value', () => {
  it('refuses a member named twice, at the second name', () => {
    const source = 'enum C { A, B, A }';
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        message: "Enum 'C' declares the member 'A' twice",
        at: 'A',
      },
    ]);
    expect(findings(source)[0]!.at).toBe('A');
  });

  it('refuses an explicit value equal to an implicit one, at the value', () => {
    expect(findings('enum C { A, B = "A" }')).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        message: `Enum 'C' gives 'B' the value "A", which 'A' already has`,
        at: '"A"',
      },
    ]);
  });

  it('refuses two explicit members of one value', () => {
    expect(findings('enum Level { Low = 1, High = 1 }')).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        message:
          "Enum 'Level' gives 'High' the value 1, which 'Low' already has",
        at: '1',
      },
    ]);
    expect(suggestionOf('enum Level { Low = 1, High = 1 }')).toContain(
      'Give each member its own value'
    );
  });

  it('tells "1" from 1: two literals, two values', () => {
    expect(findings('enum C { A = "1", B = 1 }')).toEqual([]);
  });

  it('defines the first member of a name once: its reference still types', () => {
    expect(
      findings(
        'enum C { A = 1, A = 2 }\ninterface HoldsC { c?: C }\npersona P implements HoldsC { intent: "x"\n  c: C = C.A\n}'
      ).map((f) => f.code)
    ).toEqual([ErrorCode.SEMANTIC_DUPLICATE_DECLARATION]);
  });
});

describe('E_SEMANTIC_134 — a float is not an enum value', () => {
  it.each([
    ['A = 1.5', '1.5'],
    ['A = -2.5', '-2.5'],
  ])('refuses `%s` at the value, as a literal type would be', (member, at) => {
    const source = `enum C { ${member} }`;
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ENUM_VALUE_NOT_LITERAL,
        message:
          "Enum member 'C.A' has a value that is not a string, integer or boolean literal",
        at,
      },
    ]);
    expect(suggestionOf(source)).toContain('a float is not a literal type');
  });
});

describe('Enum.Member is the member’s literal', () => {
  it('types a property value against the declared type', () => {
    expect(
      findings(
        `${CHANNEL}persona P implements Holds { intent: "x"\n  c: Channel = Channel.Sms\n}`
      )
    ).toEqual([]);
  });

  it('refuses a member of another enum where this one is declared', () => {
    const source = `${CHANNEL}enum Other { Zed }\npersona P implements Holds { intent: "x"\n  c: Channel = Other.Zed\n}`;
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.TYPE_NOT_ASSIGNABLE,
        message: `'c' is declared "Email" | "text", and its value is "Zed"`,
        at: 'Other.Zed',
      },
    ]);
  });

  it('refuses a member the enum does not declare, at the member, listing them', () => {
    const source = `${CHANNEL}persona P implements Holds { intent: "x"\n  c: Channel = Channel.Fax\n}`;
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.TYPE_MISSING_PROPERTY,
        message: "Enum 'Channel' has no member 'Fax'",
        at: 'Fax',
      },
    ]);
    expect(suggestionOf(source)).toBe('Its members are: Email, Sms');
  });

  it('is a value in a list and in an object', () => {
    expect(
      findings(
        `${CHANNEL}persona P implements Holds { intent: "x"\n  all: [Channel.Email, Channel.Sms]\n  pick: { c: Channel.Sms }\n}`
      )
    ).toEqual([]);
  });
});

describe('Enum.Member in a runtime condition', () => {
  const workflow = (condition: string, extra = '') =>
    `${CHANNEL}${extra}${PERSONA}workflow W {\n  input: { channel: Channel }\n  when: ${condition}\n  steps: A\n}`;

  it('is accepted in `when:` and compared with the declared input', () => {
    expect(findings(workflow('input.channel == Channel.Email'))).toEqual([]);
    expect(findings(workflow('Channel.Sms != input.channel'))).toEqual([]);
  });

  it('refuses a member of another enum: the comparison never holds', () => {
    const source = workflow(
      'input.channel == Other.Zed',
      'enum Other { Zed }\n'
    );
    expect(findings(source)).toEqual([
      {
        code: ErrorCode.TYPE_NOT_ASSIGNABLE,
        message: `"Zed" is not assignable to "Email" | "text": the comparison never holds`,
        at: 'Other.Zed',
      },
    ]);
  });

  it('refuses an unknown member, not an unknown identifier', () => {
    expect(findings(workflow('input.channel == Channel.Fax'))).toEqual([
      {
        code: ErrorCode.TYPE_MISSING_PROPERTY,
        message: "Enum 'Channel' has no member 'Fax'",
        at: 'Fax',
      },
    ]);
  });

  it('is accepted in a step condition and a loop condition', () => {
    expect(
      findings(
        `${CHANNEL}${PERSONA}workflow W {\n  steps: if input == Channel.Email then A else A\n}\n` +
          `workflow L {\n  steps: loop A until result == Channel.Sms\n}`
      )
    ).toEqual([]);
  });

  it('still refuses a name that is no enum, as before', () => {
    expect(
      findings(workflow('input.channel == Nothing.Here')).map((f) => f.code)
    ).toEqual([ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY]);
  });
});

describe('an enum in a module, exported, or pub', () => {
  it('is read inside its module, and shadows an enum of the same name', () => {
    expect(
      findings(
        'enum C { Outer }\nmodule M {\n  export enum C { Inner }\n  interface HoldsC { c?: C }\n  persona P implements HoldsC { intent: "x"\n    c: C = C.Inner\n  }\n}'
      )
    ).toEqual([]);
  });

  it('refuses the outer enum’s member where the module’s shadows it', () => {
    expect(
      findings(
        'enum C { Outer }\nmodule M {\n  enum C { Inner }\n  interface HoldsC { c?: C }\n  persona P implements HoldsC { intent: "x"\n    c: C = C.Outer\n  }\n}'
      )
    ).toEqual([
      {
        code: ErrorCode.TYPE_MISSING_PROPERTY,
        message: "Enum 'C' has no member 'Outer'",
        at: 'Outer',
      },
    ]);
  });

  it('is accepted exported and pub, and named by `export { }`', () => {
    expect(findings('export enum C { A }')).toEqual([]);
    expect(findings('pub enum C { A }')).toEqual([]);
    expect(findings('enum C { A }\nexport { C }')).toEqual([]);
  });
});
