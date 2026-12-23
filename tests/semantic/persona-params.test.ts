/**
 * ADR-043 — the analyzer's refusals of persona parameters, each asserted by
 * code **and** position, read off `value.errors` (`analyze()` returns Ok with
 * diagnostics).
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ENUMS = `enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
enum Style { Calm = "formal", Loud = "loud" }
`;
/** Lines the enums take: positions below are written relative to the body. */
const ENUM_LINES = 4;

interface Found {
  readonly code: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

function diagnostics(body: string): Found[] {
  const parsed = parse(ENUMS + body);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const found: Found[] = parsed.value.errors.map((error) => ({
    code: error.code,
    line: (error.span?.start.line ?? 0) - ENUM_LINES,
    column: error.span?.start.column ?? 0,
    message: error.message,
  }));
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  for (const error of analysis.value.errors) {
    found.push({
      code: error.code,
      line: (error.span?.start.line ?? 0) - ENUM_LINES,
      column: error.span?.start.column ?? 0,
      message: error.message,
    });
  }
  // A `fn` names a file in the project; none exists in a unit test.
  return found.filter((entry) => entry.code !== 'E_SEMANTIC_061');
}

const codes = (body: string): string[] =>
  diagnostics(body).map((entry) => entry.code);

describe('a parameter declared as ADR-043 D1 states it', () => {
  it('compiles clean, read in intent through a template', () => {
    expect(
      codes(`persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  intent: \`Review \${language} code with \${rigor}\`
}`)
    ).toEqual([]);
  });

  it('is fixed by a descendant with a member of its enum', () => {
    expect(
      codes(`persona R { param language: Language = Language.Go
  intent: \`\${language}\` }
persona Py extends R { const language = Language.Python }
persona Java extends R { override const language = Language.TypeScript }`)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_149: a parameter chooses among an enum', () => {
  it.each([
    ['String', 'String'],
    ['Int', 'Int'],
    ['Boolean', 'Boolean'],
  ])('refuses %s at the type', (_, type) => {
    expect(
      diagnostics(`persona R { param x: ${type}
 intent: \`\${x}\` }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_149', line: 1, column: 22 }),
    ]);
  });

  it('refuses a literal union where the parser sees it', () => {
    expect(
      diagnostics(`persona R { param x: "a" | "b"
 intent: \`\${x}\` }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_149', line: 1, column: 22 }),
    ]);
  });

  it('refuses a persona named as the type', () => {
    expect(
      codes(`persona Other { intent: "o" }
persona R { param x: Other
 intent: \`\${x}\` }`)
    ).toEqual(['E_SEMANTIC_149']);
  });

  it('names nothing: E_TYPE_002, once', () => {
    expect(
      codes(`persona R { param x: Nope
 intent: \`\${x}\` }`)
    ).toEqual(['E_TYPE_002']);
  });
});

describe('E_SEMANTIC_150: a runtime choice changes what a persona says, never what it may do', () => {
  it.each([
    ['description', 'description: x', 3, 15],
    ['max_tokens', 'max_tokens: x', 3, 14],
    ['temperature', 'temperature: x', 3, 15],
    ['provider', 'provider: x', 3, 12],
    ['tier', 'tier: x', 3, 8],
    ['context', 'context: x', 3, 11],
    ['metadata', 'metadata: { lang: x }', 3, 20],
    ['an ARAL section', 'audit: { auditability: { audit_level: x } }', 3, 40],
    ['a constraint', 'constraints { `never ${x}` }', 3, 25],
  ])('refuses a read in %s', (_, member, line, column) => {
    expect(
      diagnostics(`persona R { param x: Language = Language.Go
 intent: \`\${x}\`
 ${member} }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_150', line, column }),
    ]);
  });

  it('reads no parameter where a position names a declaration', () => {
    // `tools:` names capabilities: `x` there is a name to resolve, never a
    // value, so no parameter is read — it is an unknown name, once.
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: \`\${x}\`
 tools: [x] }`)
    ).toEqual(['E_TYPE_002']);
  });

  it('reads no parameter where a closed vocabulary reads a word: risk', () => {
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: \`\${x}\`
 risk: x }`)
    ).toEqual(['E_SEMANTIC_090']);
  });

  it('is visible in its persona only: a file constant, a skill, a router topic', () => {
    expect(
      codes(`const C = x
persona R { param x: Language = Language.Go
 intent: \`\${x} \${C}\` }`)
    ).toEqual(['E_TYPE_002']);
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: \`\${x}\` }
skill S { description: "s"
 instructions: \`use \${x}\` }`)
    ).toEqual(['E_TYPE_002']);
    // A router topic is a word of the request's vocabulary: `x` is the text
    // "x", never the persona's parameter.
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: \`\${x}\` }
persona Q { intent: "q" }
router D { rules: [ { topic: x, route: R }, { topic: "b", route: Q } ]
 fallback: R }`)
    ).toEqual([]);
  });

  it('a refused read is one diagnostic: not also E_SEMANTIC_064', () => {
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: "r"
 description: x }`)
    ).toEqual(['E_SEMANTIC_150']);
    expect(
      codes(`persona R { param x: Language = Language.Go
 intent: "r"
 constraints { \`never \${x}\` } }`)
    ).toEqual(['E_SEMANTIC_150']);
  });

  it('follows a persona constant that reads the parameter', () => {
    const found = diagnostics(`persona R { param x: Language = Language.Go
 const c = \`lang \${x}\`
 intent: c
 description: c }`);
    expect(found).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_150', line: 4, column: 15 }),
    ]);
    expect(found[0]!.message).toContain("through constant 'c'");
  });

  it('refuses a redefinition that makes an inherited setting read one', () => {
    expect(
      codes(`persona P { const label = "plain"
 intent: "x"
 description: label }
persona C extends P { param x: Language = Language.Go
 override const label = \`\${x}\`
 intent: \`\${x}\` }`)
    ).toEqual(['E_SEMANTIC_150']);
  });
});

describe('E_SEMANTIC_151: variants are bounded', () => {
  it('refuses a product beyond 64, naming it', () => {
    const found = diagnostics(`enum A { a1, a2, a3 }
enum B { b1, b2 }
enum C { c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12 }
persona R { param a: A
 param b: B
 param c: C
 intent: \`\${a} \${b} \${c}\` }`);
    expect(found).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_151', line: 4, column: 9 }),
    ]);
    expect(found[0]!.message).toContain('A (3) × B (2) × C (12) = 72');
  });

  it('does not count a function parameter', () => {
    expect(
      codes(`enum Big { b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16, b17, b18, b19, b20, b21, b22, b23, b24, b25, b26, b27, b28, b29, b30, b31, b32, b33, b34, b35, b36, b37, b38, b39, b40, b41, b42, b43, b44, b45, b46, b47, b48, b49, b50, b51, b52, b53, b54, b55, b56, b57, b58, b59, b60, b61, b62, b63, b64, b65 }
persona R { param big: Big
 intent: "x"
 fn f(q: String, big: Big = big) -> { ok: Bool } }`)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_152: a parameter is one name, one enum, one optional member, in a persona', () => {
  it.each([
    [
      'a team',
      'persona A { intent: "a" }\nteam T { param x: Language\n members: [A] }',
      6,
      10,
    ],
    [
      'a workflow',
      'persona A { intent: "a" }\nworkflow W { param x: Language\n steps: A }',
      6,
      14,
    ],
    ['a skill', 'skill S { param x: Language\n description: "s" }', 5, 11],
    ['an interface', 'interface I { param x: Language }', 5, 15],
    [
      'a router',
      'persona A { intent: "a" }\nrouter Rt { param x: Language\n rules: [{ topic: "t", route: A }]\n fallback: B }\npersona B { intent: "b" }',
      6,
      13,
    ],
    ['the top level', 'param x: Language', 5, 1],
    ['a module', 'module M { param x: Language }', 5, 12],
  ])('refuses one in %s', (_, body, line, column) => {
    expect(diagnostics(body)).toEqual([
      expect.objectContaining({
        code: 'E_SEMANTIC_152',
        line: line - ENUM_LINES,
        column,
      }),
    ]);
  });

  it.each([
    ['several names', 'param a, b: Language', 'E_SEMANTIC_152'],
    ['no type', 'param a', 'E_SEMANTIC_152'],
    ['a string default', 'param a: Language = "Python"', 'E_SEMANTIC_152'],
    ['a reserved word', 'param tone: Style = Style.Calm', 'E_SEMANTIC_152'],
  ])('refuses %s', (_, member, code) => {
    expect(codes(`persona R { ${member}\n intent: "x" }`)).toContain(code);
  });

  it('refuses override param, and the redeclaration with it', () => {
    expect(
      codes(`persona P { param a: Language = Language.Go
 intent: \`\${a}\` }
persona C extends P { override param a: Language }`)
    ).toEqual(['E_SEMANTIC_152', 'E_SEMANTIC_104']);
  });
});

describe('E_SEMANTIC_153: an argument binds a parameter with a member of its enum', () => {
  const REVIEWER = `persona Reviewer {
 param language: Language = Language.TypeScript
 param rigor: Rigor = Rigor.Quick
 intent: \`Review \${language} code with \${rigor}\` }
`;

  it('accepts members and an input field of the same enum', () => {
    expect(
      codes(`${REVIEWER}workflow Review {
 input: { code: String, language: Language }
 steps: Reviewer(language: input.language, rigor: Rigor.Audit) }`)
    ).toEqual([]);
  });

  it.each([
    ['a string', 'Reviewer(language: "Python")'],
    ['another enum', 'Reviewer(language: Rigor.Audit)'],
    ['an unknown parameter', 'Reviewer(lang: Language.Go)'],
    ['a parameter twice', 'Reviewer(rigor: Rigor.Audit, rigor: Rigor.Quick)'],
    ['an input without a type', 'Reviewer(language: input.language)'],
  ])('refuses %s', (_, step) => {
    expect(codes(`${REVIEWER}workflow Review { steps: ${step} }`)).toContain(
      'E_SEMANTIC_153'
    );
  });

  it('refuses input.field of another type', () => {
    expect(
      codes(`${REVIEWER}workflow Review {
 input: { language: String }
 steps: Reviewer(language: input.language) }`)
    ).toEqual(['E_SEMANTIC_153']);
  });

  it('refuses binding a parameter a descendant fixed', () => {
    expect(
      codes(`${REVIEWER}persona Py extends Reviewer { const language = Language.Python }
workflow Review { steps: Py(language: Language.Go) }`)
    ).toEqual(['E_SEMANTIC_153']);
  });

  it('refuses a member the enum does not have: E_TYPE_004', () => {
    expect(
      codes(
        `${REVIEWER}workflow Review { steps: Reviewer(language: Language.Rust) }`
      )
    ).toEqual(['E_TYPE_004']);
  });

  it.each([
    [
      'naming no parameter',
      'fn search(query: String, region: Region = nope) -> { hits: Array<String> }',
    ],
    [
      'typed with another enum',
      'fn search(query: String, region: Language = region) -> { hits: Array<String> }',
    ],
    [
      'typed String',
      'fn search(query: String, region: String = region) -> { hits: Array<String> }',
    ],
    [
      'optional',
      'fn search(query: String, region?: Region = region) -> { hits: Array<String> }',
    ],
  ])('refuses a bound argument %s', (_, fn) => {
    expect(
      codes(`persona R { param region: Region = Region.Eu
 intent: "x"
 ${fn} }`)
    ).toContain('E_SEMANTIC_153');
  });

  it('refuses a bound argument of a governed type', () => {
    const found = diagnostics(`persona R { param region: Region = Region.Eu
 intent: "x"
 fn write(path: Path<write> = region) -> { ok: Bool } }`);
    expect(
      found.find((entry) => entry.code === 'E_SEMANTIC_153')?.message
    ).toContain('a governed argument is decided by the access policy');
  });

  it('refuses a bound argument in a fn outside a persona', () => {
    expect(
      codes(`fn search(query: String, region: Region = region) -> { hits: Array<String> }
persona R { param region: Region = Region.Eu
 intent: "x"
 capabilities: [search] }`)
    ).toEqual(['E_SEMANTIC_153']);
  });

  it('refuses a team member whose parameter has no default', () => {
    expect(
      diagnostics(`persona R { param rigor: Rigor
 intent: \`\${rigor}\` }
team T { members: [R] }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_153', line: 3, column: 20 }),
    ]);
  });
});

describe('the codes ADR-043 extends', () => {
  it('E_SEMANTIC_064: a parameter nothing reads', () => {
    expect(
      diagnostics(`persona R { param a: Language
 intent: "x" }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_064', line: 1, column: 19 }),
    ]);
  });

  it('E_SEMANTIC_064 spares an exported persona and a parameter a descendant reads', () => {
    expect(
      codes(`export persona R { param a: Language\n intent: "x" }`)
    ).toEqual([]);
    expect(
      codes(`persona R { param a: Language = Language.Go\n intent: "x" }
persona C extends R { intent: \`\${a}\` }`)
    ).toEqual([]);
  });

  it('E_SEMANTIC_104: a parameter and a constant of one name', () => {
    expect(
      codes(
        `persona R { param a: Language\n const a = "x"\n intent: \`\${a}\` }`
      )
    ).toEqual(['E_SEMANTIC_104']);
  });

  it('E_SEMANTIC_104: a descendant redeclaring an inherited parameter or constant', () => {
    expect(
      codes(`persona P { param a: Language = Language.Go\n intent: \`\${a}\` }
persona C extends P { param a: Language }`)
    ).toEqual(['E_SEMANTIC_104']);
    expect(
      codes(`persona P { const a = "x"\n intent: a }
persona C extends P { param a: Language = Language.Go }`)
    ).toEqual(['E_SEMANTIC_104']);
  });

  it('E_SEMANTIC_130: a fix with another enum or a plain value', () => {
    for (const value of ['Rigor.Quick', '"Python"']) {
      expect(
        codes(`persona P { param a: Language = Language.Go\n intent: \`\${a}\` }
persona C extends P { const a = ${value} }`)
      ).toEqual(['E_SEMANTIC_130']);
    }
  });

  it('E_TYPE_001: a default from another enum; E_TYPE_004: a missing member', () => {
    expect(
      codes(`persona R { param a: Language = Rigor.Quick\n intent: \`\${a}\` }`)
    ).toEqual(['E_TYPE_001']);
    expect(
      codes(
        `persona R { param a: Language = Language.Rust\n intent: \`\${a}\` }`
      )
    ).toEqual(['E_TYPE_004']);
  });

  it('E_SEMANTIC_133: override before a constant that fixes nothing', () => {
    expect(
      codes(`persona R { override const a = Language.Go\n intent: \`\${a}\` }`)
    ).toEqual(['E_SEMANTIC_133']);
  });

  it('E_SEMANTIC_043: a workflow input no value can be checked against', () => {
    for (const input of ['A', '{ who: A }', 'Array<A>']) {
      expect(
        codes(`persona A { intent: "a" }
workflow W { input: ${input}\n steps: A }`)
      ).toEqual(['E_SEMANTIC_043']);
    }
  });

  it('E_SEMANTIC_043: a workflow output no value can be checked against, as Runtime.load refuses it', () => {
    for (const output of ['A', '{ who: A }', 'Array<A>']) {
      const found = diagnostics(`persona A { intent: "a" }
workflow W { input: String\n output: ${output}\n steps: A }`);
      expect(found.map((entry) => entry.code)).toEqual(['E_SEMANTIC_043']);
      // On the output's type, naming the output — not the input.
      expect(found[0]!.line).toBe(3);
      expect(found[0]!.column).toBe(10);
      expect(found[0]!.message).toContain('Workflow W returns output');
    }
    // A checkable output is not refused.
    for (const output of ['String', 'Array<String>', '{ who: String }']) {
      expect(
        codes(`persona A { intent: "a" }
workflow W { input: String\n output: ${output}\n steps: A }`)
      ).toEqual([]);
    }
  });

  it('E_SEMANTIC_043 adds nothing to a method the parser refused', () => {
    expect(
      codes(`persona A { intent: "a" }
workflow W { input: { run(): String }\n steps: A }`)
    ).toEqual(['E_PARSE_003']);
  });

  it('E_SEMANTIC_043 adds nothing to a name nothing declares (E_TYPE_002)', () => {
    expect(
      codes(`persona A { intent: "a" }
workflow W { input: { x: Nope }\n steps: A }`)
    ).toEqual(['E_TYPE_002']);
  });
});

describe('each variant is held to what its literal would be (D6)', () => {
  it('refuses a member that makes a tone no tone, at the member', () => {
    const found = diagnostics(`persona R { param style: Style = Style.Calm
 intent: "x"
 tone: style }`);
    // `Loud` is declared on line 4 of the enums, column 31.
    expect(found).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_007', line: 0, column: 31 }),
    ]);
    expect(found[0]!.message).toContain(
      'Style.Loud makes the tone of R[style=Loud]'
    );
  });

  it('accepts a style parameter whose every member is a word', () => {
    expect(
      codes(`enum Warmth { Cold = "formal", Warm = "friendly" }
persona R { param warmth: Warmth = Warmth.Cold
 intent: "x"
 tone: warmth }`)
    ).toEqual([]);
  });
});

describe('ADR-072 D8: the five forms are types everywhere but where a parameter chooses', () => {
  it.each([
    'Option<Region>',
    'Map<String, Region>',
    'Set<Region>',
    'Tuple<Region, Region>',
    'Result<Region, String>',
  ])('refuses param x: %s at the type (E_SEMANTIC_149)', (type) => {
    expect(
      diagnostics(`persona R { param x: ${type}
 intent: \`\${x}\` }`)
    ).toEqual([
      expect.objectContaining({ code: 'E_SEMANTIC_149', line: 1, column: 22 }),
    ]);
  });

  it.each([
    ['Option<Region>', 52],
    ['Set<Region>', 49],
  ])(
    'refuses a bound argument typed %s: a parameter binds one member, never null nor a set',
    (type, column) => {
      expect(
        diagnostics(`persona R { param region: Region = Region.Eu
 intent: "x"
 fn search(query: String, region: ${type} = region) -> { hits: Array<String> } }`)
      ).toEqual([
        expect.objectContaining({ code: 'E_SEMANTIC_153', line: 3, column }),
      ]);
    }
  );

  it.each(['Option<Language>', 'Set<Language>'])(
    'refuses input.language: %s passed to a Language parameter',
    (type) => {
      expect(
        diagnostics(`persona Reviewer {
 param language: Language = Language.TypeScript
 intent: \`Review \${language} code\` }
workflow Review {
 input: { language: ${type} }
 steps: Reviewer(language: input.language) }`)
      ).toEqual([
        expect.objectContaining({
          code: 'E_SEMANTIC_153',
          line: 6,
          column: 28,
        }),
      ]);
    }
  );

  it('accepts the five in the other fields of a fn that binds a parameter', () => {
    expect(
      codes(`persona R { param region: Region = Region.Eu
 intent: "x"
 fn search(query: Map<String, Int>, tags: Option<Set<String>>, region: Region = region) -> { hits: Map<Region, Tuple<String, Int>> } }`)
    ).toEqual([]);
  });
});
