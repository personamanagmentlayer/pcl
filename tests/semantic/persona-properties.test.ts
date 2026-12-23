/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: what a persona declaration is allowed to say
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The grammar accepts any property name in a persona body, and the runtime reads
 * nine of them. A whole governance manifest could therefore be written into a
 * persona and compile green while none of it took effect. Three rules close
 * that gap: unread properties are reported, enum-valued properties are checked
 * against their closed set, and inheritance is applied in full — values merged,
 * contract never inherited, every contract name the parent bound required of the
 * child (ADR-010). The inheritance story itself is in
 * `tests/semantic/persona-inheritance.test.ts`.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, TONES, type PCLError } from '../../src/types';

function analyzeSource(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) {
    throw new Error('parse() is expected to return Ok');
  }
  expect(parsed.value.errors).toEqual([]);

  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) {
    throw new Error('analyze() is expected to return Ok');
  }
  return analysis.value;
}

const persona = (body: string) =>
  analyzeSource(`persona Assistant {\n${body}\n}`);

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

describe('Persona properties', () => {
  describe('properties nothing reads', () => {
    // A warning until 2026-12-07: the property compiled, and no target
    // carried it — every export dropped it. It is refused now
    // (E_SEMANTIC_138); tests/semantic/persona-property-vocabulary.test.ts
    // holds the spans and the did-you-mean.
    it('refuses a property nothing reads', () => {
      const { errors, warnings } = persona('  seniority: "principal"');

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      ]);
      expect(headlines(errors)[0]).toContain(
        'declares "seniority", which nothing reads'
      );
      expect(warnings).toEqual([]);
    });

    it('names every kind of consumer, so the author knows where to look', () => {
      const { errors } = persona('  autonomy_profile: "high"');

      expect(errors[0]!.message).toContain('a setting the runtime applies');
      expect(errors[0]!.message).toContain('registry metadata');
      expect(errors[0]!.message).toContain('an interface it implements');
    });

    it('refuses every unread property, not just the first', () => {
      const { errors } = persona(
        '  intent: "x"\n  seniority: "principal"\n  archetype: "architect"'
      );

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      ]);
    });

    it('stays quiet on what the runtime applies', () => {
      const { errors, warnings } = persona(
        [
          '  intent: "Review a patch"',
          '  tone: rigorous',
          '  depth: thorough',
          '  verbosity: concise',
          '  output_format: markdown',
          '  tier: deep',
          '  temperature: 0.2',
          '  max_tokens: 4096',
          '  prompt_cache: true',
        ].join('\n')
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('stays quiet on what the registry publishes', () => {
      const { errors, warnings } = persona(
        [
          '  name: "Assistant"',
          '  version: "1.0.0"',
          '  description: "An assistant"',
          '  author: "Someone"',
          '  license: "Apache-2.0"',
        ].join('\n')
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    // A constraint compared the field's literal with a literal: it checked a
    // value nothing else reads, so it no longer makes the field one.
    it('refuses a field only a constraint reads', () => {
      const { errors } = persona(
        '  style: "terse"\n  constraints { style == "terse" }'
      );

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      ]);
    });

    // A typed field with no value was "a field a host supplies", and nothing
    // supplies or reads one: refused by name like any unread key, and a key
    // the runtime reads gets nothing from a type either.
    it('refuses a typed field with no value', () => {
      const { errors, warnings } = persona('  budget: Int');

      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      ]);
      expect(warnings).toEqual([]);
    });

    it.each(['temperature: Float', 'maxTokens: Int', 'version: String'])(
      'refuses `%s`: a key the runtime or the registry reads needs a value',
      (member) => {
        const { errors } = persona(`  ${member}`);

        expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_TYPE_MISMATCH]);
        expect(errors[0]!.message).toContain('has a type and no value');
      }
    );
  });

  describe('enum-valued properties', () => {
    // These three were **warnings** until 2026-09-30, on the recorded grounds
    // that an invalid `output_format` "maps to nothing" while an invalid tone,
    // depth or verbosity "still reaches the prompt". Measured, that premise is
    // false for two of the three: `depthGuidance` and `verbosityGuidance` have
    // no entry for a value outside their union either, so the instruction
    // silently disappeared — exactly the reason `output_format` was an error.
    // And what an invalid tone does reach the prompt with is a typo presented
    // to a model as an instruction. Four closed vocabularies, one severity.
    it.each([
      ['tone', 'profesional'],
      ['depth', 'deeep'],
      ['verbosity', 'chatty'],
      ['output_format', 'mardown'],
    ])('rejects an invalid %s', (property, value) => {
      const { errors, warnings } = persona(`  ${property}: ${value}`);

      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
      expect(headlines(errors)[0]).toContain(value);
      expect(codes(warnings)).not.toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
    });

    it('lists the accepted values', () => {
      const { errors } = persona('  tone: profesional');

      expect(errors[0].message).toContain('formal');
      // `rigorous` is one of the twenty-four tones `Tone` declares. A second
      // list that held twelve of them refused it for a day.
      expect(errors[0].message).toContain('rigorous');
    });

    it('accepts every tone the language declares, not a subset of them', () => {
      // The vocabulary has one declaration (`TONES` in `src/types`). A copy of
      // it in `runtime/cognitive.ts` listed half, and `tone: rigorous` — used
      // by the standard library — stopped being accepted.
      for (const tone of TONES) {
        const { errors } = persona(`  tone: ${tone}`);
        expect(codes(errors), tone).not.toContain(
          ErrorCode.SEMANTIC_TYPE_MISMATCH
        );
      }
      expect(TONES.length).toBeGreaterThan(20);
    });

    it('accepts the tones the standard library ships', () => {
      for (const tone of ['balanced', 'concise', 'creative', 'critical']) {
        const { errors, warnings } = persona(`  tone: ${tone}`);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
      }
    });

    it.each([
      ['tone', 'direct'],
      ['depth', 'exhaustive'],
      ['verbosity', 'minimal'],
      ['output_format', 'markdown'],
    ])('accepts a valid %s', (property, value) => {
      const { errors } = persona(`  ${property}: ${value}`);

      expect(errors).toEqual([]);
    });

    it('accepts the value as a string too', () => {
      const { errors } = persona('  output_format: "markdown"');

      expect(errors).toEqual([]);
    });

    it('reads an uppercase value as the value it is (ADR-042 D3)', () => {
      // `ADR`, `RFC`, `PRD` and `C4` are output formats whose name is
      // uppercase. Unquoted, the parser used to read them as a type reference
      // and the analyzer refused the setting; in a persona body a bare name
      // with no `=` is now always a value, so the setting is the format.
      const { errors } = persona('  output_format: ADR');

      expect(errors).toEqual([]);
    });

    it('accepts the quoted form of an uppercase value', () => {
      const { errors } = persona('  output_format: "ADR"');

      expect(errors).toEqual([]);
    });
  });

  describe('inheritance and composition sit side by side', () => {
    // `extends` was removed from the grammar on 2026-09-30 (ADR-009 D1) and is
    // back on 2026-10-02 (ADR-010): D1's objection held only for the variant
    // where a child could stay contract-free, which `E_SEMANTIC_033` makes
    // impossible. The two are different jobs — `extends` overrides values,
    // `requires` unions checks — and this file keeps both honest.
    it('accepts a single parent', () => {
      const { errors } = analyzeSource(
        'persona Base { intent: "base" tone: formal }\npersona Child extends Base { intent: "child" }'
      );

      expect(errors).toEqual([]);
    });

    it('refuses a second parent at parse, and names composition', () => {
      const result = parse(
        'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C extends A, B { intent: "c" }'
      );

      const messages = result.ok
        ? result.value.errors.map((e) => e.message)
        : result.error.map((e) => e.message);

      expect(messages.join('\n')).toContain('extends more than one persona');
      expect(messages.join('\n')).toContain('requires(TheSkill)');
    });

    it('accepts requires(...) against a declared skill', () => {
      const { errors } = analyzeSource(
        'skill Shared { instructions: "be careful" }\npersona Child requires(Shared) { intent: "child" }'
      );

      expect(codes(errors)).not.toContain(ErrorCode.SEMANTIC_UNKNOWN_SKILL);
      expect(errors).toEqual([]);
    });

    it('refuses requires(...) naming something undeclared', () => {
      const { errors } = analyzeSource('persona Child requires(Ghost) {}');

      // A `requires` that resolves to nothing would be a persona quietly
      // composed of nothing.
      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_UNKNOWN_SKILL);
      expect(headlines(errors)).toContainEqual(
        expect.stringContaining('Unknown skill: Ghost')
      );
    });

    it('refuses requires(...) naming something that is not a skill', () => {
      const { errors } = analyzeSource(
        'persona Other { intent: "x" }\npersona Child requires(Other) {}'
      );

      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
      expect(headlines(errors)).toContainEqual(
        expect.stringContaining('Other is not a skill')
      );
    });
  });
});
