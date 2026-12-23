/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `merge: chain` and `merge: debate`, loaded from a file and run
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The forms the merge-mode documentation teaches, driven end to end through
 * `Runtime.load` and `sendToTeam` with a scripted provider — what a host does —
 * rather than through a hand-built `TeamInstance`:
 *
 * - `merge: chain` hands each member the previous member's answer, and a
 *   chain missing a link (an inactive member) is refused, not shortened;
 * - `merge: debate` alone is one round (ADR-028 D13, unchanged by design);
 *   `debate(rounds: N, consensus: x)` runs its rounds, each member reading the
 *   others' previous answers, and stops at the agreement it declares;
 * - a team member's provider call is **aborted** when the team's timeout
 *   fires or the caller cancels — not merely abandoned while it spends.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import { createRuntime } from '../../../src/runtime';
import type { GenerationRequest } from '../../../src/runtime/providers';
import {
  WorkflowCancelledError,
  WorkflowConfigurationError,
} from '../../../src/runtime/workflow/errors';
import { parseAnalysed } from '../../helpers/analysed';

function runtimeFor(source: string, script: Script) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const provider = new ScriptedProvider({ script });
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return { runtime, provider };
}

const PIPELINE = `
persona Researcher { intent: "Gather information" }
persona Analyzer { intent: "Analyze findings" }
persona Writer { intent: "Write the report" }
team ResearchPipeline {
  members: [Researcher, Analyzer, Writer]
  merge: chain
}`;

describe('merge: chain, from a file', () => {
  it('hands each member the previous answer and returns the last one', async () => {
    const { runtime, provider } = runtimeFor(PIPELINE, {
      Researcher: [{ content: 'facts' }],
      Analyzer: [{ content: 'insights from facts' }],
      Writer: [{ content: 'report on insights' }],
    });
    runtime.activateTeam('ResearchPipeline');

    const result = await runtime.sendToTeam('ResearchPipeline', 'topic X');

    expect(result.ok && result.value.content).toBe('report on insights');
    expect(
      provider.requests.map((request) => [request.persona, request.prompt])
    ).toEqual([
      ['Researcher', 'topic X'],
      ['Analyzer', 'facts'],
      ['Writer', 'insights from facts'],
    ]);
  });

  it('refuses a chain with an inactive link instead of running a shorter one', async () => {
    const { runtime, provider } = runtimeFor(PIPELINE, {
      '*': [{ content: 'x' }, { content: 'y' }],
    });
    runtime.activate('Researcher');
    runtime.activate('Writer');

    const result = await runtime.sendToTeam('ResearchPipeline', 'topic X');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
    expect(result.error.message).toContain('"Analyzer"');
    expect(provider.requests).toHaveLength(0);
  });
});

const DEBATE = (merge: string) => `
persona SecurityExpert { intent: "Find security vulnerabilities" }
persona PerformanceExpert { intent: "Identify performance bottlenecks" }
team CodeReviewers {
  members: [SecurityExpert, PerformanceExpert]
  merge: ${merge}
}`;

describe('merge: debate, from a file', () => {
  it('bare, runs one round and presents every position (ADR-028 D13)', async () => {
    const { runtime, provider } = runtimeFor(DEBATE('debate'), {
      SecurityExpert: [{ content: 's1' }],
      PerformanceExpert: [{ content: 'p1' }],
    });
    runtime.activateTeam('CodeReviewers');

    const result = await runtime.sendToTeam('CodeReviewers', 'Review it');

    expect(provider.requests).toHaveLength(2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content).toContain('**SecurityExpert**: s1');
    expect(result.value.content).toContain('**PerformanceExpert**: p1');
  });

  it('with rounds, runs every round and each member reads the other’s previous answer', async () => {
    const { runtime, provider } = runtimeFor(
      DEBATE('debate(rounds: 2, consensus: 0.8)'),
      {
        SecurityExpert: [{ content: 's1' }, { content: 's2' }],
        PerformanceExpert: [{ content: 'p1' }, { content: 'p2' }],
      }
    );
    runtime.activateTeam('CodeReviewers');

    const result = await runtime.sendToTeam('CodeReviewers', 'Review it');

    expect(provider.requests).toHaveLength(4);
    const secondRound = provider.requests.filter(
      (request) => request.callIndex === 1
    );
    const security = secondRound.find(
      (request) => request.persona === 'SecurityExpert'
    )!;
    expect(security.prompt).toContain('Debate round 2 of 2');
    expect(security.prompt).toContain('p1');
    expect(security.prompt).not.toContain('<position member="SecurityExpert">');
    expect(result.ok && result.value.content).toContain(
      '**SecurityExpert**: s2'
    );
  });

  it('stops at the declared agreement', async () => {
    const { runtime, provider } = runtimeFor(
      DEBATE('debate(rounds: 3, consensus: 1)'),
      {
        SecurityExpert: [{ content: 'Ship' }],
        PerformanceExpert: [{ content: 'ship' }],
      }
    );
    runtime.activateTeam('CodeReviewers');

    const result = await runtime.sendToTeam('CodeReviewers', 'Ship it?');

    expect(provider.requests).toHaveLength(2);
    expect(result.ok && result.value.content).toBe('Ship');
  });
});

/** A provider whose calls end only when their signal aborts. */
function hanging() {
  const aborted: string[] = [];
  const provider = new ScriptedProvider({ script: {} });
  provider.generateResponse = (request: GenerationRequest) =>
    new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => {
        aborted.push(request.metadata?.persona ?? '?');
        reject(new Error('aborted'));
      });
    });
  return { provider, aborted };
}

describe('a team member’s call is aborted, not abandoned', () => {
  it('when the team timeout fires', async () => {
    const parsed = parseAnalysed(`
persona A { intent: "a" }
team T { members: [A] merge: primary timeout: 30ms }`);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const { provider, aborted } = hanging();
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);
    runtime.activateTeam('T');

    const result = await runtime.sendToTeam('T', 'q');

    expect(result.ok).toBe(false);
    expect(aborted).toEqual(['A']);
  });

  it('when the caller’s signal aborts', async () => {
    const parsed = parseAnalysed(`
persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] merge: append }`);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const { provider, aborted } = hanging();
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);
    runtime.activateTeam('T');
    const controller = new AbortController();

    const pending = runtime.sendToTeam(
      'T',
      'q',
      {},
      {
        signal: controller.signal,
      }
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await pending;

    expect(aborted.sort()).toEqual(['A', 'B']);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(WorkflowCancelledError);
    }
  });

  it('a persona call through Runtime.send is aborted by its signal', async () => {
    const parsed = parseAnalysed('persona A { intent: "a" }');
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const { provider, aborted } = hanging();
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);
    runtime.activate('A');
    const controller = new AbortController();

    const pending = runtime.send('A', 'q', {}, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await pending;

    expect(aborted).toEqual(['A']);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(WorkflowCancelledError);
    }
  });
});
