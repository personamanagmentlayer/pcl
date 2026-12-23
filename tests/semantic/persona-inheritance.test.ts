/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Inheritance that never inherits a contract (ADR-010)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-009 D1 removed `extends` because `persona B extends A` had two answers and
 * both were wrong: inherit A's `verify` and a persona's governance is only
 * readable by walking its ancestors; do not inherit it and extending a governed
 * persona **silently** produces an ungoverned one.
 *
 * ADR-010 keeps the second branch and deletes the word "silently": a child of a
 * governed persona must bind every contract name its parent bound, or the file
 * does not compile (`E_SEMANTIC_033`). That single obligation is what these
 * tests exist to hold in place. Everything else here — a single parent, cycles,
 * a boundary that may only narrow, `implements` as a shape that copies nothing —
 * is a decidable refusal, and a decidable refusal is never resolved by
 * declaration order.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

function parseSource(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value;
}

function analyzeSource(source: string) {
  const parsed = parseSource(source);
  expect(parsed.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.program);
  // `analyze` reports through `value.errors`; an Err is a crash, not a
  // diagnosis.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);
const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);
/** The suggestion is folded into the rendered message (formatErrorWithContext). */
const messages = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message);

const GOVERNED = `
persona Base {
  intent: "base"
  tone: formal
  constraints { "never quote a credential" -> secrets }
  verify { secrets: "output.no-secrets" }
}
`;

describe('a single parent (ADR-010 D1)', () => {
  it('accepts one parent and reports nothing', () => {
    const { errors, warnings } = analyzeSource(
      'persona Base { intent: "base" }\npersona Child extends Base { intent: "child" }'
    );

    expect(errors).toEqual([]);
    expect(codes(warnings)).not.toContain(
      ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED
    );
  });

  it('refuses a second parent in the grammar', () => {
    // Refused at parse, not at analysis: "one parent" is stateable in the
    // grammar, and a diamond that cannot be written needs no merge order.
    const { errors } = parseSource(
      'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C extends A, B { intent: "c" }'
    );

    expect(errors.map((e) => e.message).join('\n')).toContain(
      'extends more than one persona'
    );
  });

  it('resolves a parent declared after the child', () => {
    // Line order is not a rule a reader can predict (the reason skill fragments
    // are collected in a pass of their own, ADR-009).
    const { errors } = analyzeSource(
      'persona Child extends Base { intent: "child" }\npersona Base { intent: "base" }'
    );

    expect(errors).toEqual([]);
  });

  it('refuses a parent that is not declared', () => {
    const { errors } = analyzeSource('persona Child extends Ghost { }');

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_UNKNOWN_PARENT_PERSONA);
    expect(headlines(errors)).toContainEqual(
      expect.stringContaining('Unknown parent persona: Ghost')
    );
  });

  it('refuses a persona that extends itself', () => {
    const { errors } = analyzeSource('persona Loop extends Loop { }');

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_INHERITANCE_CYCLE);
  });

  it('refuses a cycle through an ancestor', () => {
    const { errors } = analyzeSource(
      'persona A extends B { intent: "a" }\npersona B extends A { intent: "b" }'
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_INHERITANCE_CYCLE);
    expect(headlines(errors)[0]).toContain('extends');
  });

  it('resolves a parent inside the same module', () => {
    const { errors } = analyzeSource(
      'module Pack { persona Base { intent: "base" }\npersona Child extends Base { intent: "child" } }'
    );

    expect(errors).toEqual([]);
  });
});

describe('the contract is not inherited; its shape is (ADR-010 D2)', () => {
  it('requires the child to bind every contract name the parent binds', () => {
    const { errors } = analyzeSource(
      `${GOVERNED}\npersona Child extends Base { intent: "child" }`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_UNBOUND_INHERITED_CONTRACT
    );
    expect(headlines(errors)).toContainEqual(
      expect.stringContaining(
        "Persona 'Child' does not bind contract 'secrets', which its parent 'Base' binds"
      )
    );
  });

  it('writes the line to add, because the obligation is only fair if named', () => {
    const { errors } = analyzeSource(
      `${GOVERNED}\npersona Child extends Base { intent: "child" }`
    );

    expect(messages(errors).join('\n')).toContain(
      'verify { secrets: "<verifier.id>" }'
    );
  });

  it('accepts a different verifier under the same contract name', () => {
    // The child is free of *how*, not of *what*: PCL cannot judge whether one
    // verifier is as strong as another, and pretending to would manufacture a
    // guarantee. What it guarantees is that the name is bound.
    const { errors } = analyzeSource(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  verify { secrets: "output.no-secrets-strict" }\n}`
    );

    expect(errors).toEqual([]);
  });

  it('refuses a child that binds an unrelated contract instead', () => {
    const { errors } = analyzeSource(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  verify { length: "output.max-length" }\n}`
    );

    // This is the case "the child must have *a* contract" would have let
    // through: a secret check replaced by a length check, undetectably.
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_UNBOUND_INHERITED_CONTRACT
    );
  });

  it('accepts a contract bound by a composed fragment', () => {
    // Composition is monotonic, so the check does run — whoever bound it.
    const { errors } = analyzeSource(
      `${GOVERNED}
skill Secretive {
  instructions: "Say nothing secret."
  verify { secrets: "output.no-secrets" }
}
persona Child extends Base requires(Secretive) { intent: "child" }`
    );

    expect(errors).toEqual([]);
  });

  it('carries the obligation down a chain of three', () => {
    const { errors } = analyzeSource(
      `${GOVERNED}
persona Mid extends Base {
  verify { secrets: "output.no-secrets" }
}
persona Leaf extends Mid { intent: "leaf" }`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_UNBOUND_INHERITED_CONTRACT
    );
    expect(headlines(errors).join('\n')).toContain("'Leaf'");
  });

  it('does not report an inherited bound constraint twice', () => {
    // `E_SEMANTIC_025` says "bound to an unknown contract" and `E_SEMANTIC_033`
    // says "bind what your parent binds". For one missing binding they are the
    // same edit, so only the one that names the parent is reported.
    const { errors } = analyzeSource(
      `${GOVERNED}\npersona Child extends Base {\n  intent: "child"\n  constraints { "never quote a token" -> secrets }\n}`
    );

    expect(codes(errors)).not.toContain(
      ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT
    );
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_UNBOUND_INHERITED_CONTRACT,
    ]);
  });

  it('still refuses a bound constraint pointing at nothing at all', () => {
    const { errors } = analyzeSource(
      'persona Lone {\n  intent: "x"\n  constraints { "be careful" -> ghost }\n}'
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT
    );
  });

  it('says nothing about on_violation, whose default is fail-closed', () => {
    const { errors } = analyzeSource(
      `persona Base {
  intent: "base"
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
}
persona Child extends Base {
  verify { secrets: "output.no-secrets" }
}`
    );

    expect(errors).toEqual([]);
  });
});

describe('an inherited boundary narrows, never widens (ADR-010 D5)', () => {
  it('refuses a child that allows a tool the parent does not', () => {
    const { errors } = analyzeSource(
      `persona Base {
  intent: "base"
  tools: { allowlist: ["read"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["read", "write"] }
}`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY
    );
    expect(headlines(errors)).toContainEqual(
      expect.stringContaining('allows tool "write"')
    );
    expect(headlines(errors)).toContainEqual(
      expect.stringContaining("ancestor 'Base'")
    );
  });

  it('refuses a child that allows a tool the parent denies', () => {
    const { errors } = analyzeSource(
      `persona Base {
  intent: "base"
  tools: { denylist: ["shell"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["shell"] }
}`
    );

    expect(headlines(errors)).toContainEqual(
      expect.stringContaining('which its ancestor')
    );
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY
    );
  });

  it('accepts a child that narrows the allowlist', () => {
    const { errors } = analyzeSource(
      `persona Base {
  intent: "base"
  tools: { allowlist: ["read", "write"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["read"] }
}`
    );

    expect(errors).toEqual([]);
  });

  it('refuses a child that relaxes a privacy policy its parent forbids', () => {
    const { errors } = analyzeSource(
      `persona Base {
  intent: "base"
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
}
persona Child extends Base {
  intent: "child"
  policies: { privacy_policies: { credential_exposure: "allowed" } }
}`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY
    );
  });
});

describe('implements is a shape that copies nothing (ADR-010 D6)', () => {
  const SHAPE = `
interface Auditable {
  intent: String
  verify { secrets }
}
`;

  it('accepts a persona that satisfies it', () => {
    const { errors } = analyzeSource(
      `${SHAPE}
persona Reporter implements Auditable {
  intent: "summarise an incident"
  verify { secrets: "output.no-secrets" }
}`
    );

    expect(errors).toEqual([]);
  });

  it('refuses a persona that does not bind a required contract', () => {
    const { errors } = analyzeSource(
      `${SHAPE}\npersona Reporter implements Auditable { intent: "x" }`
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_INTERFACE_NOT_SATISFIED);
    expect(headlines(errors)).toContainEqual(
      expect.stringContaining("contract 'secrets' is not bound")
    );
  });

  it('refuses a persona missing a required property', () => {
    const { errors } = analyzeSource(
      `interface Named { nickname: String }\npersona Reporter implements Named { intent: "x" }`
    );

    expect(headlines(errors)).toContainEqual(
      expect.stringContaining("property 'nickname' is missing")
    );
  });

  it('is satisfied by a property a parent supplies', () => {
    // The check runs against the effective shape: `implements` requires a
    // declaration, it does not care which level declared it.
    const { errors } = analyzeSource(
      `interface Named { nickname: String }
persona Base implements Named { intent: "base" nickname: "b" }
persona Child extends Base implements Named { intent: "child" }`
    );

    expect(errors).toEqual([]);
  });

  it('is satisfied by a contract a fragment binds', () => {
    const { errors } = analyzeSource(
      `${SHAPE}
skill Secretive {
  instructions: "Say nothing secret."
  verify { secrets: "output.no-secrets" }
}
persona Reporter implements Auditable requires(Secretive) { intent: "x" }`
    );

    expect(errors).toEqual([]);
  });

  it('refuses an interface that is not declared', () => {
    const { errors } = analyzeSource(
      'persona Reporter implements Ghost { intent: "x" }'
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_UNKNOWN_INTERFACE);
  });

  it('refuses a verifier identifier inside an interface', () => {
    // An interface that chose the verifier would be deciding its implementors'
    // checks, which is inheritance under another name.
    const { errors } = parseSource(
      'interface Auditable { verify { secrets: "output.no-secrets" } }'
    );

    expect(errors.map((e) => e.message).join('\n')).toContain(
      'requires a contract by name'
    );
  });

  it('accepts several interfaces', () => {
    const { errors } = analyzeSource(
      `interface A { intent: String }
interface B { verify { secrets } }
persona Both implements A, B {
  intent: "x"
  verify { secrets: "output.no-secrets" }
}`
    );

    expect(errors).toEqual([]);
  });
});
