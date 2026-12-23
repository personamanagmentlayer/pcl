/**
 * ADR-085 — `meta { }`: who wrote a persona, under which licence, and when.
 *
 * Every refusal is asserted by its code and the span it is reported on,
 * never by `result.ok` (parse and analyze return Ok with diagnostics).
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type * as AST from '../../src/ast';
import { ErrorCode, type PCLError } from '../../src/types';
import { readPersonaMeta } from '../../src/compose/persona-meta';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';

function diagnose(source: string): {
  program: AST.Program;
  parseErrors: PCLError[];
  errors: PCLError[];
  warnings: PCLError[];
} {
  const parsed = parse(source, { source: 'meta.pcl' });
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const analysed = analyze(parsed.value.program, { source: 'meta.pcl' });
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  return {
    program: parsed.value.program,
    parseErrors: [...parsed.value.errors],
    errors: [...analysed.value.errors],
    warnings: [...analysed.value.warnings],
  };
}

const withMeta = (body: string) =>
  `persona P {\n  intent: "i"\n  meta {\n${body}\n  }\n}\n`;

const metaErrors = (errors: readonly PCLError[]) =>
  errors.filter((e) => e.code === ErrorCode.SEMANTIC_METADATA_INVALID);

function persona(program: AST.Program, name = 'P'): AST.PersonaDeclaration {
  return program.statements.find(
    (s): s is AST.PersonaDeclaration =>
      s.kind === 'PersonaDeclaration' && s.id.name === name
  )!;
}

describe('meta { } is parsed into its own node', () => {
  it('reaches PersonaMetaDeclaration, with every entry a string as written', () => {
    const { program, parseErrors, errors, warnings } = diagnose(
      withMeta(
        [
          '    author: "Ada Lovelace"',
          '    authorEmail: "ada@example.org"',
          '    organization: "Analytical Engines"',
          '    license: "Apache-2.0"',
          '    created: "2026-11-02"',
          '    modified: "2026-12-20T09:30:00Z"',
        ].join('\n')
      )
    );
    expect(parseErrors).toEqual([]);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    const block = persona(program).body.members.find(
      (m) => m.kind === 'PersonaMetaDeclaration'
    ) as AST.PersonaMetaDeclaration;
    expect(
      block.entries.map((e) => [
        e.key.name,
        e.value.kind,
        (e.value as AST.SettingString).value,
      ])
    ).toEqual([
      ['author', 'SettingString', 'Ada Lovelace'],
      ['authorEmail', 'SettingString', 'ada@example.org'],
      ['organization', 'SettingString', 'Analytical Engines'],
      ['license', 'SettingString', 'Apache-2.0'],
      ['created', 'SettingString', '2026-11-02'],
      ['modified', 'SettingString', '2026-12-20T09:30:00Z'],
    ]);
  });

  it('is contextual: "meta" stays usable as a name elsewhere', () => {
    const { parseErrors, errors } = diagnose(
      'enum Kind { meta = "meta" }\npersona P { intent: "i" meta { license: "MIT" } }\n'
    );
    expect(parseErrors).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('accepts commas, semicolons and one line', () => {
    const { errors } = diagnose(
      'persona P { intent: "i" meta { author: "A", license: "MIT"; created: "2026-01-01" } }\n'
    );
    expect(errors).toEqual([]);
  });
});

describe('E_SEMANTIC_231 — what meta { } refuses', () => {
  it.each([
    ['an unknown key', '    team: "core"', 'meta { } reads no "team"', 'team'],
    [
      'execution data',
      '    lastUsed: "2026-12-01"',
      'it is execution data',
      'lastUsed',
    ],
    ['a run count', '    runs: "12"', 'it is execution data', 'runs'],
    [
      'a signature',
      '    signature: "MEUCIQD"',
      'a signature is detached from the declaration it signs',
      'signature',
    ],
    [
      'a signature algorithm',
      '    signature_algorithm: "ed25519"',
      'a signature is detached',
      'signature_algorithm',
    ],
    [
      'a public key',
      '    public_key: "MCowBQYDK2VwAyEA"',
      'a signature is detached',
      'public_key',
    ],
    [
      'registry identity',
      '    version: "1.0.0"',
      "it is the persona's registry identity, not its provenance",
      'version',
    ],
  ])('%s, on the key', (_label, entry, message, key) => {
    const { errors } = diagnose(withMeta(entry));
    const found = metaErrors(errors);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(message);
    // Line 4, column 5: the key itself.
    expect(found[0]!.span?.start).toMatchObject({ line: 4, column: 5 });
    expect(found[0]!.message).toContain(key);
  });

  it('names the key to write for a near spelling', () => {
    const { errors } = diagnose(withMeta('    author_email: "a@b.org"'));
    expect(metaErrors(errors)[0]!.message).toContain('Write authorEmail: "…"');
  });

  it('points execution data at where runs are recorded, and signatures at pcl sign', () => {
    const stats = metaErrors(
      diagnose(withMeta('    lastUsed: "x"')).errors
    )[0]!;
    expect(stats.message).toContain('/persona debug inspect');
    expect(stats.message).toContain('ArtifactStats');
    const signature = metaErrors(
      diagnose(withMeta('    signature: "x"')).errors
    )[0]!;
    expect(signature.message).toContain('pcl sign');
    expect(signature.message).toContain('.pcl.sig');
    expect(signature.message).toContain(
      'trusted from the host, never from the file'
    );
  });

  it.each([
    ['a word', '    license: MIT'],
    ['a number', '    created: 2026'],
    ['a list', '    author: ["a", "b"]'],
    ['a call', '    created: today()'],
  ])('a value that is %s, on the value', (_label, entry) => {
    const found = metaErrors(diagnose(withMeta(entry)).errors);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('is a string literal');
    expect(found[0]!.span?.start.line).toBe(4);
    expect(found[0]!.span?.start.column).toBeGreaterThan(5);
  });

  it('an empty value', () => {
    const found = metaErrors(diagnose(withMeta('    author: "  "')).errors);
    expect(found.map((e) => e.message.split('\n')[0])).toEqual([
      'meta "author" is empty',
    ]);
  });

  it('a key written twice, on the second', () => {
    const found = metaErrors(
      diagnose(withMeta('    license: "MIT"\n    license: "Apache-2.0"')).errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('declares "license" twice');
    expect(found[0]!.span?.start.line).toBe(5);
  });

  it('two blocks, on the second', () => {
    const { errors } = diagnose(
      'persona P {\n  intent: "i"\n  meta { author: "a" }\n  meta { license: "MIT" }\n}\n'
    );
    const found = metaErrors(errors);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('declares meta { } twice');
    expect(found[0]!.span?.start.line).toBe(4);
  });

  it('an authorEmail the registry would refuse', () => {
    const found = metaErrors(
      diagnose(withMeta('    authorEmail: "ada"')).errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('not an address the registry accepts');
  });
});

describe('E_SEMANTIC_231 — lifecycle dates are RFC 3339, checked against the calendar', () => {
  it.each([
    ['2026-12-20'],
    ['2028-02-29'],
    ['2026-12-20T09:30:00Z'],
    ['2026-12-20T09:30:00.123Z'],
    ['2026-12-20T10:30:00+01:00'],
    ['2026-12-20T03:30:00-05:30'],
  ])('accepts %s', (date) => {
    expect(
      metaErrors(diagnose(withMeta(`    created: "${date}"`)).errors)
    ).toEqual([]);
  });

  it.each([
    ['2026-02-29', 'not a leap year'],
    ['2026-13-01', 'month 13'],
    ['2026-04-31', 'April has 30 days'],
    ['2026-12-20T24:00:00Z', 'hour 24'],
    ['2026-12-20T09:30:60Z', 'a leap second'],
    ['2026-12-20T09:30Z', 'no seconds'],
    ['2026-12-20T09:30:00', 'no offset'],
    ['2026-12-20t09:30:00z', 'lowercase separators'],
    ['20/12/2026', 'a local format'],
    ['yesterday', 'a word'],
  ])('refuses %s (%s), on the value', (date) => {
    const found = metaErrors(
      diagnose(withMeta(`    modified: "${date}"`)).errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('is not an RFC 3339 date');
    expect(found[0]!.span?.start).toMatchObject({ line: 4, column: 15 });
  });

  it('refuses modified before created, on modified', () => {
    const found = metaErrors(
      diagnose(
        withMeta(
          '    created: "2026-12-20"\n    modified: "2026-12-19T23:59:59Z"'
        )
      ).errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('is earlier than "created"');
    expect(found[0]!.span?.start.line).toBe(5);
  });

  it('compares two date-times as instants, across offsets', () => {
    // 10:00+02:00 is 08:00Z — after 07:00Z, though its written hour is later.
    expect(
      metaErrors(
        diagnose(
          withMeta(
            '    created: "2026-12-20T07:00:00Z"\n    modified: "2026-12-20T10:00:00+02:00"'
          )
        ).errors
      )
    ).toEqual([]);
    expect(
      metaErrors(
        diagnose(
          withMeta(
            '    created: "2026-12-20T09:00:00Z"\n    modified: "2026-12-20T10:00:00+02:00"'
          )
        ).errors
      )
    ).toHaveLength(1);
  });

  it('compares a date with a date-time by the calendar date as written', () => {
    expect(
      metaErrors(
        diagnose(
          withMeta(
            '    created: "2026-12-20"\n    modified: "2026-12-20T00:30:00+02:00"'
          )
        ).errors
      )
    ).toEqual([]);
  });

  it('reads no clock: a date years ahead is the author’s statement, refused by nothing', () => {
    expect(
      metaErrors(diagnose(withMeta('    created: "2999-01-01"')).errors)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_231 — one key, one place', () => {
  it('refuses a key in meta { } and as a flat property, on the meta key', () => {
    const { errors } = diagnose(
      'persona P {\n  intent: "i"\n  license: "MIT"\n  meta { license: "MIT" }\n}\n'
    );
    const found = metaErrors(errors);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(
      'declares "license" in meta { } and as a property'
    );
    expect(found[0]!.span?.start).toMatchObject({ line: 4, column: 10 });
  });

  it('refuses a key in meta { } and in the ARAL metadata section', () => {
    const { errors } = diagnose(
      'persona P {\n  intent: "i"\n  metadata: { id: "p", name: "P", version: "1.0.0", author: "A" }\n  meta { author: "A" }\n}\n'
    );
    const found = metaErrors(errors);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('in the ARAL metadata: { … } section');
  });

  it('accepts provenance split between the spellings, each key once', () => {
    const { errors } = diagnose(
      'persona P {\n  intent: "i"\n  version: "1.0.0"\n  author: "A"\n  meta { license: "MIT"  created: "2026-01-01" }\n}\n'
    );
    expect(errors).toEqual([]);
  });
});

describe('E_SEMANTIC_231 — authorEmail under the flat spelling', () => {
  it('a persona property', () => {
    const found = metaErrors(
      diagnose('persona P {\n  intent: "i"\n  authorEmail: "nobody"\n}\n')
        .errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(
      'Persona "P" declares authorEmail "nobody"'
    );
    expect(found[0]!.span?.start).toMatchObject({ line: 3, column: 16 });
  });

  it('a workflow property', () => {
    const found = metaErrors(
      diagnose(
        'persona P { intent: "i" }\nworkflow W {\n  authorEmail: "nobody"\n  steps: P\n}\n'
      ).errors
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(
      'Workflow "W" declares authorEmail "nobody"'
    );
  });

  it('accepts a well-formed address under both spellings', () => {
    expect(
      metaErrors(
        diagnose(
          'persona P {\n  intent: "i"\n  authorEmail: "ada@example.org"\n}\nworkflow W {\n  authorEmail: "ada@example.org"\n  steps: P\n}\n'
        ).errors
      )
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_231 — meta { } outside a persona, refused once', () => {
  it.each([
    [
      'at the top of a file',
      'meta { author: "x" }\npersona P { intent: "i" }\n',
    ],
    [
      'in a module',
      'module M { meta { author: "x" } }\npersona P { intent: "i" }\n',
    ],
    [
      'in a team',
      'persona P { intent: "i" }\nteam T { members: [P] meta { author: "x" } }\n',
    ],
    [
      'in a workflow',
      'persona P { intent: "i" }\nworkflow W { steps: P meta { author: "x" } }\n',
    ],
    ['in a skill', 'skill S { instructions: "x" meta { author: "x" } }\n'],
    ['in an interface', 'interface I { meta { author: "x" } }\n'],
  ])('%s', (_where, source) => {
    const { parseErrors, errors } = diagnose(source);
    const all = [...parseErrors, ...errors];
    expect(all.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_METADATA_INVALID,
    ]);
    expect(all[0]!.message).toContain('meta { } is declared outside a persona');
    // No placeholder reaches the analyzer as a second refusal.
    expect(all.some((e) => e.message.includes('__error__'))).toBe(false);
  });

  it('retrieval { } outside a persona is refused once too (the same guard)', () => {
    const { parseErrors, errors } = diagnose(
      'persona P { intent: "i" }\nteam T { members: [P] retrieval { source: x } }\n'
    );
    expect([...parseErrors, ...errors].map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
    ]);
  });
});

describe('E_SEMANTIC_138 — the forms meta { } replaces', () => {
  it('meta written as a value names the block form', () => {
    const found = diagnose(
      'persona P {\n  intent: "i"\n  meta: "x"\n}\n'
    ).errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('it is read only in its block form');
    expect(found[0]!.message).toContain('meta { author:');
  });

  it.each(['created', 'modified'])('a flat %s names meta { }', (key) => {
    const found = diagnose(
      `persona P {\n  intent: "i"\n  ${key}: "2026-01-01"\n}\n`
    ).errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(`Write meta { ${key}: "2026-12-20" }`);
  });
});

describe('meta { } is never inherited (ADR-085 D6)', () => {
  const SOURCE = `persona Base {\n  intent: "i"\n  meta { author: "Parent"  license: "MIT" }\n}\npersona Child extends Base {\n  intent: "c"\n}\npersona Own extends Base {\n  intent: "o"\n  meta { author: "Child author" }\n}\n`;

  it('a child without a block has none, and the parent’s block is not among its members', () => {
    const { program, errors } = diagnose(SOURCE);
    expect(errors).toEqual([]);
    const lookup = (name: string) => persona(program, name);
    const child = resolveEffectivePersona(
      lookup('Child'),
      lookupsFromProgram(program)
    );
    expect(
      child.members.some(
        (entry) => entry.member.kind === 'PersonaMetaDeclaration'
      )
    ).toBe(false);
    expect(readPersonaMeta(lookup('Child').body.members).meta).toBeNull();
  });

  it('a child with its own block has exactly its own keys', () => {
    const { program } = diagnose(SOURCE);
    const lookup = (name: string) => persona(program, name);
    const own = resolveEffectivePersona(
      lookup('Own'),
      lookupsFromProgram(program)
    );
    const blocks = own.members.filter(
      (entry) => entry.member.kind === 'PersonaMetaDeclaration'
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.from).toBeNull();
    expect(readPersonaMeta(lookup('Own').body.members).meta).toEqual({
      author: 'Child author',
    });
  });
});
