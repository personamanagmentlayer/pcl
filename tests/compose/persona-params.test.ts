/**
 * ADR-043 D4, D6 — what a persona's parameters make of it: the class of each
 * parameter (decided by where it is read, the user's Q2 decision), the
 * instance keys, the variants and the bound computed by arithmetic.
 */

import { parse } from '../../src/parser';
import { format } from '../../src/formatter';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import {
  classifyParams,
  defaultBinding,
  describeSite,
  instanceKey,
  parameterManifest,
  variantBindings,
  variantLimitBreach,
} from '../../src/compose/persona-params';
import type * as AST from '../../src/ast';
import { PERSONA_VARIANT_LIMITS } from '../../src/types';

const ENUMS = `
enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
`;

function loaded(source: string) {
  const parsed = parse(ENUMS + source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const program = programAsLoaded(parsed.value.program);
  const lookups = lookupsFromProgram(program);
  const persona = (name: string): AST.PersonaDeclaration =>
    program.statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration' && statement.id.name === name
    )!;
  return {
    lookups,
    persona,
    effective: (name: string, variant?: ReadonlyMap<string, string>) =>
      resolveEffectivePersona(persona(name), lookups, variant),
  };
}

function intentOf(effective: ReturnType<typeof resolveEffectivePersona>) {
  const property = effective.members.find(
    (entry) =>
      entry.member.kind === 'PropertyDeclaration' &&
      entry.member.name.name === 'intent'
  )?.member as AST.PropertyDeclaration | undefined;
  return (property?.initializer as AST.StringLiteral | undefined)?.value;
}

describe('the class of a parameter follows where it is read (ADR-043 D4)', () => {
  it('read in intent: identity', () => {
    const { effective } = loaded(`persona R {
      param language: Language = Language.Go
      intent: \`Review \${language} code\`
    }`);
    const space = classifyParams(effective('R'));
    expect(space.identity.map((entry) => entry.param.name)).toEqual([
      'language',
    ]);
    expect(describeSite(space.identity[0]!.decidedBy!)).toBe('intent');
    expect(space.identity[0]!.sites).toEqual([
      { kind: 'identity', property: 'intent', text: true },
    ]);
    expect(space.variantCount).toBe(3);
  });

  it('read in a style word: identity, not text', () => {
    const { effective } =
      loaded(`enum Style { Calm = "formal", Warm = "friendly" }
    persona R { param style: Style = Style.Calm
      intent: "x"
      tone: style }`);
    const site = classifyParams(effective('R')).identity[0]!.sites[0]!;
    expect(site).toEqual({ kind: 'identity', property: 'tone', text: false });
  });

  it('read only as a bound argument: function, one instance', () => {
    const { effective } = loaded(`persona R {
      param region: Region = Region.Eu
      intent: "Analyze"
      fn search(query: String, region: Region = region) -> { hits: Array<String> }
    }`);
    const space = classifyParams(effective('R'));
    expect(space.identity).toEqual([]);
    expect(space.function.map((entry) => entry.param.name)).toEqual(['region']);
    expect(describeSite(space.function[0]!.decidedBy!)).toBe('search(region)');
    expect(space.variantCount).toBe(1);
  });

  it('read in both: identity — the stricter rule wins', () => {
    const { effective } = loaded(`persona R {
      param region: Region = Region.Eu
      intent: \`Analyze \${region}\`
      fn search(query: String, region: Region = region) -> { hits: Array<String> }
    }`);
    const space = classifyParams(effective('R'));
    expect(space.identity.map((entry) => entry.param.name)).toEqual(['region']);
    expect(space.function).toEqual([]);
    expect(space.identity[0]!.sites.map(describeSite)).toEqual([
      'intent',
      'search(region)',
    ]);
  });

  it('read through a persona constant: the trace carries it', () => {
    const { effective } = loaded(`persona R {
      param language: Language = Language.Go
      const greeting = \`Hello \${language}\`
      intent: greeting
    }`);
    expect(classifyParams(effective('R')).identity.length).toBe(1);
  });

  it('read nowhere: unread', () => {
    const { effective } = loaded(`persona R {
      param language: Language
      intent: "x"
    }`);
    expect(classifyParams(effective('R')).open[0]!.class).toBe('unread');
  });

  it('fixed by a descendant: no longer a parameter of it', () => {
    const { effective } = loaded(`persona R {
      param language: Language = Language.Go
      param rigor: Rigor
      intent: \`Review \${language} with \${rigor}\`
    }
    persona Py extends R { const language = Language.Python }`);
    const space = classifyParams(effective('Py'));
    expect(space.identity.map((entry) => entry.param.name)).toEqual(['rigor']);
    expect(space.variantCount).toBe(2);
    expect(
      effective('Py').params.find((param) => param.name === 'language')!.fixed
    ).toEqual({ member: 'Python', by: null });
  });
});

describe('variants and their keys (ADR-043 D4)', () => {
  const program = () =>
    loaded(`persona Reviewer {
      param rigor: Rigor
      param language: Language = Language.TypeScript
      intent: \`Review \${language} code with \${rigor}\`
    }`);

  it('are keyed by identity parameter name, sorted, by member name', () => {
    const { effective } = program();
    const space = classifyParams(effective('Reviewer'));
    const keys = [...variantBindings(space)].map((binding) =>
      instanceKey('Reviewer', space, binding)
    );
    expect(keys).toEqual([
      'Reviewer[language=TypeScript,rigor=Quick]',
      'Reviewer[language=TypeScript,rigor=Audit]',
      'Reviewer[language=Python,rigor=Quick]',
      'Reviewer[language=Python,rigor=Audit]',
      'Reviewer[language=Go,rigor=Quick]',
      'Reviewer[language=Go,rigor=Audit]',
    ]);
  });

  it('each folds its own members into the identity text', () => {
    const { effective } = program();
    const space = classifyParams(effective('Reviewer'));
    const intents = [...variantBindings(space)].map((binding) =>
      intentOf(effective('Reviewer', binding))
    );
    expect(intents).toContain('Review Python code with a line-by-line audit');
    expect(intents).toContain('Review Go code with a quick pass');
    expect(new Set(intents).size).toBe(6);
  });

  it('a persona without identity parameters is one instance, its own name', () => {
    const { effective } = loaded(`persona Plain { intent: "x" }`);
    const space = classifyParams(effective('Plain'));
    expect([...variantBindings(space)]).toEqual([new Map()]);
    expect(instanceKey('Plain', space, new Map())).toBe('Plain');
  });

  it('the default binding needs a default for every open parameter', () => {
    const { effective } = program();
    expect(defaultBinding(classifyParams(effective('Reviewer')))).toBeNull();
    const withDefaults = loaded(`persona R {
      param language: Language = Language.Go
      intent: \`\${language}\`
    }`);
    expect([
      ...defaultBinding(classifyParams(withDefaults.effective('R')))!,
    ]).toEqual([['language', 'Go']]);
  });

  it('the signed manifest states classes and the variant count (D10)', () => {
    const { effective } = loaded(`persona R {
      param language: Language = Language.Go
      param region: Region = Region.Eu
      intent: \`\${language}\`
      fn search(query: String, region: Region = region) -> { hits: Array<String> }
    }
    persona Py extends R { const language = Language.Python }`);
    expect(parameterManifest(effective('R'))).toEqual({
      parameters: [
        {
          name: 'language',
          enum: 'Language',
          default: 'Go',
          class: 'identity',
          fixed: null,
        },
        {
          name: 'region',
          enum: 'Region',
          default: 'Eu',
          class: 'function',
          fixed: null,
        },
      ],
      variants: 3,
    });
    expect(parameterManifest(effective('Py'))!.parameters[0]).toEqual({
      name: 'language',
      enum: 'Language',
      default: 'Go',
      class: 'fixed',
      fixed: 'Python',
    });
    expect(
      parameterManifest(loaded('persona X { intent: "x" }').effective('X'))
    ).toBeNull();
  });
});

describe('the bound of D6, by arithmetic before any variant is built', () => {
  it('counts the product of the identity enums', () => {
    const { effective, persona, lookups } = loaded(`
      enum A { a1, a2, a3 }
      enum B { b1, b2 }
      enum C { c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12 }
      persona R { param a: A
        param b: B
        param c: C
        intent: \`\${a} \${b} \${c}\` }`);
    const space = classifyParams(effective('R'));
    expect(space.variantCount).toBe(72);
    expect(variantLimitBreach(persona('R'), lookups, space)).toEqual({
      kind: 'count',
      count: 72,
      product: 'A (3) × B (2) × C (12)',
    });
  });

  it('computes the total size exactly — the sum the variants would fold to', () => {
    const { effective, persona, lookups } = loaded(`
      enum Width { Narrow = "n", Wide = "wwwwwwwwww" }
      persona R {
        param width: Width = Width.Narrow
        param language: Language = Language.Go
        const twice = \`\${width}\${width}\`
        intent: \`[\${twice}|\${language}|\${width}]\`
      }`);
    const space = classifyParams(effective('R'));
    let materialised = 0;
    for (const binding of variantBindings(space)) {
      materialised += intentOf(effective('R', binding))!.length;
    }
    // Under the bound, no breach; and the arithmetic agrees with what the
    // variants fold to, read three times through a constant included.
    expect(variantLimitBreach(persona('R'), lookups, space)).toBeNull();
    const { maxTotalFoldedLength } = PERSONA_VARIANT_LIMITS;
    expect(materialised).toBeLessThan(maxTotalFoldedLength);
    expect(materialised).toBe(
      // 2 widths × 3 languages: "[" + 2w + "|" + lang + "|" + w + "]"
      [1, 10].reduce(
        (sum, w) =>
          sum + [10, 6, 2].reduce((inner, lang) => inner + 4 + 3 * w + lang, 0),
        0
      )
    );
  });

  it('refuses a total size beyond the bound, each variant within its own', () => {
    // 2^6 = 64 variants — the most the count allows — of about 70 000
    // characters each: every one folds under the per-value bound of
    // NAMED_VALUE_LIMITS, and together they exceed PERSONA_VARIANT_LIMITS.
    const { effective, persona, lookups } = loaded(`
      enum Pad { A = "${'a'.repeat(70_000)}", B = "${'b'.repeat(70_000)}" }
      enum B1 { x, y }
      enum B2 { x, y }
      enum B3 { x, y }
      enum B4 { x, y }
      enum B5 { x, y }
      persona R { param pad: Pad
        param b1: B1
        param b2: B2
        param b3: B3
        param b4: B4
        param b5: B5
        intent: \`\${pad}\${b1}\${b2}\${b3}\${b4}\${b5}\` }`);
    const space = classifyParams(effective('R'));
    expect(space.variantCount).toBe(64);
    const breach = variantLimitBreach(persona('R'), lookups, space);
    expect(breach).toEqual({ kind: 'size', size: 64 * 70_005 });
    expect(64 * 70_005).toBeGreaterThan(
      PERSONA_VARIANT_LIMITS.maxTotalFoldedLength
    );
  });
});

describe('the formatter', () => {
  const SOURCE = [
    'enum Language { TypeScript = "TypeScript", Python = "Python" }',
    'enum Region { Eu = "eu", Us = "us" }',
    'persona Reviewer {',
    'param language:Language=Language.TypeScript',
    '      param region: Region',
    '  intent: `Review ${language} code`',
    '  fn search(query: String, region: Region = region) -> { hits: Array<String> }',
    '}',
    'persona PyReviewer extends Reviewer {',
    '    const language = Language.Python',
    '}',
    'workflow Review {',
    '  input: { language: Language }',
    '  steps: Reviewer(language: input.language, region: Region.Eu)',
    '}',
    '',
  ].join('\n');

  const strip = (source: string): unknown => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    return JSON.parse(
      JSON.stringify(parsed.value.program, (key, value) =>
        key === 'span' || key === 'comments' ? undefined : value
      )
    );
  };

  it('keeps parameters, bound arguments and step arguments, and is a fixed point', () => {
    const formatted = format(SOURCE);
    expect(strip(formatted)).toEqual(strip(SOURCE));
    expect(format(formatted)).toBe(formatted);
    expect(formatted).toContain('  param region: Region\n');
  });
});
