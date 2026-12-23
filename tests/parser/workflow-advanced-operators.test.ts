/**
 * Tests for Phase 1.2 Advanced Workflow Operators
 * - Async pipe (~>)
 * - Bidirectional (<->)
 * - Accumulate (>>>)
 * - Enhanced retry configuration
 *
 * Associativity and precedence of these operators are pinned in
 * workflow-advanced-edge-cases.test.ts. `A :: B` is a module-qualified name,
 * not a composition operator, and break/continue are refused (ADR-025):
 * tests/semantic/loop-control.test.ts and imperative-surface-refused.test.ts.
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
    it('parses every workflow member alongside the advanced operators', () => {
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

          steps: (Fetch ~> Process) >>> Aggregate <-> Refine -> Store
        }
      `;
      const result = parse(source);
      expect(diagnosticsOf(result)).toEqual([]);

      const workflow = workflowOf(result);
      expect(workflow.body.members.map((m) => m.kind)).toEqual([
        'WorkflowInputDeclaration',
        'WorkflowOutputDeclaration',
        'WorkflowTimeoutDeclaration',
        'WorkflowRetryDeclaration',
        'WorkflowFallbackDeclaration',
        'WorkflowConditionDeclaration',
        'WorkflowStepsDeclaration',
      ]);
      expect(stepsOf(workflow).kind).toBe('WorkflowAccumulateExpr');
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
      ]);
    });
  });
});
