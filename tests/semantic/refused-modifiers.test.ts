/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — E_SEMANTIC_106: a modifier nothing applies is refused
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `priv` fed only the module-visibility pass, which could never fire and was
 * removed on 2026-10-17. Visibility is `export` (ADR-035): a declaration is
 * private unless it is exported, so `priv` promised a privacy nothing
 * enforced. `mut`, `static`, `abstract`, `final` and `async` were accepted on
 * a persona or a team and read by nothing at all.
 *
 * The parser still accepts each, so the refusal can point at the modifier
 * itself. A `fn` refuses its own modifiers as a signature problem
 * (`E_SEMANTIC_065`); only `priv` is `E_SEMANTIC_106` there, like everywhere.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

function errorsOf(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors;
}

function spanText(source: string, error: PCLError): string {
  return source.slice(error.span!.start.offset, error.span!.end.offset);
}

describe('priv', () => {
  it.each([
    ['a persona', 'priv persona P { intent: "p" }'],
    ['a team', 'persona P { intent: "p" }\npriv team T { members: [P] }'],
    ['a type', 'priv type T = String'],
    ['an exported declaration', 'export priv persona P { intent: "p" }'],
    [
      'a declaration inside a module',
      'module M {\n  priv persona P { intent: "p" }\n}',
    ],
  ])('is refused on %s, at the modifier', (_case, source) => {
    const errors = errorsOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_106']);
    expect(errors[0]!.message).toContain(
      "'priv' is not a PCL visibility: a declaration is private unless it is exported"
    );
    expect(errors[0]!.message).toContain('Write `export`');
    expect(spanText(source, errors[0]!)).toBe('priv');
  });

  it('is refused on a fn under its own code, not as a signature problem', () => {
    const source = 'priv fn check(a: String) -> { ok: Bool }';
    const codes = errorsOf(source).map((e) => e.code);

    expect(codes).toContain('E_SEMANTIC_106');
    expect(codes).not.toContain('E_SEMANTIC_065');
  });
});

describe('modifiers nothing reads', () => {
  it.each(['mut', 'static', 'abstract', 'final', 'async'])(
    "refuses '%s' on a persona, at the modifier",
    (modifier) => {
      const source = `${modifier} persona P { intent: "p" }`;
      const errors = errorsOf(source);

      expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_106']);
      expect(errors[0]!.message).toContain(
        `'${modifier}' has no meaning on a persona: nothing reads it`
      );
      expect(spanText(source, errors[0]!)).toBe(modifier);
    }
  );

  it('leaves a fn modifier to the signature check', () => {
    const codes = errorsOf('static fn check(a: String) -> { ok: Bool }').map(
      (e) => e.code
    );
    expect(codes).toContain('E_SEMANTIC_065');
    expect(codes).not.toContain('E_SEMANTIC_106');
  });

  it('accepts pub, which marks the symbol exported', () => {
    expect(errorsOf('pub persona P { intent: "p" }')).toEqual([]);
  });
});
