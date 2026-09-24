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
 * against their closed set, and inheritance — which the runtime never applies —
 * is refused rather than honoured by halves.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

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
    it('reports a property the runtime does not apply', () => {
      const { errors, warnings } = persona('  seniority: "principal"');

      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([
        ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
      ]);
      expect(headlines(warnings)[0]).toContain(
        "'seniority' is not read by the runtime or published to the registry"
      );
    });

    it('names both consumers, so the author knows where to look', () => {
      const { warnings } = persona('  autonomy_profile: "high"');

      expect(warnings[0].message).toContain('The runtime applies');
      expect(warnings[0].message).toContain('the registry publishes');
    });

    it('reports every unread property, not just the first', () => {
      const { warnings } = persona(
        '  intent: "x"\n  seniority: "principal"\n  archetype: "architect"'
      );

      expect(warnings).toHaveLength(2);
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

    it('stays quiet on a field a constraint verifies against', () => {
      // The analyzer reads it even though the runtime does not.
      const { warnings } = persona(
        '  style: "terse"\n  constraints { style == "terse" }'
      );

      expect(codes(warnings)).not.toContain(
        ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED
      );
    });

    it('still reports a field no constraint mentions', () => {
      const { warnings } = persona(
        '  style: "terse"\n  cadence: "slow"\n  constraints { style == "terse" }'
      );

      expect(headlines(warnings)).toContainEqual(
        expect.stringContaining("'cadence' is not read")
      );
      expect(headlines(warnings)).not.toContainEqual(
        expect.stringContaining("'style' is not read")
      );
    });

    it('says nothing about a typed field with no value', () => {
      // `model: String` declares a field a host supplies, not a setting.
      const { warnings } = persona('  budget: Number');

      expect(codes(warnings)).not.toContain(
        ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED
      );
    });
  });

  describe('enum-valued properties', () => {
    it.each([
      ['tone', 'profesional'],
      ['depth', 'deeep'],
      ['verbosity', 'chatty'],
    ])(
      'warns about an invalid %s, which still reaches the prompt',
      (property, value) => {
        const { errors, warnings } = persona(`  ${property}: ${value}`);

        expect(errors).toEqual([]);
        expect(codes(warnings)).toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
        expect(headlines(warnings)[0]).toContain(value);
      }
    );

    it('rejects an invalid output_format, which maps to nothing', () => {
      const { errors } = persona('  output_format: mardown');

      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
      expect(headlines(errors)[0]).toContain('mardown');
    });

    it('lists the accepted values', () => {
      const { warnings } = persona('  tone: profesional');

      expect(warnings[0].message).toContain('formal');
      expect(warnings[0].message).toContain('rigorous');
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

    it('catches an uppercase value read as a type', () => {
      // `ADR`, `RFC`, `PRD` and `C4` are output formats whose name is
      // uppercase; unquoted, the parser reads them as a type reference and the
      // setting would never reach the runtime.
      const { errors } = persona('  output_format: ADR');

      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_TYPE_MISMATCH);
      expect(errors[0].message).toContain('declares a field of type ADR');
      expect(errors[0].message).toContain('output_format: "ADR"');
    });

    it('accepts the quoted form of an uppercase value', () => {
      const { errors } = persona('  output_format: "ADR"');

      expect(errors).toEqual([]);
    });
  });

  describe('inheritance', () => {
    it('refuses a persona that extends another', () => {
      const { errors } = analyzeSource(
        'persona Base { intent: "base" }\npersona Child extends Base { intent: "child" }'
      );

      expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED);
      expect(headlines(errors)).toContainEqual(
        expect.stringContaining('Persona inheritance is not implemented')
      );
    });

    it('says what the child would silently lose', () => {
      const { errors } = analyzeSource(
        'persona Base { intent: "base" }\npersona Child extends Base {}'
      );

      const reported = errors.find((e) =>
        e.message.includes('inheritance is not implemented')
      );
      expect(reported?.message).toContain("'Child'");
      expect(reported?.message).toContain("'Base'");
      expect(reported?.message).toContain('as a skill both personas list');
    });

    it('still reports an unknown parent as unknown', () => {
      const { errors } = analyzeSource('persona Child extends Ghost {}');

      expect(headlines(errors)).toContainEqual(
        expect.stringContaining('Unknown persona: Ghost')
      );
    });
  });
});
