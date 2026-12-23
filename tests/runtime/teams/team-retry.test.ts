/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a team's `retry:` clause, loaded from a file and run (ADR-050 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `TeamConfig.retry` was consumed by the member collection for a long time and
 * nothing could set it from a file: `Runtime.load` read no `retry` clause, so
 * a team called by `pcl run`, the HTTP route or a session fell on a single
 * transient provider failure. Every test here goes through `Runtime.load` and
 * a scripted provider — the path a user takes — so it proves the loader hands
 * the clause to its consumer, not only that the AST carries it.
 *
 * What is replayed is ONE member's call (its provider chain included), before
 * the quorum is evaluated; a member that answered is never asked again, and a
 * merge is never replayed (ADR-028 D6).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import { MockProvider } from '../../../src/runtime/providers/mock';
import {
  createPersona,
  createRuntime,
  createTeam,
  type Message,
  type RuntimeEvent,
} from '../../../src/runtime';
import type { CapabilityHandler } from '../../../src/runtime/capabilities';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import {
  PersonaContractError,
  TeamMergeError,
  TeamQuorumError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
} from '../../../src/runtime/workflow/errors';
import { parseAnalysed, itByHost, hostVouched } from '../../helpers/analysed';

/** `delayMs` for the first call of `slow`, then immediate. */
class SlowFirstProvider extends ScriptedProvider {
  private slowCalls = 0;
  constructor(
    script: Script,
    private readonly slow: string,
    private readonly delayMs: number
  ) {
    super({ script });
  }
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    // The turn is consumed first, so the slow call is the first one scripted.
    const response = await super.generateResponse(request);
    if (request.metadata?.persona === this.slow && this.slowCalls++ === 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    return response;
  }
}

function load(
  source: string,
  script: Script,
  options: {
    readonly capabilities?: Map<string, CapabilityHandler>;
    readonly provider?: ScriptedProvider;
  } = {}
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const provider = options.provider ?? new ScriptedProvider({ script });
  const runtime = createRuntime(
    options.capabilities ? { capabilities: options.capabilities } : {}
  );
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program, hostVouched());
  return { runtime, provider, events };
}

const failures = (events: readonly RuntimeEvent[]) =>
  events
    .filter(
      (e): e is Extract<RuntimeEvent, { type: 'team:member-failed' }> =>
        e.type === 'team:member-failed'
    )
    .map((e) => ({
      member: e.member,
      attempt: e.attempt,
      willRetry: e.willRetry,
      code: e.errorCode,
    }));

const PANEL = (retry: string, extra = '') => `
persona Flaky { intent: "flaky" }
persona Steady { intent: "steady" }
team Panel {
  members: [Flaky, Steady]
  merge: consensus
  ${retry}
  ${extra}
}`;

const ONE_FAILURE: Script = {
  Flaky: [{ error: 'overloaded' }, { content: 'flaky answers' }],
  Steady: [{ content: 'steady answers' }],
};

describe('retry: on a team, from a file', () => {
  it('(a) a member that fails once then answers is not a quorum failure under retry: 1', async () => {
    const { runtime, provider, events } = load(PANEL('retry: 1'), ONE_FAILURE);
    runtime.activateTeam('Panel');

    expect(runtime.getTeam('Panel')!.getState().config.retry.count).toBe(1);
    const result = await runtime.sendToTeam('Panel', 'question');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content).toContain('flaky answers');
    expect(result.value.content).toContain('steady answers');
    // The failing member twice, the one that answered exactly once.
    expect(provider.callCount('Flaky')).toBe(2);
    expect(provider.callCount('Steady')).toBe(1);
    expect(failures(events)).toEqual([
      {
        member: 'Flaky',
        attempt: 1,
        willRetry: true,
        code: 'PROVIDER_INVOCATION',
      },
    ]);
  });

  it('without the clause (or with retry: 0) the same failure is a quorum error', async () => {
    for (const clause of ['', 'retry: 0']) {
      const { runtime, provider } = load(PANEL(clause), ONE_FAILURE);
      runtime.activateTeam('Panel');
      const result = await runtime.sendToTeam('Panel', 'question');

      expect(result.ok, clause).toBe(false);
      if (result.ok) continue;
      expect(result.error, clause).toBeInstanceOf(TeamQuorumError);
      expect(provider.callCount('Flaky'), clause).toBe(1);
    }
  });

  it('applies the declared backoff block and stops after count retries', async () => {
    const { runtime, provider, events } = load(
      PANEL(
        'retry: { count: 2, delay: 1ms, backoff: constant, jitter: false }'
      ),
      {
        Flaky: [{ error: 'down' }, { error: 'down' }, { error: 'down' }],
        Steady: [{ content: 'steady answers' }],
      }
    );
    runtime.activateTeam('Panel');
    expect(runtime.getTeam('Panel')!.getState().config.retry).toEqual({
      count: 2,
      strategy: 'constant',
      delayMs: 1,
      maxDelayMs: 30_000,
      jitter: false,
    });

    const result = await runtime.sendToTeam('Panel', 'question');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The quorum is evaluated once, after every attempt was spent.
    expect(result.error).toBeInstanceOf(TeamQuorumError);
    expect(provider.callCount('Flaky')).toBe(3);
    expect(provider.callCount('Steady')).toBe(1);
    expect(failures(events).map((f) => [f.attempt, f.willRetry])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  it('gives each attempt its own timeout: budget', async () => {
    const provider = new SlowFirstProvider(
      {
        Flaky: [{ content: 'too late' }, { content: 'in time' }],
        Steady: [{ content: 'steady answers' }],
      },
      'Flaky',
      300
    );
    const { runtime, events } = load(
      PANEL('retry: { count: 1, delay: 1ms }', 'timeout: 100ms'),
      {},
      { provider }
    );
    runtime.activateTeam('Panel');

    const result = await runtime.sendToTeam('Panel', 'question');

    expect(result.ok && result.value.content).toContain('in time');
    expect(failures(events)).toEqual([
      {
        member: 'Flaky',
        attempt: 1,
        willRetry: true,
        code: 'TEAM_MEMBER_TIMEOUT',
      },
    ]);
  });

  it('a cancellation during the backoff ends the team without another call', async () => {
    const { runtime, provider } = load(
      PANEL('retry: { count: 3, delay: 10s, jitter: false }'),
      ONE_FAILURE
    );
    runtime.activateTeam('Panel');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);

    const started = Date.now();
    const result = await runtime.sendToTeam(
      'Panel',
      'question',
      {},
      { signal: controller.signal }
    );

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(WorkflowCancelledError);
    expect(provider.callCount('Flaky')).toBe(1);
  });

  itByHost(
    'refuses a count outside 0–10 at load, for an AST that skipped the analyzer',
    () => {
      expect(() => load(PANEL('retry: 11'), ONE_FAILURE)).toThrow(
        /Team "Panel": invalid retry count 11, expected an integer between 0 and 10 \(E_SEMANTIC_019\)/
      );
    }
  );
});

describe('(b) a merge is never retried (ADR-028 D6)', () => {
  it('a failing custom merge runs once and no member is asked again, even under retry: 5', async () => {
    let strategyCalls = 0;
    const synthesize: CapabilityHandler = async () => {
      strategyCalls++;
      throw new Error('strategy defect');
    };
    const { runtime, provider, events } = load(
      `
persona Alpha { intent: "a" }
persona Beta { intent: "b" }
team Panel {
  members: [Alpha, Beta]
  merge: custom(Synthesize)
  retry: 5
}`,
      {
        Alpha: Array.from({ length: 6 }, () => ({ content: 'a' })),
        Beta: Array.from({ length: 6 }, () => ({ content: 'b' })),
      },
      { capabilities: new Map([['Synthesize', synthesize]]) }
    );
    runtime.activateTeam('Panel');

    const result = await runtime.sendToTeam('Panel', 'question');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(TeamMergeError);
    expect((result.error as TeamMergeError).code).toBe('TEAM_MERGE');
    expect(strategyCalls).toBe(1);
    expect(provider.callCount('Alpha')).toBe(1);
    expect(provider.callCount('Beta')).toBe(1);
    expect(failures(events)).toEqual([]);
  });
});

describe('every merge path replays a member through the same collection', () => {
  const FLAKY_THEN = (content: string, n = 1) => [
    { error: 'overloaded' },
    ...Array.from({ length: n }, (_, i) => ({ content: `${content}${i}` })),
  ];

  it('merge: chain', async () => {
    const { runtime, provider } = load(
      `
persona First { intent: "first" }
persona Second { intent: "second" }
team Pipeline {
  members: [First, Second]
  merge: chain
  retry: { count: 1, delay: 1ms }
}`,
      { First: [{ content: 'draft' }], Second: FLAKY_THEN('final') }
    );
    runtime.activateTeam('Pipeline');

    const result = await runtime.sendToTeam('Pipeline', 'go');

    expect(result.ok && result.value.content).toBe('final0');
    expect(provider.callCount('First')).toBe(1);
    expect(provider.callCount('Second')).toBe(2);
  });

  it('merge: debate(rounds: 2) — in a later round too', async () => {
    const { runtime, provider } = load(
      `
persona Pro { intent: "pro" }
persona Con { intent: "con" }
team Debate {
  members: [Pro, Con]
  merge: debate(rounds: 2)
  retry: { count: 1, delay: 1ms }
}`,
      {
        Pro: [{ content: 'p1' }, { content: 'p2' }],
        Con: [{ content: 'c1' }, { error: 'overloaded' }, { content: 'c2' }],
      }
    );
    runtime.activateTeam('Debate');

    const result = await runtime.sendToTeam('Debate', 'go');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content).toContain('c2');
    expect(provider.callCount('Pro')).toBe(2);
    expect(provider.callCount('Con')).toBe(3);
  });

  it('delegate { }', async () => {
    const { runtime, provider } = load(
      `
persona Auditor { intent: "audit" }
persona Writer { intent: "write" }
team Desk {
  members: [Auditor, Writer]
  delegate { security: Auditor }
  retry: { count: 1, delay: 1ms }
}`,
      { Auditor: FLAKY_THEN('audited'), Writer: [] }
    );
    runtime.activateTeam('Desk');

    const result = await runtime.sendToTeam('Desk', 'check this', {
      topic: 'security',
    });

    expect(result.ok && result.value.content).toBe('audited0');
    expect(provider.callCount('Auditor')).toBe(2);
    expect(provider.callCount('Writer')).toBe(0);
  });

  it('merge: primary — the lead is retried before the fallback is consulted', async () => {
    const { runtime, provider } = load(
      `
persona Lead { intent: "lead" }
persona Other { intent: "other" }
team Led {
  members: [Other, Lead]
  conflict: Lead > Other
  retry: { count: 1, delay: 1ms }
}`,
      { Lead: FLAKY_THEN('lead answer'), Other: [{ content: 'other' }] }
    );
    runtime.activateTeam('Led');

    const result = await runtime.sendToTeam('Led', 'go');

    expect(result.ok && result.value.content).toBe('lead answer0');
    expect(provider.callCount('Lead')).toBe(2);
  });
});

describe('failures a team retry never replays', () => {
  it('a contract failure is not replayed (its bounded retry is on_violation: regenerate)', async () => {
    const MESSAGE: Message = {
      id: 'm',
      from: null,
      to: 'Panel',
      content: 'q',
      metadata: {},
      timestamp: new Date(),
    };
    const broken = createPersona(
      'Critic',
      'Critic',
      { intent: 'c' },
      new MockProvider()
    );
    let calls = 0;
    broken.process = async () => {
      calls++;
      throw new PersonaContractError(
        'Critic',
        'shape',
        'json.schema',
        'fail',
        'bad',
        null,
        1
      );
    };
    const steady = createPersona(
      'Author',
      'Author',
      { intent: 'a' },
      new MockProvider()
    );
    steady.process = async () => ({
      id: 'r',
      personaId: 'Author',
      content: 'ok',
      confidence: { value: 1, source: 'override', basis: 'test' },
      metadata: {},
      timestamp: new Date(),
    });
    const team = createTeam('t', 'Panel', [broken, steady], {
      mergeMode: 'consensus',
      quorum: { required: 1, total: 2 },
      retry: {
        count: 5,
        strategy: 'constant',
        delayMs: 1,
        maxDelayMs: 1,
        jitter: false,
      },
    });

    await team.process(MESSAGE, [broken, steady]);

    expect(calls).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                                @onRetry
// ═══════════════════════════════════════════════════════════════════════════════

const HOOKED = (retry: string) => `
capability retrying { input { team: String, member: String, attempt: Int } output { ok: Bool } }
persona Flaky { intent: "flaky" capabilities: [retrying] }
persona Steady { intent: "steady" capabilities: [retrying] }
team Panel {
  members: [Flaky, Steady]
  merge: consensus
  quorum: 1/2
  ${retry}
  @onRetry(retrying)
}`;

function hooked(retry: string, script: Script) {
  const calls: unknown[] = [];
  const retrying: CapabilityHandler = async (args) => {
    calls.push(args);
    return { ok: true };
  };
  const loaded = load(HOOKED(retry), script, {
    capabilities: new Map([['retrying', retrying]]),
  });
  return { ...loaded, calls };
}

describe('(d) @onRetry on a team (ADR-050 D2.6)', () => {
  it('fires with { team, member, attempt } for each replayed attempt, never for the last', async () => {
    const { runtime, calls } = hooked(
      'retry: { count: 2, delay: 1ms, jitter: false }',
      {
        Flaky: [{ error: 'a' }, { error: 'b' }, { error: 'c' }],
        Steady: [{ content: 'steady answers' }],
      }
    );
    runtime.activateTeam('Panel');

    const result = await runtime.sendToTeam('Panel', 'question');
    await runtime.settleHooks();

    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      { team: 'Panel', member: 'Flaky', attempt: 1 },
      { team: 'Panel', member: 'Flaky', attempt: 2 },
    ]);
  });

  itByHost(
    'is refused at load on a team that declares no retry (E_SEMANTIC_076)',
    () => {
      for (const clause of ['', 'retry: 0']) {
        expect(() => hooked(clause, ONE_FAILURE), clause).toThrow(
          /@onRetry on team "Panel": it never fires: team "Panel" declares no retry.*\(E_SEMANTIC_076\)/
        );
      }
    }
  );

  itByHost(
    'is refused at load on a workflow that declares no retry (E_SEMANTIC_076)',
    () => {
      const source = `
capability retried { input { workflow: String, step: String, attempt: Int } output { ok: Bool } }
persona Flaky { intent: "flaky" capabilities: [retried] }
workflow NoRetry {
  @onRetry(retried)
  steps: Flaky
}`;
      expect(() =>
        load(
          source,
          {},
          {
            capabilities: new Map([
              ['retried', (async () => ({ ok: true })) as CapabilityHandler],
            ]),
          }
        )
      ).toThrow(
        /@onRetry on workflow "NoRetry": it never fires: workflow "NoRetry" declares no retry.*\(E_SEMANTIC_076\)/
      );
    }
  );

  it('a team built by hand without retry never emits a replayable failure', async () => {
    // Defence in depth: whatever binds the hook, nothing triggers it without
    // a retry — `willRetry` is false when the count is 0.
    const { runtime, events } = load(PANEL(''), ONE_FAILURE);
    runtime.activateTeam('Panel');
    await runtime.sendToTeam('Panel', 'question');
    expect(failures(events).every((f) => !f.willRetry)).toBe(true);
  });
});

describe('the clause refuses what cannot run', () => {
  it('a second retry: in an unanalysed AST is refused, not overwritten', () => {
    expect(() => load(PANEL('retry: 1\n  retry: 2'), ONE_FAILURE)).toThrow(
      WorkflowConfigurationError
    );
  });
});
