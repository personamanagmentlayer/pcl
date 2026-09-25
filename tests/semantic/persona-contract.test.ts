/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser & Semantic Tests: the verified persona contract (ADR-005)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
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
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);
const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

const persona = (body: string) => `persona P {\n  intent: "x"\n${body}\n}`;

describe('verify block — parsing (ADR-005 D1)', () => {
  it('binds contract names to verifier identifiers', () => {
    const program = parseSource(
      persona(
        '  verify {\n    secrets: "output.no-secrets"\n    shape: "output.json-schema"\n  }'
      )
    ).program;

    const decl = program.statements[0] as AST.PersonaDeclaration;
    const block = decl.body.members.find(
      (m): m is AST.PersonaVerifyDeclaration =>
        m.kind === 'PersonaVerifyDeclaration'
    );

    expect(block?.bindings.map((b) => [b.name.name, b.verifier.value])).toEqual(
      [
        ['secrets', 'output.no-secrets'],
        ['shape', 'output.json-schema'],
      ]
    );
  });

  it('refuses a binding whose value is not a string', () => {
    const parsed = parseSource(persona('  verify { secrets: noSecrets }'));
    expect(headlines(parsed.errors)[0]).toContain(
      'Expected a verifier identifier string for contract "secrets"'
    );
  });

  it('parses both violation policies', () => {
    const fail = parseSource(
      persona('  verify { s: "output.no-secrets" }\n  on_violation: fail')
    ).program;
    const regenerate = parseSource(
      persona(
        '  verify { s: "output.no-secrets" }\n  on_violation: regenerate(2)'
      )
    ).program;

    const policyOf = (program: AST.Program) => {
      const decl = program.statements[0] as AST.PersonaDeclaration;
      const member = decl.body.members.find(
        (m): m is AST.PersonaOnViolationDeclaration =>
          m.kind === 'PersonaOnViolationDeclaration'
      );
      return member?.policy;
    };

    expect(policyOf(fail)?.kind).toBe('ViolationPolicyFail');
    const policy = policyOf(regenerate);
    expect(policy?.kind).toBe('ViolationPolicyRegenerate');
    expect((policy as AST.ViolationPolicyRegenerate).attempts?.value).toBe(2);
  });

  it('refuses an unknown violation policy', () => {
    const parsed = parseSource(
      persona('  verify { s: "output.no-secrets" }\n  on_violation: ignore')
    );
    expect(headlines(parsed.errors)[0]).toContain(
      'Expected a violation policy: "fail" or "regenerate(N)"'
    );
  });

  it('leaves `verify` usable as an ordinary property name', () => {
    // Contextual keyword: reserving the word would break existing files.
    const parsed = parseSource(persona('  verify: "by hand"'));
    expect(parsed.errors).toEqual([]);
  });
});

describe('verify block — analysis (ADR-005 D1, D4b)', () => {
  it('accepts a well-formed contract', () => {
    const { errors } = analyzeSource(
      persona(
        '  verify { secrets: "output.no-secrets" }\n  on_violation: regenerate(2)'
      )
    );
    expect(errors).toEqual([]);
  });

  it('refuses a verifier identifier that is not one', () => {
    const { errors } = analyzeSource(
      persona('  verify { secrets: "rm -rf /" }')
    );
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_INVALID_VERIFIER_ID);
    expect(headlines(errors)[0]).toContain('Invalid verifier identifier');
  });

  it('refuses two contracts with the same name', () => {
    const { errors } = analyzeSource(
      persona(
        '  verify {\n    s: "output.no-secrets"\n    s: "output.json-schema"\n  }'
      )
    );
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT
    );
  });

  it('refuses two verify blocks', () => {
    const { errors } = analyzeSource(
      persona(
        '  verify { a: "output.no-secrets" }\n  verify { b: "output.json-schema" }'
      )
    );
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT
    );
  });

  it('refuses an empty verify block rather than treating it as no contract', () => {
    const { errors } = analyzeSource(persona('  verify { }'));
    expect(headlines(errors)[0]).toContain('Empty verify block');
  });

  it('refuses on_violation with no contract to violate', () => {
    // Declared and inert is the defect this project does not add more of.
    const { errors } = analyzeSource(persona('  on_violation: regenerate(2)'));
    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED);
    expect(headlines(errors)[0]).toContain(
      'declares on_violation without a verify block'
    );
  });

  it('refuses an unbounded regeneration', () => {
    const { errors } = analyzeSource(
      persona(
        '  verify { s: "output.no-secrets" }\n  on_violation: regenerate()'
      )
    );
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_INVALID_REGENERATE_BOUND
    );
    expect(headlines(errors)[0]).toContain('Unbounded regeneration');
  });

  it.each([0, 4, 2.5])(
    'refuses the out-of-range regeneration bound %s',
    (value) => {
      const { errors } = analyzeSource(
        persona(
          `  verify { s: "output.no-secrets" }\n  on_violation: regenerate(${value})`
        )
      );
      expect(codes(errors)).toContain(
        ErrorCode.SEMANTIC_INVALID_REGENERATE_BOUND
      );
    }
  );

  it('refuses a negative bound at parse time', () => {
    // A negative literal is not a number token in this position; the bound is
    // refused before analysis rather than reaching the runtime.
    const parsed = parseSource(
      persona(
        '  verify { s: "output.no-secrets" }\n  on_violation: regenerate(-1)'
      )
    );
    expect(headlines(parsed.errors)[0]).toContain('Expected number');
  });

  it('accepts the whole allowed range', () => {
    for (const value of [1, 2, 3]) {
      const { errors } = analyzeSource(
        persona(
          `  verify { s: "output.no-secrets" }\n  on_violation: regenerate(${value})`
        )
      );
      expect(errors).toEqual([]);
    }
  });
});

describe('on_stream (ADR-005 D3)', () => {
  it.each(['auto', 'buffer', 'refuse'] as const)('parses %s', (mode) => {
    const program = parseSource(persona(`  on_stream: ${mode}`)).program;
    const decl = program.statements[0] as AST.PersonaDeclaration;
    const member = decl.body.members.find(
      (m): m is AST.PersonaOnStreamDeclaration =>
        m.kind === 'PersonaOnStreamDeclaration'
    );
    expect(member?.mode).toBe(mode);
  });

  it('refuses an unknown streaming policy', () => {
    const parsed = parseSource(persona('  on_stream: incremental'));
    expect(headlines(parsed.errors)[0]).toContain(
      'Expected a streaming policy: "auto", "buffer" or "refuse"'
    );
  });

  it('refuses two on_stream declarations', () => {
    const { errors } = analyzeSource(
      persona('  on_stream: buffer\n  on_stream: refuse')
    );
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT
    );
  });

  it('is meaningful without a contract, so it is not reported as inert', () => {
    // Unlike on_violation: a provider that cannot stream makes `refuse`
    // consequential even when the persona verifies nothing.
    const { errors } = analyzeSource(persona('  on_stream: refuse'));
    expect(errors).toEqual([]);
  });
});
