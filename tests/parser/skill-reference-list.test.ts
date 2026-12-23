/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-081 D1, D2 — `skills: [ … ]` parses into references; `skills { }` stays prose
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The bracket form produces only `SkillReference` items: a bare name read from
 * the source text of **contiguous** tokens (the lexer has no token for
 * `python-basics`), or a quoted reference kept as written. A bare item that is
 * no skill name is refused by the parser (E_SEMANTIC_128) with the correction
 * its shape calls for, at its exact span. The brace form is unchanged: it
 * never produces a reference.
 */

import { parse } from '../../src/parser';
import { tokenize } from '../../src/lexer';
import type * as AST from '../../src/ast';

function blocks(source: string): {
  readonly items: readonly AST.SkillItem[][];
  readonly errors: readonly {
    code: string;
    start: number;
    end: number;
    message: string;
  }[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const persona = parsed.value.program.statements.find(
    (s) => s.kind === 'PersonaDeclaration'
  ) as AST.PersonaDeclaration | undefined;
  return {
    items: (persona?.body.members ?? [])
      .filter((m): m is AST.SkillBlock => m.kind === 'SkillBlock')
      .map((block) => [...block.items]),
    errors: parsed.value.errors.map((error) => ({
      code: String(error.code),
      start: error.span?.start.offset ?? -1,
      end: error.span?.end.offset ?? -1,
      message: error.message,
    })),
  };
}

const at = (source: string, text: string, from = 0) => {
  const start = source.indexOf(text, from);
  if (start < 0) throw new Error(`"${text}" not in the source`);
  return { start, end: start + text.length };
};

describe('ADR-081 D1 — the user’s declaration parses as references', () => {
  const SOURCE = `persona PythonWebDeveloper {
  intent: "Expert Python web developer"

  skills: [
    // Layer 1: Foundation
    python-basics,
    python-typing,
    python-async,

    // Layer 2: Technical
    flask-framework,
    sqlalchemy-orm,
    pytest-testing,

    // Layer 3: Domain
    rest-api-design,
    authentication-patterns,
    data-validation
  ]
}`;

  it('reads every item as a bare SkillReference, comments between items ignored', () => {
    const { items, errors } = blocks(SOURCE);
    expect(errors).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0]!.map((item) => item.kind)).toEqual(
      Array(9).fill('SkillReference')
    );
    expect(
      items[0]!.map((item) => (item as AST.SkillReference).specifier)
    ).toEqual([
      'python-basics',
      'python-typing',
      'python-async',
      'flask-framework',
      'sqlalchemy-orm',
      'pytest-testing',
      'rest-api-design',
      'authentication-patterns',
      'data-validation',
    ]);
    expect(
      items[0]!.every((item) => (item as AST.SkillReference).quoted === false)
    ).toBe(true);
  });

  it('spans each bare name exactly over its source text', () => {
    const { items } = blocks(SOURCE);
    const first = items[0]![0]! as AST.SkillReference;
    expect([first.span.start.offset, first.span.end.offset]).toEqual(
      Object.values(at(SOURCE, 'python-basics'))
    );
  });
});

describe('ADR-081 D1 — a bare name is the source text of contiguous tokens', () => {
  it.each([
    // The lexer splits these, and the parser reads the text they cover.
    ['5g-expert', 'NUMBER_INT IDENTIFIER MINUS IDENTIFIER'],
    ['foo-in', 'IDENTIFIER MINUS KEYWORD'],
    ['null-safety', 'NULL MINUS IDENTIFIER'],
    ['persona-design', 'KEYWORD MINUS IDENTIFIER'],
    ['a', 'IDENTIFIER'],
  ])('reads %s (%s) as one name', (name, tokens) => {
    const lexed = tokenize(name);
    if (!lexed.ok) throw new Error('tokenize');
    expect(
      lexed.value
        .filter((token) => token.type !== 'EOF')
        .map((token) => token.type)
        .join(' ')
    ).toBe(tokens);
    const source = `persona P { intent: "x" skills: [${name}] }`;
    const { items, errors } = blocks(source);
    expect(errors).toEqual([]);
    expect(items[0]).toEqual([
      expect.objectContaining({
        kind: 'SkillReference',
        specifier: name,
        quoted: false,
      }),
    ]);
  });

  it('keeps a quoted item as written, quoted — the analyzer judges its form', () => {
    const source =
      'persona P { intent: "x" skills: ["python-basics", "stdlib/languages/go-expert", "./s/SKILL.md", "@acme/skills/x@1.2.0", "Python expertise"] }';
    const { items, errors } = blocks(source);
    expect(errors).toEqual([]);
    expect(
      items[0]!.map((item) => [
        item.kind,
        (item as AST.SkillReference).specifier,
        (item as AST.SkillReference).quoted,
      ])
    ).toEqual([
      ['SkillReference', 'python-basics', true],
      ['SkillReference', 'stdlib/languages/go-expert', true],
      ['SkillReference', './s/SKILL.md', true],
      ['SkillReference', '@acme/skills/x@1.2.0', true],
      ['SkillReference', 'Python expertise', true],
    ]);
  });

  it('accepts an empty list and a trailing comma', () => {
    expect(blocks('persona P { intent: "x" skills: [] }').errors).toEqual([]);
    const { items, errors } = blocks(
      'persona P { intent: "x" skills: [a, b,] }'
    );
    expect(errors).toEqual([]);
    expect(
      items[0]!.map((item) => (item as AST.SkillReference).specifier)
    ).toEqual(['a', 'b']);
  });

  it('leaves constraints: [ … ] and tags: [ … ] lists of strings', () => {
    const parsed = parse(
      'persona P { intent: "x" constraints: ["c"] tags: ["t"] }'
    );
    if (!parsed.ok) throw new Error('parse');
    expect(parsed.value.errors).toEqual([]);
    const persona = parsed.value.program
      .statements[0] as AST.PersonaDeclaration;
    expect(persona.body.members.map((m) => m.kind)).toEqual([
      'PropertyDeclaration',
      'ConstraintBlock',
      'TagBlock',
    ]);
  });
});

describe('ADR-081 D2 — a bare item that is no skill name is refused (E_SEMANTIC_128)', () => {
  it.each([
    [
      'PythonBasics',
      'PythonBasics',
      'To compose the declared skill PythonBasics, write requires(PythonBasics)',
    ],
    ['python_basics', 'python_basics', 'Write python-basics'],
    ['python - basics', 'python - basics', 'A skill name contains no space'],
    ['a--b', 'a--b', 'lowercase letters and digits joined by single hyphens'],
    ['x-', 'x-', 'lowercase letters and digits joined by single hyphens'],
    [`${'a'.repeat(65)}`, `${'a'.repeat(65)}`, 'at most 64 characters'],
  ])(
    'refuses %s at its span, with its own correction',
    (written, spanned, fix) => {
      const source = `persona P { intent: "x" skills: [${written}] }`;
      const { items, errors } = blocks(source);
      expect(errors.map((e) => [e.code, e.start, e.end])).toEqual([
        ['E_SEMANTIC_128', ...Object.values(at(source, spanned))],
      ]);
      expect(errors[0]!.message).toContain('is not a skill name');
      expect(errors[0]!.message).toContain(fix);
      // Refused and dropped: nothing reaches a consumer under its name.
      expect(items[0]).toEqual([]);
    }
  );

  it('keeps the valid items beside a refused one', () => {
    const source = 'persona P { intent: "x" skills: [good-one, Bad, other] }';
    const { items, errors } = blocks(source);
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_128']);
    expect(
      items[0]!.map((item) => (item as AST.SkillReference).specifier)
    ).toEqual(['good-one', 'other']);
  });

  it('refuses what is neither a name nor a string, saying what a reference is', () => {
    const { errors } = blocks('persona P { intent: "x" skills: [{ }] }');
    expect(errors[0]?.message).toContain(
      'Expected a skill reference in skills: [ … ]'
    );
  });
});

describe('ADR-081 D2 — the brace form is unchanged: it describes', () => {
  it('reads an identifier and a string as prose, never a reference', () => {
    const { items, errors } = blocks(
      'persona P { intent: "x" skills { review, "python-basics" } }'
    );
    expect(errors).toEqual([]);
    expect(items[0]!.map((item) => item.kind)).toEqual([
      'IdentifierSkill',
      'StringSkill',
    ]);
  });

  it('still refuses a hyphenated bare word in braces, as before', () => {
    const { errors } = blocks(
      'persona P { intent: "x" skills { python-basics } }'
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('still refuses "@org/…" in braces (E_SEMANTIC_128, ADR-053 D8)', () => {
    const source = 'persona P { intent: "x" skills { "@acme/skills/x" } }';
    const { errors } = blocks(source);
    expect(errors.map((e) => [e.code, e.start, e.end])).toEqual([
      ['E_SEMANTIC_128', ...Object.values(at(source, '"@acme/skills/x"'))],
    ]);
  });
});
