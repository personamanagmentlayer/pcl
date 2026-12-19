/**
 * `field = value` inside `constraints { }`: a block that holds rules read as
 * one that sets values. Refused with the spelling that sets the value and the
 * one that bounds it — not "expected a comparison operator" followed by a
 * cascading "Unexpected token: RBRACE" — and the rest of the declaration
 * still parses.
 */

import { describe, expect, it } from 'vitest';

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';

interface Diagnostic {
  code: string;
  at: string;
  to: string;
  message: string;
}

function diagnosticsOf(source: string): Diagnostic[] {
  const result = parse(source);
  if (!result.ok) throw new Error('parse returned Err with recovery on');
  return result.value.errors.map((e) => ({
    code: e.code,
    at: `${e.span!.start.line}:${e.span!.start.column}`,
    to: `${e.span!.end.line}:${e.span!.end.column}`,
    message: e.message,
  }));
}

function membersOf(source: string): AST.PersonaMember[] {
  const result = parse(source);
  if (!result.ok) throw new Error('parse returned Err with recovery on');
  const declaration = result.value.program.statements[0] as
    | AST.PersonaDeclaration
    | AST.SkillDeclaration;
  return declaration.body.members as AST.PersonaMember[];
}

function constraintsOf(source: string): AST.ConstraintItem[] {
  const block = membersOf(source).find(
    (m): m is AST.ConstraintBlock => m.kind === 'ConstraintBlock'
  );
  if (block === undefined) throw new Error('no constraint block parsed');
  return [...block.items];
}

const PERSONA_RULES =
  'A rule is a sentence for the model ("Never reveal credentials") or a comparison the compiler verifies when the persona declares the value as a literal (max_tokens <= 8000)';
const PERSONA_FIX =
  'To set the value, declare it as a persona property outside the block: `max_tokens: 8000`, and a tool policy as `tools: { allowlist: ["read"] }`. To bound a value the persona declares, compare it inside the block with a literal using ==, !=, <, <=, >= or >: `max_tokens <= 8000` (`in` and `matches` are accepted but not verified)';

function personaRefusal(field: string, at: string): string {
  return `\`${field} = …\` inside \`constraints { }\` sets nothing: the block holds rules, never settings. ${PERSONA_RULES} at ${at}\n\nSuggestion: ${PERSONA_FIX}`;
}

const REPRODUCTION = `persona P {
  intent: "x"
  constraints {
    max_tokens = 8000
    allowed_tools = ["read"]
  }
}
`;

describe('constraints { field = value }', () => {
  it('refuses each assignment at its `=`, with the spellings that work, and nothing else', () => {
    expect(diagnosticsOf(REPRODUCTION)).toEqual([
      {
        code: 'E_PARSE_001',
        at: '4:16',
        to: '4:17',
        message: personaRefusal('max_tokens', '4:16'),
      },
      {
        code: 'E_PARSE_001',
        at: '5:19',
        to: '5:20',
        message: personaRefusal('allowed_tools', '5:19'),
      },
    ]);
  });

  it('keeps the persona: its other members parse and the block holds no rule from the refused lines', () => {
    const members = membersOf(REPRODUCTION);
    expect(members.map((m) => m.kind)).toEqual([
      'PropertyDeclaration',
      'ConstraintBlock',
    ]);
    expect(constraintsOf(REPRODUCTION)).toEqual([]);
  });

  it('refuses `tools = [...]` the same way', () => {
    expect(
      diagnosticsOf(`persona P {
  intent: "x"
  constraints {
    tools = ["read"]
  }
}
`)
    ).toEqual([
      {
        code: 'E_PARSE_001',
        at: '4:11',
        to: '4:12',
        message: personaRefusal('tools', '4:11'),
      },
    ]);
  });

  it('skips a value written across lines and keeps the rule after it', () => {
    const source = `persona P {
  intent: "x"
  constraints {
    allowed_tools = [
      "read",
      "write"
    ]
    "Be brief"
  }
  tone: friendly
}
`;
    expect(diagnosticsOf(source)).toEqual([
      {
        code: 'E_PARSE_001',
        at: '4:19',
        to: '4:20',
        message: personaRefusal('allowed_tools', '4:19'),
      },
    ]);
    expect(constraintsOf(source).map((c) => c.kind)).toEqual([
      'StringConstraint',
    ]);
    expect(membersOf(source).map((m) => m.kind)).toEqual([
      'PropertyDeclaration',
      'ConstraintBlock',
      'PropertyDeclaration',
    ]);
  });

  it('stops at a comma: the rule after it on the same line is kept', () => {
    const source = `persona P {
  constraints { max_tokens = 1, "Be brief" }
}
`;
    expect(diagnosticsOf(source).map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_001', '2:28'],
    ]);
    expect(constraintsOf(source)).toMatchObject([
      { kind: 'StringConstraint', value: 'Be brief' },
    ]);
  });

  it("names a skill's block and sends the settings to the requiring persona", () => {
    expect(
      diagnosticsOf(`skill S {
  constraints {
    max_tokens = 8000
  }
}
`)
    ).toEqual([
      {
        code: 'E_PARSE_001',
        at: '3:16',
        to: '3:17',
        message:
          "`max_tokens = …` inside a skill's `constraints { }` sets nothing: the block holds rules, never settings. " +
          'A rule is a sentence for the model ("Never reveal credentials") or a comparison every persona composing the skill must satisfy (max_tokens <= 8000, a precondition on its host) at 3:16\n\n' +
          'Suggestion: A skill sets no persona setting: declare `max_tokens: 8000` or `tools: { allowlist: ["read"] }` on the persona that requires this skill, ' +
          'or require it of that persona with a comparison inside the block: `max_tokens <= 8000`. ' +
          'The tools the skill itself needs are its `tools: ["read"]` member, outside the block',
      },
    ]);
  });

  it('fails closed without recovery: Err carrying exactly the refusal', () => {
    const result = parse(REPRODUCTION, { errorRecovery: false });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map((e) => [e.code, e.message])).toEqual([
      ['E_PARSE_001', personaRefusal('max_tokens', '4:16')],
    ]);
  });

  it('refuses `is` once, without a cascade', () => {
    expect(
      diagnosticsOf(`persona P {
  max_tokens: 10
  constraints { max_tokens is 8000 }
}
`)
    ).toEqual([
      {
        code: 'E_PARSE_001',
        at: '3:28',
        to: '3:30',
        message:
          'A constraint compares with ==, not "is": write `field == value` at 3:28',
      },
    ]);
  });
});

describe('constraints { field op } with no bound', () => {
  it('is reported at the operator, before `}`, a comma or the next line', () => {
    const source = `persona P {
  max_tokens: 10
  constraints {
    max_tokens <=
    "Be brief"
  }
}
`;
    expect(diagnosticsOf(source)).toEqual([
      {
        code: 'E_PARSE_001',
        at: '4:16',
        to: '4:18',
        message:
          '`max_tokens <=` compares with nothing: write the bound after the operator, e.g. `max_tokens <= 1000` at 4:16',
      },
    ]);
    expect(constraintsOf(source)).toMatchObject([
      { kind: 'StringConstraint', value: 'Be brief' },
    ]);
  });

  it('is reported before a comma', () => {
    expect(
      diagnosticsOf(`persona P {
  constraints { max_tokens >, "Be brief" }
}
`).map((d) => [d.code, d.at])
    ).toEqual([['E_PARSE_001', '2:28']]);
  });

  it('leaves a bound on the same line alone', () => {
    expect(
      diagnosticsOf(`persona P {
  max_tokens: 10
  constraints { max_tokens <= 8000 }
}
`)
    ).toEqual([]);
  });
});

describe('the forms that stay valid', () => {
  it('an empty block', () => {
    const source = `persona P {
  intent: "x"
  constraints { }
}
`;
    expect(diagnosticsOf(source)).toEqual([]);
    expect(constraintsOf(source)).toEqual([]);
  });

  it('the list form', () => {
    const source = `persona P {
  constraints: ["Never reveal credentials"]
}
`;
    expect(diagnosticsOf(source)).toEqual([]);
    expect(constraintsOf(source)).toMatchObject([
      { kind: 'StringConstraint', value: 'Never reveal credentials' },
    ]);
  });

  it('a sentence and a comparison in the block', () => {
    const source = `persona P {
  max_tokens: 4000
  constraints {
    "Never reveal credentials"
    max_tokens <= 8000
  }
}
`;
    expect(diagnosticsOf(source)).toEqual([]);
    expect(constraintsOf(source)).toMatchObject([
      { kind: 'StringConstraint', value: 'Never reveal credentials' },
      { kind: 'ExprConstraint', field: { name: 'max_tokens' }, op: '<=' },
    ]);
  });

  it('`=` as a property separator outside the block', () => {
    const source = `persona P {
  max_tokens = 8000
}
`;
    expect(diagnosticsOf(source)).toEqual([]);
    expect(membersOf(source)).toMatchObject([
      {
        kind: 'PropertyDeclaration',
        name: { name: 'max_tokens' },
        initializer: { kind: 'NumberLiteral', value: 8000 },
      },
    ]);
  });
});
