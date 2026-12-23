/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: Compile-Time Verification of Expression Constraints
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime never evaluates expression constraints. Each one must therefore
 * be verified by the analyzer, or reported as not enforced.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

/**
 * A persona property is one something reads (E_SEMANTIC_138): the neutral
 * fields these cases constrain are declared by an interface — the shape every
 * implementer states, which a constraint then checks — with optional members,
 * so the interface itself asks for nothing.
 */
const FIELDS =
  'interface Fields { offset?: Float\n  style?: String\n  verbose?: Bool\n  budget?: Int\n  plan?: String }\n';

function analyzePersona(body: string) {
  // After the persona, so a line a case asserts is the line it wrote.
  const parsed = parse(
    `persona Assistant implements Fields {\n${body}\n}\n${FIELDS}`
  );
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

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

describe('Expression constraint verification', () => {
  describe('constraints verified against literal values', () => {
    it('reports a violated numeric constraint at the constraint', () => {
      const { errors, warnings } = analyzePersona(
        '  temperature: 1.5\n  constraints {\n    temperature <= 1.0\n  }'
      );

      expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION]);
      expect(headlines(errors)).toEqual([
        "Constraint 'temperature <= 1' is violated: 'temperature' is declared as 1.5",
      ]);
      expect(errors[0].span?.start.line).toBe(4);
      expect(warnings).toEqual([]);
    });

    it('accepts satisfied constraints without diagnostics', () => {
      const { errors, warnings } = analyzePersona(
        [
          '  temperature: 0.7',
          '  maxTokens: Int = 4096',
          '  constraints {',
          '    temperature >= 0.0',
          '    temperature <= 1.0',
          '    maxTokens <= 8000',
          '  }',
        ].join('\n')
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('folds negative literals on both sides', () => {
      expect(
        analyzePersona('  offset: -0.5\n  constraints { offset >= -1 }').errors
      ).toEqual([]);
      expect(
        codes(
          analyzePersona('  offset: -0.5\n  constraints { offset <= -1 }')
            .errors
        )
      ).toEqual([ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION]);
    });

    // `model` and `tier` are runtime properties with their own diagnostics
    // (E_SEMANTIC_020/021): these tests use neutral field names.
    it('verifies string equality and inequality', () => {
      expect(
        codes(
          analyzePersona(
            '  style: "terse"\n  constraints { style == "verbose" }'
          ).errors
        )
      ).toEqual([ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION]);

      const { errors, warnings } = analyzePersona(
        '  style: "terse"\n  constraints { style != "verbose" }'
      );
      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('verifies boolean equality', () => {
      expect(
        codes(
          analyzePersona('  verbose: true\n  constraints { verbose == false }')
            .errors
        )
      ).toEqual([ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION]);
    });
  });

  describe('constraints that cannot be verified', () => {
    it('warns when the field has no literal value', () => {
      const { errors, warnings } = analyzePersona(
        // A value that is not a literal: declared, typed, and not decidable at
        // compile time. (A type with no value is refused — E_SEMANTIC_007.)
        '  budget: Int = 4000 + 4000\n  constraints { budget <= 8000 }'
      );

      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([
        ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
      ]);
      expect(headlines(warnings)).toEqual([
        "Constraint 'budget <= 8000' cannot be verified at compile time and is not enforced at runtime",
      ]);
    });

    it('never evaluates a matches pattern', () => {
      // A catastrophic-backtracking pattern must not be executed by the compiler
      const { errors, warnings } = analyzePersona(
        '  name: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!"\n  constraints { name matches "(a+)+$" }'
      );

      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([
        ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
      ]);
    });

    it('warns for membership constraints', () => {
      const { errors, warnings } = analyzePersona(
        '  plan: "gold"\n  constraints { plan in ["gold", "silver"] }'
      );

      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([
        ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
      ]);
    });

    it('does not verify a constraint whose operator is invalid for the field', () => {
      const { errors, warnings } = analyzePersona(
        '  name: "bob"\n  constraints { name <= 3 }'
      );

      expect(errors.length).toBeGreaterThan(0);
      expect(codes(errors)).not.toContain(
        ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION
      );
      expect(warnings).toEqual([]);
    });

    it('reports an unknown field once, without further diagnostics', () => {
      const { errors, warnings } = analyzePersona(
        '  constraints { maxContextDrift <= 0.1 }'
      );

      expect(headlines(errors)).toEqual([
        'Constraint references unknown field: maxContextDrift',
      ]);
      expect(warnings).toEqual([]);
    });
  });

  describe('contradictory constraints', () => {
    const contradictions = (body: string) =>
      analyzePersona(body).warnings.filter(
        (w) => w.code === ErrorCode.SEMANTIC_CONTRADICTORY_CONSTRAINTS
      );

    it('warns once per field when the bounds leave no value', () => {
      const found = contradictions(
        '  x: Int\n  constraints {\n    x > 100\n    x < 50\n    x < 40\n  }'
      );

      expect(headlines(found)).toEqual([
        "Contradictory constraints on 'x': no value satisfies both 'x > 100' and 'x < 50'",
      ]);
    });

    it.each([
      ['x == 5', 'x == 6'],
      ['x > 5', 'x <= 5'],
      ['x >= 6', 'x < 6'],
    ])('detects "%s" with "%s"', (first, second) => {
      expect(
        contradictions(
          `  x: Int\n  constraints {\n    ${first}\n    ${second}\n  }`
        )
      ).toHaveLength(1);
    });

    it('accepts a range reduced to a single value', () => {
      expect(
        contradictions('  x: Int\n  constraints {\n    x >= 5\n    x <= 5\n  }')
      ).toEqual([]);
    });
  });
});
