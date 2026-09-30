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

  describe('composition replaces inheritance', () => {
    // Until 2026-09-30 `extends` parsed and was refused at analysis. It is out
    // of the grammar now: inheritance has no answer to "does the child inherit
    // the parent's `verify` block" that does not either make governance
    // unreadable or make it launderable (ADR-009 D1).
    it.each(['extends', 'implements'])(
      'refuses %s at parse, and names the replacement',
      (keyword) => {
        const result = parse(
          `persona Base { intent: "base" }\npersona Child ${keyword} Base { intent: "child" }`
        );

        const messages = result.ok
          ? result.value.errors.map((e) => e.message)
          : result.error.map((e) => e.message);

        expect(messages.join('\n')).toContain('not part of PCL');
        expect(messages.join('\n')).toContain('requires(TheSkill)');
      }
    );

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
