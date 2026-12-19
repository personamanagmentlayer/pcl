/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a constraint on a vocabulary key reads the word as its value
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tone: formal` is accepted alone. Adding `constraints { tone == "formal" }`
 * used to report `E_TYPE_002 Unknown identifier: formal` on the property: the
 * constraint resolved the field's type by checking its value as an
 * expression, where a bare word is a reference.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

function check(source: string): { errors: PCLError[]; warnings: PCLError[] } {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: [...analysis.value.errors],
    warnings: [...analysis.value.warnings],
  };
}

const persona = (setting: string, rule: string): string =>
  `persona A {\n  ${setting}\n  constraints {\n    ${rule}\n  }\n}\n`;

describe('a vocabulary word under an expression constraint', () => {
  it('accepts a satisfied constraint on a bare word', () => {
    const { errors, warnings } = check(
      persona('tone: formal', 'tone == "formal"')
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('verifies the word against the bound: a violation is E_SEMANTIC_013 on the rule', () => {
    const { errors } = check(persona('tone: formal', 'tone != "formal"'));
    expect(errors.map((e) => [e.code, e.span?.start.line, e.span?.start.column])).toEqual([
      ['E_SEMANTIC_013', 4, 5],
    ]);
    expect(errors[0]!.message).toContain('declared as "formal"');
  });

  it('an out-of-vocabulary word is reported once, by its key, not as an unknown identifier', () => {
    const { errors } = check(persona('depth: deep', 'depth == "deep"'));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_007']);
  });

  it('a word on a key that reads none is still refused once (ADR-042 D3)', () => {
    const { errors } = check(persona('intent: foo', 'intent == "x"'));
    expect(errors.map((e) => [e.code, e.span?.start.line])).toEqual([
      ['E_TYPE_002', 2],
    ]);
    expect(errors[0]!.message).toContain("'intent' reads no bare word");
  });

  it('a bare word on the constraint side stays a reference, with the literal named as the fix', () => {
    const { errors } = check(persona('tone: formal', 'tone == formal'));
    expect(errors.map((e) => [e.code, e.span?.start.line])).toEqual([
      ['E_TYPE_002', 4],
    ]);
    expect(errors[0]!.message).toContain('write the value as a literal');
  });
});
