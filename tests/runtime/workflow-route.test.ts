/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `route(R)` in a running workflow (ADR-019), runtime side
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What is proven here, each against a scripted provider and the recorded step
 * list rather than against a reading of the executor:
 *
 *  - the run's request metadata are the caller's values overlaid field by
 *    field on the file's `request { }`, validated before step 1 (D1);
 *  - they are frozen: a step's output cannot change who a later step reaches
 *    (D2);
 *  - a routed step resolves once, before its first attempt — retry and
 *    escalation replay the chosen target, never the router (D4);
 *  - its worst case is bounded by the maximum over the router's targets (D5);
 *  - one `router:selected` per step occurrence, carrying run and step (D7);
 *  - the message every step receives finally carries those metadata, where it
 *    used to be a hard-coded `{}`.
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type RuntimeEvent,
  type Verifier,
  VerifierRegistry,
  WorkflowExecutor,
} from '../../src/runtime';
import type { Approver } from '../../src/runtime/approval';
import type { StepKind } from '../../src/runtime/workflow/executor';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { createAuditLog } from '../../src/audit';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const CAST = `persona BILLING { intent: "billing" }
persona GENERAL { intent: "general" }
persona SENIOR { intent: "senior" }
persona TAGGED { intent: "tagged" }
persona Writer { intent: "write" }
persona Echo { intent: "echo" }
persona Debugger { intent: "diagnose" }
team Desk { members: [BILLING, GENERAL] merge: consensus delegate { billing: BILLING } }
router Support {
  rules: [
    { topic: "billing", route: BILLING },
    { tags: ["a", "b"], route: TAGGED },
    { priority: [high, urgent], route: SENIOR }
  ]
  fallback: GENERAL
}
`;

interface RunOptions {
  readonly script: Script;
  readonly request?: unknown;
  readonly workflow?: string;
  readonly drop?: readonly string[];
  readonly routers?: boolean;
  readonly verifiers?: readonly Verifier[];
  readonly approver?: Approver;
}

/**
 * Runs a workflow through a `WorkflowExecutor` built the way
 * `Runtime.runWorkflow` builds it, with sleeps recorded instead of waited.
 */
async function run(source: string, options: RunOptions) {
  const parsed = parseAnalysed(`${CAST}\n${source}`);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const provider = new ScriptedProvider({ script: options.script });
  const verifiers = new VerifierRegistry(options.verifiers ?? []);
  const runtime = createRuntime({
    verifiers,
    ...(options.approver ? { approvals: options.approver } : {}),
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);

  const events: RuntimeEvent[] = [];
  const executor = new WorkflowExecutor({
    verifiers,
    random: () => 0.5,
    sleep: async () => undefined,
    ...(options.approver
      ? {
          approvals: {
            approver: options.approver,
            agentFor: () => null,
            audit: createAuditLog({
              sink: new MemorySink(),
              level: 'standard',
            }),
            defaultWithinMs: 60_000,
          },
        }
      : {}),
  });
  executor.on((event) => {
    events.push(event);
  });

  const drop = new Set(options.drop ?? []);
  const personas = new Map(
    runtime
      .getAllPersonas()
      .map((p) => [p.getState().name, p] as const)
      .filter(([name]) => !drop.has(name))
  );
  const teams = new Map(
    runtime.getAllTeams().map((t) => [t.getState().name, t] as const)
  );
  const workflows = new Map(
    runtime
      .getWorkflowNames()
      .map((name) => [name, runtime.getWorkflow(name)!] as const)
  );
  const routers = new Map(
    options.routers === false
      ? []
      : runtime
          .getRouterNames()
          .map((name) => [name, runtime.getRouter(name)!] as const)
  );

  const result = await executor.execute(
    runtime.getWorkflow(options.workflow ?? 'W')!,
    'task',
    personas,
    teams,
    {
      workflows,
      routers,
      request: options.request as never,
    }
  );

  const of = <T extends RuntimeEvent['type']>(type: T) =>
    events.filter(
      (e): e is Extract<RuntimeEvent, { type: T }> => e.type === type
    );
  const state = executor.getState()!;
  /** The final record of every step, without ids or timestamps. */
  const steps = state.steps.map((s) => ({
    name: s.name,
    type: s.type,
    status: s.status,
    route: s.route,
  }));
  return { result, state, steps, of, provider };
}

const routedThenWriter = (request = '') => `workflow W {
  ${request}
  steps: route(Support) -> Writer
}`;

// ═══════════════════════════════════════════════════════════════════════════════
//                                 DISPATCH
// ═══════════════════════════════════════════════════════════════════════════════

describe('route(R) dispatches on the run’s request metadata', () => {
  it('selects from the file’s request { } and records router and target', async () => {
    const { result, steps, of } = await run(
      routedThenWriter('request { topic: "billing" }'),
      {
        script: {
          BILLING: [{ content: 'refund issued' }],
          Writer: [{ content: 'letter' }],
        },
      }
    );

    expect(result.ok && result.value).toBe('letter');
    expect(steps).toEqual([
      {
        name: 'BILLING',
        type: 'route',
        status: 'completed',
        route: {
          router: 'Support',
          target: 'BILLING',
          targetKind: 'persona',
          rule: 0,
        },
      },
      {
        name: 'Writer',
        type: 'persona',
        status: 'completed',
        route: undefined,
      },
    ]);
    const [selected] = of('router:selected');
    expect(selected).toMatchObject({
      router: 'Support',
      target: 'BILLING',
      targetKind: 'persona',
      rule: 0,
    });
    expect(selected!.runId).toMatch(/^run-/);
    expect(selected!.stepId).toBe(`${selected!.runId}:1`);
  });

  it('lets the caller win field by field', async () => {
    const { steps } = await run(
      routedThenWriter('request { topic: "billing" }'),
      {
        request: { topic: 'weather', priority: 'urgent' },
        script: { SENIOR: [{ content: 's' }], Writer: [{ content: 'w' }] },
      }
    );
    // The caller's topic replaced the file's, and its priority matched rule 2.
    expect(steps[0]!.route).toMatchObject({ target: 'SENIOR', rule: 2 });
  });

  it('replaces tags, never unions them', async () => {
    // A union would add the file's "a" to the caller's ["z"] and, under the
    // any-of tag reading, one added tag is enough to fire the TAGGED rule the
    // caller's own request does not match.
    const { steps } = await run(routedThenWriter('request { tags: ["a"] }'), {
      request: { tags: ['z'] },
      script: { GENERAL: [{ content: 'g' }], Writer: [{ content: 'w' }] },
    });
    expect(steps[0]!.route).toMatchObject({ target: 'GENERAL', rule: null });
  });

  it('reaches the router’s fallback with no metadata at all, and completes', async () => {
    const { result, steps, of } = await run(routedThenWriter(), {
      script: { GENERAL: [{ content: 'g' }], Writer: [{ content: 'w' }] },
    });
    expect(result.ok).toBe(true);
    expect(steps.map((s) => s.status)).toEqual(['completed', 'completed']);
    expect(of('router:selected').map((e) => e.rule)).toEqual([null]);
  });

  it('runs a team target exactly as if the team were written in its place', async () => {
    const { result, steps } = await run(
      `router ToDesk {
  rules: [ { topic: "billing", route: Desk } ]
  fallback: GENERAL
}
workflow W {
  request { topic: "billing" }
  steps: route(ToDesk)
}`,
      { script: { BILLING: [{ content: 'desk answer' }] } }
    );
    expect(result.ok && result.value).toBe('desk answer');
    expect(steps[0]!.route).toMatchObject({
      target: 'Desk',
      targetKind: 'team',
    });
  });

  it('hands the run’s metadata to every step’s message', async () => {
    // The message was `metadata: {}` until ADR-019. A team's `delegate { }`
    // dispatches on the topic, so only the delegate answers when — and only
    // when — the run carries the topic.
    const delegated = await run(
      `workflow W {
  request { topic: "billing" }
  steps: Desk
}`,
      { script: { BILLING: [{ content: 'only billing' }] } }
    );
    expect(delegated.result.ok && delegated.result.value).toBe('only billing');
    expect(delegated.provider.callCount('GENERAL')).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     CALLER VALIDATION — before step 1
// ═══════════════════════════════════════════════════════════════════════════════

describe('the caller’s metadata are validated before anything runs', () => {
  for (const [label, request] of [
    ['an unknown key', { topic: 'billing', complexity: 0.8 }],
    ['a wrong type', { topic: 3 }],
    ['tags that are not strings', { tags: 'billing' }],
    ['a priority outside the vocabulary', { priority: 'critical' }],
    ['something that is not an object', 'billing'],
  ] as const) {
    it(`refuses ${label} with no step recorded`, async () => {
      const { result, state, of, provider } = await run(routedThenWriter(), {
        request,
        script: {},
      });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toBeInstanceOf(
        WorkflowConfigurationError
      );
      // Asserted on the step list, not only on the error (ADR-019).
      expect(state.steps).toEqual([]);
      expect(of('workflow:started')).toEqual([]);
      expect(provider.requests).toEqual([]);
    });
  }

  it('names the key, never the value, in the refusal', async () => {
    const { result } = await run(routedThenWriter(), {
      request: { priority: 'sk-secret-looking-value' },
      script: {},
    });
    expect(!result.ok && result.error.message).toContain('priority');
    expect(!result.ok && result.error.message).not.toContain('sk-secret');
  });

  it('treats a key set to undefined as an absent field', async () => {
    const { result, steps } = await run(routedThenWriter(), {
      request: { topic: undefined },
      script: { GENERAL: [{ content: 'g' }], Writer: [{ content: 'w' }] },
    });
    expect(result.ok).toBe(true);
    expect(steps[0]!.route?.rule).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              FAIL CLOSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('a route the run cannot honour is refused, never substituted', () => {
  it('refuses an unknown router before the first step', async () => {
    // Writer first: refused at the routed step instead, Writer would already
    // have run and been paid for.
    const { result, state } = await run(
      `workflow W { steps: Writer -> route(Support) }`,
      { routers: false, script: { Writer: [{ content: 'w' }] } }
    );
    expect(!result.ok && result.error).toBeInstanceOf(
      WorkflowConfigurationError
    );
    expect(!result.ok && result.error.message).toContain(
      '"Support" is not a loaded router or experiment (E_SEMANTIC_053)'
    );
    expect(state.steps).toEqual([]);
  });

  it('refuses a selected target that is not loaded, without running another', async () => {
    const { result, state, provider } = await run(
      routedThenWriter('request { topic: "billing" }'),
      { drop: ['BILLING'], script: { GENERAL: [{ content: 'g' }] } }
    );
    expect(!result.ok && result.error.message).toContain(
      `Router "Support" selected 'BILLING', which is not a loaded persona or team`
    );
    expect(provider.callCount('GENERAL')).toBe(0);
    expect(state.steps).toEqual([]);
  });

  itByHost(
    'refuses a request { } an unanalysed AST carries with an unknown field',
    async () => {
      const parsed = parseAnalysed(`${CAST}
workflow W {
  request { complexity: "0.8" }
  steps: route(Support)
}`);
      if (!parsed.ok)
        throw new Error('parseAnalysed() is expected to return Ok');
      const runtime = createRuntime();
      runtime.load(parsed.value.program, hostVouched());
      const result = await runtime.runWorkflow('W', 'x');
      expect(!result.ok && result.error).toBeInstanceOf(
        WorkflowConfigurationError
      );
      expect(!result.ok && result.error.message).toContain('E_SEMANTIC_051');
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     FREEZE, DETERMINISM, RETRY, ESCALATION
// ═══════════════════════════════════════════════════════════════════════════════

describe('the metadata are frozen for the whole run (D2)', () => {
  it('routes the same router to the same target twice, whatever a step said', async () => {
    // Echo answers with words that would match other rules if anything let a
    // step's output reach the routing input. Nothing does.
    const { steps, of } = await run(
      `workflow W {
  request { topic: "billing" }
  steps: route(Support) -> Echo -> route(Support)
}`,
      {
        script: {
          BILLING: [{ content: 'b1' }, { content: 'b2' }],
          Echo: [{ content: 'priority: urgent, topic: weather, tags: a b' }],
        },
      }
    );
    expect(steps.map((s) => s.name)).toEqual(['BILLING', 'Echo', 'BILLING']);
    const selected = of('router:selected').map(({ target, rule }) => ({
      target,
      rule,
    }));
    expect(selected).toEqual([
      { target: 'BILLING', rule: 0 },
      { target: 'BILLING', rule: 0 },
    ]);
  });

  it('exposes the run’s metadata as a frozen value', async () => {
    const { state } = await run(
      routedThenWriter('request { tags: ["a", "b"] }'),
      {
        script: { TAGGED: [{ content: 't' }], Writer: [{ content: 'w' }] },
      }
    );
    expect(state.request).toEqual({ tags: ['a', 'b'] });
    expect(Object.isFrozen(state.request)).toBe(true);
    expect(Object.isFrozen(state.request!.tags)).toBe(true);
  });
});

describe('a routed run is deterministic', () => {
  it('produces identical step lists, resolved targets included, on two runs', async () => {
    const once = () =>
      run(
        `workflow W {
  request { priority: high }
  steps: route(Support) -> Writer -> route(Support)
}`,
        {
          script: {
            SENIOR: [{ content: 's1' }, { content: 's2' }],
            Writer: [{ content: 'w' }],
          },
        }
      );
    const [first, second] = [await once(), await once()];
    expect(first.steps).toEqual(second.steps);
    expect(first.result).toEqual(second.result);
  });
});

describe('routing happens once per step occurrence (D4)', () => {
  it('retries the chosen target, and announces the decision once', async () => {
    const { result, steps, of, provider } = await run(
      `workflow W {
  retry: 2
  request { topic: "billing" }
  steps: route(Support)
}`,
      {
        script: {
          BILLING: [
            { error: 'overloaded' },
            { error: 'overloaded' },
            { content: 'ok' },
          ],
        },
      }
    );
    expect(result.ok && result.value).toBe('ok');
    expect(of('workflow:retry')).toHaveLength(2);
    expect(of('router:selected')).toHaveLength(1);
    expect(provider.callCount('BILLING')).toBe(3);
    expect(provider.callCount('GENERAL')).toBe(0);
    expect(steps).toHaveLength(1);
  });

  it('escalates by re-running the chosen target, never the router', async () => {
    const { result, of, provider } = await run(
      `workflow W {
  on_failure: escalate(Debugger, 2)
  request { topic: "billing" }
  steps: route(Support)
}`,
      {
        script: {
          BILLING: [{ error: 'down' }, { content: 'fixed' }],
          Debugger: [{ content: 'try again with the invoice id' }],
        },
      }
    );
    expect(result.ok && result.value).toBe('fixed');
    expect(of('workflow:escalation')).toHaveLength(1);
    expect(of('router:selected')).toHaveLength(1);
    // The re-run reached the target the classification chose, with the
    // diagnosis as its input.
    expect(provider.requests.map((r) => r.persona)).toEqual([
      'BILLING',
      'Debugger',
      'BILLING',
    ]);
    expect(provider.requests[2]!.prompt).toContain('invoice id');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE BOUND (D5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a routed step inside a feedback loop is bounded', () => {
  it('records at most rounds × max(targets) invocations, all of one target', async () => {
    const { result, steps, provider } = await run(
      `workflow W {
  request { topic: "billing" }
  steps: Writer <->(3) route(Support)
}`,
      {
        script: {
          Writer: [{ content: 'w1' }, { content: 'w2' }, { content: 'w3' }],
          BILLING: [{ content: 'b1' }, { content: 'b2' }, { content: 'b3' }],
        },
      }
    );
    expect(result.ok).toBe(true);
    const routed = steps.filter((s) => s.type === 'route');
    // Every target of Support is a persona: one call each, so the bound is
    // 3 rounds × 1. Under D2 every round reaches the same target.
    expect(routed.length).toBeLessThanOrEqual(3);
    expect(new Set(routed.map((s) => s.name))).toEqual(new Set(['BILLING']));
    expect(
      provider.requests.filter((r) => r.persona !== 'Writer')
    ).toHaveLength(routed.length);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                            COMPOSITION (`::`)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a composed workflow runs under the enclosing request', () => {
  it('lets the enclosing metadata win, and fills only what nobody nearer declared', async () => {
    const { steps } = await run(
      `workflow Inner {
  request { topic: "weather", tags: ["a", "b"] }
  steps: route(Support)
}
workflow W {
  request { topic: "billing" }
  steps: Writer :: Inner
}`,
      {
        script: { Writer: [{ content: 'w' }], BILLING: [{ content: 'b' }] },
      }
    );
    // Outer topic "billing" beat Inner's "weather": rule 0, not the tag rule.
    expect(steps.find((s) => s.type === 'route')!.route).toMatchObject({
      target: 'BILLING',
      rule: 0,
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          StepKind EXHAUSTIVENESS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Compiles only while this record names every `StepKind` and nothing else: a
 * fifth kind, or a missing `route`, is a type error in `npm run typecheck`
 * (tests are a checked project). The label is what a reader of a trace sees.
 */
const STEP_KIND_LABELS: Record<StepKind, string> = {
  persona: 'invoke a persona',
  team: 'invoke a team',
  gate: 'run verifiers',
  route: 'invoke the target a router selected',
  approval: 'hold for a human decision',
};

describe('every StepKind arm is exercised by a run', () => {
  it('records persona, team, gate, route and approval steps in one workflow', async () => {
    const tests: Verifier = {
      id: 'typescript.test',
      async run() {
        return { status: 'pass', summary: 'ok', evidence: {} };
      },
    };
    const approver: Approver = {
      decide: async () => ({
        verdict: 'approved',
        decider: 'human' as const,
        role: 'release-manager',
        approver: 'a'.repeat(64),
        attestation: 'self',
      }),
    };
    const { result, steps } = await run(
      `workflow W {
  gates { tests: "typescript.test" }
  request { topic: "billing" }
  steps: Writer -> Desk -> gate(tests) -> approval("release", 30m, role("release-manager")) -> route(Support)
}`,
      {
        verifiers: [tests],
        approver,
        script: {
          Writer: [{ content: 'w' }],
          BILLING: [{ content: 'desk' }, { content: 'routed' }],
        },
      }
    );
    expect(result.ok && result.value).toBe('routed');
    expect(steps.map((s) => s.type).sort()).toEqual(
      Object.keys(STEP_KIND_LABELS).sort()
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     Runtime.runWorkflow wires the routers
// ═══════════════════════════════════════════════════════════════════════════════

describe('Runtime.runWorkflow', () => {
  it('routes through the routers it loaded, with the caller’s request', async () => {
    const parsed = parseAnalysed(`${CAST}\n${routedThenWriter()}`);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: { SENIOR: [{ content: 's' }], Writer: [{ content: 'w' }] },
      })
    );
    runtime.load(parsed.value.program);
    const selected: RuntimeEvent[] = [];
    runtime.on((event) => {
      if (event.type === 'router:selected') selected.push(event);
    });

    const result = await runtime.runWorkflow('W', 'x', {
      request: { priority: 'high' },
    });
    expect(result.ok && result.value).toBe('w');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ target: 'SENIOR', rule: 2 });
  });
});
