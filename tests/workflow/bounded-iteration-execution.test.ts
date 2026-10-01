// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Bounded Iteration Execution Tests
// Feedback loops (<->) and loops must stay within their bounds, fail closed on
// invalid bounds, and report when a bound stops them.
// ═══════════════════════════════════════════════════════════════════════════════

import {
  WorkflowExecutor,
  createPersona,
  type RuntimeEvent,
} from '../../src/runtime/index';
import { MockProvider } from '../../src/runtime/providers/mock';
import type * as AST from '../../src/types/ast';
import { WORKFLOW_ITERATION_LIMITS } from '../../src/types';

type Persona = ReturnType<typeof createPersona>;

const step = (name: string) =>
  ({
    kind: 'WorkflowPersonaRef',
    ref: {
      kind: 'PersonaReference',
      ref: { type: 'id', id: { kind: 'Identifier', name } },
    },
  }) as unknown as AST.WorkflowExpression;

const bound = (value: number) =>
  ({ kind: 'NumberLiteral', value, raw: String(value) }) as AST.NumberLiteral;

const feedbackLoop = (maxIterations: AST.NumberLiteral | null) =>
  ({
    kind: 'WorkflowBidirectionalExpr',
    left: step('Author'),
    right: step('Critic'),
    maxIterations,
  }) as unknown as AST.WorkflowExpression;

const loop = (
  loopType: 'times' | 'while',
  options: { count?: number; condition?: boolean }
) =>
  ({
    kind: 'WorkflowLoopExpr',
    body: step('Author'),
    loopType,
    count: options.count === undefined ? null : bound(options.count),
    condition:
      options.condition === undefined
        ? null
        : { kind: 'BooleanLiteral', value: options.condition },
    variable: null,
    iterable: null,
  }) as unknown as AST.WorkflowExpression;

function scriptedPersona(name: string, output: (call: number) => string) {
  const persona = createPersona(
    name,
    name,
    { intent: name },
    new MockProvider()
  );
  const process = vi
    .spyOn(persona, 'process')
    .mockImplementation(
      async () =>
        ({ content: output(process.mock.calls.length) }) as Awaited<
          ReturnType<Persona['process']>
        >
    );
  return { persona, process };
}

async function run(steps: AST.WorkflowExpression, personas: Persona[]) {
  const workflow = {
    kind: 'WorkflowDeclaration',
    id: { kind: 'Identifier', name: 'Bounded' },
    body: {
      kind: 'WorkflowBody',
      members: [{ kind: 'WorkflowStepsDeclaration', steps }],
    },
  } as unknown as AST.WorkflowDeclaration;

  const executor = new WorkflowExecutor();
  const events: RuntimeEvent[] = [];
  executor.on((event) => {
    events.push(event);
  });

  const result = await executor.execute(
    workflow,
    'draft',
    new Map(personas.map((p) => [p.getState().name, p])),
    new Map()
  );
  const limitEvents = events.filter(
    (e) => e.type === 'workflow:iteration-limit'
  );
  return { result, events, limitEvents };
}

describe('Bounded iteration execution', () => {
  describe('feedback loops (<->)', () => {
    it('runs at most N rounds and reports the limit when outputs never converge', async () => {
      const author = scriptedPersona('Author', (n) => `author-${n}`);
      const critic = scriptedPersona('Critic', (n) => `critic-${n}`);

      const { result, limitEvents } = await run(feedbackLoop(bound(3)), [
        author.persona,
        critic.persona,
      ]);

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toBe('critic-3');
      expect(author.process).toHaveBeenCalledTimes(3);
      expect(critic.process).toHaveBeenCalledTimes(3);
      expect(limitEvents).toEqual([
        expect.objectContaining({ operator: '<->', limit: 3 }),
      ]);
    });

    it('stops early when both sides converge, without a limit event', async () => {
      const author = scriptedPersona('Author', () => 'agreed');
      const critic = scriptedPersona('Critic', () => 'agreed');

      const { result, limitEvents } = await run(feedbackLoop(bound(10)), [
        author.persona,
        critic.persona,
      ]);

      expect(result.ok).toBe(true);
      expect(author.process).toHaveBeenCalledTimes(2);
      expect(limitEvents).toEqual([]);
    });

    it('refuses to run a loop without a bound', async () => {
      const author = scriptedPersona('Author', (n) => `author-${n}`);
      const critic = scriptedPersona('Critic', (n) => `critic-${n}`);

      const { result, events } = await run(feedbackLoop(null), [
        author.persona,
        critic.persona,
      ]);

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain('E_SEMANTIC_011');
      expect(author.process).not.toHaveBeenCalled();
      expect(events.map((e) => e.type)).toContain('workflow:failed');
    });

    it.each([0, -1, 2.5, WORKFLOW_ITERATION_LIMITS.max + 1])(
      'refuses to run a loop bounded by %s',
      async (value) => {
        const author = scriptedPersona('Author', (n) => `author-${n}`);
        const critic = scriptedPersona('Critic', (n) => `critic-${n}`);

        const { result } = await run(feedbackLoop(bound(value)), [
          author.persona,
          critic.persona,
        ]);

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.message).toContain('E_SEMANTIC_012');
        }
        expect(author.process).not.toHaveBeenCalled();
      }
    );
  });

  describe('loops', () => {
    it('caps an endless while loop and reports the truncation', async () => {
      const author = scriptedPersona('Author', (n) => `author-${n}`);

      const { result, limitEvents } = await run(
        loop('while', { condition: true }),
        [author.persona]
      );

      expect(result.ok).toBe(true);
      expect(author.process).toHaveBeenCalledTimes(
        WORKFLOW_ITERATION_LIMITS.max
      );
      expect(limitEvents).toEqual([
        expect.objectContaining({
          operator: 'loop',
          limit: WORKFLOW_ITERATION_LIMITS.max,
        }),
      ]);
    });

    it('does not report a counted loop that completes exactly at the cap', async () => {
      const author = scriptedPersona('Author', (n) => `author-${n}`);

      const { result, limitEvents } = await run(
        loop('times', { count: WORKFLOW_ITERATION_LIMITS.max }),
        [author.persona]
      );

      expect(result.ok).toBe(true);
      expect(author.process).toHaveBeenCalledTimes(
        WORKFLOW_ITERATION_LIMITS.max
      );
      expect(limitEvents).toEqual([]);
    });
  });
});
