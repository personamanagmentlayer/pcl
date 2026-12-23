/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The team and workflow command families (ADR-007, ROADMAP 7.7)
 *
 * Each sub-command is asserted to reach the subsystem it claims to drive, and
 * to say what changed. `pause`/`resume` are held to the property that makes
 * them worth having: the run really stops, and really continues.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseCommand } from '../../src/commands';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Auditor { intent: "review a diff" }
persona Critic { intent: "argue the other side" }
persona Writer { intent: "draft the summary" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}

workflow Pipeline {
  steps: Auditor -> Critic
}
`;

function build(
  source = PROGRAM,
  script?: Record<string, { content: string }[]>
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: script ?? {
      '*': Array.from({ length: 30 }, () => ({ content: 'ok' })),
    },
  });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  return { runtime, provider, events };
}

async function run(runtime: ReturnType<typeof build>['runtime'], line: string) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TEAM
// ═══════════════════════════════════════════════════════════════════════════════

describe('team', () => {
  it('lists what is loaded', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona team list');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Review');
    expect(result.data?.teams).toHaveLength(1);
  });

  it('shows a team, including the settings nothing used to read', async () => {
    const { runtime } = build();
    await run(runtime, '/persona delegate security=Auditor');
    const result = await run(runtime, '/persona team show Review');

    expect(result.summary).toContain('members:  Auditor, Critic');
    expect(result.summary).toContain('merge:    consensus');
    expect(result.summary).toContain('security→Auditor');
  });

  it('load activates every member', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona team load Review');

    expect(result.changed).toBe(true);
    expect(
      runtime
        .getActivePersonas()
        .map((p) => p.getState().name)
        .sort()
    ).toEqual(['Auditor', 'Critic']);
  });

  it('unload removes it and emits team:disbanded', async () => {
    const { runtime, events } = build();
    const result = await run(runtime, '/persona team unload Review');

    expect(result.changed).toBe(true);
    expect(runtime.getTeam('Review')).toBeUndefined();
    expect(events.filter((e) => e.type === 'team:disbanded')).toHaveLength(1);
  });

  it('create builds a team from a real TeamBody', async () => {
    const { runtime } = build();
    const command = parseCommand(
      '/persona team create Pair [Auditor, Writer] merge=debate primary=Writer'
    );
    expect(command.ok).toBe(true);
    if (!command.ok) return;

    // The parser produces the same node the file grammar does, so the loader
    // and the command cannot disagree about what a team declaration means.
    const body = (command.value.command as { body: unknown }).body as {
      kind: string;
      members: { kind: string }[];
    };
    expect(body.kind).toBe('TeamBody');
    expect(body.members.map((m) => m.kind)).toEqual([
      'TeamMembersDeclaration',
      'TeamMergeDeclaration',
      'TeamPrimaryDeclaration',
    ]);

    const result = await runtime.execute(command.value);
    expect(result.ok).toBe(true);

    const team = runtime.getTeam('Pair')!;
    expect(team.getState().members.map((m) => m.name)).toEqual([
      'Auditor',
      'Writer',
    ]);
    expect(team.getState().config.mergeMode).toBe('debate');
    expect(team.getState().primary?.name).toBe('Writer');
  });

  it('refuses to create a team that exists', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona team create Review [Auditor]');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('already exists');
  });

  it('edit keeps the members it was not given', async () => {
    const { runtime } = build();
    await run(runtime, '/persona team edit Review merge=vote');

    const team = runtime.getTeam('Review')!;
    expect(team.getState().config.mergeMode).toBe('vote');
    expect(team.getState().members.map((m) => m.name)).toEqual([
      'Auditor',
      'Critic',
    ]);
  });

  it('show says where the lead comes from (ADR-050 D1)', async () => {
    const { runtime } = build(`
persona Auditor { intent: "a" }
persona Critic { intent: "c" }
team Derived { members: [Auditor, Critic] conflict: Critic > Auditor }
team Listed { members: [Auditor, Critic] }
team Declared { members: [Auditor, Critic] primary: Auditor conflict: Critic > Auditor }
team NoLead { members: [Auditor, Critic] merge: consensus }
`);
    const show = async (team: string) =>
      run(runtime, `/persona team show ${team}`);

    const derived = await show('Derived');
    expect(derived.summary).toContain(
      'primary:  Critic (from the conflict order)'
    );
    expect(derived.data).toMatchObject({
      primary: 'Critic',
      primarySource: 'conflict',
    });
    expect((await show('Listed')).summary).toContain(
      'primary:  Auditor (first listed member)'
    );
    expect((await show('Declared')).summary).toContain(
      'primary:  Auditor (declared)'
    );
    const none = await show('NoLead');
    expect(none.summary).toContain('primary:  (none)');
    expect(none.data).toMatchObject({ primary: null, primarySource: null });
  });

  it('edit keeps a declared lead it was not given, and re-derives a derived one', async () => {
    const { runtime } = build(`
persona Auditor { intent: "a" }
persona Critic { intent: "c" }
persona Writer { intent: "w" }
team Declared { members: [Auditor, Critic] primary: Critic }
team Derived { members: [Auditor, Critic] }
`);
    await run(runtime, '/persona team edit Declared conflict=Auditor>Critic');
    expect(runtime.getTeam('Declared')!.getState()).toMatchObject({
      primary: { name: 'Critic' },
      primarySource: 'declared',
    });

    await run(runtime, '/persona team edit Derived conflict=Critic>Auditor');
    expect(runtime.getTeam('Derived')!.getState()).toMatchObject({
      primary: { name: 'Critic' },
      primarySource: 'conflict',
    });

    // A declared lead that is no longer a member is not carried over.
    await run(runtime, '/persona team edit Declared [Auditor, Writer]');
    expect(runtime.getTeam('Declared')!.getState()).toMatchObject({
      primary: { name: 'Auditor' },
      primarySource: 'conflict',
    });
  });

  it('refuses to edit a team that does not exist', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona team edit Nope merge=vote');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown team');
  });

  it('refuses a quorum the members cannot meet', async () => {
    const { runtime } = build();
    const result = await run(
      runtime,
      '/persona team create Big [Auditor, Critic] quorum=3/3'
    );

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('cannot be met');
    expect(runtime.getTeam('Big')).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WORKFLOW
// ═══════════════════════════════════════════════════════════════════════════════

describe('workflow', () => {
  it('lists the declared workflows', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow list');

    expect(result.summary).toContain('Pipeline');
    expect(result.data?.workflows).toEqual(['Pipeline']);
  });

  it('draws the pipeline from the tree the executor walks', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow graph Pipeline');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('sequence');
    expect(result.summary).toContain('Auditor');
    expect(result.summary).toContain('Critic');
  });

  it('show is the same reading as graph', async () => {
    const { runtime } = build();
    const graph = await run(runtime, '/persona workflow graph Pipeline');
    const show = await run(runtime, '/persona workflow show Pipeline');

    expect(show.summary).toBe(graph.summary);
  });

  it('runs a workflow and reports its output', async () => {
    const { runtime } = build(PROGRAM, {
      Auditor: [{ content: 'reviewed' }],
      Critic: [{ content: 'criticised' }],
    });

    const result = await run(
      runtime,
      '/persona workflow run Pipeline with "a diff"'
    );

    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('criticised');
  });

  it('reports a failed run rather than a bare success', async () => {
    const { runtime } = build(PROGRAM, { Auditor: [] });
    const result = await run(runtime, '/persona workflow run Pipeline');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('failed');
  });

  it('refuses an unknown workflow and lists the real ones', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow run Nope');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('Pipeline');
  });

  it('saves an inline pipeline and runs it afterwards', async () => {
    const { runtime } = build(PROGRAM, {
      Writer: [{ content: 'drafted' }],
    });

    const saved = await run(runtime, '/persona workflow Writer as Draft');
    expect(saved.changed).toBe(true);
    expect(runtime.getWorkflowNames()).toContain('Draft');

    const ran = await run(runtime, '/persona workflow run Draft with "x"');
    expect(ran.data?.output).toBe('drafted');
  });

  it('save NAME = pipeline is the same thing under another spelling', async () => {
    const { runtime } = build(PROGRAM, { Writer: [{ content: 'drafted' }] });

    const saved = await run(runtime, '/persona workflow save Draft = Writer');
    expect(saved.changed).toBe(true);
    expect(runtime.getWorkflowNames()).toContain('Draft');

    const ran = await run(runtime, '/persona workflow run Draft with "x"');
    expect(ran.data?.output).toBe('drafted');
  });

  it('save with nothing to save says how to write it', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow save Draft');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('save Review = Auditor -> Critic');
  });

  it('an unnamed inline pipeline runs once and is not kept', async () => {
    const { runtime } = build(PROGRAM, { Writer: [{ content: 'once' }] });

    const result = await run(runtime, '/persona workflow Writer');
    expect(result.ok).toBe(true);
    expect(result.data?.output).toBe('once');
    expect(runtime.getWorkflowNames()).toEqual(['Pipeline']);
  });

  it('reads the pipeline with the real grammar, not a second dialect', async () => {
    const command = parseCommand('/persona workflow Auditor -> Critic as Both');
    expect(command.ok).toBe(true);
    if (!command.ok) return;

    const body = command.value.command as {
      subKind: string;
      target: { kind: string };
      saveAs: { name: string } | null;
    };
    expect(body.subKind).toBe('inline');
    expect(body.target.kind).toBe('WorkflowSequenceExpr');
    expect(body.saveAs?.name).toBe('Both');
  });

  it('refuses a pipeline that is not one', async () => {
    const result = parseCommand('/persona workflow ->');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error[0].message).toContain('Not a workflow pipeline');
  });

  it('deletes a workflow, and says so when there was none', async () => {
    const { runtime } = build();
    expect(
      (await run(runtime, '/persona workflow delete Pipeline')).changed
    ).toBe(true);
    const again = await run(runtime, '/persona workflow delete Pipeline');
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
  });

  it('exports a declaration without its spans', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow export Pipeline');

    expect(result.ok).toBe(true);
    expect(String(result.data?.text)).toContain('WorkflowStepsDeclaration');
    expect(String(result.data?.text)).not.toContain('"span"');
  });

  it('status reports nothing when no run is in progress', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow status');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('No workflow is running');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     PAUSE AND RESUME REALLY HOLD A RUN
// ═══════════════════════════════════════════════════════════════════════════════

describe('pause, resume and cancel', () => {
  /** A provider that blocks on its first call until the test releases it. */
  function gatedProvider() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;

    const provider = {
      name: 'gated',
      async generateResponse(request: { prompt: string }) {
        calls++;
        if (calls === 1) await gate;
        return {
          content: `answer ${calls} to ${request.prompt}`,
          finishReason: 'stop' as const,
        };
      },
      capabilities: () => ({ streaming: false }),
    };

    return { provider, release: () => release(), calls: () => calls };
  }

  it('holds a run at the next step boundary and lets it finish after resume', async () => {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({});
    const gated = gatedProvider();
    runtime.setDefaultProvider(gated.provider as never);
    runtime.load(parsed.value.program);

    const running = runtime.runWorkflow('Pipeline', 'input');
    // Let the first step reach the provider and block there.
    await new Promise((resolve) => setTimeout(resolve, 10));

    const paused = await run(runtime, '/persona workflow pause');
    expect(paused.ok).toBe(true);
    expect(paused.changed).toBe(true);

    const status = await run(runtime, '/persona workflow status');
    expect(status.summary).toContain('paused');

    gated.release();
    // The first step completes; the second must not start while paused.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gated.calls()).toBe(1);

    const resumed = await run(runtime, '/persona workflow resume');
    expect(resumed.changed).toBe(true);

    const result = await running;
    expect(result.ok).toBe(true);
    expect(gated.calls()).toBe(2);
  });

  it('cancel ends a paused run instead of deadlocking it', async () => {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({});
    const gated = gatedProvider();
    runtime.setDefaultProvider(gated.provider as never);
    runtime.load(parsed.value.program);

    const running = runtime.runWorkflow('Pipeline', 'input');
    await new Promise((resolve) => setTimeout(resolve, 10));

    await run(runtime, '/persona workflow pause');
    gated.release();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const cancelled = await run(runtime, '/persona workflow cancel');
    expect(cancelled.changed).toBe(true);

    const result = await running;
    expect(result.ok).toBe(false);
  });

  it('refuses to pause when nothing is running', async () => {
    const { runtime } = build();
    const result = await run(runtime, '/persona workflow pause');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('No workflow is running');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE STEP DEBUGGER (ROADMAP 7.11, ADR-007 A9)
// ═══════════════════════════════════════════════════════════════════════════════

describe('debug breakpoint and debug step', () => {
  /** A provider that answers immediately and counts its calls. */
  function counting() {
    let calls = 0;
    const provider = {
      name: 'counting',
      async generateResponse(request: { prompt: string }) {
        calls++;
        return {
          content: `answer ${calls} to ${request.prompt}`,
          finishReason: 'stop' as const,
        };
      },
      capabilities: () => ({ streaming: false }),
    };
    return { provider, calls: () => calls };
  }

  function armed() {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({});
    const counter = counting();
    runtime.setDefaultProvider(counter.provider as never);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(parsed.value.program);
    return { runtime, counter, events };
  }

  /** Waits until `predicate` holds, or fails the test. */
  async function until(predicate: () => boolean, what: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  it('holds the run before the step it names', async () => {
    const { runtime, counter, events } = armed();
    // Pipeline is `Auditor -> Critic`; hold before the second step.
    await run(runtime, '/persona debug breakpoint Critic');

    const running = runtime.runWorkflow('Pipeline', 'input');
    await until(() => counter.calls() === 1, 'the first step to finish');
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Held *before* Critic: the first step ran, the second has not.
    expect(counter.calls()).toBe(1);

    const status = await run(runtime, '/persona debug stack');
    expect(status.summary).toContain('held by breakpoint');

    const paused = events.find((e) => e.type === 'workflow:paused');
    expect(paused).toMatchObject({ step: 'Critic', reason: 'breakpoint' });

    await run(runtime, '/persona workflow resume');
    const result = await running;
    expect(result.ok).toBe(true);
    expect(counter.calls()).toBe(2);
  });

  it('step advances exactly one step and holds again', async () => {
    const { runtime, counter, events } = armed();
    // Three steps, so there is something left after the single step.
    const saved = await run(
      runtime,
      '/persona workflow save Three = Auditor -> Critic -> Writer'
    );
    expect(saved.ok).toBe(true);
    await run(runtime, '/persona debug breakpoint Critic');

    const running = runtime.runWorkflow('Three', 'input');
    await until(() => counter.calls() === 1, 'the first step');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counter.calls()).toBe(1);

    const stepped = await run(runtime, '/persona debug step');
    expect(stepped.ok).toBe(true);
    expect(stepped.changed).toBe(true);

    // Exactly one more step ran, and the run is held again — this time by the
    // step, not by the breakpoint.
    await until(() => counter.calls() === 2, 'the stepped step');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counter.calls()).toBe(2);

    const held = events.filter((e) => e.type === 'workflow:paused');
    expect(held.map((e) => (e as { reason: string }).reason)).toEqual([
      'breakpoint',
      'step',
    ]);

    await run(runtime, '/persona workflow resume');
    const result = await running;
    expect(result.ok).toBe(true);
    expect(counter.calls()).toBe(3);
  });

  it('resume after a step runs on instead of stopping again', async () => {
    const { runtime, counter } = armed();
    await run(
      runtime,
      '/persona workflow save Three = Auditor -> Critic -> Writer'
    );
    await run(runtime, '/persona debug breakpoint Critic');

    const running = runtime.runWorkflow('Three', 'input');
    await until(() => counter.calls() === 1, 'the first step');
    await run(runtime, '/persona debug step');
    await until(() => counter.calls() === 2, 'the stepped step');

    await run(runtime, '/persona workflow resume');
    const result = await running;

    // `resume` means run on: the single-step flag must not survive it.
    expect(result.ok).toBe(true);
    expect(counter.calls()).toBe(3);
  });

  it('a breakpoint applies to a run started after it was armed', async () => {
    const { runtime, counter } = armed();
    await run(runtime, '/persona debug breakpoint Auditor');

    const running = runtime.runWorkflow('Pipeline', 'input');
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Held before the *first* step: nothing has been invoked.
    expect(counter.calls()).toBe(0);

    await run(runtime, '/persona debug breakpoint remove Auditor');
    await run(runtime, '/persona workflow resume');
    expect((await running).ok).toBe(true);
  });

  it('cancel releases a run held by a breakpoint', async () => {
    const { runtime, counter } = armed();
    await run(runtime, '/persona debug breakpoint Critic');

    const running = runtime.runWorkflow('Pipeline', 'input');
    await until(() => counter.calls() === 1, 'the first step');

    const cancelled = await run(runtime, '/persona workflow cancel');
    expect(cancelled.changed).toBe(true);

    // A held run that cannot be cancelled is a deadlock wearing the word
    // "breakpoint".
    const result = await running;
    expect(result.ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     IMPORT IS CHECKED AND CONFINED
// ═══════════════════════════════════════════════════════════════════════════════

describe('workflow import', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pcl-cmd-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('refuses a path outside the working directory', async () => {
    const { runtime } = build();
    const result = await run(
      runtime,
      `/persona workflow import "${join(directory, 'x.pcl').replace(/\\/g, '/')}"`
    );

    // A command's text may come from a chat message; an arbitrary file read is
    // not something a chat message gets to do (ADR-007 D7).
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('outside the working directory');
  });

  it('refuses a file that does not check, instead of loading it', async () => {
    const { runtime } = build();
    const file = join(process.cwd(), 'pcl-test-import.pcl');
    writeFileSync(file, 'workflow Broken {\n  steps: NotAPersona\n}\n', 'utf8');

    try {
      const result = await run(
        runtime,
        `/persona workflow import "${relative(process.cwd(), file).replace(/\\/g, '/')}"`
      );
      expect(result.ok).toBe(false);
      expect(result.summary).toContain('does not check');
      expect(runtime.getWorkflowNames()).toEqual(['Pipeline']);
    } finally {
      rmSync(file, { force: true });
    }
  });

  it('loads the workflows a valid file declares', async () => {
    const { runtime } = build();
    const file = join(process.cwd(), 'pcl-test-import-ok.pcl');
    writeFileSync(
      file,
      'persona Auditor { intent: "x" }\nworkflow Extra {\n  steps: Auditor\n}\n',
      'utf8'
    );

    try {
      const result = await run(
        runtime,
        `/persona workflow import "${relative(process.cwd(), file).replace(/\\/g, '/')}"`
      );
      expect(result.ok).toBe(true);
      expect(runtime.getWorkflowNames()).toContain('Extra');
    } finally {
      rmSync(file, { force: true });
    }
  });
});
