/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — lifecycle hooks, triggered by the runtime (ADR-027)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Twelve hooks were named by the documentation and none existed: the parser
 * branch was unreachable and nothing ran a hook. Each one now names a
 * capability, and each is proven here by a real runtime path — a persona
 * activated, a message sent, a team merging, a workflow step — never by
 * calling the hook runner directly.
 *
 * And the properties the ADR decides: a `pre` hook closes the flow when it
 * fails, a `post` hook never changes it and never fails silently, a hook gains
 * no right, and a hook never fires inside a hook.
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type GenerationRequest,
  type GenerationResponse,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { HookRunner } from '../../src/runtime/hooks';
import {
  HookFailedError,
  LockedPersonaError,
  WorkflowConfigurationError,
} from '../../src/runtime/workflow/errors';
import type * as AST from '../../src/ast';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const CAPABILITIES = `
capability seen { input { persona: String } output { ok: Bool } }
capability said { input { persona: String, content: String } output { ok: Bool } }
capability failed { input { persona: String, code: String } output { ok: Bool } }
capability merging { input { team: String, responses: Int } output { ok: Bool } }
capability answered { input { team: String, content: String } output { ok: Bool } }
capability broke { input { team: String, code: String } output { ok: Bool } }
capability lagged { input { team: String, member: String } output { ok: Bool } }
capability stepped { input { workflow: String, step: String, status: String } output { ok: Bool } }
capability finished { input { workflow: String, status: String } output { ok: Bool } }
capability crashed { input { workflow: String, code: String } output { ok: Bool } }
capability retried { input { workflow: String, step: String, attempt: Int } output { ok: Bool } }
capability expired { input { workflow: String } output { ok: Bool } }
`;

const ALL = `capabilities: [seen, said, failed, merging, answered, broke, lagged, stepped, finished, crashed, retried, expired]`;

const PROGRAM = `${CAPABILITIES}
persona Watcher {
  intent: "watched"
  ${ALL}
  @onActivate(seen)
  @onDeactivate(seen)
  @onSpawn(seen)
  @onDespawn(seen)
  @onMessage(said)
  @onComplete(said)
  @onError(failed)
}
persona A { intent: "a" ${ALL} }
persona B { intent: "b" ${ALL} }
persona Slow { intent: "slow" ${ALL} }
persona Flaky { intent: "flaky" ${ALL} }
persona Broken { intent: "broken" ${ALL} }

team Panel {
  members: [A, B]
  merge: consensus
  @beforeMerge(merging)
  @afterMerge(merging)
  @onComplete(answered)
}
team Debating {
  members: [A, B]
  merge: debate(rounds: 1)
  @beforeMerge(merging)
}
team Failing {
  members: [Broken]
  merge: consensus
  @onError(broke)
}
team Late {
  members: [Slow, A]
  merge: consensus
  quorum: 1/2
  timeout: 20ms
  @onTimeout(lagged)
}

workflow Steps {
  @onStep(stepped)
  @onComplete(finished)
  steps: A -> B
}
workflow Crashes {
  @onError(crashed)
  steps: Broken
}
workflow Retries {
  retry: { count: 1, delay: 1ms }
  @onRetry(retried)
  steps: Flaky
}
workflow Expires {
  timeout: 20ms
  @onTimeout(expired)
  steps: Slow
}
`;

/** A scripted provider that makes `Slow` take longer than any timeout here. */
class SlowProvider extends ScriptedProvider {
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    if (request.metadata?.persona === 'Slow') {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return super.generateResponse(request);
  }
}

const SCRIPT: Script = {
  Watcher: [{ content: 'first answer' }, { error: 'provider down' }],
  A: Array.from({ length: 6 }, () => ({ content: 'a says' })),
  B: Array.from({ length: 6 }, () => ({ content: 'b says' })),
  Slow: Array.from({ length: 4 }, () => ({ content: 'too late' })),
  Flaky: [{ error: 'overloaded' }, { content: 'second try' }],
  Broken: Array.from({ length: 4 }, () => ({ error: 'down' })),
  Sealed: [{ content: 'sealed answer' }],
};

function message(content: string): Message {
  return {
    id: 'm',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function setUp(
  overrides: Partial<Record<string, CapabilityHandler>> = {},
  source = PROGRAM
) {
  const calls: { capability: string; args: unknown }[] = [];
  const names = [
    'seen',
    'said',
    'failed',
    'merging',
    'answered',
    'broke',
    'lagged',
    'stepped',
    'finished',
    'crashed',
    'retried',
    'expired',
    'noted',
  ];
  const handlers = new Map<string, CapabilityHandler>(
    names.map((name) => [
      name,
      overrides[name] ??
        (async (args) => {
          calls.push({ capability: name, args });
          return { ok: true };
        }),
    ])
  );
  const runtime = createRuntime({ capabilities: handlers });
  const provider = new SlowProvider({ script: SCRIPT });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(program(source), hostVouched());
  for (const name of ['A', 'B', 'Slow', 'Flaky', 'Broken'])
    runtime.activate(name);
  const hooks = () =>
    events.filter(
      (e): e is Extract<RuntimeEvent, { type: 'hook:invoked' }> =>
        e.type === 'hook:invoked'
    );
  return { runtime, provider, calls, events, hooks };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                          THE TWELVE, BY REAL PATHS
// ═══════════════════════════════════════════════════════════════════════════════

describe('each hook is triggered by the runtime path it names', () => {
  it('persona: onActivate, onSpawn, onDespawn, onDeactivate', async () => {
    const { runtime, calls } = setUp();
    runtime.activate('Watcher');
    runtime.spawn('Watcher', 2);
    runtime.despawn('Watcher');
    runtime.deactivate('Watcher');
    await runtime.settleHooks();
    expect(calls).toEqual(
      Array.from({ length: 4 }, () => ({
        capability: 'seen',
        args: { persona: 'Watcher' },
      }))
    );
  });

  it('persona: onMessage (before) and onComplete (after) with the content', async () => {
    const { runtime, hooks } = setUp();
    runtime.activate('Watcher');
    const answer = await runtime.send('Watcher', 'hello');
    await runtime.settleHooks();
    expect(answer.ok && answer.value.content).toBe('first answer');
    const fired = hooks().filter(
      (e) => e.hook === 'onMessage' || e.hook === 'onComplete'
    );
    expect(fired.map((e) => [e.hook, e.timing, e.outcome])).toEqual([
      ['onMessage', 'pre', 'served'],
      ['onComplete', 'post', 'served'],
    ]);
  });

  it('persona: onError with the classified code, never the message', async () => {
    const { runtime, calls } = setUp();
    runtime.activate('Watcher');
    await runtime.send('Watcher', 'first');
    const second = await runtime.send('Watcher', 'second');
    await runtime.settleHooks();
    expect(second.ok).toBe(false);
    const errors = calls.filter((c) => c.capability === 'failed');
    expect(errors).toEqual([
      {
        capability: 'failed',
        args: { persona: 'Watcher', code: 'PROVIDER_INVOCATION' },
      },
    ]);
    expect(JSON.stringify(errors)).not.toContain('provider down');
  });

  it('team: beforeMerge, afterMerge, onComplete', async () => {
    const { runtime, hooks } = setUp();
    const answer = await runtime.sendToTeam('Panel', 'question');
    await runtime.settleHooks();
    expect(answer.ok).toBe(true);
    const fired = hooks().filter((e) => e.entity === 'Panel');
    expect(fired.map((e) => [e.hook, e.timing, e.outcome])).toEqual([
      ['beforeMerge', 'pre', 'served'],
      ['afterMerge', 'post', 'served'],
      ['onComplete', 'post', 'served'],
    ]);
  });

  it('team: onError when the team cannot answer', async () => {
    const { runtime, calls } = setUp();
    const answer = await runtime.sendToTeam('Failing', 'question');
    await runtime.settleHooks();
    expect(answer.ok).toBe(false);
    expect(calls.filter((c) => c.capability === 'broke')).toHaveLength(1);
  });

  it('team: onTimeout when a member exceeds the team timeout', async () => {
    const { runtime, calls } = setUp();
    await runtime.sendToTeam('Late', 'question');
    await runtime.settleHooks();
    expect(calls.filter((c) => c.capability === 'lagged')).toEqual([
      { capability: 'lagged', args: { team: 'Late', member: 'Slow' } },
    ]);
  });

  it('workflow: onStep for each step, then onComplete', async () => {
    const { runtime, calls } = setUp();
    const result = await runtime.runWorkflow('Steps', 'go');
    await runtime.settleHooks();
    expect(result.ok).toBe(true);
    expect(
      calls.filter(
        (c) => c.capability === 'stepped' || c.capability === 'finished'
      )
    ).toEqual([
      {
        capability: 'stepped',
        args: { workflow: 'Steps', step: 'A', status: 'completed' },
      },
      {
        capability: 'stepped',
        args: { workflow: 'Steps', step: 'B', status: 'completed' },
      },
      {
        capability: 'finished',
        args: { workflow: 'Steps', status: 'completed' },
      },
    ]);
  });

  it('workflow: onError when the run fails', async () => {
    const { runtime, calls } = setUp();
    const result = await runtime.runWorkflow('Crashes', 'go');
    await runtime.settleHooks();
    expect(result.ok).toBe(false);
    expect(calls.filter((c) => c.capability === 'crashed')).toEqual([
      {
        capability: 'crashed',
        args: { workflow: 'Crashes', code: 'PROVIDER_INVOCATION' },
      },
    ]);
  });

  it('workflow: onRetry for a retried step', async () => {
    const { runtime, calls } = setUp();
    const result = await runtime.runWorkflow('Retries', 'go');
    await runtime.settleHooks();
    expect(result.ok && result.value).toBe('second try');
    expect(calls.filter((c) => c.capability === 'retried')).toEqual([
      {
        capability: 'retried',
        args: { workflow: 'Retries', step: 'Flaky', attempt: 1 },
      },
    ]);
  });

  it('workflow: onTimeout when the run exceeds its timeout', async () => {
    const { runtime, calls } = setUp();
    const result = await runtime.runWorkflow('Expires', 'go');
    await runtime.settleHooks();
    expect(result.ok).toBe(false);
    expect(calls.filter((c) => c.capability === 'expired')).toEqual([
      { capability: 'expired', args: { workflow: 'Expires' } },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          WHAT A FAILURE DOES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a pre hook that fails closes the flow', () => {
  it('onMessage: the message is not sent to the model', async () => {
    const { runtime, provider, hooks } = setUp({
      said: async () => {
        throw new Error('audit store unreachable');
      },
    });
    runtime.activate('Watcher');
    const answer = await runtime.send('Watcher', 'hello');
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.error).toBeInstanceOf(HookFailedError);
    expect(provider.callCount('Watcher')).toBe(0);
    expect(hooks().find((e) => e.hook === 'onMessage')?.outcome).toBe('failed');
  });

  it('beforeMerge: the team does not merge', async () => {
    const { runtime, events } = setUp({
      merging: async () => ({ ok: 'not a boolean' }),
    });
    const answer = await runtime.sendToTeam('Panel', 'question');
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.error).toBeInstanceOf(HookFailedError);
    expect(events.some((e) => e.type === 'team:merge')).toBe(false);
  });
  it('beforeMerge on a debate: the debated answer is withheld', async () => {
    const served = setUp();
    const answer = await served.runtime.sendToTeam('Debating', 'question');
    expect(answer.ok).toBe(true);
    expect(
      served
        .hooks()
        .filter((e) => e.entity === 'Debating')
        .map((e) => [e.hook, e.outcome])
    ).toEqual([['beforeMerge', 'served']]);

    const refused = setUp({
      merging: async () => {
        throw new Error('review board unreachable');
      },
    });
    const withheld = await refused.runtime.sendToTeam('Debating', 'question');
    expect(withheld.ok).toBe(false);
    expect(!withheld.ok && withheld.error).toBeInstanceOf(HookFailedError);
    expect(refused.events.some((e) => e.type === 'team:merge')).toBe(false);
  });
});

describe('a post hook that fails changes nothing, and says so', () => {
  it('reports the failure on the event stream; the answer stands', async () => {
    const { runtime, hooks } = setUp({
      said: async (args) => {
        if ((args as { content: string }).content === 'first answer') {
          throw new Error('notification failed');
        }
        return { ok: true };
      },
    });
    runtime.activate('Watcher');
    const answer = await runtime.send('Watcher', 'hello');
    await runtime.settleHooks();
    expect(answer.ok && answer.value.content).toBe('first answer');
    const complete = hooks().find((e) => e.hook === 'onComplete')!;
    expect(complete.outcome).toBe('failed');
    expect(complete.errorCode).toBe('HOOK_CAPABILITY_FAILED');
    // Digests, never values.
    expect(JSON.stringify(complete)).not.toContain('first answer');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          RIGHTS AND RECURSION
// ═══════════════════════════════════════════════════════════════════════════════

describe('a hook is inherited like a member', () => {
  it("the child's hook replaces the parent's of the same type; the others are inherited", async () => {
    const source = `${PROGRAM}
capability noted { input { persona: String } output { ok: Bool } }
persona Base { intent: "b" capabilities: [seen, noted] @onActivate(seen) @onDeactivate(seen) }
persona Child extends Base { intent: "c" @onActivate(noted) }`;
    const { runtime, calls } = setUp({}, source);
    runtime.activate('Child');
    runtime.deactivate('Child');
    await runtime.settleHooks();
    expect(calls).toEqual([
      { capability: 'noted', args: { persona: 'Child' } },
      { capability: 'seen', args: { persona: 'Child' } },
    ]);
  });
});

describe('a hook gains no right (D6)', () => {
  itByHost(
    'refuses at load a persona hook on a capability the persona does not have',
    () => {
      expect(() =>
        setUp(
          {},
          `${CAPABILITIES}\npersona Lone { intent: "x" capabilities: [said]\n @onActivate(seen) }`
        )
      ).toThrow(/does not have "seen".*E_SEMANTIC_078/);
    }
  );

  it('refuses a team hook on a capability one member lacks', () => {
    expect(() =>
      setUp(
        {},
        `${CAPABILITIES}
persona P { intent: "p" capabilities: [merging] }
persona Q { intent: "q" }
team T { members: [P, Q] merge: consensus\n @afterMerge(merging) }`
      )
    ).toThrow(WorkflowConfigurationError);
  });
});

describe('hooks come from the declaration only (D6)', () => {
  it('a host cannot add, replace or remove a hook after load', () => {
    const { runtime } = setUp();
    expect(() => runtime.getPersona('Watcher')!.setHooks(null)).toThrow(
      WorkflowConfigurationError
    );
    expect(() => runtime.getTeam('Panel')!.setHooks(null)).toThrow(
      WorkflowConfigurationError
    );
  });

  it('a locked persona runs its declared hooks, and none can be rebound', async () => {
    const source = `${PROGRAM}
persona Sealed { intent: "sealed" lock: "production seal" ${ALL}
  @onMessage(said)
  @onComplete(said)
}`;
    const { runtime, hooks } = setUp({}, source);
    const answer = await runtime.send('Sealed', 'hello');
    await runtime.settleHooks();
    expect(answer.ok).toBe(true);
    expect(
      hooks()
        .filter((e) => e.entity === 'Sealed')
        .map((e) => [e.hook, e.outcome])
    ).toEqual([
      ['onMessage', 'served'],
      ['onComplete', 'served'],
    ]);
    // The seal answers first (ADR-016 D2), before the bound-once guard.
    expect(() => runtime.getPersona('Sealed')!.setHooks(null)).toThrow(
      LockedPersonaError
    );
  });

  itByHost.each(['onActivate', 'onDeactivate', 'onSpawn', 'onDespawn'])(
    'refuses @%s on a locked persona at load: it would never fire',
    (hook) => {
      const source = `${PROGRAM}
persona Sealed { intent: "sealed" lock: "production seal" ${ALL}
  @${hook}(seen)
}`;
      expect(() => setUp({}, source)).toThrow(
        /never fires on a locked persona.*E_SEMANTIC_076/
      );
    }
  );
});

describe('a hook never fires inside a hook (D7)', () => {
  it('suppresses what a hook triggers, and records it', async () => {
    let runtimeRef: ReturnType<typeof createRuntime> | null = null;
    const { runtime, hooks } = setUp({
      seen: async () => {
        // The host's code activates another persona from inside a hook.
        runtimeRef?.deactivate('Watcher');
        return { ok: true };
      },
    });
    runtimeRef = runtime;
    runtime.activate('Watcher');
    await runtime.settleHooks();
    // The suppression is recorded while the outer hook is still running, so
    // it is announced first.
    expect(hooks().map((e) => [e.hook, e.outcome])).toEqual([
      ['onDeactivate', 'suppressed'],
      ['onActivate', 'served'],
    ]);
  });
});

describe('a hook is bounded in time', () => {
  it('records a hook that outlives its bound as timeout', async () => {
    const events: RuntimeEvent[] = [];
    const runner = new HookRunner((event) => events.push(event), 10);
    const declaration = program(`${CAPABILITIES}`).statements.find(
      (s): s is AST.CapabilityDeclaration =>
        s.kind === 'CapabilityDeclaration' && s.id.name === 'seen'
    )!;
    runner.bindAll(
      'persona',
      'P',
      new Map([
        [
          'onActivate',
          {
            capability: 'seen',
            declaration,
            handler: () => new Promise(() => undefined),
          },
        ],
      ])
    );
    runner.after('persona', 'P', 'onActivate', { persona: 'P' });
    await runner.settle();
    expect(
      events.map((e) => (e.type === 'hook:invoked' ? e.outcome : e.type))
    ).toEqual(['timeout']);
  });
});
