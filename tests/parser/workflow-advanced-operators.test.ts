/**
 * Tests for Phase 1.2 Advanced Workflow Operators
 * - Async pipe (~>)
 * - Bidirectional (<->)
 * - Accumulate (>>>)
 * - Composition (::)
 * - Break/Continue statements
 */

import { parse } from '../../src/index';
import { asKind, memberOf, present, stepsOf, workflowOf } from '../helpers/ast';
import { diagnosticsOf } from '../helpers/diagnostics';

describe('Advanced Workflow Operators', () => {
  describe('Async Pipe Operator (~>)', () => {
    it('should parse async pipe operator', () => {
      const source = `
        workflow AsyncPipeline {
          steps: Fetch ~> Process ~> Store
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);

      // Should parse as async pipe expression
      const steps = stepsOf(workflow, 'WorkflowAsyncPipeExpr');
      expect(steps.left).toBeTruthy(); // Should have left operand
      expect(steps.right).toBeTruthy(); // Should have right operand
    });

    it.skip('should chain multiple async pipes', () => {
      // TODO: Implement ~> operator parsing
      const source = `
        workflow MultiStage {
          steps: A ~> B ~> C ~> D
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      // Should create nested async pipe expressions
      let steps = stepsOf(workflow, 'WorkflowAsyncPipeExpr');

      // Verify chaining structure
      expect(steps.right.kind).toBe('WorkflowAsyncPipeExpr');
    });

    it.skip('should have higher precedence than sequence operator', () => {
      // TODO: Implement ~> operator precedence
      const source = `
        workflow Mixed {
          steps: A ~> B -> C
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      // Should parse as: (A ~> B) -> C
      const steps = stepsOf(workflow, 'WorkflowSequenceExpr');
      expect(steps.steps[0].kind, 'First step should be async pipe').toBe(
        'WorkflowAsyncPipeExpr'
      );
    });
  });

  describe('Bidirectional Operator (<->)', () => {
    it('should parse bidirectional operator', () => {
      const source = `
        workflow Negotiation {
          steps: Buyer <-> Seller
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);

      const steps = stepsOf(workflow, 'WorkflowBidirectionalExpr');
      expect(steps.left).toBeTruthy(); // Should have left operand
      expect(steps.right).toBeTruthy(); // Should have right operand
      expect(
        steps.maxIterations,
        'Should have no max iterations by default'
      ).toBe(null);
    });

    it('should parse the deprecated postfix max iterations', () => {
      const source = `
        workflow LimitedNegotiation {
          steps: Buyer <-> Seller (5)
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);

      const steps = stepsOf(workflow, 'WorkflowBidirectionalExpr');
      const bound = present(steps.maxIterations, 'the <-> bound');
      expect(bound.value).toBe(5);
    });
  });

  describe('Accumulate Operator (>>>)', () => {
    it('should parse accumulate operator', () => {
      const source = `
        workflow Aggregation {
          steps: Collect >>> Aggregate >>> Summarize
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);

      const steps = stepsOf(workflow, 'WorkflowAccumulateExpr');
      expect(Array.isArray(steps.steps)).toBeTruthy(); // Should have steps array
      expect(steps.steps.length, 'Should have 3 accumulated steps').toBe(3);
    });

    it.skip('should have correct precedence with other operators', () => {
      // TODO: Implement >>> operator precedence
      const source = `
        workflow ComplexFlow {
          steps: A >>> B ~> C
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      // Should parse as: (A >>> B) ~> C
      const steps = stepsOf(workflow, 'WorkflowAsyncPipeExpr');
      expect(steps.left.kind, 'Left should be accumulate').toBe(
        'WorkflowAccumulateExpr'
      );
    });
  });

  describe('Composition Operator (::)', () => {
    it.skip('should parse composition operator', () => {
      // TODO: Implement :: composition operator
      const source = `
        workflow ETL {
          steps: Extract :: Transform :: Load
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      const steps = stepsOf(workflow, 'WorkflowComposeExpr');
      expect(Array.isArray(steps.workflows)).toBeTruthy(); // Should have workflows array
      expect(steps.workflows.length, 'Should have 3 composed workflows').toBe(
        3
      );
    });

    it.skip('should have highest precedence', () => {
      // TODO: Implement all advanced operators with correct precedence
      const source = `
        workflow AllOperators {
          steps: A :: B >>> C <-> D ~> E -> F
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      // Should parse with :: having highest precedence
      // (A :: B) is evaluated first
      const steps = stepsOf(workflow);

      // Outer should be sequence (->)
      expect(steps.kind, 'Outermost should be sequence').toBe(
        'WorkflowSequenceExpr'
      );
    });
  });

  describe('Break Statement', () => {
    it.skip('should parse break statement', () => {
      // TODO: Implement loop with break statement
      const source = `
        workflow Search {
          steps: loop {
            break
          } times 10
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      const loop = stepsOf(workflow, 'WorkflowLoopExpr');
      const body = asKind(loop.body, 'WorkflowBreakStmt', 'the loop body');
      expect(body.label, 'Should have no label').toBe(null);
    });

    it.skip('should parse break with label', () => {
      // TODO: Implement loop with labeled break
      const source = `
        workflow NestedSearch {
          steps: loop {
            break outer
          } times 5
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      const loop = stepsOf(workflow, 'WorkflowLoopExpr');
      const breakStmt = asKind(loop.body, 'WorkflowBreakStmt', 'the loop body');
      expect(present(breakStmt.label, 'the break label').name).toBe('outer');
    });
  });

  describe('Continue Statement', () => {
    it.skip('should parse continue statement', () => {
      // TODO: Implement loop with continue statement
      const source = `
        workflow Filter {
          steps: loop {
            continue
          } times 10
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      const loop = stepsOf(workflow, 'WorkflowLoopExpr');
      const body = asKind(loop.body, 'WorkflowContinueStmt', 'the loop body');
      expect(body.label, 'Should have no label').toBe(null);
    });

    it.skip('should parse continue with label', () => {
      // TODO: Implement loop with labeled continue
      const source = `
        workflow NestedFilter {
          steps: loop {
            continue outer
          } times 5
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      const loop = stepsOf(workflow, 'WorkflowLoopExpr');
      const continueStmt = asKind(
        loop.body,
        'WorkflowContinueStmt',
        'the loop body'
      );
      expect(present(continueStmt.label, 'the continueStmt label').name).toBe(
        'outer'
      );
    });
  });

  describe('Enhanced Retry Configuration', () => {
    it('should parse exponential backoff', () => {
      const source = `
        workflow ResilientAPI {
          retry: {
            count: 5,
            delay: 1s,
            backoff: exponential
          }
          steps: CallAPI
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(retry.backoff).toBe('exponential');
    });

    it('should parse fibonacci backoff', () => {
      const source = `
        workflow SmartRetry {
          retry: {
            count: 8,
            delay: 500ms,
            backoff: fibonacci
          }
          steps: ProcessData
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(retry.backoff).toBe('fibonacci');
    });

    it('should parse random backoff', () => {
      const source = `
        workflow RandomRetry {
          retry: {
            count: 3,
            delay: 1s,
            backoff: random
          }
          steps: TryOperation
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(retry.backoff).toBe('random');
    });

    it('should parse linear backoff', () => {
      const source = `
        workflow LinearRetry {
          retry: {
            count: 3,
            delay: 2s,
            backoff: linear
          }
          steps: RunTask
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(retry.backoff).toBe('linear');
    });

    it('should parse retry with maxDelay', () => {
      const source = `
        workflow CappedRetry {
          retry: {
            count: 10,
            delay: 1s,
            backoff: exponential,
            maxDelay: 30s
          }
          steps: LongOperation
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      const maxDelay = present(retry.maxDelay, 'the retry maxDelay');
      expect(maxDelay.value).toBe(30);
      expect(maxDelay.unit).toBe('s');
    });

    it('should parse retry with jitter', () => {
      const source = `
        workflow JitteredRetry {
          retry: {
            count: 5,
            delay: 1s,
            backoff: exponential,
            jitter: true
          }
          steps: DistributedTask
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(retry.jitter).toBe(true);
    });

    it('should parse complete retry configuration', () => {
      const source = `
        workflow FullRetry {
          retry: {
            count: 7,
            delay: 500ms,
            backoff: fibonacci,
            maxDelay: 1m,
            jitter: true
          }
          steps: ComplexOperation
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]); // Should parse successfully

      const workflow = workflowOf(result);
      const retry = asKind(
        memberOf(workflow, 'WorkflowRetryDeclaration').config,
        'RetryConfigNode',
        'the retry configuration'
      );
      expect(present(retry.count, 'count').value).toBe(7);
      const delay = present(retry.delay, 'delay');
      expect(delay.value).toBe(500);
      expect(delay.unit).toBe('ms');
      expect(retry.backoff).toBe('fibonacci');
      const maxDelay = present(retry.maxDelay, 'maxDelay');
      expect(maxDelay.value).toBe(1);
      expect(maxDelay.unit).toBe('m');
      expect(retry.jitter).toBe(true);
    });
  });

  describe('Complex Workflow Combinations', () => {
    it.skip('should parse workflow with all new features', () => {
      // TODO: Implement all advanced workflow features
      const source = `
        workflow CompleteExample {
          input: Request
          output: Response
          timeout: 5m
          retry: {
            count: 5,
            delay: 1s,
            backoff: exponential,
            maxDelay: 30s,
            jitter: true
          }
          fallback: BackupWorkflow
          when: is_enabled

          steps: Validate :: (Fetch ~> Process) >>> Aggregate <-> Refine -> Store
        }
      `;
      const result = parse(source);
      expect(result.ok).toBeTruthy(); // Should parse successfully

      const workflow = workflowOf(result);

      // Verify all configuration blocks
      const members = workflow.body.members;
      expect(
        members.find((m) => m.kind === 'WorkflowInputDeclaration')
      ).toBeTruthy(); // Should have input
      expect(
        members.find((m) => m.kind === 'WorkflowOutputDeclaration')
      ).toBeTruthy(); // Should have output
      expect(
        members.find((m) => m.kind === 'WorkflowTimeoutDeclaration')
      ).toBeTruthy(); // Should have timeout
      expect(
        members.find((m) => m.kind === 'WorkflowRetryDeclaration')
      ).toBeTruthy(); // Should have retry
      expect(
        members.find((m) => m.kind === 'WorkflowFallbackDeclaration')
      ).toBeTruthy(); // Should have fallback
      expect(
        members.find((m) => m.kind === 'WorkflowConditionDeclaration')
      ).toBeTruthy(); // Should have when
      expect(
        members.find((m) => m.kind === 'WorkflowStepsDeclaration')
      ).toBeTruthy(); // Should have steps
    });

    it('refuses block loops with break and continue inside', () => {
      // `loop { … } times N` is not the loop grammar (`loop Body times N`),
      // and break/continue are refused even where they parse
      // (E_SEMANTIC_022). The case asserted `toBeTruthy()` on `ok`.
      const source = `
        workflow NestedLoops {
          steps: loop {
            loop {
              if should_break then break
              if should_skip then continue
              ProcessItem
            } times 10
          } while has_more
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:23',
          message: 'Expected identifier at 3:23',
        },
        { code: 'E_PARSE_001', at: '5:31', message: 'Expected "{" at 5:31' },
        { code: 'E_PARSE_001', at: '6:30', message: 'Expected "{" at 6:30' },
        {
          code: 'E_PARSE_001',
          at: '8:15',
          message: 'Unexpected token: KEYWORD at 8:15',
        },
        { code: 'E_PARSE_001', at: '10:9', message: 'Expected "{" at 10:9' },
      ]);
    });
  });
});
