/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: custom(Name)` at run time (ADR-028)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A strategy is project code. What PCL owes the author is the contract around
 * the call, and every clause of it is held here: the answers go in as data in
 * declaration order (D4), what comes back is validated and never repaired
 * (D5), the call is bounded in time and size and fails closed with a typed
 * error — never another mode (D6) — a team cannot be built on a name with
 * nothing behind it (D3, D6), each call is audited without content (D8), and
 * a command cannot select code to run (D9).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createPersona,
  createRuntime,
  createTeam,
  type Message,
  type PersonaInstance,
  type Response,
  type RuntimeEvent,
} from '../../../src/runtime';
import type { CapabilityHandler } from '../../../src/runtime/capabilities';
import {
  customMergeInput,
  MAX_CUSTOM_MERGE_CONTENT_CHARS,
  validateCustomMergeOutput,
} from '../../../src/runtime/custom-merge';
import {
  isEscalatable,
  isFallbackEligible,
  isRetryable,
  TeamMergeError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
} from '../../../src/runtime/workflow/errors';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { parseCommand } from '../../../src/commands';
import { parseAnalysed, itByHost, hostVouched } from '../../helpers/analysed';

const MESSAGE: Message = {
  id: 'm1',
  from: 'test',
  to: 'Panel',
  content: 'the question',
  metadata: {},
  timestamp: new Date(),
};

/** A member answering `content` after `delayMs`, so arrival order is ours. */
function member(
  name: string,
  content: string,
  confidence: number,
  delayMs = 0
): PersonaInstance {
  const instance = createPersona(
    name,
    name,
    { intent: `${name} for testing` },
    new MockProvider()
  );
  instance.process = async (): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      id: `${name}-r`,
      personaId: name,
      content,
      confidence: { value: confidence, source: 'override', basis: 'test' },
      metadata: {},
      timestamp: new Date(),
    };
  };
  return instance;
}

interface Recorded {
  readonly args: Readonly<Record<string, unknown>>;
  readonly persona: string;
  readonly signal: AbortSignal | undefined;
}

/** A strategy that records each call and returns `answer(args)`. */
function strategy(answer: (args: Record<string, unknown>) => unknown): {
  handler: CapabilityHandler;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const handler: CapabilityHandler = async (args, context) => {
    calls.push({ args, persona: context.persona, signal: context.signal });
    return answer(args as Record<string, unknown>);
  };
  return { handler, calls };
}

function panel(
  members: PersonaInstance[],
  handler: CapabilityHandler,
  config: Parameters<typeof createTeam>[3] = {}
) {
  const team = createTeam(
    'panel-id',
    'Panel',
    members,
    { mergeMode: 'custom', mergeStrategy: 'Synthesize', ...config },
    undefined,
    new Map([['Synthesize', handler]])
  );
  const events: RuntimeEvent[] = [];
  team.on((event) => {
    events.push(event);
  });
  return { team, events };
}

const merged = (content: string, attribution: string[]) => ({
  content,
  attribution,
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     D4 — THE INPUT: DATA, IN DECLARATION ORDER
// ═══════════════════════════════════════════════════════════════════════════════

describe('the strategy is called with the answers, as data', () => {
  it('passes team, strategy, every answer and the team name as caller', async () => {
    const members = [
      member('Analyst', 'A says', 0.9),
      member('Critic', 'C says', 0.4),
    ];
    const { handler, calls } = strategy(() =>
      merged('one answer', ['Analyst'])
    );
    const { team } = panel(members, handler);

    const response = await team.process(MESSAGE, members);

    expect(response.content).toBe('one answer');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual({
      team: 'Panel',
      strategy: 'Synthesize',
      responses: [
        {
          member: 'Analyst',
          content: 'A says',
          confidence: 0.9,
          confidenceSource: 'override',
        },
        {
          member: 'Critic',
          content: 'C says',
          confidence: 0.4,
          confidenceSource: 'override',
        },
      ],
      absent: [],
    });
    // The caller is the team: the context field a capability fills with the
    // persona carries the team name here.
    expect(calls[0]!.persona).toBe('Panel');
    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('orders the answers by declaration, whatever order they arrive in', async () => {
    // Critic answers first, Analyst last: arrival order is the reverse of
    // declaration order, and the input must not care.
    const slowFirst = [
      member('Analyst', 'A', 0.5, 40),
      member('Builder', 'B', 0.5, 20),
      member('Critic', 'C', 0.5, 0),
    ];
    const fastFirst = [
      member('Analyst', 'A', 0.5, 0),
      member('Builder', 'B', 0.5, 20),
      member('Critic', 'C', 0.5, 40),
    ];
    const first = strategy(() => merged('m', ['Analyst']));
    const second = strategy(() => merged('m', ['Analyst']));

    await panel(slowFirst, first.handler).team.process(MESSAGE, slowFirst);
    await panel(fastFirst, second.handler).team.process(MESSAGE, fastFirst);

    const order = (calls: Recorded[]) =>
      (calls[0]!.args.responses as { member: string }[]).map((r) => r.member);
    expect(order(first.calls)).toEqual(['Analyst', 'Builder', 'Critic']);
    expect(JSON.stringify(first.calls[0]!.args)).toBe(
      JSON.stringify(second.calls[0]!.args)
    );
  });

  it('names the members that did not answer, in declaration order', async () => {
    const failing = createPersona(
      'Builder',
      'Builder',
      { intent: 'fails' },
      new MockProvider()
    );
    failing.process = async () => {
      throw new Error('provider down');
    };
    const members = [
      member('Analyst', 'A', 0.5),
      failing,
      member('Critic', 'C', 0.5),
    ];
    const { handler, calls } = strategy(() => merged('m', ['Critic']));
    const { team } = panel(members, handler, {
      quorum: { required: 2, total: 3 },
    });

    await team.process(MESSAGE, members);

    expect(calls[0]!.args.absent).toEqual(['Builder']);
    expect(
      (calls[0]!.args.responses as { member: string }[]).map((r) => r.member)
    ).toEqual(['Analyst', 'Critic']);
  });

  it('customMergeInput breaks ties by name, then content — never by arrival', () => {
    const a = customMergeInput(
      'T',
      'S',
      ['A'],
      [
        {
          member: 'Z',
          content: '2',
          confidence: 1,
          confidenceSource: 'override',
        },
        {
          member: 'Y',
          content: '1',
          confidence: 1,
          confidenceSource: 'override',
        },
      ]
    );
    const b = customMergeInput(
      'T',
      'S',
      ['A'],
      [
        {
          member: 'Y',
          content: '1',
          confidence: 1,
          confidenceSource: 'override',
        },
        {
          member: 'Z',
          content: '2',
          confidence: 1,
          confidenceSource: 'override',
        },
      ]
    );
    expect(a).toEqual(b);
    expect(a.absent).toEqual(['A']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                  D5 — THE OUTPUT: VALIDATED, NEVER REPAIRED
// ═══════════════════════════════════════════════════════════════════════════════

describe('the output is the contract, or the team fails', () => {
  it('returns the merged content, attributed, as the team', async () => {
    const members = [member('Analyst', 'A', 0.9), member('Critic', 'C', 0.3)];
    const { handler } = strategy(() =>
      merged('both, reconciled', ['Critic', 'Analyst'])
    );
    const { team } = panel(members, handler);

    const response = await team.process(MESSAGE, members);

    expect(response.personaId).toBe('team:panel-id');
    expect(response.content).toBe('both, reconciled');
    expect(response.confidence?.value).toBeCloseTo(0.6);
    expect(response.confidence?.source).toBe('aggregate');
    expect(response.metadata.context).toEqual({
      merged: true,
      mode: 'custom',
      strategy: 'Synthesize',
      attribution: ['Critic', 'Analyst'],
    });
  });

  it('averages the confidence of the credited members only', async () => {
    const members = [member('Analyst', 'A', 0.9), member('Critic', 'C', 0.1)];
    const { handler } = strategy(() => merged('m', ['Analyst']));
    const response = await panel(members, handler).team.process(
      MESSAGE,
      members
    );
    expect(response.confidence?.value).toBeCloseTo(0.9);
  });

  const refusals: [string, unknown, RegExp][] = [
    ['a string', 'just text', /expected \{ content, attribution \}/],
    ['null', null, /got null/],
    ['an array', [], /got an array/],
    [
      'an unknown field',
      { content: 'x', attribution: ['A'], score: 1 },
      /undeclared field "score"/,
    ],
    ['content missing', { attribution: ['A'] }, /"content" is undefined/],
    [
      'content not a string',
      { content: 3, attribution: ['A'] },
      /"content" is a number/,
    ],
    [
      'empty content',
      { content: '  ', attribution: ['A'] },
      /"content" is empty/,
    ],
    ['attribution missing', { content: 'x' }, /"attribution" is undefined/],
    [
      'attribution empty',
      { content: 'x', attribution: [] },
      /"attribution" is empty/,
    ],
    [
      'attribution not names',
      { content: 'x', attribution: [1] },
      /"attribution\[0\]" is a number/,
    ],
    [
      'attribution twice',
      { content: 'x', attribution: ['A', 'A'] },
      /names "A" twice/,
    ],
    [
      'a stranger credited',
      { content: 'x', attribution: ['Mallory'] },
      /"Mallory", which is not a member that answered/,
    ],
  ];

  it.each(refusals)('refuses %s', async (_label, returned, message) => {
    const members = [member('A', 'a', 0.5), member('B', 'b', 0.5)];
    const { handler } = strategy(() => returned);
    const { team, events } = panel(members, handler);

    const failure = await team
      .process(MESSAGE, members)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(TeamMergeError);
    expect((failure as TeamMergeError).reason).toBe('malformed-output');
    expect((failure as TeamMergeError).message).toMatch(message);
    // Never another mode: no merged response was produced at all.
    expect(events.some((e) => e.type === 'team:merge')).toBe(false);
  });

  it('refuses to credit a member that did not answer', async () => {
    const failing = createPersona(
      'B',
      'B',
      { intent: 'fails' },
      new MockProvider()
    );
    failing.process = async () => {
      throw new Error('down');
    };
    const members = [member('A', 'a', 0.5), failing];
    const { handler } = strategy(() => merged('x', ['B']));
    const { team } = panel(members, handler, {
      quorum: { required: 1, total: 2 },
    });

    await expect(team.process(MESSAGE, members)).rejects.toThrow(
      /"B", which is not a member that answered/
    );
  });

  it('refuses content above the bound, as its own reason', () => {
    const verdict = validateCustomMergeOutput(
      {
        content: 'x'.repeat(MAX_CUSTOM_MERGE_CONTENT_CHARS + 1),
        attribution: ['A'],
      },
      ['A']
    );
    expect(verdict).toMatchObject({ ok: false, reason: 'output-too-large' });
    // The bound itself is accepted: the limit is inclusive.
    expect(
      validateCustomMergeOutput(
        {
          content: 'x'.repeat(MAX_CUSTOM_MERGE_CONTENT_CHARS),
          attribution: ['A'],
        },
        ['A']
      ).ok
    ).toBe(true);
  });

  it('never echoes the strategy output in the refusal', async () => {
    const members = [member('A', 'a', 0.5)];
    const secret = 'SECRET-OUTPUT-91';
    const { handler } = strategy(() => ({
      content: secret,
      attribution: [],
      extra: secret,
    }));
    const failure = (await panel(members, handler)
      .team.process(MESSAGE, members)
      .catch((e: unknown) => e)) as Error;
    expect(failure.message).not.toContain(secret);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   D6 — BOUNDED, TYPED, FAIL CLOSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('a failing strategy fails the team, typed', () => {
  it('classifies a throw as failed, sanitized and truncated', async () => {
    const members = [member('A', 'a', 0.5)];
    const handler: CapabilityHandler = async () => {
      throw new Error(`bad\u0007${'z'.repeat(2000)}`);
    };
    const failure = (await panel(members, handler)
      .team.process(MESSAGE, members)
      .catch((e: unknown) => e)) as TeamMergeError;

    expect(failure).toBeInstanceOf(TeamMergeError);
    expect(failure.reason).toBe('failed');
    expect(failure.code).toBe('TEAM_MERGE');
    expect(failure.message).not.toContain('\u0007');
    expect(failure.message).toContain('characters truncated');
  });

  it('times out on the team budget, and aborts the signal it handed over', async () => {
    const members = [member('A', 'a', 0.5)];
    let seen: AbortSignal | undefined;
    const handler: CapabilityHandler = async (_args, context) => {
      seen = context.signal;
      return new Promise(() => {});
    };
    const started = Date.now();
    const failure = (await panel(members, handler, { timeout: 50 })
      .team.process(MESSAGE, members)
      .catch((e: unknown) => e)) as TeamMergeError;

    expect(failure).toBeInstanceOf(TeamMergeError);
    expect(failure.reason).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(seen?.aborted).toBe(true);
  });

  it('turns a cancelled run into a cancellation, not a strategy defect', async () => {
    const members = [member('A', 'a', 0.5)];
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const handler: CapabilityHandler = async (_args, context) => {
      seen = context.signal;
      setTimeout(() => controller.abort(), 5);
      return new Promise(() => {});
    };
    const failure = await panel(members, handler, { timeout: 5_000 })
      .team.process(MESSAGE, members, { signal: controller.signal })
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(WorkflowCancelledError);
    expect(seen?.aborted).toBe(true);
  });

  it('is neither retried nor failed over, and may be escalated', () => {
    const error = new TeamMergeError('T', 'S', 'malformed-output', 'x');
    expect(isRetryable(error)).toBe(false);
    expect(isFallbackEligible(error)).toBe(false);
    expect(isEscalatable(error)).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                 D3, D6 — NO TEAM ON A NAME WITH NOTHING BEHIND IT
// ═══════════════════════════════════════════════════════════════════════════════

describe('a custom team is refused where it is built', () => {
  const members = () => [member('A', 'a', 0.5), member('B', 'b', 0.5)];

  it('refuses custom with no strategy name', () => {
    expect(() =>
      createTeam('t', 'T', members(), { mergeMode: 'custom' })
    ).toThrow(WorkflowConfigurationError);
  });

  it('refuses a strategy with no registered implementation, naming the file', () => {
    expect(() =>
      createTeam('t', 'T', members(), {
        mergeMode: 'custom',
        mergeStrategy: 'Synthesize',
      })
    ).toThrow(/capabilities\/Synthesize\.ts/);
  });

  it('refuses a strategy name on a built-in mode', () => {
    expect(() =>
      createTeam('t', 'T', members(), {
        mergeMode: 'debate',
        mergeStrategy: 'Synthesize',
      })
    ).toThrow(/only merge: custom\(Name\) calls a strategy/);
  });

  it('drops the strategy when reconfigured to a built-in mode', async () => {
    const team = members();
    const { handler, calls } = strategy(() => merged('m', ['A']));
    const { team: instance } = panel(team, handler);

    instance.configure({ mergeMode: 'append' });
    expect(instance.getState().config.mergeStrategy).toBeNull();
    await instance.process(MESSAGE, team);
    expect(calls).toHaveLength(0);
  });

  it('refuses a reconfiguration to a strategy it cannot call', () => {
    const { handler } = strategy(() => merged('m', ['A']));
    const { team } = panel(members(), handler);
    expect(() =>
      team.configure({ mergeMode: 'custom', mergeStrategy: 'Other' })
    ).toThrow(WorkflowConfigurationError);
    // The refused change left the team as it was.
    expect(team.getState().config.mergeStrategy).toBe('Synthesize');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                       FROM A FILE, THROUGH Runtime.load
// ═══════════════════════════════════════════════════════════════════════════════

const FILE = `
persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
team Panel {
  members: [Analyst, Critic]
  merge: custom(Synthesize)
}
`;

function programOf(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe('Runtime.load', () => {
  it('builds the team on the handler of that name in RuntimeConfig.capabilities', async () => {
    const { handler, calls } = strategy(() =>
      merged('from the file', ['Critic'])
    );
    const runtime = createRuntime({
      capabilities: new Map([['Synthesize', handler]]),
    });
    runtime.setDefaultProvider(new MockProvider());
    runtime.load(programOf(FILE));

    const team = runtime.getTeam('Panel')!;
    expect(team.getState().config).toMatchObject({
      mergeMode: 'custom',
      mergeStrategy: 'Synthesize',
    });
    const members = ['Analyst', 'Critic'].map((name) => {
      const persona = runtime.getPersona(name)!;
      persona.process = async () => ({
        id: name,
        personaId: name,
        content: `${name} answer`,
        confidence: { value: 0.5, source: 'override', basis: 'test' },
        metadata: {},
        timestamp: new Date(),
      });
      return persona;
    });

    const response = await team.process(MESSAGE, members);
    expect(response.content).toBe('from the file');
    expect(calls).toHaveLength(1);
  });

  it('refuses the program when nothing implements the strategy', () => {
    expect(() => createRuntime().load(programOf(FILE))).toThrow(
      /custom\(Synthesize\), and no implementation is registered/
    );
  });

  itByHost('refuses a strategy that is also a declared capability', () => {
    const source = `capability Synthesize { output { x: String } }\n${FILE}`;
    const runtime = createRuntime({
      capabilities: new Map([['Synthesize', async () => ({})]]),
    });
    expect(() => runtime.load(programOf(source), hostVouched())).toThrow(
      /also a declared capability/
    );
  });

  itByHost(
    'refuses custom naming no strategy, which only an unanalysed AST can carry',
    () => {
      const runtime = createRuntime({
        capabilities: new Map([['Synthesize', async () => ({})]]),
      });
      expect(() =>
        runtime.load(
          programOf(FILE.replace('custom(Synthesize)', 'custom')),
          hostVouched()
        )
      ).toThrow(/names no single strategy/);
    }
  );

  itByHost('refuses the merge configuration block it used to ignore', () => {
    // Before ADR-028 this loaded, and the team merged by primary.
    expect(() =>
      createRuntime().load(
        programOf(FILE.replace('custom(Synthesize)', '{ mode: debate }')),
        hostVouched()
      )
    ).toThrow(/merge configuration block, which this runtime does not apply/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          D8 — ONE AUDIT RECORD PER CALL
// ═══════════════════════════════════════════════════════════════════════════════

describe('team:custom-merge', () => {
  it('records a success with digests and member names, never an answer', async () => {
    const members = [
      member('A', 'SECRET-ANSWER-A', 0.5),
      member('B', 'SECRET-ANSWER-B', 0.5),
    ];
    const { handler } = strategy(() => merged('SECRET-MERGED', ['B']));
    const { team, events } = panel(members, handler);

    await team.process(MESSAGE, members);

    const audit = events.filter((e) => e.type === 'team:custom-merge');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      team: 'Panel',
      strategy: 'Synthesize',
      outcome: 'merged',
      responses: 2,
      absent: 0,
      attribution: ['B'],
    });
    expect(JSON.stringify(audit[0])).not.toMatch(/SECRET/);
  });

  it('records a failure with its reason and no result digest', async () => {
    const members = [member('A', 'a', 0.5)];
    const { handler } = strategy(() => 'not the contract');
    const { team, events } = panel(members, handler);

    await team.process(MESSAGE, members).catch(() => undefined);

    expect(events.find((e) => e.type === 'team:custom-merge')).toMatchObject({
      outcome: 'malformed-output',
      resultDigest: null,
      attribution: [],
    });
  });

  it('digests the same answers identically, whatever their arrival order', async () => {
    const digest = async (delays: [number, number]) => {
      const members = [
        member('A', 'a', 0.5, delays[0]),
        member('B', 'b', 0.5, delays[1]),
      ];
      const { handler } = strategy(() => merged('m', ['A']));
      const { team, events } = panel(members, handler);
      await team.process(MESSAGE, members);
      return (
        events.find((e) => e.type === 'team:custom-merge') as {
          inputDigest: string;
        }
      ).inputDigest;
    };
    expect(await digest([30, 0])).toBe(await digest([0, 30]));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     D9 — A COMMAND NEVER SELECTS CODE TO RUN
// ═══════════════════════════════════════════════════════════════════════════════

describe('composeTeam', () => {
  it('refuses a custom merge, which only a file may declare', () => {
    const runtime = createRuntime({
      capabilities: new Map([['Synthesize', async () => ({})]]),
    });
    runtime.load(
      programOf('persona A { intent: "a" }\npersona B { intent: "b" }')
    );

    const composed = runtime.composeTeam('Ad', ['A', 'B'], {
      mergeMode: 'custom',
      mergeStrategy: 'Synthesize',
    });

    expect(composed.ok).toBe(false);
    if (!composed.ok) {
      expect(composed.error.message).toMatch(/never selected by a command/);
    }
  });
});

describe('the command surface', () => {
  const loaded = () => {
    const { handler } = strategy(() => merged('m', ['Analyst']));
    const runtime = createRuntime({
      capabilities: new Map([['Synthesize', handler]]),
    });
    runtime.load(programOf(FILE));
    return runtime;
  };
  const run = async (runtime: ReturnType<typeof loaded>, line: string) => {
    const command = parseCommand(line);
    if (!command.ok) throw new Error(`${line} did not parse`);
    return runtime.execute(command.value);
  };

  it.each([
    [
      '/persona merge=custom',
      /declared in a file, never selected by a command/,
    ],
    [
      '/persona team create Ad [Analyst, Critic] merge=custom',
      /never selected by a command/,
    ],
  ])('refuses %s: a command never selects code to run', async (line, why) => {
    const runtime = loaded();
    const result = (await run(runtime, line)) as {
      ok: boolean;
      summary: string;
    };
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(why);
    expect(runtime.getTeam('Ad')).toBeUndefined();
  });

  it('does not even parse a strategy name in a command', () => {
    expect(parseCommand('/persona merge=custom(Synthesize)').ok).toBe(false);
  });

  it('switches a custom team to a built-in mode, and the strategy goes with it', async () => {
    const runtime = loaded();
    const result = await run(runtime, '/persona merge=debate');
    expect((result as { ok: boolean }).ok).toBe(true);
    expect(runtime.getTeam('Panel')!.getState().config).toMatchObject({
      mergeMode: 'debate',
      mergeStrategy: null,
    });
  });
});
