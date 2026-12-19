/**
 * ADR-031 §5 in a suite: `approvals` scripts the decisions a replay needs,
 * in the order they are asked. A fixture, never a human — the events say
 * `decider: "scripted"`. A case that scripts none has no decider, and its
 * program is refused at load; a case that scripts more than its run asks
 * fails.
 */

import { parseEvalSuite, runEvalCase } from '../../src/eval';

const SOURCE = `persona Writer { intent: "Write the release notes" }
workflow Ship {
  steps: Writer -> approval("release", 30m, role("ops"))
}
`;

async function caseWith(extra: Record<string, unknown>) {
  const suite = await parseEvalSuite(
    {
      name: 'approvals',
      cases: [
        {
          name: 'ship',
          source: SOURCE,
          workflow: 'Ship',
          input: 'go',
          script: { Writer: [{ content: 'notes' }] },
          expect: {},
          ...extra,
        },
      ],
    },
    process.cwd()
  );
  return runEvalCase(suite.cases[0]!);
}

describe('scripted approval decisions in a suite', () => {
  it('an approve lets the workflow complete, decided by the fixture', async () => {
    const result = await caseWith({
      approvals: [{ verdict: 'approved', kind: 'step', target: 'release' }],
      expect: {
        status: 'completed',
        output: { equals: 'notes' },
        eventCounts: { 'approval:decided': 1 },
      },
    });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('a refusal fails the workflow', async () => {
    const result = await caseWith({
      approvals: [{ verdict: 'refused' }],
      expect: { status: 'failed' },
    });
    expect(result.failures).toEqual([]);
  });

  it('a decision never asked for fails the case', async () => {
    const result = await caseWith({
      approvals: [{ verdict: 'approved' }, { verdict: 'approved' }],
      expect: { status: 'completed' },
    });
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain(
      '1 scripted approval decision(s) were never asked for'
    );
  });

  it('without approvals the program has no decider and is refused at load', async () => {
    const result = await caseWith({ expect: { status: 'completed' } });
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('no approver');
  });

  it.each([
    [{ verdict: 'yes' }],
    [{ verdict: 'approved', decider: 'human' }],
    [{ verdict: 'approved', attestation: 'self' }],
  ])('the suite refuses an approval entry %j', async (entry) => {
    await expect(caseWith({ approvals: [entry] })).rejects.toThrow();
  });

  it('refuses an empty list rather than meaning "none"', async () => {
    await expect(caseWith({ approvals: [] })).rejects.toThrow();
  });
});
