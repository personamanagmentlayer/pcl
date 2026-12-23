/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a declared `state_machine` runs (ADR-054)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The consumer of the construct: `Runtime.runStateMachine`, driven by the
 * offline `ScriptedProvider`. Each test reads what actually happened — the
 * path, the prompts each persona received, the capabilities invoked, the
 * events — never only a returned status.
 */

import { analyze } from '../../src/semantic';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { StateMachine } from '../../src/runtime/state-machine';
import {
  StateMachineActionError,
  StateMachineBoundError,
  StateMachineOutcomeError,
  WorkflowCancelledError,
  WorkflowConfigurationError,
} from '../../src/runtime/workflow/errors';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { hostVouched, itByHost, parseAnalysed } from '../helpers/analysed';

const SOURCE = `
persona Author    { intent: "Write and revise the draft" capabilities: [notify_reviewers] }
persona Reviewer  { intent: "Review the draft and decide" capabilities: [send_approval] }
persona Publisher { intent: "Prepare the approved draft for publication" }

capability notify_reviewers {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}
capability send_approval {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}

state_machine ReviewProcess {
  initial: Draft
  final: [Published, Rejected]
  max_transitions: 6

  states {
    Draft     { run: Author }
    InReview  { run: Reviewer, outcomes: [approved, rejected, needs_work] }
    NeedsWork { run: Author }
    Approved  { run: Publisher }
    Published
    Rejected
  }

  transitions {
    Draft     -> InReview
    InReview  -> Approved  on approved
    InReview  -> Rejected  on rejected
    InReview  -> NeedsWork on needs_work
    NeedsWork -> InReview
    Approved  -> Published
  }

  on_transition {
    Draft     -> InReview: notify_reviewers
    NeedsWork -> InReview: notify_reviewers
    InReview  -> Approved: send_approval
  }
}
`;

function program(source: string, analysed = true) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  if (analysed) {
    const result = analyze(parsed.value.program);
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    expect(result.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
      []
    );
  }
  return parsed.value.program;
}

const REVISED: Script = {
  Author: [
    { content: 'Draft v1.' },
    { content: 'Draft v2, with the examples.' },
  ],
  Reviewer: [
    { content: 'Examples are missing.\nOUTCOME: needs_work' },
    { content: 'Good.\n**OUTCOME: Approved**' },
  ],
  Publisher: [{ content: 'Published: draft v2.' }],
};

function setup(
  script: Script,
  handlers: Record<string, CapabilityHandler> = {},
  source = SOURCE
) {
  const invoked: { name: string; payload: unknown }[] = [];
  const served =
    (name: string): CapabilityHandler =>
    async (payload) => {
      invoked.push({ name, payload });
      return { sent: true };
    };
  const runtime = createRuntime({
    capabilities: new Map<string, CapabilityHandler>([
      [
        'notify_reviewers',
        handlers.notify_reviewers ?? served('notify_reviewers'),
      ],
      ['send_approval', handlers.send_approval ?? served('send_approval')],
    ]),
  });
  const provider = new ScriptedProvider({ script });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    if (event.type.startsWith('state_machine:')) events.push(event);
  });
  runtime.load(program(source));
  return { runtime, provider, invoked, events };
}

const pathOf = (
  steps: readonly { from: string; to: string; outcome: string | null }[]
) =>
  steps.map(
    (s) => `${s.from}->${s.to}${s.outcome === null ? '' : `:${s.outcome}`}`
  );

describe('a declared state machine runs state by state', () => {
  it('transits from state to state on the outcomes the personas answer, and invokes the declared capabilities', async () => {
    const { runtime, provider, invoked, events } = setup(REVISED);
    expect(runtime.getStateMachineNames()).toEqual(['ReviewProcess']);

    const result = await runtime.runStateMachine(
      'ReviewProcess',
      'Write a note.'
    );
    if (!result.ok) throw result.error;

    expect(result.value.finalState).toBe('Published');
    expect(result.value.output).toBe('Published: draft v2.');
    expect(result.value.transitions).toBe(5);
    expect(pathOf(result.value.path)).toEqual([
      'Draft->InReview',
      'InReview->NeedsWork:needs_work',
      'NeedsWork->InReview',
      'InReview->Approved:approved',
      'Approved->Published',
    ]);

    // Each action ran once per transition it is declared on, with the
    // closed payload — names only, never an answer.
    expect(invoked).toEqual([
      {
        name: 'notify_reviewers',
        payload: {
          machine: 'ReviewProcess',
          from: 'Draft',
          to: 'InReview',
          outcome: '',
        },
      },
      {
        name: 'notify_reviewers',
        payload: {
          machine: 'ReviewProcess',
          from: 'NeedsWork',
          to: 'InReview',
          outcome: '',
        },
      },
      {
        name: 'send_approval',
        payload: {
          machine: 'ReviewProcess',
          from: 'InReview',
          to: 'Approved',
          outcome: 'approved',
        },
      },
    ]);
    expect(result.value.path.map((s) => s.action?.outcome ?? null)).toEqual([
      'served',
      null,
      'served',
      'served',
      null,
    ]);

    // What each persona received: the previous answer, the outcome line
    // removed; and, for the deciding state, the outcome instruction.
    const prompts = provider.requests.map((r) => [r.persona, r.prompt]);
    expect(prompts.map(([persona]) => persona)).toEqual([
      'Author',
      'Reviewer',
      'Author',
      'Reviewer',
      'Publisher',
    ]);
    expect(prompts[0]![1]).toBe('Write a note.');
    expect(prompts[1]![1]).toBe(
      'Draft v1.\n\n---\nState machine "ReviewProcess", state "InReview".\n' +
        'End your answer with one final line of the exact form:\n' +
        'OUTCOME: <one of: approved | rejected | needs_work>'
    );
    expect(prompts[2]![1]).toBe('Examples are missing.');
    expect(prompts[4]![1]).toBe('Good.');

    expect(events.map((e) => e.type)).toEqual([
      'state_machine:transition',
      'state_machine:transition',
      'state_machine:transition',
      'state_machine:transition',
      'state_machine:transition',
      'state_machine:completed',
    ]);
    const last = events.at(-1)!;
    expect(last).toMatchObject({
      machine: 'ReviewProcess',
      finalState: 'Published',
      transitions: 5,
    });
    const first = events[0]!;
    if (first.type !== 'state_machine:transition')
      throw new Error('transition');
    expect(first.action).toMatchObject({
      capability: 'notify_reviewers',
      outcome: 'served',
      errorCode: null,
    });
    expect(first.action!.argumentsDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('runs on the StateMachine engine of src/runtime/state-machine.ts, one transition per step', async () => {
    const spy = vi.spyOn(StateMachine.prototype, 'transition');
    try {
      const { runtime } = setup(REVISED);
      const result = await runtime.runStateMachine('ReviewProcess', 'x');
      if (!result.ok) throw result.error;
      expect(spy.mock.calls.map(([event]) => event)).toEqual([
        '*',
        'needs_work',
        '*',
        'approved',
        '*',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('is deterministic: the same answers take the same path, in two runtimes', async () => {
    const paths: string[][] = [];
    for (let i = 0; i < 2; i += 1) {
      const { runtime } = setup(REVISED);
      const result = await runtime.runStateMachine('ReviewProcess', 'x');
      if (!result.ok) throw result.error;
      paths.push(pathOf(result.value.path));
    }
    expect(paths[0]).toEqual(paths[1]);
  });

  it('ends on the rejected branch when the reviewer rejects', async () => {
    const { runtime, invoked } = setup({
      Author: [{ content: 'Draft.' }],
      Reviewer: [{ content: 'No.\nOUTCOME: rejected' }],
    });
    const result = await runtime.runStateMachine('ReviewProcess', 'x');
    if (!result.ok) throw result.error;
    expect(result.value.finalState).toBe('Rejected');
    // A final state that runs nothing returns what it received.
    expect(result.value.output).toBe('No.');
    expect(invoked.map((i) => i.name)).toEqual(['notify_reviewers']);
  });

  it('runs a workflow as a state', async () => {
    const source = SOURCE.replace(
      'state_machine ReviewProcess',
      'workflow Polish { input: String steps: Author -> Author }\nstate_machine ReviewProcess'
    ).replace('Approved  { run: Publisher }', 'Approved  { run: Polish }');
    const { runtime } = setup(
      {
        Author: [
          { content: 'Draft.' },
          { content: 'Polished once.' },
          { content: 'Polished twice.' },
        ],
        Reviewer: [{ content: 'OUTCOME: approved' }],
      },
      {},
      source
    );
    const result = await runtime.runStateMachine('ReviewProcess', 'x');
    if (!result.ok) throw result.error;
    expect(pathOf(result.value.path)).toEqual([
      'Draft->InReview',
      'InReview->Approved:approved',
      'Approved->Published',
    ]);
    expect(result.value.output).toBe('Polished twice.');
  });
});

describe('a machine in a module', () => {
  it('loads under its path and resolves its runners where it is declared', async () => {
    const source = `module Desk {
  export persona Clerk { intent: "file the request" }
  export state_machine Filing {
    initial: Start
    final: [Filed]
    states { Start { run: Clerk } Filed }
    transitions { Start -> Filed }
  }
}
`;
    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'Filed it.' }] } })
    );
    runtime.load(program(source));
    expect(runtime.getStateMachineNames()).toEqual(['Desk::Filing']);
    expect(runtime.getStateMachine('Desk::Filing')?.id.name).toBe('Filing');
    const result = await runtime.runStateMachine('Desk::Filing', 'a form');
    if (!result.ok) throw result.error;
    expect(result.value).toMatchObject({
      machine: 'Desk::Filing',
      finalState: 'Filed',
      output: 'Filed it.',
      transitions: 1,
    });
  });
});

describe('every failure ends the run closed', () => {
  it('an answer without a declared outcome takes no transition (STATE_MACHINE_OUTCOME)', async () => {
    for (const answer of [
      'I think it is fine.',
      'OUTCOME: maybe',
      'OUTCOME: approved\nThanks!',
    ]) {
      const { runtime, invoked, events, provider } = setup({
        Author: [{ content: 'Draft.' }],
        Reviewer: [{ content: answer }],
      });
      const result = await runtime.runStateMachine('ReviewProcess', 'x');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBeInstanceOf(StateMachineOutcomeError);
      expect((result.error as StateMachineOutcomeError).code).toBe(
        'STATE_MACHINE_OUTCOME'
      );
      // The answer is never quoted in the error.
      expect(result.error.message).not.toContain(answer);
      expect(invoked.map((i) => i.name)).toEqual(['notify_reviewers']);
      expect(provider.requests.map((r) => r.persona)).toEqual([
        'Author',
        'Reviewer',
      ]);
      expect(events.at(-1)).toMatchObject({
        type: 'state_machine:failed',
        state: 'InReview',
        errorCode: 'STATE_MACHINE_OUTCOME',
        transitions: 1,
      });
    }
  });

  it('the bound stops a run that keeps looping (STATE_MACHINE_BOUND)', async () => {
    const loop = { content: 'Again.\nOUTCOME: needs_work' };
    const { runtime, events } = setup({
      Author: Array.from({ length: 10 }, () => ({ content: 'Draft.' })),
      Reviewer: Array.from({ length: 10 }, () => loop),
    });
    const result = await runtime.runStateMachine('ReviewProcess', 'x');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(StateMachineBoundError);
    // max_transitions: 6 — six transitions taken, the seventh refused.
    expect(
      events.filter((e) => e.type === 'state_machine:transition')
    ).toHaveLength(6);
    expect(events.at(-1)).toMatchObject({
      type: 'state_machine:failed',
      errorCode: 'STATE_MACHINE_BOUND',
      transitions: 6,
    });
  });

  it.each([
    [
      'throws',
      async () => {
        throw new Error('mail server down');
      },
      'failed',
    ],
    [
      'returns a result outside its shape',
      async () => ({ sent: 'yes' }),
      'invalid-result',
    ],
  ] as const)(
    'an action that %s: the transition is not taken (STATE_MACHINE_ACTION)',
    async (_name, handler, outcome) => {
      const { runtime, provider, events } = setup(REVISED, {
        notify_reviewers: handler as CapabilityHandler,
      });
      const result = await runtime.runStateMachine('ReviewProcess', 'x');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBeInstanceOf(StateMachineActionError);
      expect((result.error as StateMachineActionError).outcome).toBe(outcome);
      // Draft ran; InReview never did: the transition into it was refused.
      expect(provider.requests.map((r) => r.persona)).toEqual(['Author']);
      expect(events).toEqual([
        expect.objectContaining({
          type: 'state_machine:failed',
          state: 'Draft',
          errorCode: 'STATE_MACHINE_ACTION',
          transitions: 0,
        }),
      ]);
    }
  );

  it('a cancelled run stops before the next state', async () => {
    const controller = new AbortController();
    const { runtime } = setup(REVISED, {
      notify_reviewers: async () => {
        controller.abort();
        return { sent: true };
      },
    });
    const result = await runtime.runStateMachine('ReviewProcess', 'x', {
      signal: controller.signal,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(WorkflowCancelledError);
  });

  it('an action may not start a state machine: the depth is one', async () => {
    let nested: { ok: boolean; error?: unknown } | null = null;
    const holder: { runtime: ReturnType<typeof createRuntime> | null } = {
      runtime: null,
    };
    const { runtime } = setup(REVISED, {
      notify_reviewers: async () => {
        nested = await holder.runtime!.runStateMachine(
          'ReviewProcess',
          'again'
        );
        return { sent: true };
      },
    });
    holder.runtime = runtime;
    const result = await runtime.runStateMachine('ReviewProcess', 'x');
    if (!result.ok) throw result.error;
    expect(nested).not.toBeNull();
    expect(nested!.ok).toBe(false);
    expect((nested as unknown as { error: Error }).error).toBeInstanceOf(
      WorkflowConfigurationError
    );
    expect((nested as unknown as { error: Error }).error.message).toContain(
      'an action may not start a state machine'
    );
  });

  it('refuses a persona state with no provider, closed', async () => {
    const runtime = createRuntime({
      capabilities: new Map<string, CapabilityHandler>([
        ['notify_reviewers', async () => ({ sent: true })],
        ['send_approval', async () => ({ sent: true })],
      ]),
    });
    runtime.load(program(SOURCE));
    const result = await runtime.runStateMachine('ReviewProcess', 'x');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
    expect(result.error.message).toContain('has no AI provider configured');
  });

  it('refuses an unknown machine and a non-text input', async () => {
    const { runtime } = setup(REVISED);
    const unknown = await runtime.runStateMachine('Nope', 'x');
    expect(!unknown.ok && unknown.error.message).toContain(
      'Unknown state machine: Nope. Loaded state machines: ReviewProcess.'
    );
    const notText = await runtime.runStateMachine(
      'ReviewProcess',
      42 as unknown as string
    );
    expect(!notText.ok && notText.error.message).toContain('takes text');
  });
});

describe('Runtime.load refuses what the analyzer refuses, for an AST that skipped it', () => {
  const load = (
    source: string,
    capabilities?: Map<string, CapabilityHandler>
  ) => {
    const runtime = createRuntime({
      capabilities:
        capabilities ??
        new Map<string, CapabilityHandler>([
          ['notify_reviewers', async () => ({ sent: true })],
          ['send_approval', async () => ({ sent: true })],
        ]),
    });
    return () => runtime.load(program(source, false), hostVouched());
  };

  itByHost.each([
    [
      'an unknown state',
      SOURCE.replace('NeedsWork -> InReview', 'NeedsWork -> Revieww'),
      'E_SEMANTIC_176',
    ],
    [
      'an outcome without transition',
      SOURCE.replace('    InReview  -> Rejected  on rejected\n', ''),
      'E_SEMANTIC_178',
    ],
    [
      'a cycle with no bound',
      SOURCE.replace('  max_transitions: 6\n', ''),
      'E_SEMANTIC_181',
    ],
    [
      'the call form',
      SOURCE.replace(
        'Draft     -> InReview: notify_reviewers',
        'Draft     -> InReview: notify_reviewers()'
      ),
      'E_SEMANTIC_182',
    ],
    [
      'an unknown runner',
      SOURCE.replace('run: Publisher', 'run: Publsher'),
      'E_SEMANTIC_179',
    ],
    [
      'an action outside the rights',
      SOURCE.replace(
        'InReview  -> Approved: send_approval',
        'InReview  -> Approved: notify_reviewers'
      ),
      'E_SEMANTIC_183',
    ],
  ])('%s', (_name, source, code) => {
    expect(load(source)).toThrow(WorkflowConfigurationError);
    expect(load(source)).toThrow(code);
  });

  it('refuses an action whose capability has no handler — through the persona that must hold it', () => {
    const refuse = load(
      SOURCE,
      new Map<string, CapabilityHandler>([
        ['notify_reviewers', async () => ({ sent: true })],
      ])
    );
    // An action's capability must be granted to the source state's persona
    // (E_SEMANTIC_183), and a granted capability without a handler refuses
    // that persona's own load first: the machine's own handler check is a
    // second guard on the same fact, for a key the two could resolve apart.
    expect(refuse).toThrow(
      'Persona "Reviewer" declares capability "send_approval", for which the host has registered no handler'
    );
  });
});
