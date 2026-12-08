/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — no free word, and a vocabulary word is never a constant (ADR-042 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The condition of every other rule of ADR-042: a reference must keep its
 * meaning when a constant is declared elsewhere. So a bare name in a value is
 * a word of that position's **closed** vocabulary, a constant, or an error —
 * never free text — and no constant may be named like a vocabulary word.
 *
 * The first block is the probe the ADR asked for, kept as a test: every
 * persona key and every workflow property is written with an unknown bare
 * word, and each must be refused. `provider:` is the one position whose bare
 * word is open — a host registry key, read as `providers { }` reads one — and
 * it reads no constant at all.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ARAL_DISCRIMINATORS } from '../../src/semantic/aral-persona';
import {
  BARE_WORD_VOCABULARIES,
  CONDITION_FUNCTION_NAMES,
  CONDITION_VALUE_NAMES,
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  ErrorCode,
  MERGE_MODES,
  OUTPUT_FORMATS,
  PERSONA_PROPERTY_ALIASES,
  PERSONA_PUBLISHED_PROPERTIES,
  PERSONA_SETTING_PROPERTIES,
  PERSONA_TIERS,
  RISK_SPELLINGS,
  TONES,
  VERBOSITY_LEVELS,
  WORKFLOW_PROPERTY_NAMES,
} from '../../src/types';

function codes(source: string): string[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [
    ...parsed.value.errors.map((e) => e.code),
    ...analysis.value.errors.map((e) => e.code),
  ];
}

describe('the probe: no position takes an unknown bare word as text', () => {
  const PERSONA_KEYS = [
    ...PERSONA_SETTING_PROPERTIES,
    ...Object.keys(PERSONA_PROPERTY_ALIASES),
    ...PERSONA_PUBLISHED_PROPERTIES,
    ...ARAL_DISCRIMINATORS,
  ].filter((key) => key !== 'provider');

  it.each(PERSONA_KEYS)('persona `%s: zqword` is refused', (key) => {
    const source =
      key === 'intent'
        ? 'persona P { intent: zqword }'
        : `persona P { intent: "p"\n ${key}: zqword }`;
    expect(codes(source).length).toBeGreaterThan(0);
  });

  it.each(WORKFLOW_PROPERTY_NAMES)(
    'workflow `%s: zqword` is refused',
    (key) => {
      expect(
        codes(
          `persona A { intent: "a" }\nworkflow W { ${key}: zqword\n steps: A }`
        )
      ).toContain(ErrorCode.TYPE_UNKNOWN);
    }
  );

  it('a bare word nested in a section value is refused too', () => {
    expect(
      codes('persona P { intent: "p"\n metadata: { owner: zqword } }')
    ).toContain(ErrorCode.TYPE_UNKNOWN);
  });

  it('provider: reads a host key, never a constant', () => {
    expect(codes('persona P { intent: "p"\n provider: zqword }')).toEqual([]);
    expect(
      codes(
        'const zqword = "x"\npersona P { intent: "p"\n provider: zqword\n description: zqword }'
      )
    ).toEqual([ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD]);
  });
});

describe('BARE_WORD_VOCABULARIES is every closed vocabulary read bare', () => {
  it('holds each vocabulary the analyzer and the runtime read bare, from its one declaration', () => {
    expect(BARE_WORD_VOCABULARIES).toEqual({
      tone: TONES,
      depth: DEPTH_LEVELS,
      verbosity: VERBOSITY_LEVELS,
      output_format: OUTPUT_FORMATS,
      context: CONTEXT_SIZES,
      tier: PERSONA_TIERS,
      risk: Object.keys(RISK_SPELLINGS),
      merge: MERGE_MODES,
      'condition name': CONDITION_VALUE_NAMES,
      'condition function': CONDITION_FUNCTION_NAMES,
    });
  });

  const words = [
    ...new Set(Object.values(BARE_WORD_VOCABULARIES).flat()),
  ].filter((word) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(word));

  it.each(words)('a constant named `%s` is refused', (word) => {
    // E_SEMANTIC_148 — or, for a word the lexer reserves, the refusal of a
    // name no value position could read (E_SEMANTIC_146). Either way the
    // word keeps its meaning.
    const found = codes(`export const ${word} = "x"`);
    expect(
      found.includes(ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD) ||
        found.includes(ErrorCode.SEMANTIC_CONSTANT_MISPLACED)
    ).toBe(true);
  });
});

describe('a bare name with no `=` is a value — the rule changes no accepted program', () => {
  /**
   * The parse before ADR-042 of `key: Name` in a body: a property typed
   * `Name`, with no value. Rebuilt by hand, it is what the analyzer used to
   * receive; each was refused, so reading the name as a value changes the
   * meaning of no program that compiled.
   */
  function typeOnly(source: string, owner: string, key: string): string[] {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const statements = parsed.value.program.statements.map((statement) => {
      const named = statement as {
        id?: AST.Identifier;
        body?: { members: AST.ASTNode[] };
      };
      if (named.id?.name !== owner || !named.body) return statement;
      const members = named.body.members.map((member) => {
        const property = member as AST.PropertyDeclaration;
        if (
          member.kind !== 'PropertyDeclaration' ||
          property.name.name !== key
        ) {
          return member;
        }
        const value = property.initializer as AST.Identifier;
        return {
          ...property,
          initializer: null,
          type: {
            kind: 'TypeReference',
            typeName: {
              kind: 'QualifiedIdentifier',
              parts: [value],
              span: value.span,
            },
            typeArguments: [],
            span: value.span,
          },
        };
      });
      return { ...statement, body: { ...named.body, members } };
    });
    const analysis = analyze({
      ...parsed.value.program,
      statements: statements as AST.Statement[],
    });
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return analysis.value.errors.map((e) => e.code);
  }

  it.each([
    ['a runtime key', 'persona P { intent: Company }', 'P', 'intent'],
    [
      'a registry key',
      'persona P { intent: "p"\n description: Company }',
      'P',
      'description',
    ],
    [
      'a vocabulary key',
      'persona P { intent: "p"\n output_format: ADR }',
      'P',
      'output_format',
    ],
    [
      'a name nothing reads',
      'persona P { intent: "p"\n custom: Foo }',
      'P',
      'custom',
    ],
    [
      'a property an interface declares',
      'enum Status { On, Off }\ninterface I { level: Status }\npersona P implements I { intent: "p"\n level: Status }',
      'P',
      'level',
    ],
    [
      'a skill description',
      'skill S { description: Company }',
      'S',
      'description',
    ],
    [
      'a workflow property',
      'persona A { intent: "a" }\nworkflow W { version: Version\n steps: A }',
      'W',
      'version',
    ],
  ])('the type-only form of %s was refused', (_case, source, owner, key) => {
    expect(typeOnly(source, owner, key).length).toBeGreaterThan(0);
  });

  it('reads the same text as a value now', () => {
    expect(
      codes(
        'const Company = "Acme"\nconst Version = "1.0.0"\npersona P { intent: Company\n output_format: ADR }\nskill S { description: Company }\npersona A { intent: "a" }\nworkflow W { version: Version\n steps: A }'
      )
    ).toEqual([]);
  });

  it('keeps a shape in an interface body, and a type keyword a type', () => {
    expect(codes('enum Status { On }\ninterface I { level: Status }')).toEqual(
      []
    );
    expect(codes('persona P { intent: String }')).toContain(
      ErrorCode.SEMANTIC_TYPE_MISMATCH
    );
  });
});
