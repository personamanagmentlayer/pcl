/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-039 — five forms that compiled clean and meant nothing are refused
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured before this change (probe, 2026-12-07): `@deprecated persona A`,
 * `persona A<T>`, `persona Outer { persona Inner { } }`, `backup: #A` and
 * `skills { @lib::review }` all compiled — no error, and for `#A` an
 * "unread property" warning — and no target and no runtime read any of them.
 * A misspelt hook placed before a member (`@onActivte(notify)`) compiled
 * clean and vanished; a top-level `@review "x"` lost its command.
 *
 * Each refusal is asserted with its code, its position and its first line, in
 * every position the grammar can reach it. Decorators and type parameters are
 * the analyzer's (the parser keeps the node so the span is exact); a nested
 * persona, `#Name` and `@lib::x` are the parser's, which drops them.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { compileDiagnostics } from '../helpers/diagnostics';

const A = 'persona A { intent: "a" }\n';
const decorator = (name: string) =>
  `\`@${name}\` is not part of PCL: a declaration carries no annotations`;

describe('E_SEMANTIC_124 — a decorator, wherever it is written', () => {
  it.each([
    [
      'on a persona',
      '@deprecated("x") persona P { intent: "p" }',
      'deprecated',
      '1:1',
    ],
    ['on a team', `${A}@foo team T { members: [A] }`, 'foo', '2:1'],
    ['on a workflow', `${A}@foo workflow W { steps: A }`, 'foo', '2:1'],
    ['on a skill', '@foo skill S { instructions: "x" }', 'foo', '1:1'],
    ['on a type alias', '@foo type X = String', 'foo', '1:1'],
    ['on an interface', '@foo interface I { intent: String }', 'foo', '1:1'],
    ['on an enum', '@foo enum E { A }', 'foo', '1:1'],
    [
      'on a capability',
      '@foo capability C { input { q: String } output { r: String } }',
      'foo',
      '1:1',
    ],
    [
      'on a persona property',
      'persona P { @secret intent: "p" }',
      'secret',
      '1:13',
    ],
    [
      'on a team property',
      `${A}team T { members: [A]\n @foo strategy: "x" }`,
      'foo',
      '3:2',
    ],
    [
      'on a workflow property',
      `${A}workflow W { steps: A\n @foo version: "1" }`,
      'foo',
      '3:2',
    ],
  ])('%s', (_where, source, name, at) => {
    const { parse, analyze } = compileDiagnostics(source);
    expect(parse).toEqual([]);
    expect(analyze.filter((d) => d.code === 'E_SEMANTIC_124')).toEqual([
      { code: 'E_SEMANTIC_124', at, message: decorator(name) },
    ]);
  });

  it('on a fn, and on its parameter — one code, where 065 was', () => {
    const { parse, analyze } = compileDiagnostics(
      '@x fn f(@y q: String) -> { r: String }'
    );
    expect(parse).toEqual([]);
    expect(analyze.filter((d) => d.code === 'E_SEMANTIC_124')).toEqual([
      { code: 'E_SEMANTIC_124', at: '1:1', message: decorator('x') },
      { code: 'E_SEMANTIC_124', at: '1:9', message: decorator('y') },
    ]);
    expect(analyze.map((d) => d.code)).not.toContain('E_SEMANTIC_065');
  });

  it.each([
    ['before "}"', 'persona P { intent: "p"\n @foo }', '2:2'],
    [
      'before skills { }',
      'persona P { intent: "p"\n @foo skills { "a" } }',
      '2:2',
    ],
    ['before members: [ ]', `${A}team T { @foo members: [A] }`, '2:10'],
    ['before workflow steps:', `${A}workflow W { @foo steps: A }`, '2:14'],
    ['before export', '@foo export persona P { intent: "p" }', '1:1'],
    ['before import', '@foo import { X } from "./x.pcl"', '1:1'],
  ])(
    'that nothing carries is refused by the parser, in the same words: %s',
    (_where, source, at) => {
      expect(compileDiagnostics(source).parse).toEqual([
        { code: 'E_SEMANTIC_124', at, message: decorator('foo') },
      ]);
    }
  );
});

describe('S2 — a misspelt hook is no longer swallowed as a decorator', () => {
  it('before a member: compiled clean and vanished, now refused with the hook named', () => {
    const { parse, analyze } = compileDiagnostics(
      'persona P {\n  @onActivte(notify)\n  intent: "p"\n}'
    );
    expect(parse).toEqual([]);
    expect(analyze).toEqual([
      { code: 'E_SEMANTIC_124', at: '2:3', message: decorator('onActivte') },
    ]);
  });

  it('carries the "did you mean" in the full message', () => {
    // compileDiagnostics keeps the first line; the suggestion is the rest.
    const parsed = parse('persona P {\n  @onActivte(notify)\n  intent: "p"\n}');
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors[0]!.message).toContain(
      'did you mean @onActivate(...)?'
    );
  });

  it('last in the body: was "Expected property name", now the same refusal', () => {
    expect(
      compileDiagnostics('persona P {\n  intent: "p"\n  @onActivte(notify)\n}')
        .parse
    ).toEqual([
      { code: 'E_SEMANTIC_124', at: '3:3', message: decorator('onActivte') },
    ]);
  });

  it('leaves a correctly spelt hook a hook', () => {
    const { parse, analyze } = compileDiagnostics(
      'capability Notify { input { c: String } output { ok: Bool } }\npersona P {\n  @onActivate(Notify)\n  intent: "p"\n}'
    );
    expect(parse).toEqual([]);
    expect(analyze.map((d) => d.code)).not.toContain('E_SEMANTIC_124');
  });
});

describe('S1 — a top-level @command is never eaten as a decorator', () => {
  it('reports `@help` as a command in a file (E_SEMANTIC_026)', () => {
    const { parse, analyze } = compileDiagnostics(`${A}@help`);
    expect(parse).toEqual([]);
    expect(analyze.map((d) => d.code)).toEqual(['E_SEMANTIC_026']);
  });

  it('reads `@review "x"` as a command, and says what is wrong with it', () => {
    // It was a decorator attempt followed by a bare string: the command
    // vanished, and only E_SEMANTIC_063 on the string remained.
    const { parse } = compileDiagnostics(`${A}@review "x"`);
    expect(parse.map((d) => d.code)).toEqual(['E_PARSE_015']);
    expect(parse[0]!.message).toContain('Unknown command "review"');
  });

  it('still reads `@x` before a declaration as a decorator — and refuses it', () => {
    const { analyze } = compileDiagnostics(
      '@review("x")\npersona P { intent: "p" }'
    );
    expect(analyze).toEqual([
      { code: 'E_SEMANTIC_124', at: '1:1', message: decorator('review') },
    ]);
  });
});

describe('E_SEMANTIC_125 — type parameters outside a type alias', () => {
  const params = (what: string) =>
    `${what} has no type parameters: nothing instantiates them`;

  it.each([
    ['a persona', 'persona P<T> { intent: "p" }', '1:11', 'a persona'],
    ['a team', `${A}team T<X> { members: [A] }`, '2:8', 'a team'],
    ['a workflow', `${A}workflow W<X> { steps: A }`, '2:12', 'a workflow'],
    ['a skill', 'skill S<X> { instructions: "x" }', '1:9', 'a skill'],
    [
      'an interface',
      'interface I<T> { intent: String }',
      '1:13',
      'an interface',
    ],
    [
      'a fn (was E_SEMANTIC_065)',
      'fn f<T>(q: String) -> { r: String }',
      '1:6',
      'a fn',
    ],
    [
      'a persona fn',
      'persona P { intent: "p"\n fn f<T>(q: String) -> { r: String } }',
      '2:7',
      'a fn',
    ],
  ])('on %s', (_what, source, at, what) => {
    const { parse, analyze } = compileDiagnostics(source);
    expect(parse).toEqual([]);
    expect(analyze.filter((d) => d.code === 'E_SEMANTIC_125')).toEqual([
      { code: 'E_SEMANTIC_125', at, message: params(what) },
    ]);
  });

  it.each([
    [
      'extends',
      `${A}persona P extends A<String> { intent: "p" }`,
      '2:19',
      'A',
      'String',
    ],
    [
      'implements',
      'interface I { intent: String }\npersona P implements I<X> { intent: "p" }',
      '2:22',
      'I',
      'X',
    ],
    [
      'requires',
      'skill S { instructions: "x" }\npersona P requires(S<Int>) { intent: "p" }',
      '2:20',
      'S',
      'Int',
    ],
    [
      'an interface extends',
      'interface J { a: String }\ninterface I extends J<Int> { a: String }',
      '2:21',
      'J',
      'Int',
    ],
    [
      'capabilities: [ ]',
      'capability C { input { q: String } output { r: String } }\npersona P { intent: "p"\n capabilities: [C<String>] }',
      '3:17',
      'C',
      'String',
    ],
    [
      'fuse: judge( )',
      `${A}persona P { intent: "p"\n providers { anthropic  openai  fuse: judge(A<X>) } }`,
      '3:45',
      'A',
      'X',
    ],
  ])('type arguments on %s', (_where, source, at, name, written) => {
    const { parse, analyze } = compileDiagnostics(source);
    expect(parse).toEqual([]);
    expect(analyze.filter((d) => d.code === 'E_SEMANTIC_125')).toEqual([
      {
        code: 'E_SEMANTIC_125',
        at,
        message: `'${name}' is not generic — remove <${written}>`,
      },
    ]);
  });

  it('leaves the generic type alias, the one generic form, alone', () => {
    const { parse, analyze } = compileDiagnostics(
      'type Box<T> = { item: T }\ntype Named = Box<String>\npersona P { intent: "p" }'
    );
    expect(parse).toEqual([]);
    expect(analyze).toEqual([]);
  });
});

describe('E_SEMANTIC_126 — a persona inside a persona', () => {
  it('is refused at its declaration, naming both personas', () => {
    expect(
      compileDiagnostics(
        'persona Outer {\n  intent: "o"\n  persona Inner { intent: "i" }\n}'
      )
    ).toEqual({
      parse: [
        {
          code: 'E_SEMANTIC_126',
          at: '3:3',
          message:
            'a persona cannot be declared inside another persona (persona Inner inside persona Outer)',
        },
      ],
      analyze: [],
    });
  });

  it('is refused even when its body is broken — nothing inside it reaches the analyzer', () => {
    // `tone: banana` and `frobnicate: 3` inside a nested persona compiled
    // clean: the analyzer never looked inside one.
    const { parse } = compileDiagnostics(
      'persona Outer { intent: "o"\n persona Inner { tone: banana\n frobnicate: 3 } }'
    );
    expect(parse.map((d) => d.code)).toEqual(['E_SEMANTIC_126']);
  });

  it('keeps a persona in a module, which is a declaration and not a member', () => {
    const { parse, analyze } = compileDiagnostics(
      'module m { persona P { intent: "p" } }'
    );
    expect(parse).toEqual([]);
    expect(analyze).toEqual([]);
  });
});

describe('E_SEMANTIC_127 — #Name, one refusal in every position', () => {
  const literal = (name: string) =>
    `\`#${name}\`: a persona is referenced by its bare name — write ${name}`;

  it.each([
    [
      'a property value (was E_SEMANTIC_021, "not read")',
      `${A}persona B { intent: "b"\n backup: #A }`,
      '3:10',
    ],
    [
      'team members (was "Expected identifier")',
      `${A}team T { members: [#A] }`,
      '2:20',
    ],
    [
      'workflow steps (was "Expected identifier")',
      `${A}workflow W { steps: #A }`,
      '2:21',
    ],
    [
      'escalate( ) (was "Expected identifier")',
      `${A}persona B { intent: "b" }\nworkflow W { steps: A\n on_failure: escalate(#A) }`,
      '4:23',
    ],
  ])('%s', (_where, source, at) => {
    expect(compileDiagnostics(source).parse).toEqual([
      { code: 'E_SEMANTIC_127', at, message: literal('A') },
    ]);
  });

  it('does not take a shell-style comment for a persona literal', () => {
    const { parse } = compileDiagnostics('# a note\npersona P { intent: "p" }');
    expect(parse).toHaveLength(1);
    expect(parse[0]!.code).not.toBe('E_SEMANTIC_127');
    expect(parse[0]!.message).toContain('`#` does not open a comment in PCL');
  });
});

describe('E_SEMANTIC_128 — skills { @lib::x }', () => {
  it('is refused at the reference, and the prose items beside it are kept', () => {
    expect(
      compileDiagnostics(
        'persona P { intent: "p"\n skills { @lib::review, "write tests" } }'
      )
    ).toEqual({
      parse: [
        {
          code: 'E_SEMANTIC_128',
          at: '2:11',
          message: '`@lib::review` names a skill nothing resolves',
        },
      ],
      analyze: [],
    });
  });
});
