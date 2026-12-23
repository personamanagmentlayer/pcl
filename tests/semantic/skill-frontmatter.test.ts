/**
 * `frontmatter: { … }` — the SKILL.md fields a `.pcl` skill carries for
 * `pcl skill export` and the document targets, and never applies.
 *
 * Plain data over a closed vocabulary: every refusal is asserted by code and
 * span, in the `.pcl` spelling (the analyzer) and in the document spelling
 * (the JSON/YAML reader), which share one reading
 * (`src/compose/skill-frontmatter.ts`).
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { parseSource } from '../../src/loader';
import { format } from '../../src/formatter';
import { KEYWORDS, RESERVED } from '../../src/lexer';
import { isBareKey } from '../../src/compose/skill-frontmatter';
import { ErrorCode, type PCLError } from '../../src/types';
import { fragmentFromDeclaration } from '../../src/runtime/persona-config';
import type * as AST from '../../src/ast';

function errorsOf(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [...analysis.value.errors];
}

/** `skill S` whose frontmatter value starts on line 4, column 16. */
const skill = (value: string): string =>
  `skill S {\n  description: "d"\n  instructions: "do"\n  frontmatter: ${value}\n}\n`;

const at = (error: PCLError): [number, number] => [
  error.span!.start.line,
  error.span!.start.column,
];

const FULL = `{
    name: "s"
    version: "1.2.0"
    complexity: "expert"
    conflicts: ["other"]
    compatibility: "Node 22+"
    author: "Ada"
    license: "MIT"
    "user-invocable": false
    model: "claude-opus-5-5"
    context: "fork"
    agent: "reviewer"
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./x.sh", timeout: 30 }] }] }
    metadata: { team: "core" }
  }`;

describe('frontmatter is accepted with every SKILL.md field', () => {
  it('checks clean', () => {
    expect(errorsOf(skill(FULL))).toEqual([]);
  });

  it('is offered by nothing else: a property beside it is still refused', () => {
    const errors = errorsOf(
      `skill S {\n  instructions: "do"\n  frontmatter: { version: "1" }\n  version: "1"\n}\n`
    );
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY, [4, 3]],
    ]);
  });
});

describe('frontmatter refusals, by code and span', () => {
  it.each([
    [
      'an unknown key',
      '{ version: "1", rating: "5" }',
      ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY,
      [4, 32],
      'frontmatter declares "rating", which no SKILL.md field is',
    ],
    [
      'a version that is a number',
      '{ version: 3 }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      'frontmatter "version" must be a string',
    ],
    [
      'a complexity outside its four levels',
      '{ complexity: "hard" }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      'frontmatter "complexity" is "hard", not one of beginner, intermediate, advanced, expert',
    ],
    [
      'a context other than fork',
      '{ context: "spawn" }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      'not one of fork',
    ],
    [
      'user-invocable written as text',
      '{ "user-invocable": "false" }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      '"user-invocable" must be true or false',
    ],
    [
      'conflicts that are not a list of names',
      '{ conflicts: "other" }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      '"conflicts" must be a list of skill names',
    ],
    [
      'hooks that are not a mapping',
      '{ hooks: ["x"] }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      '"hooks" must be a mapping',
    ],
    [
      'metadata holding a number',
      '{ metadata: { count: 3 } }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      'metadata "count" must be a string',
    ],
    [
      'metadata named like a field of its own',
      '{ metadata: { version: "2" } }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 18],
      'names a field of its own',
    ],
    [
      'a name in place of a value',
      '{ version: current }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 27],
      'Identifier is not a literal',
    ],
    [
      'a type in place of a value',
      '{ version: Version }',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 3],
      'declares frontmatter without a value',
    ],
    [
      'a mapping that is not one',
      '"1.0.0"',
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      [4, 16],
      'frontmatter must be a mapping',
    ],
  ] as const)('%s', (_what, value, code, position, message) => {
    const errors = errorsOf(skill(value));
    expect(errors.map((e) => e.code)).toEqual([code]);
    expect(at(errors[0]!)).toEqual(position);
    expect(errors[0]!.message).toContain(message);
  });

  it('refuses frontmatter written twice', () => {
    const errors = errorsOf(
      `skill S {\n  instructions: "do"\n  frontmatter: { version: "1" }\n  frontmatter: { license: "MIT" }\n}\n`
    );
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_DUPLICATE_DECLARATION, [4, 3]],
    ]);
  });
});

describe('the document spelling is held to the same reading', () => {
  const read = (frontmatter: unknown) => {
    const result = parseSource(
      JSON.stringify({ skills: { S: { instructions: 'x', frontmatter } } }),
      { format: 'json' }
    );
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    return result.value;
  };

  it('reads a full frontmatter into the node the parser builds', () => {
    const value = read({ version: '1.0.0', 'user-invocable': false });
    expect(value.errors).toEqual([]);
    const skillDecl = value.program.statements[0] as AST.SkillDeclaration;
    const property = skillDecl.body.members.find(
      (m) => m.kind === 'PropertyDeclaration' && m.name.name === 'frontmatter'
    ) as AST.PropertyDeclaration;
    expect(property.initializer?.kind).toBe('ObjectExpression');
  });

  it.each([
    ['an unknown key', { rating: '5' }, ErrorCode.PARSE_UNKNOWN_FIELD],
    ['a wrong type', { version: 3 }, ErrorCode.PARSE_INVALID_FIELD_TYPE],
    [
      'text for a boolean',
      { 'user-invocable': 'false' },
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ],
  ])('refuses %s', (_what, frontmatter, code) => {
    expect(read(frontmatter).errors.map((e) => e.code)).toEqual([code]);
  });
});

describe('a key is spelled bare exactly when the parser reads it bare', () => {
  // The writer and the document reader decide by `isBareKey`; the parser is
  // the authority. Every keyword and reserved word is checked against it.
  it.each([...KEYWORDS, ...RESERVED, 'version', 'PreToolUse', 'x-owner'])(
    '%s',
    (key) => {
      const parsed = parse(skill(`{ ${key}: "x" }`));
      const read =
        parsed.ok && parsed.value.errors.length === 0
          ? (
              (parsed.value.program.statements[0] as AST.SkillDeclaration).body
                .members[2] as AST.PropertyDeclaration
            ).initializer
          : null;
      const bare =
        read?.kind === 'ObjectExpression' &&
        read.properties[0]?.kind === 'ObjectKeyValueProperty' &&
        read.properties[0].key.kind === 'Identifier' &&
        read.properties[0].key.name === key;
      expect(isBareKey(key)).toBe(bare);
    }
  );
});

describe('pcl fmt keeps frontmatter', () => {
  it('formats to a file that still checks, and formats it again to itself', () => {
    const once = format(skill(FULL));
    expect(errorsOf(once)).toEqual([]);
    expect(format(once)).toBe(once);
    expect(once).toContain('"user-invocable": false');
  });
});

describe('carried, never applied — and said so (ADR-053 D4)', () => {
  function diagnosticsOf(source: string): {
    errors: PCLError[];
    warnings: PCLError[];
  } {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return {
      errors: [...analysis.value.errors],
      warnings: [...analysis.value.warnings],
    };
  }

  it('warns, on the property, for each key that changes how Claude Code runs a skill', () => {
    const { errors, warnings } = diagnosticsOf(
      skill(
        '{ model: "m", context: "fork", agent: "a", conflicts: ["x"], version: "1" }'
      )
    );
    expect(errors).toEqual([]);
    expect(
      warnings
        .filter((w) => w.code === ErrorCode.SEMANTIC_SKILL_SOURCE_NOT_APPLIED)
        .map((w) => [w.message.split('\n')[0], at(w)])
    ).toEqual(
      ['model', 'context', 'agent', 'conflicts'].map((key) => [
        `skill S: frontmatter "${key}" is carried for pcl skill export and not applied`,
        [4, 3],
      ])
    );
  });

  const HOOKED = `${skill('{ hooks: { PreToolUse: [] } }')}persona P requires(S) {\n  intent: "p"\n}\n`;

  it('declares a skill with hooks, and refuses composing it (E_SEMANTIC_167)', () => {
    expect(
      diagnosticsOf(skill('{ hooks: { PreToolUse: [] } }')).errors
    ).toEqual([]);
    const { errors } = diagnosticsOf(HOOKED);
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID, [6, 20]],
    ]);
    expect(errors[0]!.message).toContain(
      'whose frontmatter declares hooks, which PCL never runs'
    );
  });

  it('refuses it at load too, for a program nobody analysed', () => {
    const parsed = parse(HOOKED);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const decl = parsed.value.program.statements[0] as AST.SkillDeclaration;
    expect(() => fragmentFromDeclaration(decl, 'S')).toThrow(
      /declares hooks in its frontmatter/
    );
    const unknown = parse(skill('{ rating: "5" }'));
    if (!unknown.ok) throw new Error('parse() is expected to return Ok');
    expect(() =>
      fragmentFromDeclaration(
        unknown.value.program.statements[0] as AST.SkillDeclaration,
        'S'
      )
    ).toThrow(/frontmatter PCL cannot read: frontmatter declares "rating"/);
  });
});
