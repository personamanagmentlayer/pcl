/**
 * Error recovery inside every `{ }` block of the grammar.
 *
 * Two guarantees, each proved for every block kind:
 *
 * 1. A malformed item is one diagnostic, at the item: the block, the
 *    declaration around it and the declarations after it are still read —
 *    never the old cascade where the declaration was dropped whole and its
 *    own `}` reported as "Unexpected token".
 * 2. A block whose `}` is missing never swallows the declarations that
 *    follow it. The unclosed declaration ends where the next one begins, is
 *    reported once there, and the next declaration parses as written.
 */

import { describe, expect, it } from 'vitest';

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';

interface Diagnostic {
  readonly code: string;
  readonly at: string;
  readonly message: string;
}

interface Parsed {
  readonly statements: readonly AST.Statement[];
  readonly diagnostics: readonly Diagnostic[];
}

function parsed(source: string): Parsed {
  const result = parse(source);
  if (!result.ok) throw new Error('parse returned Err with recovery on');
  return {
    statements: result.value.program.statements,
    diagnostics: result.value.errors.map((e) => ({
      code: e.code,
      at: `${e.span!.start.line}:${e.span!.start.column}`,
      message: e.message,
    })),
  };
}

/** `kind name` of each top-level declaration, in order. */
function declarations(statements: readonly AST.Statement[]): string[] {
  return statements.map((s) => {
    const named = s as { id?: { name: string } };
    return `${s.kind} ${named.id?.name ?? ''}`.trim();
  });
}

function membersOf(statement: AST.Statement | undefined): string[] {
  const body = (statement as { body?: { members?: { kind: string }[] } })?.body;
  return (body?.members ?? []).map((m) => m.kind);
}

const CASCADE = /Unexpected token[^\n]*(RBRACE|"\}"|: \})/;

/**
 * Every nested block kind: the declaration it sits in, written around one
 * line `item` inside the block.
 */
const BLOCKS: readonly {
  readonly name: string;
  readonly wrap: (item: string) => string;
  readonly valid: string;
  /** A malformed item, and the text its diagnostic starts at. */
  readonly bad?: { readonly item: string; readonly at: string };
}[] = [
  {
    name: 'persona body',
    wrap: (item) => `persona A {\n  role: "a"\n  ${item}\n  goal: "g"\n}`,
    valid: 'intent: "x"',
  },
  {
    name: 'constraints',
    wrap: (item) =>
      `persona A {\n  constraints {\n    ${item}\n    "kept"\n  }\n  goal: "g"\n}`,
    valid: '"x"',
  },
  {
    name: 'tags',
    wrap: (item) =>
      `persona A {\n  tags {\n    ${item}\n    kept\n  }\n  goal: "g"\n}`,
    valid: 'one',
  },
  {
    name: 'skills',
    wrap: (item) =>
      `persona A {\n  skills {\n    ${item}\n    "kept"\n  }\n  goal: "g"\n}`,
    valid: '"x"',
  },
  {
    name: 'memory',
    wrap: (item) =>
      `persona A {\n  memory {\n    ${item}\n    ttl: 5\n  }\n  goal: "g"\n}`,
    valid: 'scope: session',
  },
  {
    name: 'verify',
    wrap: (item) =>
      `persona A {\n  verify {\n    ${item}\n    citations: "output.citations"\n  }\n  goal: "g"\n}`,
    valid: 'secrets: "output.no-secrets"',
  },
  {
    name: 'capability body',
    wrap: (item) =>
      `capability Search {\n  ${item}\n  description: "find"\n}\npersona A {\n  goal: "g"\n}`,
    valid: 'input { q: String }',
  },
  {
    name: 'skill body',
    wrap: (item) => `skill S {\n  ${item}\n  instructions: "kept"\n}`,
    valid: 'description: "d"',
  },
  {
    name: 'team body',
    wrap: (item) => `team T {\n  ${item}\n  members: [A]\n}`,
    valid: 'merge: consensus',
  },
  {
    name: 'workflow body',
    wrap: (item) => `workflow W {\n  ${item}\n  steps: A\n}`,
    valid: 'risk: low',
  },
  {
    name: 'router body',
    wrap: (item) =>
      `router R {\n  ${item}\n  rules: [ { topic: "b", route: A } ]\n}`,
    valid: 'fallback: A',
  },
  {
    name: 'enum body',
    wrap: (item) => `enum E {\n  Low,\n  ${item}\n  High\n}`,
    valid: 'Mid,',
  },
  {
    name: 'interface body',
    wrap: (item) => `interface I {\n  ${item}\n  intent: String\n}`,
    valid: 'goal: String',
  },
  {
    name: 'module body',
    wrap: (item) => `module M {\n  ${item}\n  persona X { intent: "x" }\n}`,
    valid: 'persona Y { intent: "y" }',
    bad: { item: 'persona { intent: "y" }', at: '{ intent' },
  },
];

/** The declarations that may follow a broken one. */
const FOLLOWERS: readonly { readonly source: string; readonly kind: string }[] =
  [
    { source: 'persona B {\n  role: "b"\n}', kind: 'PersonaDeclaration B' },
    {
      source: 'skill Careful {\n  instructions: "c"\n}',
      kind: 'SkillDeclaration Careful',
    },
    {
      source: 'team Panel {\n  members: [B]\n}',
      kind: 'TeamDeclaration Panel',
    },
    {
      source: 'workflow Flow {\n  steps: B\n}',
      kind: 'WorkflowDeclaration Flow',
    },
    {
      source: 'enum Level {\n  Low,\n  High\n}',
      kind: 'EnumDeclaration Level',
    },
    {
      source: 'module Lib {\n  persona Z { intent: "z" }\n}',
      kind: 'ModuleDeclaration Lib',
    },
  ];

describe('every nested block reads its valid form without a diagnostic', () => {
  for (const block of BLOCKS) {
    it(block.name, () => {
      const { diagnostics } = parsed(block.wrap(block.valid));
      expect(diagnostics).toEqual([]);
    });
  }
});

describe('a malformed item is one diagnostic at the item, and the rest is read', () => {
  for (const block of BLOCKS) {
    it(`${block.name}: the item's own diagnostic, no cascade, the next declaration kept`, () => {
      const bad = block.bad ?? { item: '42 broken', at: '42 broken' };
      const head = block.wrap(bad.item);
      const lines = head.split('\n');
      const line = lines.findIndex((l) => l.includes(bad.item)) + 1;
      const column = lines[line - 1]!.indexOf(bad.at) + 1;
      const source = `${head}\npersona After {\n  role: "after"\n}`;
      const { statements, diagnostics } = parsed(source);

      expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
        ['E_PARSE_001', `${line}:${column}`],
      ]);
      expect(diagnostics.some((d) => CASCADE.test(d.message))).toBe(false);
      // The declaration holding the bad item is kept, not dropped whole.
      const valid = parsed(block.wrap(block.valid)).statements;
      expect(declarations(statements)).toEqual([
        ...declarations(valid),
        'PersonaDeclaration After',
      ]);
      expect(membersOf(statements[statements.length - 1])).toEqual([
        'PropertyDeclaration',
      ]);
    });
  }

  it('a malformed nested-block item leaves every persona member in place', () => {
    for (const block of BLOCKS.filter((b) =>
      b.wrap('').startsWith('persona A')
    )) {
      if (block.name === 'persona body') continue;
      const bad = parsed(block.wrap('42 broken')).statements[0];
      const good = parsed(block.wrap(block.valid)).statements[0];
      expect(membersOf(bad), block.name).toEqual(membersOf(good));
    }
  });

  it('an item whose brackets close on a later line is skipped as one item', () => {
    const source = [
      'persona Test {',
      '  value: condition1 ? (',
      '    condition2 ? value1 : value2',
      '  ) : (',
      '    condition3 ? value3 : value4',
      '  )',
      '  goal: "g"',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_001', '3:18'],
    ]);
    expect(
      (statements[0] as AST.PersonaDeclaration).body.members.map(
        (m) => (m as { name?: { name: string } }).name?.name
      )
    ).toEqual(['goal']);
  });

  it('a failed top-level value is skipped to its own `}`, not an inner one', () => {
    const source = [
      'const Limits = {',
      '  inner: { max: },',
      '  other: 1',
      '}',
      'persona B {',
      '  role: "b"',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(diagnostics.map((d) => [d.code, d.at, d.message])).toEqual([
      ['E_PARSE_001', '2:17', 'Expected a value before "}" at 2:17'],
    ]);
    expect(declarations(statements)).toEqual(['PersonaDeclaration B']);
  });

  it('the members around a malformed persona member are all kept', () => {
    const { statements } = parsed(BLOCKS[0]!.wrap('42 broken'));
    const persona = statements[0] as AST.PersonaDeclaration;
    expect(
      persona.body.members.map(
        (m) => (m as { name?: { name: string } }).name?.name
      )
    ).toEqual(['role', 'goal']);
  });

  it('two malformed lines in one block are two diagnostics, not one cascade', () => {
    const source = [
      'persona A {',
      '  constraints {',
      '    42 one',
      '    "kept"',
      '    43 two',
      '  }',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_001', '3:5'],
      ['E_PARSE_001', '5:5'],
    ]);
    const block = (statements[0] as AST.PersonaDeclaration).body
      .members[0] as AST.ConstraintBlock;
    expect(block.items.map((i) => i.kind)).toEqual(['StringConstraint']);
  });

  it('a missing constraint bound is named, never "Unexpected token: RBRACE"', () => {
    const source = 'persona A {\n  constraints { max_tokens >= }\n}';
    const { diagnostics } = parsed(source);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_001', '2:28'],
    ]);
    expect(diagnostics[0]!.message).toContain('compares with nothing');
  });
});

describe('an unclosed block never swallows the declarations that follow it', () => {
  for (const block of BLOCKS) {
    for (const follower of FOLLOWERS) {
      it(`${block.name}, then ${follower.kind}`, () => {
        // The block's own `}` and every `}` after it on its lines are dropped:
        // the declaration is cut at its last valid item.
        const whole = block.wrap(block.valid).split('\n');
        const cut = whole.findIndex((l) => l.includes(block.valid));
        const head = whole.slice(0, cut + 1).join('\n');
        const source = `${head}\n\n${follower.source}`;
        const followerLine = head.split('\n').length + 2;
        const { statements, diagnostics } = parsed(source);

        const names = declarations(statements);
        expect(names[names.length - 1]).toBe(follower.kind);
        expect(parsed(follower.source).statements.map((s) => s.kind)).toEqual([
          statements[statements.length - 1]!.kind,
        ]);
        expect(membersOf(statements[statements.length - 1])).toEqual(
          membersOf(parsed(follower.source).statements[0])
        );

        expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
          ['E_PARSE_002', `${followerLine}:1`],
        ]);
        expect(diagnostics[0]!.message).toMatch(/is never closed/);
        expect(diagnostics[0]!.message).toContain('Suggestion:');
      });
    }
  }

  it('the unclosed declaration keeps the members it read', () => {
    const source = [
      'persona A {',
      '  role: "a"',
      '  constraints {',
      '    "x"',
      '',
      'persona B {',
      '  role: "b"',
      '}',
    ].join('\n');
    const { statements } = parsed(source);
    expect(declarations(statements)).toEqual([
      'PersonaDeclaration A',
      'PersonaDeclaration B',
    ]);
    expect(membersOf(statements[0])).toEqual([
      'PropertyDeclaration',
      'ConstraintBlock',
    ]);
  });

  it('several unclosed declarations in a row each end at the next', () => {
    const source = [
      'persona A {',
      '  role: "a"',
      'persona B {',
      '  role: "b"',
      'persona C {',
      '  role: "c"',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(declarations(statements)).toEqual([
      'PersonaDeclaration A',
      'PersonaDeclaration B',
      'PersonaDeclaration C',
    ]);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_002', '3:1'],
      ['E_PARSE_002', '5:1'],
    ]);
  });

  it('an indented file is cut at the indentation of its top level', () => {
    const source = [
      '    persona A {',
      '      constraints {',
      '        "x"',
      '    persona B {',
      '      role: "b"',
      '    }',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(declarations(statements)).toEqual([
      'PersonaDeclaration A',
      'PersonaDeclaration B',
    ]);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_002', '4:5'],
    ]);
  });

  it('an unclosed `(` in a header does not carry recovery past the next declaration', () => {
    const source = [
      'persona A extends ( {',
      '  role: "a"',
      '}',
      'persona B {',
      '  role: "b"',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(declarations(statements)).toEqual(['PersonaDeclaration B']);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_PARSE_001']);
    expect(diagnostics.some((d) => CASCADE.test(d.message))).toBe(false);
  });

  it('a malformed header is skipped to its own `}`, not to a nested block’s', () => {
    const source = [
      'persona {',
      '  constraints {',
      '    "x"',
      '  }',
      '  role: "a"',
      '}',
      'persona B {',
      '  role: "b"',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(declarations(statements)).toEqual(['PersonaDeclaration B']);
    expect(diagnostics.map((d) => [d.code, d.at])).toEqual([
      ['E_PARSE_001', '1:9'],
    ]);
  });
});

describe('a balanced file is never cut', () => {
  it('an unindented module body keeps its declarations', () => {
    const source = [
      'module M {',
      'persona X {',
      'intent: "x"',
      '}',
      'persona Y {',
      'intent: "y"',
      '}',
      '}',
    ].join('\n');
    const { statements, diagnostics } = parsed(source);
    expect(diagnostics).toEqual([]);
    expect(declarations(statements)).toEqual(['ModuleDeclaration M']);
    expect(
      (statements[0] as AST.ModuleDeclaration).body.map((s) => s.kind)
    ).toEqual(['PersonaDeclaration', 'PersonaDeclaration']);
  });

  it('a truncated file keeps the declaration it cut, reported once', () => {
    const source = 'persona A {\n  role: "a"\n  constraints {\n    "x"\n';
    const { statements, diagnostics } = parsed(source);
    expect(declarations(statements)).toEqual(['PersonaDeclaration A']);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_PARSE_002']);
  });
});
