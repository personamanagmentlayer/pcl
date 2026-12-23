/**
 * The production run path of a workflow (`Runtime.runWorkflow`) and what
 * every caller of it relies on — found missing by execution on 2026-12-17:
 *
 * - a background branch (`A ~> B`) that fails is an `error` event on the
 *   runtime, not only on the executor: the forwarder stays subscribed until
 *   the branch settles, and the branch stays under the run's timeout and
 *   cancellation until then;
 * - a run's result is checked against its `output:` (`WORKFLOW_OUTPUT_REFUSED`),
 *   the symmetric of the input check;
 * - composed workflows running at once each keep their own policies;
 * - `pcl eval` runs through the same path (`WORKFLOW_INPUT_REFUSED` included);
 * - `reset()` leaves no runnable workflow or router behind.
 */

import type * as AST from '../../src/ast';
import {
  createRuntime,
  WorkflowExecutor,
  type RuntimeEvent,
} from '../../src/runtime';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { runEvalCase } from '../../src/eval/harness';
import { VerifierRegistry } from '../../src/runtime/gates';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';
import { parse } from '../../src/parser';

const CAST = `persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** Answers from the script, except persona `B`, which waits for its signal. */
class HangingOnB extends ScriptedProvider {
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    if (request.metadata?.persona !== 'B') {
      return super.generateResponse(request);
    }
    return new Promise<GenerationResponse>((_, reject) => {
      const signal = request.signal;
      if (signal === undefined) return; // never settles: the test would hang
      if (signal.aborted) return reject(new Error('aborted'));
      signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });
  }
}

function build(
  source: string,
  script: Script,
  options: { verifiers?: VerifierRegistry; hangOnB?: boolean } = {}
) {
  const runtime = createRuntime(
    options.verifiers ? { verifiers: options.verifiers } : {}
  );
  const provider = options.hangOnB
    ? new HangingOnB({ script })
    : new ScriptedProvider({ script });
  runtime.setDefaultProvider(provider);
  runtime.load(program(source), hostVouched());
  for (const persona of runtime.getAllPersonas()) {
    runtime.activate(persona.getState().name);
  }
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events, provider };
}

function errorEvents(events: readonly RuntimeEvent[]) {
  return events.filter(
    (event): event is Extract<RuntimeEvent, { type: 'error' }> =>
      event.type === 'error'
  );
}

/** Resolves on the first event of `type`; fails the test past `ms`. */
function nextEvent(
  runtime: ReturnType<typeof createRuntime>,
  type: RuntimeEvent['type'],
  ms = 5000
): Promise<RuntimeEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no ${type} event within ${ms}ms`)),
      ms
    );
    const off = runtime.on((event) => {
      if (event.type !== type) return;
      clearTimeout(timer);
      off();
      resolve(event);
    });
  });
}

const PIPE = `${CAST}workflow W { input: String\n steps: A ~> B }`;

describe('A ~> B on the production path', () => {
  it('reports a background failure as an error event on the runtime', async () => {
    const { runtime, events } = build(PIPE, {
      A: [{ content: 'a-out' }],
      B: [{ error: 'boom' }],
    });
    const failed = nextEvent(runtime, 'error');
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run).toEqual({ ok: true, value: 'a-out' });
    const event = (await failed) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({
      source: 'workflow:async-pipe',
      workflow: 'W',
      errorCode: 'PROVIDER_INVOCATION',
    });
    expect(errorEvents(events)).toHaveLength(1);
  });

  it('keeps the run among the running runs until its background settles', async () => {
    const { runtime } = build(
      PIPE,
      { A: [{ content: 'a-out' }], B: [] },
      {
        hangOnB: true,
      }
    );
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(true);
    expect(runtime.getRunningWorkflows().size).toBe(1);
    const failed = nextEvent(runtime, 'error');
    for (const executor of runtime.getRunningWorkflows().values()) {
      executor.abort();
    }
    await failed;
    // Released on the next turn, once the branch settled.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtime.getRunningWorkflows().size).toBe(0);
  });

  it('cancels the background branch with the run, and says so', async () => {
    const { runtime } = build(
      PIPE,
      { A: [{ content: 'a-out' }], B: [] },
      {
        hangOnB: true,
      }
    );
    const controller = new AbortController();
    const failed = nextEvent(runtime, 'error');
    const run = await runtime.runWorkflow('W', 'hi', {
      signal: controller.signal,
    });
    expect(run.ok).toBe(true);
    controller.abort();
    const event = (await failed) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({ errorCode: 'WORKFLOW_CANCELLED' });
  });

  it('bounds the background branch by the workflow timeout', async () => {
    const { runtime } = build(
      `${CAST}workflow W { input: String\n timeout: 50ms\n steps: A ~> B }`,
      { A: [{ content: 'a-out' }], B: [] },
      { hangOnB: true }
    );
    const failed = nextEvent(runtime, 'error');
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(true);
    const event = (await failed) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({ errorCode: 'WORKFLOW_TIMEOUT' });
  });

  it('awaitBackground resolves only once the branch settled', async () => {
    const { runtime, events } = build(PIPE, {
      A: [{ content: 'a-out' }],
      B: [{ error: 'boom' }],
    });
    const run = await runtime.runWorkflow('W', 'hi', { awaitBackground: true });
    expect(run.ok).toBe(true);
    expect(errorEvents(events)).toHaveLength(1);
    expect(runtime.getRunningWorkflows().size).toBe(0);
  });

  it('refuses to start a run on an executor whose background still runs', async () => {
    const { runtime } = build(
      PIPE,
      { A: [{ content: 'a' }], B: [] },
      {
        hangOnB: true,
      }
    );
    const executor = new WorkflowExecutor();
    const personas = new Map(
      runtime.getAllPersonas().map((p) => [p.getState().name, p])
    );
    const declaration = runtime.getWorkflow('W')!;
    const first = await executor.execute(declaration, 'x', personas, new Map());
    expect(first.ok).toBe(true);
    expect(executor.hasBackgroundWork()).toBe(true);
    const second = await executor.execute(
      declaration,
      'x',
      personas,
      new Map()
    );
    expect(second.ok).toBe(false);
    expect((second as unknown as { error: { code: string } }).error.code).toBe(
      'WORKFLOW_CONFIGURATION'
    );
    executor.abort();
    await executor.backgroundSettled();
    expect(executor.hasBackgroundWork()).toBe(false);
  });
});

/** Records the signal each call of persona `B` was handed. */
class RecordingHangOnB extends HangingOnB {
  readonly signalsOfB: AbortSignal[] = [];
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    if (request.metadata?.persona === 'B' && request.signal !== undefined) {
      this.signalsOfB.push(request.signal);
    }
    return super.generateResponse(request);
  }
}

function buildRecording(source: string, script: Script) {
  const runtime = createRuntime();
  const provider = new RecordingHangOnB({ script });
  runtime.setDefaultProvider(provider);
  runtime.load(program(source));
  for (const persona of runtime.getAllPersonas()) {
    runtime.activate(persona.getState().name);
  }
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events, provider };
}

describe('a failed workflow cancels the ~> branches it started', () => {
  it('cancels B, its provider call included, when the run fails at a later step', async () => {
    const { runtime, provider } = buildRecording(
      `${CAST}workflow W { input: String\n steps: (A ~> B) -> C }`,
      { A: [{ content: 'a-out' }], C: [{ error: 'c failed' }] }
    );
    const cancelled = nextEvent(runtime, 'error', 2000);
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(false);
    // The run's own error is C's, not the cancellation it sent B.
    expect((run as unknown as { error: { code: string } }).error.code).toBe(
      'PROVIDER_INVOCATION'
    );
    const event = (await cancelled) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({
      source: 'workflow:async-pipe',
      workflow: 'W',
      errorCode: 'WORKFLOW_CANCELLED',
    });
    // B's call reached the provider and its signal was aborted: the call
    // itself is cancelled, not only its result dropped.
    expect(provider.signalsOfB).toHaveLength(1);
    expect(provider.signalsOfB[0]!.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtime.getRunningWorkflows().size).toBe(0);
  });

  it('cancels B when the run fails on its own output check', async () => {
    const { runtime, provider } = buildRecording(
      `${CAST}workflow W { input: String\n output: Int\n steps: A ~> B }`,
      { A: [{ content: 'not a number' }] }
    );
    const cancelled = nextEvent(runtime, 'error', 2000);
    const run = await runtime.runWorkflow('W', 'hi');
    expect((run as unknown as { error: { code: string } }).error.code).toBe(
      'WORKFLOW_OUTPUT_REFUSED'
    );
    const event = (await cancelled) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({ errorCode: 'WORKFLOW_CANCELLED' });
    // The refusal lands before B's first await returns: B is cancelled before
    // its call is even sent, and any call it did send was aborted.
    expect(provider.signalsOfB.filter((signal) => !signal.aborted)).toEqual([]);
  });

  it('cancels the branch of a composed workflow that failed, the run carrying on', async () => {
    const { runtime, events, provider } = buildRecording(
      `${CAST}persona D { intent: "d" }
workflow Inner { steps: (A ~> B) -> C }
workflow Outer { input: String\n fallback: D\n steps: Inner :: A }`,
      {
        A: [{ content: 'a-out' }],
        C: [{ error: 'c failed' }],
        D: [{ content: 'd-out' }],
      }
    );
    const cancelled = nextEvent(runtime, 'error', 2000);
    const run = await runtime.runWorkflow('Outer', 'hi');
    expect(run).toEqual({ ok: true, value: 'd-out' });
    const event = (await cancelled) as Extract<RuntimeEvent, { type: 'error' }>;
    expect(event.context).toMatchObject({
      source: 'workflow:async-pipe',
      workflow: 'Inner',
      errorCode: 'WORKFLOW_CANCELLED',
    });
    expect(provider.signalsOfB[0]!.aborted).toBe(true);
    expect(events.some((e) => e.type === 'workflow:fallback')).toBe(true);
  });

  it('leaves B running when the run succeeds', async () => {
    const { runtime, events, provider } = buildRecording(PIPE, {
      A: [{ content: 'a-out' }],
    });
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run).toEqual({ ok: true, value: 'a-out' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(provider.signalsOfB).toHaveLength(1);
    expect(provider.signalsOfB[0]!.aborted).toBe(false);
    expect(errorEvents(events)).toHaveLength(0);
    for (const executor of runtime.getRunningWorkflows().values()) {
      executor.abort();
    }
    await nextEvent(runtime, 'error', 2000);
  });
});

describe('when: false passes the input through, unchecked against output:', () => {
  it('returns the input as is, though it is not of the declared output type', async () => {
    const { runtime, events, provider } = build(
      `${CAST}workflow W { input: String\n output: Int\n when: length(input) > 2\n steps: A }`,
      { A: [] }
    );
    // By design (docs/reference/LANGUAGE.md, `when`): a skipped workflow
    // executed nothing, so there is no result to check — its input is
    // passed on untouched, and `output:` does not apply to it.
    expect(await runtime.runWorkflow('W', 'x')).toEqual({
      ok: true,
      value: 'x',
    });
    expect(provider.requests).toHaveLength(0);
    expect(events.map((event) => event.type)).toContain('workflow:skipped');
    expect(events.map((event) => event.type)).not.toContain('workflow:failed');
  });

  it('passes a skipped composed workflow’s input to the next step, unchecked', async () => {
    const { runtime, provider } = build(
      `${CAST}workflow Inner { input: String\n output: Int\n when: length(input) > 2\n steps: A }
workflow Outer { input: String\n steps: Inner :: B }`,
      { B: [{ content: 'b-out' }] }
    );
    expect(await runtime.runWorkflow('Outer', 'x')).toEqual({
      ok: true,
      value: 'b-out',
    });
    expect(provider.requests.map((request) => request.persona)).toEqual(['B']);
  });

  it('still checks the output when the condition holds and the steps run', async () => {
    const { runtime } = build(
      `${CAST}workflow W { input: String\n output: Int\n when: length(input) > 2\n steps: A }`,
      { A: [{ content: 'not a number' }] }
    );
    const run = await runtime.runWorkflow('W', 'long enough');
    expect((run as unknown as { error: { code: string } }).error.code).toBe(
      'WORKFLOW_OUTPUT_REFUSED'
    );
  });
});

describe('composed workflows running at once', () => {
  it('each keeps its own gates block', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'v1',
        async run() {
          return { status: 'pass', summary: 'ok' };
        },
      },
    ]);
    const { runtime } = build(
      `${CAST}workflow Inner1 { gates { g: "v1" }\n steps: A -> gate(g) }
workflow Inner2 { steps: B }
workflow Outer { input: String\n steps: (Inner1 :: C) || (Inner2 :: C) }`,
      {
        A: [{ content: 'a' }],
        B: [{ content: 'b' }],
        C: [{ content: 'c1' }, { content: 'c2' }],
      },
      { verifiers }
    );
    const run = await runtime.runWorkflow('Outer', 'hi');
    // Until 2026-12-17: "Gate 'g' has no registered verifier" — Inner1's
    // gate looked up in Inner2's policies.
    expect(run.ok).toBe(true);
  });
});

describe('output: is checked', () => {
  it('refuses a result of another type, after the last step', async () => {
    const { runtime, events } = build(
      `${CAST}type AnalysisReport = String
workflow W { input: String\n output: AnalysisReport\n steps: A >>> B }`,
      { A: [{ content: 'a' }], B: [{ content: 'b' }] }
    );
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(false);
    const error = (run as unknown as { error: Error & { code: string } }).error;
    expect(error.code).toBe('WORKFLOW_OUTPUT_REFUSED');
    expect(error.message).toContain('output');
    expect(error.message).toContain('String');
    // The value is model output: never echoed.
    expect(error.message).not.toContain('"a"');
    const terminal = events.filter(
      (event) =>
        event.type === 'workflow:completed' || event.type === 'workflow:failed'
    );
    expect(terminal.map((event) => event.type)).toEqual(['workflow:failed']);
    expect(
      (terminal[0] as Extract<RuntimeEvent, { type: 'workflow:failed' }>)
        .workflow.output
    ).toBeNull();
  });

  it('lets a result of the declared type through', async () => {
    const { runtime } = build(
      `${CAST}workflow W { input: String\n output: Array<String>\n steps: A >>> B }`,
      { A: [{ content: 'a' }], B: [{ content: 'b' }] }
    );
    expect(await runtime.runWorkflow('W', 'hi')).toEqual({
      ok: true,
      value: ['a', 'b'],
    });
  });

  it("checks a composed workflow's result before the next step", async () => {
    const { runtime, provider } = build(
      `${CAST}workflow Inner { output: Int\n steps: A }
workflow Outer { input: String\n steps: Inner :: B }`,
      { A: [{ content: 'not a number' }], B: [{ content: 'b' }] }
    );
    const run = await runtime.runWorkflow('Outer', 'hi');
    expect((run as unknown as { error: { code: string } }).error.code).toBe(
      'WORKFLOW_OUTPUT_REFUSED'
    );
    expect(provider.requests.map((request) => request.persona)).toEqual(['A']);
  });

  itByHost(
    'refuses at load an output type no value can be checked against',
    () => {
      const runtime = createRuntime();
      runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
      expect(() =>
        runtime.load(
          program(`${CAST}workflow W { output: A\n steps: A }`),
          hostVouched()
        )
      ).toThrow(/returns output A.*E_SEMANTIC_043/);
    }
  );

  it('checks a declaration handed in by its own types, not a namesake', async () => {
    const { runtime } = build(
      `${CAST}workflow W { input: String\n steps: A }`,
      { A: [{ content: 'a' }, { content: 'a2' }] }
    );
    const handed = program(
      `${CAST}workflow W { input: { text: String }\n output: Int\n steps: A }`
    ).statements.find(
      (statement): statement is AST.WorkflowDeclaration =>
        statement.kind === 'WorkflowDeclaration'
    )!;
    const refusedInput = await runtime.runWorkflow(handed, 'plain');
    expect(
      (refusedInput as unknown as { error: { code: string } }).error.code
    ).toBe('WORKFLOW_INPUT_REFUSED');
    const refusedOutput = await runtime.runWorkflow(handed, { text: 'x' });
    expect(
      (refusedOutput as unknown as { error: { code: string } }).error.code
    ).toBe('WORKFLOW_OUTPUT_REFUSED');
  });
});

describe('pcl eval runs the production path', () => {
  it('refuses an input the workflow does not declare, as runWorkflow does', async () => {
    const result = await runEvalCase({
      name: 'input refused',
      source: `${CAST}workflow F { input: { text: String }\n steps: A }`,
      workflow: 'F',
      input: 'plain',
      script: { A: [{ content: 'x' }] },
      expect: { status: 'failed', errorCode: 'WORKFLOW_INPUT_REFUSED' },
    });
    // Until 2026-12-17 the replay built its own executor and completed.
    expect(result.failures).toEqual([]);
    expect(result.metrics.invocations).toBe(0);
  });

  it('refuses an output the workflow does not declare', async () => {
    const result = await runEvalCase({
      name: 'output refused',
      source: `${CAST}workflow W { input: String\n output: String\n steps: A >>> B }`,
      workflow: 'W',
      input: 'hi',
      script: { A: [{ content: 'a' }], B: [{ content: 'b' }] },
      expect: { status: 'failed', errorCode: 'WORKFLOW_OUTPUT_REFUSED' },
    });
    expect(result.failures).toEqual([]);
  });

  it("counts a background branch's calls and failure in the case", async () => {
    const result = await runEvalCase({
      name: 'background',
      source: PIPE,
      workflow: 'W',
      input: 'hi',
      script: { A: [{ content: 'a-out' }], B: [{ error: 'boom' }] },
      expect: {
        status: 'completed',
        output: { equals: 'a-out' },
        eventCounts: { error: 1 },
      },
    });
    expect(result.failures).toEqual([]);
  });
});

describe('composition is tracked by key', () => {
  const runAll = (source: string, workflow: string) => {
    const { runtime } = build(source, {
      '*': Array.from({ length: 10 }, () => ({ content: 'x' })),
    });
    return runtime.runWorkflow(workflow, 'hi');
  };

  it('runs two modules’ workflows that share a bare name', async () => {
    const run = await runAll(
      `persona P { intent: "p" }
module A { export workflow W { steps: P } }
module B { export workflow W { steps: (A::W) :: P } }
workflow Top { input: String\n steps: (B::W) :: P }`,
      'Top'
    );
    // Until 2026-12-17: "Workflow composition cycle: Top :: W :: W".
    expect(run.ok).toBe(true);
  });

  itByHost(
    'refuses a module workflow composing itself, naming it by key',
    async () => {
      const parsed = parseAnalysed(`persona P { intent: "p" }
module A { export workflow W { steps: P -> ((A::W) :: P) } }`);
      if (!parsed.ok)
        throw new Error('parseAnalysed() is expected to return Ok');
      const runtime = createRuntime();
      runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
      runtime.load(parsed.value.program, hostVouched());
      runtime.activate('P');
      const run = await runtime.runWorkflow('A::W', 'hi');
      expect((run as unknown as { error: Error }).error.message).toBe(
        'Workflow composition cycle: A::W :: A::W'
      );
    }
  );
});

describe('a loop count outside the bound, past the analyzer', () => {
  itByHost('refuses `times 0` at run time as at compile time', async () => {
    // analyze() always refuses `times 0` (E_SEMANTIC_012): the only way it
    // reaches the runtime is a program that skipped analysis — by-host, per
    // ADR-080 — run here **by name**, the one path `runWorkflow` does not
    // hold to `isAnalysed` (I2 does, for an inline workflow's context; this
    // is a loaded program's own declaration, run as loaded).
    const parsed = parse(
      `${CAST}workflow W { input: String\n steps: loop A times 0 }`
    );
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime();
    const provider = new ScriptedProvider({
      script: { A: [{ content: 'a' }] },
    });
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program, hostVouched());
    for (const persona of runtime.getAllPersonas()) {
      runtime.activate(persona.getState().name);
    }
    const run = await runtime.runWorkflow('W', 'hi');
    expect((run as unknown as { error: Error }).error.message).toContain(
      'Invalid loop count 0'
    );
    expect(provider.requests).toEqual([]);
  });
});

describe('reset()', () => {
  it('leaves no workflow or router runnable', async () => {
    const { runtime } = build(
      // Two targets: a router naming one decides nothing (E_SEMANTIC_055),
      // and the program loaded is one the analysis accepted (ADR-080).
      `${CAST}router R { rules: [ { topic: "x", route: A } ]\n fallback: B }
workflow W { input: String\n steps: A }`,
      { A: [{ content: 'a' }] }
    );
    runtime.reset();
    expect(runtime.getRouterNames()).toEqual([]);
    const run = await runtime.runWorkflow('W', 'hi');
    expect(run.ok).toBe(false);
    expect((run as { error: Error }).error.message).toBe('Unknown workflow: W');
  });
});
