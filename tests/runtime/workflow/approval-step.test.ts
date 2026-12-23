/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `approval("reason", d, role("x"))` in a running workflow (ADR-031 D31)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `tests/runtime/workflow-route.test.ts` proves an approved step lets the run
 * through. This file proves the other half, through `Runtime.runWorkflow`:
 *
 *   - refused, timed out, or decided under another role (`role-mismatch`), the
 *     step fails with `ApprovalRefusedError` and no later step runs;
 *   - no failure policy turns that into a success: `retry` does not ask the
 *     human again, `on_failure: escalate(…)` does not route around them;
 *   - an approval that cannot be written to the audit log does not count
 *     (ADR-029 D18), and a refusal leaves no approval record.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRuntime, type RuntimeEvent } from '../../../src/runtime';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Approver,
} from '../../../src/runtime/approval';
import { ApprovalRefusedError } from '../../../src/runtime/workflow/errors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { createAuditLog, parseEntry } from '../../../src/audit';
import { MemorySink } from '../../audit/helpers';
import { parseAnalysed } from '../../helpers/analysed';

const CAST = `persona Writer { intent: "write" }
persona Publisher { intent: "publish" }
persona Debugger { intent: "diagnose" }
`;

const decision = (
  overrides: Partial<ApprovalDecision> = {}
): ApprovalDecision => ({
  verdict: 'approved',
  decider: 'human' as const,
  role: 'release-manager',
  approver: 'b'.repeat(64),
  attestation: 'self',
  ...overrides,
});

async function run(
  workflow: string,
  approver: Approver,
  options: { readonly failAudit?: boolean } = {}
) {
  const parsed = parseAnalysed(`${CAST}${workflow}`);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const provider = new ScriptedProvider({
    script: {
      Writer: [{ content: 'draft' }],
      Publisher: [{ content: 'published' }],
      Debugger: [{ content: 'diagnosis' }],
    },
  });
  const sink = new MemorySink();
  const audit = createAuditLog({ sink, level: 'standard' });
  const asked: ApprovalRequest[] = [];
  const runtime = createRuntime({
    audit,
    approvals: {
      decide: (request, signal) => {
        asked.push(request);
        return approver.decide(request, signal);
      },
    },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  if (options.failAudit) sink.failAppends = true;

  const result = await runtime.runWorkflow('W', 'task');

  const of = <T extends RuntimeEvent['type']>(type: T) =>
    events.filter(
      (e): e is Extract<RuntimeEvent, { type: T }> => e.type === type
    );
  const approvalEntries = () =>
    sink
      .segments()
      .flatMap((segment) => sink.read(segment).map((line) => parseEntry(line)!))
      .filter((entry) => entry.kind === 'intent' && entry.type === 'approval');
  return { result, provider, asked, of, approvalEntries };
}

function refusal(result: Awaited<ReturnType<typeof run>>['result']) {
  if (result.ok) throw new Error('the run was expected to fail');
  expect(result.error).toBeInstanceOf(ApprovalRefusedError);
  return result.error as ApprovalRefusedError;
}

const SHIP = (policy = '', within = '30m') => `workflow W {
  ${policy}
  steps: Writer -> approval("release", ${within}, role("release-manager")) -> Publisher
}`;

afterEach(() => {
  vi.useRealTimers();
});

describe('an approval step not obtained fails the run (D31)', () => {
  it('control: approved, the input passes through and the next step runs', async () => {
    const { result, provider, approvalEntries } = await run(SHIP(), {
      decide: async () => decision(),
    });
    expect(result.ok && result.value).toBe('published');
    expect(provider.callCount('Publisher')).toBe(1);
    expect(approvalEntries()).toHaveLength(1);
  });

  it('refused: ApprovalRefusedError, and the step after it never runs', async () => {
    const { result, provider, asked, of, approvalEntries } = await run(SHIP(), {
      decide: async () => decision({ verdict: 'refused' }),
    });

    const error = refusal(result);
    expect(error.code).toBe('APPROVAL_REFUSED');
    expect(error.outcome).toBe('refused');
    expect(error.message).toBe(
      'Approval of approval("release") was not obtained (refused): a human holding "release-manager" refused'
    );
    expect(provider.callCount('Writer')).toBe(1);
    expect(provider.callCount('Publisher')).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      persona: null,
      workflow: 'W',
      kind: 'step',
      target: 'release',
      reason: 'release',
      role: 'release-manager',
      withinMs: 30 * 60_000,
      subject: { workflow: 'W', reason: 'release', input: 'draft' },
    });
    expect(of('approval:decided')).toEqual([
      expect.objectContaining({ kind: 'step', outcome: 'refused' }),
    ]);
    expect(approvalEntries()).toEqual([]);
  });

  it('timeout: no decision within the step’s time refuses', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = run(SHIP('', '1s'), {
      decide: () => new Promise<ApprovalDecision>(() => undefined),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const { result, provider } = await pending;

    const error = refusal(result);
    expect(error.outcome).toBe('timeout');
    expect(error.message).toContain(
      'no decision within 1s, and no answer is not a yes'
    );
    expect(provider.callCount('Publisher')).toBe(0);
  });

  it('role-mismatch: approved under another role is not an approval', async () => {
    const { result, provider, of, approvalEntries } = await run(SHIP(), {
      decide: async () => decision({ role: 'intern' }),
    });

    const error = refusal(result);
    expect(error.outcome).toBe('role-mismatch');
    expect(error.message).toContain(
      'the decision carries role "intern", and this needs "release-manager"'
    );
    expect(provider.callCount('Publisher')).toBe(0);
    expect(of('approval:decided')[0]).toMatchObject({
      outcome: 'role-mismatch',
      approver: null,
    });
    expect(approvalEntries()).toEqual([]);
  });

  it('an approval the audit log cannot record does not count', async () => {
    const { result, provider } = await run(
      SHIP(),
      { decide: async () => decision() },
      { failAudit: true }
    );

    const error = refusal(result);
    expect(error.outcome).toBe('audit-unavailable');
    expect(error.message).toContain(
      'the approval could not be recorded, so it does not count'
    );
    expect(provider.callCount('Publisher')).toBe(0);
  });
});

describe('no failure policy routes around a human (D31)', () => {
  it('retry does not ask again', async () => {
    const { result, asked, of } = await run(SHIP('retry: 2'), {
      decide: async () => decision({ verdict: 'refused' }),
    });

    expect(refusal(result).outcome).toBe('refused');
    expect(asked).toHaveLength(1);
    expect(of('workflow:retry')).toEqual([]);
  });

  it('escalate does not run its persona, nor the step again', async () => {
    const { result, asked, provider, of } = await run(
      SHIP('on_failure: escalate(Debugger, 2)'),
      { decide: async () => decision({ verdict: 'refused' }) }
    );

    expect(refusal(result).outcome).toBe('refused');
    expect(asked).toHaveLength(1);
    expect(provider.callCount('Debugger')).toBe(0);
    expect(of('workflow:escalation')).toEqual([]);
  });
});
