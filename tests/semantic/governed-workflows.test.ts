/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser & Semantic Tests: Gates, Failure Policies, Conditions and Tiers (ADR-003)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const PERSONAS = `
persona Developer { intent: "Write code" }
persona Reviewer { intent: "Review code" }
persona Debugger { intent: "Diagnose failures" }
`;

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

const workflow = (body: string, declarations = '') =>
  `${PERSONAS}${declarations}\nworkflow W {\n${body}\n}`;

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);
const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

function workflowDecl(source: string): AST.WorkflowDeclaration {
  const { program, errors } = parseSource(source);
  expect(errors.map((e) => e.message)).toEqual([]);
  const decl = program.statements.find((s) => s.kind === 'WorkflowDeclaration');
  expect(decl).toBeDefined();
  return decl as AST.WorkflowDeclaration;
}

describe('Governed workflows (ADR-003)', () => {
  describe('gates', () => {
    const gated = workflow(`
  gates {
    types: "typescript.typecheck"
    tests: "typescript.test"
  }
  steps: Developer -> gate(types, tests) -> Reviewer`);

    it('parses the gates block and the gate step into dedicated nodes', () => {
      const decl = workflowDecl(gated);
      const gates = decl.body.members.find(
        (m) => m.kind === 'WorkflowGatesDeclaration'
      ) as AST.WorkflowGatesDeclaration;
      expect(gates.gates.map((g) => [g.name.name, g.verifier.value])).toEqual([
        ['types', 'typescript.typecheck'],
        ['tests', 'typescript.test'],
      ]);

      const steps = decl.body.members.find(
        (m) => m.kind === 'WorkflowStepsDeclaration'
      ) as AST.WorkflowStepsDeclaration;
      const sequence = steps.steps as AST.WorkflowSequenceExpr;
      const gateStep = sequence.steps[1] as AST.WorkflowGateExpr;
      expect(gateStep.kind).toBe('WorkflowGateExpr');
      expect(gateStep.gates.map((g) => g.name)).toEqual(['types', 'tests']);
    });

    it('accepts declared and used gates without diagnostics', () => {
      const { errors, warnings } = analyzeSource(gated);
      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('rejects a gate that is not declared', () => {
      const { errors } = analyzeSource(
        workflow(`
  gates { tests: "typescript.test" }
  steps: Developer -> gate(tests, lint)`)
      );
      expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNKNOWN_GATE]);
      expect(headlines(errors)[0]).toContain("Unknown gate 'lint'");
    });

    it('warns about a declared gate that no step uses', () => {
      const { errors, warnings } = analyzeSource(
        workflow(`
  gates { tests: "typescript.test" }
  steps: Developer`)
      );
      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([ErrorCode.SEMANTIC_UNKNOWN_GATE]);
      expect(headlines(warnings)[0]).toContain('verifies nothing');
    });

    it('rejects a duplicate gate binding', () => {
      const { errors } = analyzeSource(
        workflow(`
  gates {
    tests: "typescript.test"
    tests: "python.test"
  }
  steps: gate(tests)`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
      ]);
    });

    it.each(['npm test', '../run.sh', 'Typescript.Test', 'rm -rf /', ''])(
      'rejects the verifier identifier "%s"',
      (id) => {
        const { errors } = analyzeSource(
          workflow(`
  gates { tests: "${id}" }
  steps: gate(tests)`)
        );
        expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INVALID_VERIFIER_ID]);
      }
    );

    it('reports gate() without names as a parse error', () => {
      const { errors } = parseSource(
        workflow(`
  gates { tests: "typescript.test" }
  steps: gate()`)
      );
      expect(errors.map((e) => e.message).join('\n')).toContain(
        'gate() requires at least one gate name'
      );
    });

    it('requires a string verifier identifier', () => {
      const { errors } = parseSource(
        workflow(`
  gates { tests: typescript }
  steps: gate(tests)`)
      );
      expect(errors.map((e) => e.message).join('\n')).toContain(
        'Expected a verifier identifier string'
      );
    });

    it('keeps "gates" usable as a persona property name', () => {
      const { errors } = parseSource(`persona P { gates: 3 }`);
      expect(errors).toEqual([]);
    });
  });

  describe('on_failure', () => {
    it('accepts fail and a bounded escalation', () => {
      for (const policy of ['fail', 'escalate(Debugger, 2)']) {
        const { errors } = analyzeSource(
          workflow(`  on_failure: ${policy}\n  steps: Developer`)
        );
        expect(errors).toEqual([]);
      }
    });

    it('parses the escalation target and bound', () => {
      const decl = workflowDecl(
        workflow(`  on_failure: escalate(Debugger, 3)\n  steps: Developer`)
      );
      const member = decl.body.members.find(
        (m) => m.kind === 'WorkflowOnFailureDeclaration'
      ) as AST.WorkflowOnFailureDeclaration;
      const policy = member.policy as AST.FailurePolicyEscalate;
      expect(policy.kind).toBe('FailurePolicyEscalate');
      expect(policy.maxRounds?.value).toBe(3);
    });

    it('rejects an escalation without a bound', () => {
      const { errors } = analyzeSource(
        workflow(`  on_failure: escalate(Debugger)\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
      expect(errors[0].message).toContain('escalate(Debugger, 2)');
    });

    it.each(['0', '11', '1.5'])('rejects the escalation bound %s', (bound) => {
      const { errors } = analyzeSource(
        workflow(
          `  on_failure: escalate(Debugger, ${bound})\n  steps: Developer`
        )
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
    });

    it('rejects an unknown escalation persona', () => {
      const { errors } = analyzeSource(
        workflow(`  on_failure: escalate(Ghost, 2)\n  steps: Developer`)
      );
      expect(headlines(errors)).toEqual(['Unknown persona: Ghost']);
    });

    it('rejects an unknown policy', () => {
      const { errors } = parseSource(
        workflow(`  on_failure: ignore\n  steps: Developer`)
      );
      expect(errors.map((e) => e.message).join('\n')).toContain(
        'Expected a failure policy'
      );
    });
  });

  describe('retry, timeout and fallback', () => {
    it('accepts supported retry configurations', () => {
      const { errors } = analyzeSource(
        workflow(`
  retry: { count: 3, delay: 500ms, backoff: constant, maxDelay: 2s, jitter: false }
  timeout: 30m
  fallback: Reviewer
  steps: Developer`)
      );
      expect(errors).toEqual([]);
    });

    it.each(['11', '2.5'])('rejects the retry count %s', (count) => {
      const { errors } = analyzeSource(
        workflow(`  retry: ${count}\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
    });

    it.each(['fibonacci', 'random'])(
      'rejects the backoff strategy %s, which the runtime does not implement',
      (backoff) => {
        const { errors } = analyzeSource(
          workflow(
            `  retry: { count: 2, backoff: ${backoff} }\n  steps: Developer`
          )
        );
        expect(codes(errors)).toEqual([
          ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        ]);
        expect(headlines(errors)[0]).toContain('not supported by the runtime');
      }
    );

    it('rejects a maxDelay shorter than the delay', () => {
      const { errors } = analyzeSource(
        workflow(
          `  retry: { count: 2, delay: 5s, maxDelay: 1s }\n  steps: Developer`
        )
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
    });

    it('rejects unknown retry options instead of ignoring them', () => {
      const { errors } = parseSource(
        workflow(`  retry: { count: 2, max_delay: 1s }\n  steps: Developer`)
      );
      expect(errors.map((e) => e.message).join('\n')).toContain(
        'Unknown retry option "max_delay"'
      );
    });

    it('defaults to full jitter', () => {
      const decl = workflowDecl(
        workflow(`  retry: { count: 2 }\n  steps: Developer`)
      );
      const retry = decl.body.members.find(
        (m) => m.kind === 'WorkflowRetryDeclaration'
      ) as AST.WorkflowRetryDeclaration;
      expect((retry.config as AST.RetryConfigNode).jitter).toBe(true);
    });

    it.each(['0ms', '25h'])('rejects the timeout %s', (timeout) => {
      const { errors } = analyzeSource(
        workflow(`  timeout: ${timeout}\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
    });

    it('rejects an unknown fallback persona', () => {
      const { errors } = analyzeSource(
        workflow(`  fallback: Ghost\n  steps: Developer`)
      );
      expect(headlines(errors)).toEqual(['Unknown persona: Ghost']);
    });

    it('rejects duplicate options', () => {
      const { errors } = analyzeSource(
        workflow(`  retry: 1\n  retry: 2\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
      ]);
    });
  });

  describe('conditions', () => {
    it('parses when as a precondition declaration', () => {
      const decl = workflowDecl(
        workflow(`  when: !isEmpty(input)\n  steps: Developer`)
      );
      expect(decl.body.members.map((m) => m.kind)).toContain(
        'WorkflowConditionDeclaration'
      );
    });

    it('accepts conditions over the values the runtime provides', () => {
      const { errors } = analyzeSource(
        workflow(`
  when: length(input) > 0 && input != "skip"
  steps: if (isDefined(result)) then Developer else Reviewer`)
      );
      expect(errors).toEqual([]);
    });

    it('rejects identifiers the runtime does not provide in when', () => {
      const { errors } = analyzeSource(
        workflow(`  when: is_business_hours\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
      expect(headlines(errors)[0]).toContain(
        "'is_business_hours' is not available"
      );
    });

    it('rejects the model output (result) in when', () => {
      const { errors } = analyzeSource(
        workflow(`  when: isEmpty(result)\n  steps: Developer`)
      );
      expect(headlines(errors)[0]).toContain(
        "'result' is not available in a when condition"
      );
    });

    it('rejects unsupported functions', () => {
      const { errors } = analyzeSource(
        workflow(`  when: approve(input)\n  steps: Developer`)
      );
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
      ]);
    });

    it('rejects unknown identifiers in if and loop conditions', () => {
      expect(
        codes(
          analyzeSource(workflow(`  steps: if (approved) then Developer`))
            .errors
        )
      ).toEqual([ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY]);
      expect(
        codes(
          analyzeSource(workflow(`  steps: loop Developer while has_more`))
            .errors
        )
      ).toEqual([ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY]);
    });

    it('accepts loops over result, iteration and the input list', () => {
      const { errors } = analyzeSource(
        workflow(
          `  steps: (loop Developer until isEmpty(result)) -> (loop Reviewer while iteration < 3) -> (loop Debugger for item in input)`
        )
      );
      expect(errors).toEqual([]);
    });

    it('rejects a loop without a bound or condition', () => {
      const { errors } = analyzeSource(workflow(`  steps: loop Developer`));
      expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
    });
  });

  describe('persona runtime properties', () => {
    const persona = (body: string) =>
      analyzeSource(`persona P {\n  intent: "x"\n  ${body}\n}`);

    it.each(['fast', 'balanced', 'deep'])('accepts tier %s', (tier) => {
      const { errors, warnings } = persona(`tier: ${tier}`);
      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('rejects an unknown tier', () => {
      expect(codes(persona('tier: turbo').errors)).toEqual([
        ErrorCode.SEMANTIC_INVALID_TIER,
      ]);
    });

    it('requires a boolean prompt_cache', () => {
      expect(codes(persona('prompt_cache: "yes"').errors)).toEqual([
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
      ]);
      expect(persona('prompt_cache: true').errors).toEqual([]);
    });

    // A warning until 2026-12-07; nothing reads it and no target carried it,
    // so it is refused, naming `tier` and `provider:` (E_SEMANTIC_138).
    it('refuses "model": the host maps a model class to a model', () => {
      const { errors, warnings } = persona('model: "claude-opus-5"');
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      ]);
      expect(errors[0]!.message).toContain('tier: deep');
      expect(warnings).toEqual([]);
    });

    // `provider:` used to warn alongside `model:`. It is applied since
    // ADR-023 — the one-source spelling of `providers { }` — so a warning
    // here would now be the false statement.
    it.each(['provider: "anthropic"', 'provider: anthropic'])(
      'applies "%s" with no diagnostic',
      (property) => {
        const { errors, warnings } = persona(property);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
      }
    );

    it('warns when provider: does not name a provider', () => {
      const { errors, warnings } = persona('provider: 42');
      expect(errors).toEqual([]);
      expect(codes(warnings)).toEqual([
        ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
      ]);
    });

    it('validates temperature and max_tokens literals', () => {
      expect(codes(persona('temperature: 3').errors)).toEqual([
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
      ]);
      expect(codes(persona('max_tokens: 0').errors)).toEqual([
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
      ]);
      expect(persona('temperature: 0.2\n  max_tokens: 2048').errors).toEqual(
        []
      );
    });
  });

  describe('composition between bare names', () => {
    const BUILD = '\nworkflow Build {\n  steps: Developer\n}';

    it('accepts A :: B between personas and workflows without parentheses', () => {
      const { errors } = analyzeSource(
        workflow('  steps: Build :: Reviewer :: Debugger', BUILD)
      );
      expect(errors).toEqual([]);
    });

    it('accepts A :: B as a step outside a composition chain', () => {
      const { errors } = analyzeSource(
        workflow('  steps: Developer -> Build :: Reviewer', BUILD)
      );
      expect(errors).toEqual([]);
    });

    it('reports the unknown segment of a composition by name', () => {
      const { errors } = analyzeSource(
        workflow('  steps: Build :: Ghost', BUILD)
      );
      expect(headlines(errors)).toEqual(['Unknown persona: Ghost']);
    });

    it('keeps names whose first segment is not a step qualified', () => {
      const { errors } = analyzeSource(
        workflow('  steps: std::Reviewer -> Developer')
      );
      expect(headlines(errors)).toEqual(['Unknown persona: std::Reviewer']);
    });
  });
});
