/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `experiment`: a hash of the caller, never a draw (ADR-067 D6, C8, C9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What is proven here, by running it:
 *
 *   - **Reproducible across processes.** 10 000 callers are assigned in this
 *     process and in a child process of its own: the two lists are the same,
 *     byte for byte.
 *   - **The declared shares, observed.** A 90 % / 10 % experiment over 10 000
 *     callers lands within a binomial tolerance of its shares.
 *   - **Sorting the file's lines moves nobody**: the arms are laid out in the
 *     order of their names, not of their lines.
 *   - **No caller, no arm**: a call — or a run that could reach an experiment
 *     — without an authenticated caller is refused before any provider is
 *     called, never sent to a default arm.
 *   - **Content-free events**: experiment and arm, never the caller nor the
 *     point it hashed to.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type * as AST from '../../src/ast';
import { CommandExecutor, parseCommand } from '../../src/commands';
import {
  readExperiment,
  shareBasisPoints,
  shareText,
} from '../../src/compose/experiment';
import { runEvalCase, type EvalCase } from '../../src/eval';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import {
  assignArm,
  assignmentPoint,
  ExperimentCallerMissingError,
} from '../../src/runtime/experiment';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { analyze } from '../../src/semantic';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const PERSONAS = `
persona WelcomeV1 { intent: "Welcome a new user, briefly" }
persona WelcomeV2 { intent: "Welcome a new user, warmly" }
`;
const EXPERIMENT = `experiment Onboarding {
  assign_by: caller
  seed: "2026-12"
  arms { control: WelcomeV1 90%  treatment: WelcomeV2 10% }
}`;

function experimentOf(source: string): AST.ExperimentDeclaration {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program.statements.find(
    (s): s is AST.ExperimentDeclaration => s.kind === 'ExperimentDeclaration'
  )!;
}

function planOf(source: string) {
  const read = readExperiment(experimentOf(source));
  expect(read.problems).toEqual([]);
  return read.plan!;
}

function build(source = PERSONAS + EXPERIMENT) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  expect(analysis.ok && analysis.value.errors).toEqual([]);
  const provider = new MockProvider();
  const sent: GenerationRequest[] = [];
  vi.spyOn(provider, 'generateResponse').mockImplementation(
    async (request: GenerationRequest) => {
      sent.push(request);
      return {
        content: 'welcome',
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
      } satisfies GenerationResponse;
    }
  );
  const runtime = createRuntime({});
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  for (const name of ['WelcomeV1', 'WelcomeV2']) runtime.activate(name);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, sent, events, provider };
}

const callers = (n: number) =>
  Array.from({ length: n }, (_, i) => `caller-${i}`);

describe('the assignment', () => {
  it('is the same in another process, for 10 000 callers', () => {
    const plan = planOf(PERSONAS + EXPERIMENT);
    const here = createHash('sha256')
      .update(
        callers(10_000)
          .map((c) => assignArm(plan, c).arm)
          .join(',')
      )
      .digest('hex');
    const tsx = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const there = execFileSync(
      process.execPath,
      [
        tsx,
        join(__dirname, 'experiment-assign-child.ts'),
        PERSONAS + EXPERIMENT,
      ],
      { encoding: 'utf8', timeout: 120_000 }
    ).trim();

    expect(there).toBe(here);
  }, 180_000);

  it('follows the declared shares: 90% / 10% over 10 000 callers', () => {
    const plan = planOf(PERSONAS + EXPERIMENT);
    const treated = callers(10_000).filter(
      (c) => assignArm(plan, c).arm === 'treatment'
    ).length;
    // Binomial: n p = 1 000, standard deviation 30. Five deviations either
    // side — a tolerance no correct hash misses, and no off-by-a-share
    // layout (e.g. treatment at 90%) meets.
    expect(Math.abs(treated - 1_000)).toBeLessThanOrEqual(150);
  });

  it('moves nobody when the arms are written in another order', () => {
    const forward = planOf(PERSONAS + EXPERIMENT);
    const backward = planOf(
      PERSONAS +
        EXPERIMENT.replace(
          'control: WelcomeV1 90%  treatment: WelcomeV2 10%',
          'treatment: WelcomeV2 10%  control: WelcomeV1 90%'
        )
    );
    for (const caller of callers(2_000)) {
      expect(assignArm(backward, caller)).toEqual(assignArm(forward, caller));
    }
  });

  it('reassigns when the seed changes, and only then', () => {
    const plan = planOf(PERSONAS + EXPERIMENT);
    const reseeded = planOf(
      PERSONAS + EXPERIMENT.replace('"2026-12"', '"2027-01"')
    );
    const moved = callers(2_000).filter(
      (c) => assignArm(plan, c).arm !== assignArm(reseeded, c).arm
    ).length;
    // Two independent 90/10 draws differ for 2 × 0.9 × 0.1 = 18% of callers.
    expect(moved).toBeGreaterThan(200);
    expect(moved).toBeLessThan(520);
  });

  it('lays a point of [0, 10 000) on the shares, by name order', () => {
    const plan = planOf(PERSONAS + EXPERIMENT);
    expect(plan.arms.map((arm) => [arm.name, arm.bp])).toEqual([
      ['control', 9_000],
      ['treatment', 1_000],
    ]);
    for (const caller of callers(500)) {
      const point = assignmentPoint('Onboarding', '2026-12', caller);
      expect(point).toBeGreaterThanOrEqual(0);
      expect(point).toBeLessThan(10_000);
      expect(assignArm(plan, caller).arm).toBe(
        point < 9_000 ? 'control' : 'treatment'
      );
    }
  });

  it('reads a share from its text, never a float', () => {
    expect(shareBasisPoints('90')).toBe(9_000);
    expect(shareBasisPoints('12.5')).toBe(1_250);
    expect(shareBasisPoints('0.25')).toBe(25);
    expect(shareBasisPoints('33.333')).toBeNull();
    expect(shareBasisPoints('100.01')).toBeNull();
    expect(shareBasisPoints('1e2')).toBeNull();
    expect(shareText(1_250)).toBe('12.5%');
    expect(shareText(25)).toBe('0.25%');
    expect(shareText(9_000)).toBe('90%');
  });
});

describe('sending through an experiment', () => {
  it('sends to the caller’s arm, and announces the arm and the outcome — never the caller', async () => {
    const { runtime, sent, events } = build();
    const plan = planOf(PERSONAS + EXPERIMENT);
    const expected = assignArm(plan, 'alice@example.com');

    const result = await runtime.sendVia(
      'Onboarding',
      'hello',
      {},
      { caller: 'alice@example.com' }
    );

    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(1);
    const experimentEvents = events.filter((e) =>
      e.type.startsWith('experiment:')
    );
    expect(experimentEvents).toEqual([
      {
        type: 'experiment:assigned',
        experiment: 'Onboarding',
        arm: expected.arm,
        target: expected.target,
      },
      {
        type: 'experiment:outcome',
        experiment: 'Onboarding',
        arm: expected.arm,
        outcome: 'pass',
        tokens: 5,
      },
    ]);
    const serialized = JSON.stringify(experimentEvents);
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toMatch(/bucket|point|caller/);
  });

  it('refuses a call without a caller before any provider is called', async () => {
    const { runtime, sent, events } = build();

    const result = await runtime.sendVia('Onboarding', 'hello');

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBeInstanceOf(
      ExperimentCallerMissingError
    );
    expect(sent).toHaveLength(0);
    expect(events.filter((e) => e.type.startsWith('experiment:'))).toEqual([]);
  });

  it('reports a failed call as a fail', async () => {
    const { runtime, provider, events } = build();
    vi.spyOn(provider, 'generateResponse').mockRejectedValue(
      new Error('provider down')
    );

    const result = await runtime.sendVia(
      'Onboarding',
      'hi',
      {},
      { caller: 'bob' }
    );

    expect(result.ok).toBe(false);
    expect(events.find((e) => e.type === 'experiment:outcome')).toMatchObject({
      outcome: 'fail',
    });
  });

  it('is reached through a router: router:selected, then experiment:assigned', async () => {
    const { runtime, sent, events } = build(
      PERSONAS +
        EXPERIMENT +
        `
router Desk {
  rules: [ { topic: "onboarding", route: Onboarding } ]
  fallback: WelcomeV1
}`
    );

    const result = await runtime.sendVia(
      'Desk',
      'hi',
      { topic: 'onboarding' },
      { caller: 'carol' }
    );

    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(
      events
        .filter(
          (e) =>
            e.type === 'router:selected' || e.type.startsWith('experiment:')
        )
        .map((e) => e.type)
    ).toEqual(['router:selected', 'experiment:assigned', 'experiment:outcome']);
    expect(events.find((e) => e.type === 'router:selected')).toMatchObject({
      target: 'Onboarding',
      targetKind: 'experiment',
    });
  });

  it('dispatches a workflow step route(E) to the run caller’s arm', async () => {
    const { runtime, sent, events } = build(
      PERSONAS +
        EXPERIMENT +
        '\nworkflow Welcome { input: String  steps: route(Onboarding) }'
    );
    const expected = assignArm(planOf(PERSONAS + EXPERIMENT), 'dave');

    const result = await runtime.runWorkflow('Welcome', 'hi', {
      caller: 'dave',
    });

    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(events.find((e) => e.type === 'experiment:assigned')).toMatchObject({
      experiment: 'Onboarding',
      arm: expected.arm,
      target: expected.target,
    });
    expect(events.find((e) => e.type === 'experiment:outcome')).toMatchObject({
      outcome: 'pass',
    });
  });

  it('refuses a run without a caller before step 1, even when the experiment comes later', async () => {
    const { runtime, sent } = build(
      PERSONAS +
        EXPERIMENT +
        '\nworkflow Welcome { input: String  steps: WelcomeV1 -> route(Onboarding) }'
    );

    const result = await runtime.runWorkflow('Welcome', 'hi');

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBeInstanceOf(
      ExperimentCallerMissingError
    );
    expect(sent).toHaveLength(0);
  });

  it('refuses a run without a caller whose router can select an experiment', async () => {
    const { runtime, sent } = build(
      PERSONAS +
        EXPERIMENT +
        `
router Desk { rules: [ { topic: "x", route: Onboarding } ] fallback: WelcomeV1 }
workflow Welcome { input: String  steps: WelcomeV1 -> route(Desk) }`
    );

    const result = await runtime.runWorkflow('Welcome', 'hi');

    expect(result.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  itByHost(
    'refuses at load a hand-built experiment whose shares do not add up',
    () => {
      const parsed = parseAnalysed(
        PERSONAS +
          EXPERIMENT.replace(
            'treatment: WelcomeV2 10%',
            'treatment: WelcomeV2 20%'
          )
      );
      if (!parsed.ok) throw new Error('parse');
      const runtime = createRuntime({});
      expect(() => runtime.load(parsed.value.program, hostVouched())).toThrow(
        /E_SEMANTIC_197/
      );
    }
  );

  it('names every reachable arm for the routers and workflows that dispatch through it', () => {
    const { runtime } = build(
      PERSONAS +
        EXPERIMENT +
        '\nrouter Desk { rules: [ { topic: "x", route: Onboarding } ] fallback: WelcomeV1 }'
    );
    expect(runtime.dispatchTargets('Onboarding')).toEqual([
      'WelcomeV1',
      'WelcomeV2',
    ]);
    expect(runtime.dispatchTargets('Desk')?.sort()).toEqual([
      'WelcomeV1',
      'WelcomeV2',
    ]);
  });
});

describe('pcl eval', () => {
  const source =
    PERSONAS +
    EXPERIMENT +
    '\nworkflow Welcome { input: String  steps: route(Onboarding) }';

  it('replays a case as its caller: the same arm on every run', async () => {
    const expected = assignArm(planOf(PERSONAS + EXPERIMENT), 'erin');
    const evalCase: EvalCase = {
      name: 'onboarding',
      source,
      workflow: 'Welcome',
      input: 'hi',
      caller: 'erin',
      script: {
        WelcomeV1: [{ content: 'brief' }],
        WelcomeV2: [{ content: 'warm' }],
      },
      expect: {
        status: 'completed',
        output: { equals: expected.target === 'WelcomeV1' ? 'brief' : 'warm' },
      },
    };
    const [a, b] = [await runEvalCase(evalCase), await runEvalCase(evalCase)];

    expect(a.failures).toEqual([]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('refuses a case without a caller, as a live run is refused', async () => {
    const result = await runEvalCase({
      name: 'no-caller',
      source,
      workflow: 'Welcome',
      input: 'hi',
      script: { WelcomeV1: [{ content: 'x' }], WelcomeV2: [{ content: 'y' }] },
      expect: { status: 'failed', invocations: 0 },
    });
    expect(result.failures).toEqual([]);
  });
});

describe('pcl explain', () => {
  it('states the arms, the shares and the routers that can select it', async () => {
    const { runtime } = build(
      PERSONAS +
        EXPERIMENT +
        '\nrouter Desk { rules: [ { topic: "x", route: Onboarding } ] fallback: WelcomeV1 }'
    );
    const parsed = parseCommand('/persona explain Onboarding');
    if (!parsed.ok) throw new Error('command does not parse');
    const result = await new CommandExecutor(runtime).execute(parsed.value);

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Onboarding — experiment — applied');
    expect(result.summary).toContain('control → WelcomeV1 90%');
    expect(result.summary).toContain('treatment → WelcomeV2 10%');
    expect(result.summary).toContain(
      'routed by:   Desk — refuses a call without a caller whenever it selects Onboarding'
    );
  });
});
