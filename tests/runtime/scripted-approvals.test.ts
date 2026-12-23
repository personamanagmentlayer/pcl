/**
 * ADR-031 §5 — scripted approval decisions: a `pcl eval` fixture, never a
 * human, and accepted from nothing else.
 *
 * The fixture approver (`src/runtime/scripted-approver.ts`) is the only one
 * whose scripted decisions the runtime takes: it is branded with a symbol no
 * public entry point exports. Every other approver — what `pcl run`, `pcl
 * serve` and any host register — that answers with a scripted decision, or
 * with half of one, is refused explicitly. What is accepted is journalled
 * as what it is: `decider: "scripted"`, `attestation: "scripted-fixture"`.
 */

import { createAuditLog, parseEntry } from '../../src/audit';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import type { Approver } from '../../src/runtime/approval';
import { scriptedFixtureApprover } from '../../src/runtime/scripted-approver';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed } from '../helpers/analysed';

const WORKFLOW = `persona Writer { intent: "Write the release notes" }
workflow Ship {
  steps: Writer -> approval("release", 30m, role("ops"))
}
`;

function program() {
  const parsed = parseAnalysed(WORKFLOW);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

function run(approver: Approver) {
  const sink = new MemorySink();
  const events: RuntimeEvent[] = [];
  const runtime = createRuntime({
    approvals: approver,
    audit: createAuditLog({ sink, level: 'standard' }),
  });
  runtime.on((event) => {
    events.push(event);
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { Writer: [{ content: 'notes' }] } })
  );
  runtime.load(program());
  const entries = () =>
    sink
      .segments()
      .flatMap((segment) =>
        sink.read(segment).map((line) => parseEntry(line)!)
      );
  return {
    result: runtime.runWorkflow('Ship', 'go'),
    decided: () =>
      events.filter(
        (e): e is Extract<RuntimeEvent, { type: 'approval:decided' }> =>
          e.type === 'approval:decided'
      ),
    entries,
  };
}

/** An approver as a host writes one, answering what a fixture would. */
const forging = (answer: Record<string, unknown>): Approver => ({
  decide: async () => answer as never,
});

const FIXTURE_ANSWER = {
  verdict: 'approved',
  decider: 'scripted',
  role: 'ops',
  approver: 'a'.repeat(64),
  attestation: 'scripted-fixture',
};

describe('a scripted decision from any approver but the fixture is refused', () => {
  it.each([
    ['a whole scripted decision', FIXTURE_ANSWER],
    [
      'decider scripted, attestation self',
      { ...FIXTURE_ANSWER, attestation: 'self' },
    ],
    [
      'decider human, attestation scripted-fixture',
      { ...FIXTURE_ANSWER, decider: 'human' },
    ],
  ])(
    '%s: the step does not pass, and the refusal says why',
    async (_label, answer) => {
      const t = run(forging(answer));
      const result = await t.result;

      expect(result.ok).toBe(false);
      expect(
        t.decided().map((e) => [e.outcome, e.decider, e.attestation])
      ).toEqual([['malformed', 'human', null]]);
      expect(String(!result.ok && result.error.message)).toContain(
        'only a pcl eval replay accepts'
      );
      // Nothing was journalled as an approval.
      expect(
        t
          .entries()
          .some((entry) => entry.kind === 'intent' && entry.type === 'approval')
      ).toBe(false);
    }
  );
});

describe('the fixture approver', () => {
  it('approves, and the event and the journal say scripted, never human', async () => {
    const t = run(
      scriptedFixtureApprover('ships', [
        { verdict: 'approved', kind: 'step', target: 'release' },
      ])
    );
    const result = await t.result;

    expect(result.ok).toBe(true);
    expect(
      t.decided().map((e) => [e.outcome, e.decider, e.attestation])
    ).toEqual([['approved', 'scripted', 'scripted-fixture']]);
    const approval = t
      .entries()
      .find((entry) => entry.kind === 'intent' && entry.type === 'approval');
    expect(approval?.data).toMatchObject({
      decider: 'scripted',
      attestation: 'scripted-fixture',
    });
  });

  it('a scripted refusal refuses', async () => {
    const t = run(scriptedFixtureApprover('ships', [{ verdict: 'refused' }]));
    const result = await t.result;
    expect(result.ok).toBe(false);
    expect(t.decided().map((e) => [e.outcome, e.decider])).toEqual([
      ['refused', 'scripted'],
    ]);
  });

  it('a decision pinned to another target refuses, never guesses', async () => {
    const t = run(
      scriptedFixtureApprover('ships', [
        { verdict: 'approved', target: 'deploy' },
      ])
    );
    expect((await t.result).ok).toBe(false);
    expect(t.decided().map((e) => e.outcome)).toEqual(['failed']);
  });

  it('no decision left refuses', async () => {
    const approver = scriptedFixtureApprover('ships', []);
    const t = run(approver);
    expect((await t.result).ok).toBe(false);
    expect(t.decided().map((e) => e.outcome)).toEqual(['failed']);
  });
});
