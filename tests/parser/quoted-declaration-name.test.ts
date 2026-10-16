/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `persona "Name"` is refused by name, with the fix (D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This single mistake accounted for **65 occurrences across the guides and
 * 58 of the 110 documentation blocks that did not parse** — by a wide margin
 * the most common way a file written from the older documentation fails.
 *
 * What it used to produce was `Expected identifier at 1:9`: true, and of no
 * use whatever. The author cannot tell from it that the quotes are the
 * problem, and the declaration then fails to open, so a cascade of further
 * errors buries even that.
 *
 * Two decisions are asserted here:
 *
 *  - the quoted form is **refused**, not accepted. Accepting it would give
 *    one thing two spellings — the defect ADR-023 removed from `provider:`
 *    the same day — and a quoted name is not a name: it would admit
 *    `persona "my persona"`, which nothing could then reference;
 *  - the error is **recovered**, so the author sees one sentence naming the
 *    replacement rather than a cascade.
 */

import { parse } from '../../src/parser';
import { ErrorCode } from '../../src/types';

function diagnose(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value;
}

describe('a declaration named by a string', () => {
  it.each([
    ['persona', 'persona "AuthAPIBuilder" {\n  intent: "x"\n}'],
    ['team', 'team "Review" {\n  members: [A]\n  merge: consensus\n}'],
    ['skill', 'skill "Secure" {\n  category: "security"\n}'],
    ['workflow', 'workflow "Run" {\n  steps: A -> B\n}'],
  ])('is refused on a %s, once', (_kind, source) => {
    const { errors } = diagnose(source);

    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe(ErrorCode.PARSE_UNEXPECTED_TOKEN);
    expect(errors[0]!.message).toContain(
      'named by an identifier, not a string'
    );
  });

  it('names the identifier to write instead', () => {
    const { errors } = diagnose('persona "AuthAPIBuilder" { intent: "x" }');
    expect(errors[0]!.message).toContain('write `AuthAPIBuilder`');
    // And where the human-readable form belongs.
    expect(errors[0]!.message).toContain('name: "AuthAPIBuilder"');
  });

  it('builds an identifier out of a name that is not one', () => {
    const { errors } = diagnose('persona "Auth API Builder" { intent: "x" }');
    expect(errors[0]!.message).toContain('write `AuthAPIBuilder`');
    expect(errors[0]!.message).toContain('name: "Auth API Builder"');
  });

  it('recovers, so the rest of the declaration still parses', () => {
    // The whole point: one error, and the body is read. Before, the
    // declaration failed to open and every member produced its own error.
    const { program, errors } = diagnose(
      'persona "AuthAPIBuilder" {\n  intent: "build an API"\n  tone: critical\n}'
    );

    expect(errors).toHaveLength(1);
    expect(program.statements).toHaveLength(1);
    const declaration = program.statements[0] as {
      kind: string;
      id: { name: string };
    };
    expect(declaration.kind).toBe('PersonaDeclaration');
    expect(declaration.id.name).toBe('AuthAPIBuilder');
  });

  it('leaves the correct spelling alone', () => {
    expect(diagnose('persona AuthAPIBuilder { intent: "x" }').errors).toEqual(
      []
    );
  });
});
