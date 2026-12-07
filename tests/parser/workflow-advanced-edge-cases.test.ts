/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Advanced Workflow Parser Edge Cases Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests parser's handling of advanced workflow operators and edge cases.
 *
 * Every test here asserted `expect(result.ok).toBe(true)` and little else. The
 * parser returns `Ok` with its diagnostics, so those tests passed on input it
 * refused: 23 of the 48 "should parse X" cases produced errors. Each case now
 * asserts either the tree the parser built (`renderSteps`, fully
 * parenthesised, so precedence is part of the assertion) or the exact
 * diagnostics of the refusal. Where a refused spelling has a PCL one — `[A, B]`
 * is `A || B`, `loop while c { A }` is `loop A while c` — the PCL spelling is
 * asserted beside the refusal, so the intent of the case is still tested.
 */

import { Parser } from '../../src/parser';
import { asKind, present, stepsOf as stepsOfWorkflow } from '../helpers/ast';
import {
  cleanParse,
  compileDiagnostics,
  diagnosticsOf,
  renderSteps,
  type Diagnostic,
} from '../helpers/diagnostics';

/** The steps of the one workflow `source` declares; asserts no parse error. */
function stepsOf(source: string): string {
  const { program } = cleanParse(source);
  const workflow = asKind(
    present(program.statements[0], 'a statement'),
    'WorkflowDeclaration'
  );
  return renderSteps(stepsOfWorkflow(workflow));
}

/**
 * The parse diagnostics of `source`.
 *
 * Recovery is the parser's default; `errorRecovery: false` is never passed,
 * because it makes `parse()` throw the first error instead of returning it.
 */
function refusalOf(source: string, errorRecovery = true): Diagnostic[] {
  return diagnosticsOf(new Parser(source, { errorRecovery }).parse());
}

const expectedIdentifier = (at: string): Diagnostic => ({
  code: 'E_PARSE_001',
  at,
  message: `Expected identifier at ${at}`,
});

describe('Advanced Workflow Operators', () => {
  describe('Async Pipe Operator (~>)', () => {
    it('should parse simple async pipe', () => {
      expect(
        stepsOf(`
      workflow Async {
        steps: A ~> B
      }`)
      ).toBe('(A ~> B)');
    });

    it('should parse chained async pipes, left-associative', () => {
      expect(
        stepsOf(`
      workflow AsyncChain {
        steps: A ~> B ~> C ~> D
      }`)
      ).toBe('(((A ~> B) ~> C) ~> D)');
    });

    it('refuses an async pipe into a bracketed list; parallel branches are ||', () => {
      expect(
        refusalOf(`
      workflow AsyncParallel {
        steps: A ~> [B, C, D]
      }`)
      ).toEqual([expectedIdentifier('3:21')]);

      expect(
        stepsOf(`
      workflow AsyncParallel {
        steps: A ~> (B || C || D)
      }`)
      ).toBe('(A ~> (B || C || D))');
    });

    it('should parse mixed sync and async pipes, -> binding tighter than ~>', () => {
      expect(
        stepsOf(`
      workflow Mixed {
        steps: A -> B ~> C -> D
      }`)
      ).toBe('((A -> B) ~> (C -> D))');
    });
  });

  describe('Bidirectional Operator (<->)', () => {
    it('should parse simple bidirectional flow, bound absent', () => {
      // The bound is absent in the tree; E_SEMANTIC_011 refuses it later.
      expect(
        stepsOf(`
      workflow Feedback {
        steps: A <-> B
      }`)
      ).toBe('(A <-> B)');
    });

    it('should parse bidirectional with max iterations', () => {
      expect(
        stepsOf(`
      workflow LimitedFeedback {
        steps: A <->(5) B
      }`)
      ).toBe('(A <->(5) B)');
    });

    it('should reject unparenthesized bidirectional chains', () => {
      expect(
        refusalOf(`
      workflow ComplexFeedback {
        steps: A <-> B <-> C
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:24',
          message:
            'Chained "<->" operators are ambiguous: add parentheses, e.g. "(A <->(3) B) <->(3) C" at 3:24',
        },
      ]);
    });

    it('should reject bidirectional convergence conditions', () => {
      expect(
        refusalOf(`
      workflow ConditionalFeedback {
        steps: A <->(until: converged) B
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:22',
          message:
            'Convergence conditions are not supported on "<->": a feedback loop must declare an integer bound, e.g. "A <->(5) B" at 3:22',
        },
      ]);
    });
  });

  describe('Accumulate Operator (>>>)', () => {
    it('should parse simple accumulate as one flat node', () => {
      expect(
        stepsOf(`
      workflow Accumulate {
        steps: A >>> B >>> C
      }`)
      ).toBe('(A >>> B >>> C)');
    });

    it('refuses accumulate over a bracketed list; a parallel block is ||', () => {
      expect(
        refusalOf(`
      workflow AccumulateArray {
        steps: [A, B, C] >>> Aggregator
      }`)
      ).toEqual([expectedIdentifier('3:16')]);

      expect(
        stepsOf(`
      workflow AccumulateArray {
        steps: (A || B || C) >>> Aggregator
      }`)
      ).toBe('((A || B || C) >>> Aggregator)');
    });

    it('should parse nested accumulate, keeping the groups', () => {
      expect(
        stepsOf(`
      workflow NestedAccumulate {
        steps: (A >>> B) >>> (C >>> D)
      }`)
      ).toBe('((A >>> B) >>> (C >>> D))');
    });
  });

  describe('Compose Operator (::)', () => {
    it('reads a bare A :: B as one qualified name, resolved later', () => {
      // LANGUAGE.md "Composition by Name": between two bare names, `::` is a
      // qualified reference until the analyzer finds `A` names a step.
      expect(
        stepsOf(`
      workflow Composed {
        steps: WorkflowA :: WorkflowB
      }`)
      ).toBe('WorkflowA::WorkflowB');
    });

    it('reads a chain of bare names as one qualified name', () => {
      expect(
        stepsOf(`
      workflow MultiCompose {
        steps: W1 :: W2 :: W3 :: W4
      }`)
      ).toBe('W1::W2::W3::W4');
    });

    it('should parse composition with inline workflows', () => {
      expect(
        stepsOf(`
      workflow InlineCompose {
        steps: (A -> B) :: (C -> D)
      }`)
      ).toBe('((A -> B) :: (C -> D))');
    });
  });

  describe('Combined Advanced Operators', () => {
    it('should parse all operators together', () => {
      expect(
        stepsOf(`
      workflow AllOperators {
        steps: A ~> B <-> C >>> D :: E
      }`)
      ).toBe('(((A ~> B) <-> C) >>> D::E)');
    });

    it('refuses bracketed lists in a nested combination, and parses the || spelling', () => {
      expect(
        refusalOf(`
      workflow Complex {
        steps: (
          (A ~> B) <->(3) (C -> D)
        ) >>> (
          [E, F, G] | [H, I]
        ) :: ExistingWorkflow
      }`)
      ).toEqual([expectedIdentifier('6:11')]);

      expect(
        stepsOf(`
      workflow Complex {
        steps: ((A ~> B) <->(3) (C -> D)) >>> ((E || F || G) | (H || I))
      }`)
      ).toBe('(((A ~> B) <->(3) (C -> D)) >>> ((E || F || G) | (H || I)))');
    });

    it('should respect operator precedence: | over ->, then ~>, then <->, then >>>', () => {
      expect(
        stepsOf(`
      workflow Precedence {
        steps: A -> B | C ~> D <-> E >>> F :: G
      }`)
      ).toBe('((((A -> (B | C)) ~> D) <-> E) >>> F::G)');
    });

    it('should handle parentheses for explicit ordering', () => {
      expect(
        stepsOf(`
      workflow Explicit {
        steps: ((A -> B) | C) ~> (D <-> E)
      }`)
      ).toBe('(((A -> B) | C) ~> (D <-> E))');
    });
  });

  describe('Loop Control Statements', () => {
    // `break` and `continue` parse as steps, and the analyzer refuses them
    // (E_SEMANTIC_022): a workflow states its exit condition instead.
    it('parses break as a step, which the analyzer refuses', () => {
      const source = `persona Process { intent: "p" }
workflow WithBreak {
  steps: loop (Process -> break) times 3
}`;
      expect(stepsOf(source.slice(source.indexOf('workflow')))).toBe(
        'loop((Process -> break) times 3)'
      );
      expect(compileDiagnostics(source)).toEqual({
        parse: [],
        analyze: [
          {
            code: 'E_SEMANTIC_022',
            at: '3:27',
            message:
              "'break' has no meaning in a workflow: PCL workflows are declarative and have no imperative loop control",
          },
        ],
      });
    });

    it('parses continue as a step, which the analyzer refuses', () => {
      const source = `persona Process { intent: "p" }
workflow WithContinue {
  steps: loop (Process -> continue) times 3
}`;
      expect(compileDiagnostics(source)).toEqual({
        parse: [],
        analyze: [
          {
            code: 'E_SEMANTIC_022',
            at: '3:27',
            message:
              "'continue' has no meaning in a workflow: PCL workflows are declarative and have no imperative loop control",
          },
        ],
      });
    });

    it('refuses a block loop with break inside', () => {
      expect(
        refusalOf(`
      workflow WithBreak {
        steps: loop while condition {
          if (done) then break
          else Process
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:37',
          message:
            'Unexpected identifier "condition" in workflow body: expected a property with a value at 3:37',
        },
        { code: 'E_PARSE_001', at: '4:21', message: 'Expected "{" at 4:21' },
        {
          code: 'E_PARSE_001',
          at: '7:7',
          message: 'Unexpected token: RBRACE at 7:7',
        },
      ]);
    });

    it('refuses a block loop with continue inside', () => {
      expect(
        refusalOf(`
      workflow WithContinue {
        steps: loop 10 times {
          if (skip) then continue
          else Process
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:30',
          message: 'Expected property name at 3:30',
        },
        { code: 'E_PARSE_001', at: '4:21', message: 'Expected "{" at 4:21' },
        {
          code: 'E_PARSE_001',
          at: '7:7',
          message: 'Unexpected token: RBRACE at 7:7',
        },
      ]);
    });

    it('refuses labeled break', () => {
      expect(
        refusalOf(`
      workflow LabeledBreak {
        steps: outer: loop 5 times {
          inner: loop 3 times {
            if (exit_all) then break outer
            else if (exit_inner) then break inner
            else Process
          }
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:21',
          message: 'Expected property name at 3:21',
        },
        { code: 'E_PARSE_001', at: '5:27', message: 'Expected "{" at 5:27' },
        { code: 'E_PARSE_001', at: '6:34', message: 'Expected "{" at 6:34' },
        {
          code: 'E_PARSE_001',
          at: '9:9',
          message: 'Unexpected token: RBRACE at 9:9',
        },
        {
          code: 'E_PARSE_001',
          at: '10:7',
          message: 'Unexpected token: RBRACE at 10:7',
        },
      ]);
    });

    it('refuses labeled continue', () => {
      expect(
        refusalOf(`
      workflow LabeledContinue {
        steps: outer: loop while condition {
          if (skip_to_next_outer) then continue outer
          else Process
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:21',
          message: 'Expected property name at 3:21',
        },
        { code: 'E_PARSE_001', at: '4:35', message: 'Expected "{" at 4:35' },
        {
          code: 'E_PARSE_001',
          at: '7:7',
          message: 'Unexpected token: RBRACE at 7:7',
        },
      ]);
    });
  });

  describe('Advanced Loop Types', () => {
    it('refuses a block while loop; the PCL spelling is loop Body while cond', () => {
      expect(
        refusalOf(`
      workflow WhileLoop {
        steps: loop while (counter < 10) {
          Process -> Increment
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:27',
          message: 'Expected property name at 3:27',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);

      expect(
        stepsOf(`
      workflow WhileLoop {
        steps: loop (Process -> Increment) while iteration < 10
      }`)
      ).toBe('loop((Process -> Increment) while (iteration < 10))');
    });

    it('refuses a block until loop; the PCL spelling is loop Body until cond', () => {
      expect(
        refusalOf(`
      workflow UntilLoop {
        steps: loop until (complete) {
          Process -> Check
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:27',
          message: 'Expected property name at 3:27',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);

      expect(
        stepsOf(`
      workflow UntilLoop {
        steps: loop (Process -> Check) until result == "done"
      }`)
      ).toBe('loop((Process -> Check) until (result == "done"))');
    });

    it('refuses for-in blocks; the PCL spelling is loop Body for x in input', () => {
      expect(
        refusalOf(`
      workflow ForInLoop {
        steps: for item in items {
          Process -> Validate
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:25',
          message:
            'Unexpected identifier "item" in workflow body: expected a property with a value at 3:25',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);

      expect(
        stepsOf(`
      workflow ForInLoop {
        steps: loop (Process -> Validate) for item in input
      }`)
      ).toBe('loop((Process -> Validate) for item in input)');
    });

    it('refuses for-of loops', () => {
      expect(
        refusalOf(`
      workflow ForOfLoop {
        steps: for value of values {
          Transform -> Store
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:26',
          message:
            'Unexpected identifier "value" in workflow body: expected a property with a value at 3:26',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);
    });

    it('refuses range-based loops; a counted loop is loop Body times N', () => {
      expect(
        refusalOf(`
      workflow RangeLoop {
        steps: for i in range(0, 10) {
          Process
        }
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:22',
          message:
            'Unexpected identifier "i" in workflow body: expected a property with a value at 3:22',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);

      expect(
        stepsOf(`
      workflow RangeLoop {
        steps: loop Process times 10
      }`)
      ).toBe('loop(Process times 10)');
    });
  });

  describe('Conditional Workflows', () => {
    it('should parse if-then-else in workflow', () => {
      expect(
        stepsOf(`
      workflow Conditional {
        steps: if (condition) then A else B
      }`)
      ).toBe('if condition then A else B');
    });

    it('should parse nested conditionals', () => {
      expect(
        stepsOf(`
      workflow NestedConditional {
        steps: if (x > 0) then (
          if (y > 0) then A else B
        ) else (
          if (z > 0) then C else D
        )
      }`)
      ).toBe(
        'if (x > 0) then if (y > 0) then A else B else if (z > 0) then C else D'
      );
    });

    it('should parse conditional with complex expressions, && over ||', () => {
      expect(
        stepsOf(`
      workflow ComplexCondition {
        steps: if (x > 10 && y < 5 || z == 0) then (
          A -> B -> C
        ) else (
          D -> E
        )
      }`)
      ).toBe(
        'if (((x > 10) && (y < 5)) || (z == 0)) then (A -> B -> C) else (D -> E)'
      );
    });

    it('should parse conditional chains', () => {
      expect(
        stepsOf(`
      workflow ConditionalChain {
        steps: if (x < 0) then Negative
          else if (x == 0) then Zero
          else if (x <= 10) then Small
          else Large
      }`)
      ).toBe(
        'if (x < 0) then Negative else if (x == 0) then Zero else if (x <= 10) then Small else Large'
      );
    });
  });

  describe('Transform Operator (->)', () => {
    it('should parse basic transform as one flat sequence', () => {
      expect(
        stepsOf(`
      workflow Transform {
        steps: Input -> Process -> Output
      }`)
      ).toBe('(Input -> Process -> Output)');
    });

    // A call step is refused whole — the arrow function inside goes with it,
    // reported once at the outermost construct.
    it('parses map(x => …) and the analyzer refuses the call step', () => {
      const source = `persona Input { intent: "in" }
persona Output { intent: "out" }
workflow MapTransform {
  steps: Input -> map(x => x * 2) -> Output
}`;
      expect(compileDiagnostics(source)).toEqual({
        parse: [],
        analyze: [
          {
            code: 'E_SEMANTIC_063',
            at: '4:19',
            message:
              "'call step Name(…)' is not part of PCL: a workflow step names a persona, a team, a router or a declared workflow, and nothing runs a call",
          },
        ],
      });
    });

    it('parses filter(x => …) and the analyzer refuses the call step', () => {
      const source = `persona Input { intent: "in" }
persona Output { intent: "out" }
workflow FilterTransform {
  steps: Input -> filter(x => x > 0) -> Output
}`;
      expect(compileDiagnostics(source)).toEqual({
        parse: [],
        analyze: [
          {
            code: 'E_SEMANTIC_063',
            at: '4:19',
            message:
              "'call step Name(…)' is not part of PCL: a workflow step names a persona, a team, a router or a declared workflow, and nothing runs a call",
          },
        ],
      });
    });

    it('should parse transform pipeline across lines', () => {
      expect(
        stepsOf(`
      workflow Pipeline {
        steps: Input
          -> validate
          -> normalize
          -> transform
          -> enrich
          -> Output
      }`)
      ).toBe(
        '(Input -> validate -> normalize -> transform -> enrich -> Output)'
      );
    });
  });

  describe('Parallel Workflows', () => {
    // `[A, B]` was never PCL's parallel block: the operator is `||`
    // (LANGUAGE.md "Workflow Operators").
    it('refuses a bracketed list as a step; parallel is A || B || C', () => {
      expect(
        refusalOf(`
      workflow Parallel {
        steps: [A, B, C]
      }`)
      ).toEqual([expectedIdentifier('3:16')]);

      expect(
        stepsOf(`
      workflow Parallel {
        steps: A || B || C
      }`)
      ).toBe('(A || B || C)');
    });

    it('refuses a bracketed list with a sync suffix', () => {
      expect(
        refusalOf(`
      workflow ParallelSync {
        steps: [A, B, C] sync
      }`)
      ).toEqual([expectedIdentifier('3:16')]);
    });

    it('refuses nested bracketed lists; grouped || flattens into one block', () => {
      expect(
        refusalOf(`
      workflow NestedParallel {
        steps: [
          [A, B],
          [C, D],
          [E, F]
        ]
      }`)
      ).toEqual([expectedIdentifier('3:16')]);

      expect(
        stepsOf(`
      workflow NestedParallel {
        steps: (A || B) || (C || D) || (E || F)
      }`)
      ).toBe('(A || B || C || D || E || F)');
    });

    it('refuses bracketed sequential chains; parallel chains are grouped', () => {
      expect(
        refusalOf(`
      workflow ParallelChains {
        steps: [
          A -> B -> C,
          D -> E -> F,
          G -> H -> I
        ]
      }`)
      ).toEqual([expectedIdentifier('3:16')]);

      expect(
        stepsOf(`
      workflow ParallelChains {
        steps: (A -> B -> C) || (D -> E -> F) || (G -> H -> I)
      }`)
      ).toBe('((A -> B -> C) || (D -> E -> F) || (G -> H -> I))');
    });
  });

  describe('Choice Workflows', () => {
    it('should parse basic choice, left-associative', () => {
      expect(
        stepsOf(`
      workflow Choice {
        steps: A | B | C
      }`)
      ).toBe('((A | B) | C)');
    });

    it('refuses weighted choice', () => {
      expect(
        refusalOf(`
      workflow WeightedChoice {
        steps: A(0.5) | B(0.3) | C(0.2)
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:17',
          message: 'Expected property name at 3:17',
        },
      ]);
    });

    it('should parse choice with fallback', () => {
      expect(
        stepsOf(`
      workflow ChoiceWithFallback {
        steps: Primary | Fallback1 | Fallback2 | Default
      }`)
      ).toBe('(((Primary | Fallback1) | Fallback2) | Default)');
    });
  });

  describe('Workflow Configuration', () => {
    function membersOf(source: string): string[] {
      const { program } = cleanParse(source);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      return workflow.body.members.map((member) => member.kind);
    }

    it('should parse workflow with timeout', () => {
      const { program } = cleanParse(`
      workflow Timed {
        timeout: 30s
        steps: A -> B
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      const timeout = asKind(
        present(workflow.body.members[0], 'the timeout member'),
        'WorkflowTimeoutDeclaration'
      );
      expect(timeout.duration).toMatchObject({ value: 30, unit: 's' });
      expect(renderSteps(stepsOfWorkflow(workflow))).toBe('(A -> B)');
    });

    it('should parse workflow with retry, every option read', () => {
      const { program } = cleanParse(`
      workflow Retry {
        retry: {
          count: 3,
          delay: 1s,
          backoff: exponential,
          maxDelay: 60s,
          jitter: true
        }
        steps: A -> B
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      const retry = asKind(
        present(workflow.body.members[0], 'the retry member'),
        'WorkflowRetryDeclaration'
      );
      expect(retry.config).toMatchObject({
        kind: 'RetryConfigNode',
        count: { value: 3 },
        delay: { value: 1, unit: 's' },
        backoff: 'exponential',
        maxDelay: { value: 60, unit: 's' },
        jitter: true,
      });
    });

    it('refuses a snake_case retry option, naming the accepted ones', () => {
      expect(
        refusalOf(`
      workflow Retry {
        retry: {
          count: 3,
          delay: 1s,
          backoff: exponential,
          max_delay: 60s,
          jitter: true
        }
        steps: A -> B
      }`)
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '7:11',
          message:
            'Unknown retry option "max_delay". Expected: count, delay, backoff, maxDelay, jitter at 7:11',
        },
        {
          code: 'E_PARSE_001',
          at: '10:9',
          message: 'Unexpected token: KEYWORD at 10:9',
        },
      ]);
    });

    it('should parse workflow with fallback', () => {
      const { program } = cleanParse(`
      workflow WithFallback {
        fallback: FallbackPersona
        steps: Primary -> Secondary
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      const fallback = asKind(
        present(workflow.body.members[0], 'the fallback member'),
        'WorkflowFallbackDeclaration'
      );
      expect(fallback.fallback.ref).toMatchObject({
        type: 'id',
        id: { name: 'FallbackPersona' },
      });
    });

    it('should parse workflow with all configuration options, each to its member', () => {
      expect(
        membersOf(`
      workflow FullConfig {
        input: String
        output: Int
        timeout: 60s
        retry: 3
        fallback: DefaultHandler
        condition: valid_input

        steps: Validate -> Process -> Store
      }`)
      ).toEqual([
        'WorkflowInputDeclaration',
        'WorkflowOutputDeclaration',
        'WorkflowTimeoutDeclaration',
        'WorkflowRetryDeclaration',
        'WorkflowFallbackDeclaration',
        // Not a workflow member: kept as a property, and refused by the
        // analyzer (E_SEMANTIC_105, "declares "condition", which nothing reads").
        'PropertyDeclaration',
        'WorkflowStepsDeclaration',
      ]);
    });
  });

  describe('Error Recovery in Workflows', () => {
    it('should recover from missing arrow, naming the stray step', () => {
      expect(
        refusalOf(
          `
      workflow Error {
        steps: A B C
      }`,
          true
        )
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:20',
          message:
            'Unexpected identifier "B" in workflow body: expected a property with a value at 3:20',
        },
      ]);
    });

    it('should recover from an unbalanced parenthesis', () => {
      // The case used `[A, B`, which is refused at `[` whatever follows: it
      // never exercised a missing closer.
      expect(
        refusalOf(
          `
      workflow Error {
        steps: (A -> B
      }`,
          true
        )
      ).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:7',
          message: 'Expected ")" after workflow expression at 4:7',
        },
      ]);
    });

    it('should recover from incomplete loop', () => {
      // `loop <body> times <count>` with the count missing
      expect(
        refusalOf(
          `
      workflow Error {
        steps: loop A times
      }`,
          true
        )
      ).toEqual([
        { code: 'E_PARSE_001', at: '4:7', message: 'Expected number at 4:7' },
      ]);
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty workflow', () => {
      const { program } = cleanParse(`workflow Empty { }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      expect(workflow.body.members).toEqual([]);
    });

    it('should handle workflow with only configuration', () => {
      const { program } = cleanParse(`
      workflow ConfigOnly {
        timeout: 30s
        retry: 3
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      expect(workflow.body.members.map((member) => member.kind)).toEqual([
        'WorkflowTimeoutDeclaration',
        'WorkflowRetryDeclaration',
      ]);
    });

    it('should handle deeply nested workflow expressions, unwrapping the groups', () => {
      const input = `workflow Deep { steps: ${'('.repeat(50)}A${')'.repeat(50)} }`;

      expect(stepsOf(input)).toBe('A');
    });

    it('should handle very long workflow chains as one flat sequence', () => {
      let input = 'workflow Long { steps: A';
      for (let i = 1; i < 100; i++) {
        input += ` -> P${i}`;
      }
      input += ' }';

      const names = ['A', ...Array.from({ length: 99 }, (_, i) => `P${i + 1}`)];
      expect(stepsOf(input)).toBe(`(${names.join(' -> ')})`);
    });

    it('should handle mixed operator precedence edge cases', () => {
      expect(
        stepsOf(`
      workflow MixedPrecedence {
        steps: A -> B | C ~> D <-> E -> F | G
      }`)
      ).toBe('(((A -> (B | C)) ~> D) <-> (E -> (F | G)))');
    });
  });
});
