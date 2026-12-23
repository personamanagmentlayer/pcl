/**
 * ADR-044 — template slots, refused where they are wrong, each refusal
 * asserted by code **and** position, read off `value.errors`: `parse()` and
 * `analyze()` return Ok with diagnostics.
 *
 * - E_SEMANTIC_154: a slot outside a persona body, or in a form a slot does
 *   not take (a default, several names, no shape, `override`, a reserved
 *   word);
 * - E_SEMANTIC_155: a slot read outside the identity text (`intent`);
 * - E_SEMANTIC_156: a shape outside Name/Identifier, a bound absent, not a
 *   whole number, or outside 1…64;
 * - E_SEMANTIC_157: a template named where the file designates an agent;
 * - E_SEMANTIC_158: a slot in a `critical` persona;
 * - E_SEMANTIC_064 / 104 / 148 extended to slots.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { findRefusedForms } from '../../src/compose/refused-forms';

interface Found {
  readonly code: string;
  readonly at: string;
  readonly message: string;
}

function diagnostics(source: string): Found[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const found: Found[] = parsed.value.errors.map((error) => ({
    code: error.code,
    at: `${error.span?.start.line}:${error.span?.start.column}`,
    message: error.message.split('\n')[0]!,
  }));
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  for (const error of analysis.value.errors) {
    found.push({
      code: error.code,
      at: `${error.span?.start.line}:${error.span?.start.column}`,
      message: error.message.split('\n')[0]!,
    });
  }
  // A `fn` names a file in the project; none exists in a unit test.
  return found.filter((entry) => entry.code !== 'E_SEMANTIC_061');
}

const codes = (source: string): string[] =>
  diagnostics(source).map((entry) => `${entry.code}@${entry.at}`);

const CONCIERGE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} with their bookings\`
}
`;
const PLAIN = 'persona Plain { intent: "plain" }\n';

describe('a slot declared as ADR-044 D1 states it', () => {
  it('compiles clean, read in intent through a template', () => {
    expect(codes(CONCIERGE)).toEqual([]);
  });

  it('parses to a SlotDeclaration — the branch is reached, not a property', () => {
    const parsed = parse(CONCIERGE);
    if (!parsed.ok) throw new Error('parse');
    const persona = parsed.value.program.statements[0];
    if (persona?.kind !== 'PersonaDeclaration') throw new Error('persona');
    expect(persona.body.members.map((member) => member.kind)).toEqual([
      'SlotDeclaration',
      'PropertyDeclaration',
    ]);
  });

  it('keeps `slot:` a property, as `param:` is', () => {
    const parsed = parse('persona A { slot: "x"\n intent: "a" }');
    if (!parsed.ok) throw new Error('parse');
    const persona = parsed.value.program.statements[0];
    if (persona?.kind !== 'PersonaDeclaration') throw new Error('persona');
    expect(persona.body.members.map((member) => member.kind)).toEqual([
      'PropertyDeclaration',
      'PropertyDeclaration',
    ]);
  });

  it('is read by a descendant, which is a template too', () => {
    expect(
      codes(`${CONCIERGE}persona Child extends Concierge {
  intent: \`Hello \${customer}\`
}`)
    ).toEqual([]);
  });

  it('is read through a persona constant read in intent', () => {
    expect(
      codes(`persona A {
  slot customer: Name(max: 48)
  const greeting = \`Welcome to \${customer}\`
  intent: greeting
}`)
    ).toEqual([]);
  });

  it('admits both shapes, Identifier with a short bound', () => {
    expect(
      codes(`persona A {
  slot customer: Name(max: 1)
  slot tenant: Identifier(max: 64)
  intent: \`\${customer} \${tenant}\`
}`)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_154: a slot is in a persona body, in one form', () => {
  it.each([
    [
      'the top level of a file',
      'slot a: Name(max: 4)\npersona P { intent: "x" }',
      '1:1',
    ],
    ['a module body', 'module M { slot a: Name(max: 4) }', '1:12'],
    [
      'a team body',
      `${PLAIN}team T { slot a: Name(max: 4)\n members: [Plain] }`,
      '2:10',
    ],
    [
      'a workflow body',
      `${PLAIN}workflow W { slot a: Name(max: 4)\n steps: Plain }`,
      '2:14',
    ],
    ['a skill body', 'skill S { slot a: Name(max: 4) }', '1:11'],
    ['an interface body', 'interface I { slot a: Name(max: 4) }', '1:15'],
    [
      'a router body',
      `${PLAIN}router R { slot a: Name(max: 4)\n rules: [ { topic: "x", route: Plain } ] fallback: Plain }`,
      '2:12',
    ],
  ])('refuses one in %s', (where, source, at) => {
    const found = diagnostics(source).filter(
      (entry) => entry.code === 'E_SEMANTIC_154'
    );
    expect(found.map((entry) => entry.at)).toEqual([at]);
    expect(found[0]!.message).toContain(`declared in ${where}`);
  });

  it('refuses a default — a slot is filled by the host', () => {
    expect(
      codes('persona A {\n  slot a: Name(max: 4) = "Acme"\n  intent: `${a}`\n}')
    ).toEqual(['E_SEMANTIC_154@2:26']);
  });

  it('refuses several names in one member', () => {
    expect(
      codes('persona A {\n  slot a, b: Name(max: 4)\n  intent: `${a}`\n}')
    ).toEqual(['E_SEMANTIC_154@2:9']);
  });

  it('refuses a slot with no shape', () => {
    expect(codes('persona A {\n  slot a\n  intent: "x"\n}')).toEqual([
      'E_SEMANTIC_154@2:3',
    ]);
  });

  it('refuses override — a slot is never redeclared', () => {
    expect(
      codes('persona A {\n  override slot a: Name(max: 4)\n  intent: `${a}`\n}')
    ).toEqual(['E_SEMANTIC_154@2:3']);
  });

  it('refuses a reserved word as its name', () => {
    expect(
      codes('persona A {\n  slot team: Name(max: 4)\n  intent: "x"\n}')
    ).toContain('E_SEMANTIC_154@2:8');
  });
});

describe('E_SEMANTIC_156: a shape among Name and Identifier, a bound of 1…64', () => {
  it.each([
    ['String', 'slot a: String(max: 10)', '2:11', 'never free text'],
    ['an unknown shape', 'slot a: Email(max: 10)', '2:11', "'Email'"],
    ['a union', 'slot a: Name | Identifier(max: 10)', '2:11', 'not a shape'],
    ['no bound', 'slot a: Name', '2:11', 'no bound'],
    ['a bound of 65', 'slot a: Name(max: 65)', '2:21', '65, outside'],
    ['a bound of 0', 'slot a: Name(max: 0)', '2:21', '0, outside'],
    ['a string bound', 'slot a: Name(max: "48")', '2:21', 'not a whole number'],
    [
      'a fractional bound',
      'slot a: Name(max: 4.5)',
      '2:21',
      'not a whole number',
    ],
  ])('refuses %s', (_, slot, at, words) => {
    const found = diagnostics(`persona A {\n  ${slot}\n  intent: \`\${a}\`\n}`);
    expect(found.map((entry) => `${entry.code}@${entry.at}`)).toEqual([
      `E_SEMANTIC_156@${at}`,
    ]);
    expect(found[0]!.message).toContain(words);
  });

  it('refuses a bound key other than max, where it is written', () => {
    expect(
      codes('persona A {\n  slot a: Name(len: 4)\n  intent: `${a}`\n}')
    ).toEqual(['E_SEMANTIC_156@2:16']);
  });

  it('is judged by the shared walker, for an AST nobody parsed', () => {
    const forms = findRefusedForms({
      kind: 'PersonaBody',
      span: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1, offset: 0 },
      },
      members: [
        {
          kind: 'SlotDeclaration',
          id: {
            kind: 'Identifier',
            name: 'a',
            span: {
              start: { line: 1, column: 1, offset: 0 },
              end: { line: 1, column: 2, offset: 1 },
            },
          },
          shape: {
            kind: 'Identifier',
            name: 'String',
            span: {
              start: { line: 1, column: 4, offset: 3 },
              end: { line: 1, column: 10, offset: 9 },
            },
          },
          max: null,
          span: {
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 10, offset: 9 },
          },
        },
      ],
    });
    expect(forms.map((form) => form.code)).toEqual([
      'E_SEMANTIC_156',
      'E_SEMANTIC_156',
    ]);
  });
});

describe('E_SEMANTIC_155: a slot is read in intent, nowhere else', () => {
  it.each([
    ['description', 'description: `for ${c}`', '3:16'],
    ['tone, a closed vocabulary', 'tone: c', '3:9'],
    ['max_tokens', 'max_tokens: c', '3:15'],
    ['a constraint', 'constraints { `only ${c}` }', '3:25'],
    ['an ARAL section', 'metadata: { name: `${c}` }', '3:24'],
    ['provider', 'provider: c', '3:13'],
  ])('refuses it in %s', (_, member, at) => {
    const found = diagnostics(
      `persona A {\n  slot c: Name(max: 48)\n  ${member}\n  intent: \`\${c}\`\n}`
    );
    expect(found.map((entry) => `${entry.code}@${entry.at}`)).toEqual([
      `E_SEMANTIC_155@${at}`,
    ]);
    expect(found[0]!.message).toContain(
      'a host value may shape what an agent says, never what it may do'
    );
  });

  it('refuses it through a persona constant, naming the constant', () => {
    const found = diagnostics(
      'persona A {\n  slot c: Name(max: 48)\n  const g = `Hi ${c}`\n  intent: g\n  description: g\n}'
    );
    expect(found.map((entry) => `${entry.code}@${entry.at}`)).toEqual([
      'E_SEMANTIC_155@5:16',
    ]);
    expect(found[0]!.message).toContain("through constant 'g'");
  });

  it('refuses a capability argument bound to a slot', () => {
    expect(
      codes(
        'persona A {\n  slot c: Name(max: 48)\n  intent: `${c}`\n  fn search(q: String, region: String = c) -> { hits: String }\n}'
      )
    ).toContain('E_SEMANTIC_155@4:41');
  });
});

describe('E_SEMANTIC_157: a template is never named where an agent is', () => {
  it.each([
    [
      'a router target',
      `router R { rules: [ { topic: "x", route: Concierge } ] fallback: Plain }`,
      '6:42',
    ],
    [
      'a router fallback',
      `router R { rules: [ { topic: "x", route: Plain } ] fallback: Concierge }`,
      '6:62',
    ],
    ['a team member', 'team T { members: [Concierge, Plain] }', '6:20'],
    ['a workflow step', 'workflow W { steps: Concierge -> Plain }', '6:21'],
    [
      'a workflow fallback',
      'workflow W { steps: Plain fallback: Concierge }',
      '6:37',
    ],
    [
      'an escalation',
      'workflow W { steps: Plain on_failure: escalate(Concierge, 2) }',
      '6:48',
    ],
    [
      'a fusion judge',
      'persona Ens { intent: "x" providers { a b fuse: judge(Concierge) } }',
      '6:43',
    ],
  ])('refuses it as %s', (_, use, at) => {
    const found = diagnostics(`${CONCIERGE}${PLAIN}${use}`).filter(
      (entry) => entry.code === 'E_SEMANTIC_157'
    );
    expect(found.map((entry) => entry.at)).toEqual([at]);
    expect(found[0]!.message).toContain(
      "Concierge is a template — it declares slot 'customer'"
    );
  });

  it('refuses it as an agent(X) decider', () => {
    const found = diagnostics(`${CONCIERGE}capability Notify {
  input { channel: String }
  output { ok: Bool }
}
persona Operator {
  intent: "operate"
  capabilities: [Notify]
  approval { default within 15m capability Notify agent(Concierge) }
}`).filter((entry) => entry.code === 'E_SEMANTIC_157');
    expect(found.map((entry) => entry.at)).toEqual(['12:57']);
  });

  it('refuses a descendant of a template, which is one by inheritance', () => {
    const found = diagnostics(
      `${CONCIERGE}${PLAIN}persona Child extends Concierge { }\nworkflow W { steps: Child }`
    ).filter((entry) => entry.code === 'E_SEMANTIC_157');
    expect(found.map((entry) => entry.at)).toEqual(['7:21']);
    expect(found[0]!.message).toContain('inherits from Concierge');
  });

  it('lets a template be extended — the child is a template', () => {
    expect(codes(`${CONCIERGE}persona Child extends Concierge { }`)).toEqual(
      []
    );
  });
});

describe('E_SEMANTIC_158: no slot at risk critical', () => {
  it('refuses an own slot, at the slot', () => {
    expect(
      codes(
        'persona A {\n  risk: critical because "payments"\n  slot c: Name(max: 48)\n  intent: `${c}`\n}'
      )
    ).toContain('E_SEMANTIC_158@3:8');
  });

  it('refuses an inherited slot, at the extends clause', () => {
    expect(
      codes(
        `${CONCIERGE}persona Payments extends Concierge {\n  risk: critical because "payments"\n}`
      )
    ).toContain('E_SEMANTIC_158@5:26');
  });

  it('admits risk high: its audit sink is required at load, as for any persona', () => {
    expect(
      codes(
        'persona A {\n  risk: high because "bookings"\n  slot c: Name(max: 48)\n  intent: `${c}`\n}'
      ).filter((code) => code.startsWith('E_SEMANTIC_158'))
    ).toEqual([]);
  });
});

describe('064, 104 and 148 extended to slots', () => {
  it('E_SEMANTIC_064: a slot nothing reads', () => {
    expect(
      codes('persona A {\n  slot customer: Name(max: 48)\n  intent: "x"\n}')
    ).toEqual(['E_SEMANTIC_064@2:8']);
  });

  it('spares a slot of an exported persona — a descendant elsewhere may read it', () => {
    expect(
      codes(
        'export persona A {\n  slot customer: Name(max: 48)\n  intent: "x"\n}'
      )
    ).toEqual([]);
  });

  it('a refused read is a read: 155 once, never 064 as well', () => {
    expect(
      codes(
        'persona A {\n  slot c: Name(max: 48)\n  description: `${c}`\n  intent: "x"\n}'
      )
    ).toEqual(['E_SEMANTIC_155@3:16']);
  });

  it('E_SEMANTIC_104: a slot and a constant of one name', () => {
    expect(
      codes(
        'persona A {\n  slot c: Name(max: 48)\n  const c = "x"\n  intent: `${c}`\n}'
      )
    ).toContain('E_SEMANTIC_104@3:9');
  });

  it('E_SEMANTIC_104: a descendant fixing an inherited slot with a constant', () => {
    const found = diagnostics(
      `${CONCIERGE}persona Acme extends Concierge { const customer = "Acme" }`
    ).filter((entry) => entry.code === 'E_SEMANTIC_104');
    expect(found.map((entry) => entry.at)).toEqual(['5:40']);
    expect(found[0]!.message).toContain('a slot the host fills');
  });

  it('E_SEMANTIC_104: a descendant redeclaring an inherited slot', () => {
    expect(
      codes(
        `${CONCIERGE}persona Child extends Concierge { slot customer: Name(max: 10) }`
      )
    ).toContain('E_SEMANTIC_104@5:40');
  });

  it('E_SEMANTIC_148: a slot named like a vocabulary word', () => {
    expect(
      codes(
        'persona A {\n  slot formal: Name(max: 48)\n  intent: `${formal}`\n}'
      )
    ).toEqual(['E_SEMANTIC_148@2:8']);
  });
});
