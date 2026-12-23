/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Resuming a workflow run from its checkpoint
 *
 * The properties, each measured on what happened — provider requests counted
 * per persona, capability handlers counted, files on disk — never on a flag:
 *
 *   1. A resumed run does not call the model again for a step its run
 *      completed: the recorded output is used, announced by
 *      `workflow:step-replayed`, and the run carries on from the first step
 *      it did not complete.
 *   2. A step started and never completed that can reach a capability or a
 *      hook refuses the resume before anything runs, naming the step and the
 *      cause; the handler is not called a second time.
 *   3. A resume is refused when the program changed, the run ended, or the
 *      run still runs; a completed run's checkpoint is erased.
 *   4. `snapshot save` / `snapshot load` carry a running run over, and
 *      `snapshot load <run id>` resumes a run no snapshot recorded.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCommand } from '../../src/commands';
import {
  createRuntime,
  DirectoryCheckpointStore,
  CheckpointUnavailableError,
  ResumeRefusedError,
  type Runtime,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-checkpoint-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function store(key: Buffer | null = null) {
  return new DirectoryCheckpointStore({
    directory: join(root, '.pcl', 'checkpoints'),
    root,
    key,
    plaintext: key === null,
    retainMs: 24 * 3600_000,
    durable: false,
  });
}

function build(
  source: string,
  script: Script,
  options: {
    readonly handler?: () => void;
    readonly key?: Buffer | null;
  } = {}
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const provider = new ScriptedProvider({ script });
  const runtime = createRuntime({
    checkpoints: store(options.key ?? null),
    capabilities: new Map([
      [
        'Write',
        async () => {
          options.handler?.();
          return { ok: true };
        },
      ],
    ]),
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);
  return { runtime, provider, events };
}

const callsOf = (provider: ScriptedProvider, persona: string) =>
  provider.requests.filter((request) => request.persona === persona).length;

/** The run id of the run that started last. */
function runIdOf(events: readonly RuntimeEvent[]): string {
  const started = events.filter((event) => event.type === 'workflow:started');
  const last = started[started.length - 1];
  if (last?.type !== 'workflow:started') throw new Error('no run started');
  return last.workflow.id;
}

/** Resolves when a run of `runtime` is held at a breakpoint. */
function heldAtBreakpoint(runtime: Runtime): Promise<void> {
  return new Promise((resolve) => {
    const off = runtime.on((event) => {
      if (event.type === 'workflow:paused') {
        off();
        resolve();
      }
    });
  });
}

async function command(runtime: Runtime, line: string) {
  const parsed = parseCommand(line);
  if (!parsed.ok) throw new Error(`${line} did not parse`);
  return runtime.execute(parsed.value);
}

const THREE = `
persona Collect { intent: "collect the facts" }
persona Analyse { intent: "analyse them" }
persona Report { intent: "report" }

workflow Pipeline {
  steps: Collect -> Analyse -> Report
}
`;

// ═══════════════════════════════════════════════════════════════════════════════

describe('a resumed run does not run a completed step again', () => {
  it('replays the completed steps from the checkpoint and runs only the rest, in a new runtime', async () => {
    // First process: Report's provider fails, after Collect and Analyse completed.
    const first = build(THREE, {
      Collect: [{ content: 'facts' }],
      Analyse: [{ content: 'analysis' }],
      Report: [{ error: 'provider outage' }],
    });
    const failed = await first.runtime.runWorkflow('Pipeline', 'start');
    expect(failed.ok).toBe(false);
    const runId = runIdOf(first.events);
    expect(callsOf(first.provider, 'Collect')).toBe(1);
    expect(callsOf(first.provider, 'Analyse')).toBe(1);

    // Second process: same program, same store; Collect and Analyse are not
    // scripted at all — a call to either would fail the run loudly.
    const second = build(THREE, { Report: [{ content: 'the report' }] });
    const resumed = await second.runtime.resumeWorkflow(runId);

    expect(resumed).toEqual({ ok: true, value: 'the report' });
    expect(callsOf(second.provider, 'Collect')).toBe(0);
    expect(callsOf(second.provider, 'Analyse')).toBe(0);
    expect(callsOf(second.provider, 'Report')).toBe(1);
    // Report received what Analyse produced in the first process.
    expect(second.provider.requests[0]?.prompt).toContain('analysis');

    const replayed = second.events.filter(
      (event) => event.type === 'workflow:step-replayed'
    );
    expect(
      replayed.map((event) =>
        event.type === 'workflow:step-replayed' ? event.step.name : ''
      )
    ).toEqual(['Collect', 'Analyse']);
    // Replayed steps are never announced as `workflow:step` (onStep hooks).
    const stepNames = second.events
      .filter((event) => event.type === 'workflow:step')
      .map((event) => (event.type === 'workflow:step' ? event.step.name : ''));
    expect(stepNames).toEqual(['Report', 'Report']);
    const resumedEvent = second.events.find(
      (event) => event.type === 'workflow:resumed'
    );
    expect(resumedEvent).toMatchObject({ recorded: 2, rerun: ['Report'] });
    // The run keeps its id.
    expect(runIdOf(second.events)).toBe(runId);
    // A completed run's checkpoint is erased.
    expect(second.runtime.listCheckpoints()).toEqual([]);
  });

  it('resumes a resumed run that failed again, from where the second one stopped', async () => {
    const first = build(THREE, {
      Collect: [{ content: 'facts' }],
      Analyse: [{ error: 'outage' }],
    });
    expect((await first.runtime.runWorkflow('Pipeline', 'x')).ok).toBe(false);
    const runId = runIdOf(first.events);

    const second = build(THREE, {
      Analyse: [{ content: 'analysis' }],
      Report: [{ error: 'outage again' }],
    });
    expect((await second.runtime.resumeWorkflow(runId)).ok).toBe(false);

    const third = build(THREE, { Report: [{ content: 'done' }] });
    const outcome = await third.runtime.resumeWorkflow(runId);
    expect(outcome).toEqual({ ok: true, value: 'done' });
    expect(third.provider.requests.map((r) => r.persona)).toEqual(['Report']);
  });

  it('gives parallel branches stable keys: the branch that completed is replayed, the other runs', async () => {
    const source = `
persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
persona D { intent: "d" }
workflow Fan { steps: A -> (B || C) -> D }
`;
    const first = build(source, {
      A: [{ content: 'a' }],
      B: [{ content: 'b' }],
      C: [{ error: 'outage' }],
    });
    expect((await first.runtime.runWorkflow('Fan', 'x')).ok).toBe(false);
    const runId = runIdOf(first.events);

    const second = build(source, {
      C: [{ content: 'c' }],
      D: [{ content: 'd' }],
    });
    const outcome = await second.runtime.resumeWorkflow(runId);
    expect(outcome).toEqual({ ok: true, value: 'd' });
    expect(second.provider.requests.map((r) => r.persona).sort()).toEqual([
      'C',
      'D',
    ]);
  });

  it('encrypts what it records when given a key', async () => {
    const key = Buffer.alloc(32, 7);
    const first = build(
      THREE,
      {
        Collect: [{ content: 'SECRET-FACTS' }],
        Analyse: [{ error: 'outage' }],
      },
      { key }
    );
    expect(
      (await first.runtime.runWorkflow('Pipeline', 'SECRET-INPUT')).ok
    ).toBe(false);
    const dir = join(root, '.pcl', 'checkpoints');
    const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    expect(files).toHaveLength(1);
    const text = readFileSync(join(dir, files[0]!), 'utf8');
    expect(text).not.toContain('SECRET');

    const second = build(
      THREE,
      { Analyse: [{ content: 'a' }], Report: [{ content: 'r' }] },
      { key }
    );
    expect(await second.runtime.resumeWorkflow(runIdOf(first.events))).toEqual({
      ok: true,
      value: 'r',
    });
    expect(callsOf(second.provider, 'Collect')).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

const EFFECTFUL = `
capability Write {
  input { path: String }
  output { ok: Bool }
}
persona Collect { intent: "collect" }
persona Publisher {
  intent: "publish the report"
  capabilities: [Write]
}
workflow Publish {
  steps: Collect -> Publisher
}
`;

describe('the safety rule: an effect is never run twice', () => {
  it('refuses to resume when the interrupted step can reach a declared capability, naming both', async () => {
    let handlerCalls = 0;
    // The handler runs, then the provider fails on the round after it: the
    // step's effect happened and the step never completed.
    const first = build(
      EFFECTFUL,
      {
        Collect: [{ content: 'facts' }],
        Publisher: [
          { toolCalls: [{ name: 'Write', arguments: { path: 'out.txt' } }] },
          { error: 'outage after the write' },
        ],
      },
      { handler: () => handlerCalls++ }
    );
    expect((await first.runtime.runWorkflow('Publish', 'x')).ok).toBe(false);
    expect(handlerCalls).toBe(1);
    const runId = runIdOf(first.events);

    const second = build(
      EFFECTFUL,
      { Publisher: [{ content: 'published' }] },
      { handler: () => handlerCalls++ }
    );
    const outcome = await second.runtime.resumeWorkflow(runId);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toBeInstanceOf(ResumeRefusedError);
    expect((outcome.error as ResumeRefusedError).refusal).toBe('unsafe');
    expect(outcome.error.message).toContain('step "Publisher"');
    expect(outcome.error.message).toContain('capability Write of Publisher');
    // Nothing ran: no model call, no second write.
    expect(second.provider.requests).toHaveLength(0);
    expect(handlerCalls).toBe(1);
    // The checkpoint is kept, so the operator can inspect and erase it.
    expect(second.runtime.listCheckpoints().map((r) => r.runId)).toEqual([
      runId,
    ]);
  });

  it('resumes when the step with a capability completed and only an effect-free step was interrupted', async () => {
    const source = `${EFFECTFUL.replace(
      'steps: Collect -> Publisher',
      'steps: Publisher -> Collect'
    )}`;
    let handlerCalls = 0;
    const first = build(
      source,
      {
        Publisher: [
          { toolCalls: [{ name: 'Write', arguments: { path: 'out.txt' } }] },
          { content: 'published' },
        ],
        Collect: [{ error: 'outage' }],
      },
      { handler: () => handlerCalls++ }
    );
    expect((await first.runtime.runWorkflow('Publish', 'x')).ok).toBe(false);
    expect(handlerCalls).toBe(1);

    const second = build(
      source,
      { Collect: [{ content: 'collected' }] },
      { handler: () => handlerCalls++ }
    );
    const outcome = await second.runtime.resumeWorkflow(runIdOf(first.events));
    expect(outcome).toEqual({ ok: true, value: 'collected' });
    // Publisher was replayed: its write is not repeated.
    expect(handlerCalls).toBe(1);
    expect(callsOf(second.provider, 'Publisher')).toBe(0);
  });

  it('refuses when the interrupted persona has a bound hook', async () => {
    const source = `
capability said { input { persona: String, content: String } output { ok: Bool } }
persona Collect { intent: "collect" }
persona Watched {
  intent: "watched"
  capabilities: [said]
  @onMessage(said)
}
workflow Watch { steps: Collect -> Watched }
`;
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parse');
    expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
    const make = (script: Script) => {
      const runtime = createRuntime({
        checkpoints: store(),
        capabilities: new Map([['said', async () => ({ ok: true })]]),
      });
      const provider = new ScriptedProvider({ script });
      runtime.setDefaultProvider(provider);
      const events: RuntimeEvent[] = [];
      runtime.on((event) => {
        events.push(event);
      });
      runtime.load(parsed.value.program);
      return { runtime, provider, events };
    };
    const first = make({
      Collect: [{ content: 'c' }],
      Watched: [{ error: 'outage' }],
    });
    expect((await first.runtime.runWorkflow('Watch', 'x')).ok).toBe(false);

    const second = make({ Watched: [{ content: 'w' }] });
    const outcome = await second.runtime.resumeWorkflow(runIdOf(first.events));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.message).toContain('@onMessage hook of Watched');
    expect(second.provider.requests).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('what a resume refuses', () => {
  it('refuses a program that changed since the run', async () => {
    const first = build(THREE, {
      Collect: [{ content: 'facts' }],
      Analyse: [{ error: 'outage' }],
    });
    await first.runtime.runWorkflow('Pipeline', 'x');
    const changed = build(
      THREE.replace('"analyse them"', '"analyse them differently"'),
      { Analyse: [{ content: 'a' }], Report: [{ content: 'r' }] }
    );
    const outcome = await changed.runtime.resumeWorkflow(runIdOf(first.events));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect((outcome.error as ResumeRefusedError).refusal).toBe(
      'program-changed'
    );
    expect(changed.provider.requests).toHaveLength(0);
  });

  it('erases a completed run, so there is nothing to resume', async () => {
    const h = build(THREE, {
      Collect: [{ content: 'a' }],
      Analyse: [{ content: 'b' }],
      Report: [{ content: 'c' }],
    });
    expect(await h.runtime.runWorkflow('Pipeline', 'x')).toEqual({
      ok: true,
      value: 'c',
    });
    expect(readdirSync(join(root, '.pcl', 'checkpoints'))).toEqual([]);
    const outcome = h.runtime.checkResume(runIdOf(h.events));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect((outcome.error as ResumeRefusedError).refusal).toBe('no-checkpoint');
  });

  it('refuses a run that still runs in this runtime', async () => {
    const h = build(THREE, {
      Collect: [{ content: 'a' }],
      Analyse: [{ content: 'b' }],
      Report: [{ content: 'c' }],
    });
    // Hold the run on a breakpoint so it is running when the resume asks.
    h.runtime.addBreakpoint('Analyse');
    const held = heldAtBreakpoint(h.runtime);
    const running = h.runtime.runWorkflow('Pipeline', 'x');
    await held;
    const runId = runIdOf(h.events);
    const outcome = h.runtime.checkResume(runId);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect((outcome.error as ResumeRefusedError).refusal).toBe('running');
    }
    for (const executor of h.runtime.getRunningWorkflows().values()) {
      executor.resume();
    }
    expect((await running).ok).toBe(true);
  });

  it('refuses a resume while another runtime holds the run, and writes nothing into its checkpoint', async () => {
    const owner = build(THREE, {
      Collect: [{ content: 'a' }],
      Analyse: [{ content: 'b' }],
      Report: [{ content: 'c' }],
    });
    owner.runtime.addBreakpoint('Analyse');
    const held = heldAtBreakpoint(owner.runtime);
    const running = owner.runtime.runWorkflow('Pipeline', 'x');
    await held;
    const runId = runIdOf(owner.events);
    const file = join(root, '.pcl', 'checkpoints', `${runId}.checkpoint.jsonl`);
    const before = readFileSync(file, 'utf8');

    const other = build(THREE, {
      Analyse: [{ content: 'b' }],
      Report: [{ content: 'c' }],
    });
    const outcome = await other.runtime.resumeWorkflow(runId);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toBeInstanceOf(CheckpointUnavailableError);
      expect(outcome.error.message).toContain('is being executed by process');
    }
    expect(other.provider.requests).toHaveLength(0);
    expect(readFileSync(file, 'utf8')).toBe(before);

    owner.runtime.clearBreakpoints();
    for (const executor of owner.runtime.getRunningWorkflows().values()) {
      executor.resume();
    }
    expect(await running).toEqual({ ok: true, value: 'c' });
  });

  it('refuses a resume in a runtime that keeps no checkpoint', async () => {
    const runtime = createRuntime({});
    const outcome = await runtime.resumeWorkflow('run-1');
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect((outcome.error as ResumeRefusedError).refusal).toBe('no-store');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════

describe('the snapshot commands carry runs over', () => {
  it('snapshot load <run id> resumes a run no snapshot recorded; snapshot list shows it', async () => {
    const first = build(THREE, {
      Collect: [{ content: 'facts' }],
      Analyse: [{ error: 'outage' }],
    });
    await first.runtime.runWorkflow('Pipeline', 'x');
    const runId = runIdOf(first.events);

    const second = build(THREE, {
      Analyse: [{ content: 'a' }],
      Report: [{ content: 'r' }],
    });
    const listed = await command(second.runtime, '/persona snapshot list');
    expect(listed.summary).toContain(runId);
    expect(listed.summary).toContain('interrupted at Analyse');

    const loaded = await command(
      second.runtime,
      `/persona snapshot load "${runId}"`
    );
    expect(loaded.ok).toBe(true);
    expect(loaded.summary).toContain(`Resumed run ${runId}`);
    expect(callsOf(second.provider, 'Collect')).toBe(0);
  });

  it('snapshot load of a snapshot taken mid-run restores the personas and resumes the run', async () => {
    const h = build(THREE, {
      Collect: [{ content: 'facts' }],
      Analyse: [{ content: 'analysis' }],
      Report: [{ error: 'outage' }, { content: 'the report' }],
    });
    h.runtime.addBreakpoint('Report');
    const held = heldAtBreakpoint(h.runtime);
    const running = h.runtime.runWorkflow('Pipeline', 'x');
    await held;
    const saved = await command(h.runtime, '/persona snapshot save mid');
    expect(saved.ok).toBe(true);
    expect(saved.summary).toContain('1 running workflow run(s)');
    h.runtime.clearBreakpoints();
    for (const executor of h.runtime.getRunningWorkflows().values()) {
      executor.resume();
    }
    expect((await running).ok).toBe(false);

    const loaded = await command(h.runtime, '/persona snapshot load mid');
    expect(loaded.ok).toBe(true);
    expect(loaded.summary).toContain('resumed and completed run(s)');
    expect(callsOf(h.provider, 'Collect')).toBe(1);
    expect(callsOf(h.provider, 'Analyse')).toBe(1);
    expect(callsOf(h.provider, 'Report')).toBe(2);
  });

  it('snapshot load refuses, restoring nothing, when a recorded run is unsafe to resume', async () => {
    let handlerCalls = 0;
    const h = build(
      EFFECTFUL,
      {
        Collect: [{ content: 'facts' }],
        Publisher: [
          { toolCalls: [{ name: 'Write', arguments: { path: 'o' } }] },
          { error: 'outage' },
        ],
      },
      { handler: () => handlerCalls++ }
    );
    h.runtime.addBreakpoint('Publisher');
    const held = heldAtBreakpoint(h.runtime);
    const running = h.runtime.runWorkflow('Publish', 'x');
    await held;
    await command(h.runtime, '/persona snapshot save mid');
    h.runtime.clearBreakpoints();
    for (const executor of h.runtime.getRunningWorkflows().values()) {
      executor.resume();
    }
    expect((await running).ok).toBe(false);
    const runId = runIdOf(h.events);

    const loaded = await command(h.runtime, '/persona snapshot load mid');
    expect(loaded.ok).toBe(false);
    expect(loaded.changed).toBe(false);
    expect(loaded.summary).toContain('capability Write of Publisher');
    expect(loaded.suggestion).toContain(`snapshot delete ${runId}`);
    expect(handlerCalls).toBe(1);

    const erased = await command(
      h.runtime,
      `/persona snapshot delete "${runId}"`
    );
    expect(erased.ok).toBe(true);
    expect(h.runtime.listCheckpoints()).toEqual([]);
  });
});
