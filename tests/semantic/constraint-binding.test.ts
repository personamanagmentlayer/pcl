/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Bound textual constraints (ADR-005 D7, ROADMAP 6.5)
 *
 * A `constraints { }` sentence becomes a control only when the author binds it
 * to a `verify { }` contract. PCL never infers a check from the words, so what
 * there is to test is the opposite: that a written binding must resolve, and
 * that everything left unbound is reported as what it is — prompt text.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import * as AST from '../../src/ast';
import { ErrorCode, type PCLError } from '../../src/types';

function parsePersona(body: string) {
  const parsed = parse(`persona Assistant {\n${body}\n}`);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function analyzePersona(body: string) {
  const analysis = analyze(parsePersona(body));
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

function constraintItems(body: string): readonly AST.ConstraintItem[] {
  const program = parsePersona(body);
  const persona = program.statements[0] as AST.PersonaDeclaration;
  const block = persona.body.members.find(
    (m) => m.kind === 'ConstraintBlock'
  ) as AST.ConstraintBlock;
  return block.items;
}

const BOUND = [
  '  verify { secrets: "output.no-secrets" }',
  '  constraints {',
  '    "never put a credential in the answer" -> secrets',
  '    "prefer short answers"',
  '  }',
].join('\n');

describe('parsing', () => {
  it('reads "text" -> contract as a bound constraint', () => {
    const items = constraintItems(BOUND);

    expect(items.map((i) => i.kind)).toEqual([
      'BoundConstraint',
      'StringConstraint',
    ]);
    const bound = items[0] as Extract<
      AST.ConstraintItem,
      { kind: 'BoundConstraint' }
    >;
    expect(bound.value).toBe('never put a credential in the answer');
    expect(bound.contract.name).toBe('secrets');
  });

  it('spans the whole binding, not just the sentence', () => {
    const bound = constraintItems(BOUND)[0];
    expect(bound.span.start.line).toBe(4);
    // The span has to reach past the arrow, or an editor would underline the
    // string and leave the name that is actually wrong unmarked.
    expect(bound.span.end.column).toBeGreaterThan(bound.span.start.column + 40);
  });

  it('keeps an unbound sentence a plain string constraint', () => {
    const items = constraintItems('  constraints { "be brief" }');
    expect(items.map((i) => i.kind)).toEqual(['StringConstraint']);
  });

  it('still reads an expression constraint beside a bound one', () => {
    const items = constraintItems(
      [
        '  temperature: 0.2',
        '  verify { secrets: "output.no-secrets" }',
        '  constraints {',
        '    "no credential" -> secrets',
        '    temperature <= 1.0',
        '  }',
      ].join('\n')
    );
    expect(items.map((i) => i.kind)).toEqual([
      'BoundConstraint',
      'ExprConstraint',
    ]);
  });
});

describe('a binding must resolve', () => {
  it('refuses a binding to a contract the verify block does not declare', () => {
    const { errors } = analyzePersona(
      [
        '  verify { secrets: "output.no-secrets" }',
        '  constraints { "cite your sources" -> citations }',
      ].join('\n')
    );

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT,
    ]);
    expect(headlines(errors)).toEqual([
      "Constraint is bound to unknown contract 'citations' in persona 'Assistant'",
    ]);
    expect(errors[0].message).toContain('Bind it to one of: secrets');
  });

  it('refuses a binding when the persona declares no contract at all', () => {
    const { errors } = analyzePersona(
      '  constraints { "cite your sources" -> citations }'
    );

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT,
    ]);
    expect(headlines(errors)).toEqual([
      "Constraint is bound to contract 'citations', but persona 'Assistant' declares no verify block",
    ]);
    // The fix names the contract and leaves the verifier to the author: a
    // citation rule bound to `output.no-secrets`, which the help once
    // proposed, is a check that could never decide it.
    expect(errors[0].message).toContain(
      'verify { citations: "<verifier id>" }'
    );
    expect(errors[0].message).not.toContain('citations: "output.no-secrets"');
  });

  it('marks the contract name, not the whole constraint', () => {
    const { errors } = analyzePersona(
      '  constraints { "cite your sources" -> citations }'
    );
    // The sentence is fine; the name is what has to change.
    expect(errors[0].span?.start.column).toBeGreaterThan(20);
  });

  it('accepts a binding that resolves', () => {
    const { errors } = analyzePersona(
      [
        '  verify { secrets: "output.no-secrets" }',
        '  constraints { "no credential in the answer" -> secrets }',
      ].join('\n')
    );
    expect(errors).toEqual([]);
  });
});

describe('what stays prose says so', () => {
  it('reports the unbound constraints of a contracted persona, once', () => {
    const { errors, warnings } = analyzePersona(BOUND);

    expect(errors).toEqual([]);
    expect(codes(warnings)).toEqual([
      ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
    ]);
    expect(headlines(warnings)).toEqual([
      "1 constraint(s) of persona 'Assistant' reach the system prompt and are enforced by nothing",
    ]);
    expect(warnings[0].message).toContain('-> secrets');
  });

  it('counts every unbound sentence in a single diagnostic', () => {
    const { warnings } = analyzePersona(
      [
        '  verify { secrets: "output.no-secrets" }',
        '  constraints {',
        '    "a" -> secrets',
        '    "b"',
        '    "c"',
        '  }',
      ].join('\n')
    );

    expect(warnings).toHaveLength(1);
    expect(headlines(warnings)[0]).toContain('2 constraint(s)');
  });

  it('says nothing when every constraint is bound', () => {
    const { errors, warnings } = analyzePersona(
      [
        '  verify { secrets: "output.no-secrets" }',
        '  constraints { "no credential" -> secrets }',
      ].join('\n')
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('stays quiet for a persona with no contract to bind to', () => {
    // A warning the author cannot act on is how a project teaches people to
    // ignore warnings: with no verify block there is nothing to bind to, and
    // the system prompt already states these are guidance.
    const { errors, warnings } = analyzePersona(
      '  constraints { "be brief" "cite your sources" }'
    );

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('does not count an expression constraint as unenforced prose', () => {
    const { warnings } = analyzePersona(
      [
        '  temperature: 0.2',
        '  verify { secrets: "output.no-secrets" }',
        '  constraints {',
        '    "no credential" -> secrets',
        '    temperature <= 1.0',
        '  }',
      ].join('\n')
    );

    // The expression one is verified at compile time; it is neither prose nor
    // unenforced.
    expect(warnings).toEqual([]);
  });
});

describe('constraintText — the single reader every target goes through', () => {
  it('returns the sentence of both textual kinds and null for an expression', () => {
    const items = constraintItems(
      [
        '  temperature: 0.2',
        '  verify { secrets: "output.no-secrets" }',
        '  constraints {',
        '    "bound sentence" -> secrets',
        '    "plain sentence"',
        '    temperature <= 1.0',
        '  }',
      ].join('\n')
    );

    expect(items.map((item) => AST.constraintText(item))).toEqual([
      'bound sentence',
      'plain sentence',
      null,
    ]);
  });
});
