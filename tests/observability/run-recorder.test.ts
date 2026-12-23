/**
 * Run records: audit data per workflow run, without content.
 */

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRunRecorder } from '../../src/observability/run-recorder';
import { createRuntime, VerifierRegistry } from '../../src/runtime';
import { parseAnalysed } from '../helpers/analysed';

async function runWith(options: { digestContent?: boolean } = {}) {
  const parsed = parseAnalysed(`
persona Developer { intent: "Write code" }
persona Debugger { intent: "Fix code" }
persona Reviewer { intent: "Review" }
workflow W {
  gates { tests: "repo.test" }
  retry: 1
  on_failure: escalate(Debugger, 1)
  steps: Developer -> gate(tests) -> Reviewer
}`);
  if (!parsed.ok) throw new Error('parse failed');

  let calls = 0;
  const verifiers = new VerifierRegistry([
    {
      id: 'repo.test',
      run: async () =>
        ++calls === 1
          ? { status: 'fail', summary: 'red', evidence: { failed: 1 } }
          : { status: 'pass', evidence: { failed: 0 } },
    },
  ]);
  const runtime = createRuntime({ verifiers });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: {
        Developer: [
          { error: 'overloaded' },
          { content: 'patch contains jane@example.org' },
        ],
        Debugger: [{ content: 'fixed patch' }],
        Reviewer: [{ content: 'approved' }],
      },
    })
  );
  runtime.load(parsed.value.program);

  const onRecord = vi.fn();
  const recorder = createRunRecorder(runtime, { ...options, onRecord });
  const result = await runtime.runWorkflow('W', 'confidential task');
  recorder.stop();
  return { result, recorder, onRecord };
}

describe('createRunRecorder', () => {
  it('records steps, usage, retries, escalations and gate evidence', async () => {
    const { result, recorder, onRecord } = await runWith();
    expect(result.ok).toBe(true);
    expect(recorder.records).toHaveLength(1);
    expect(onRecord).toHaveBeenCalledTimes(1);

    const [record] = recorder.records;
    expect(record).toMatchObject({
      workflow: 'W',
      status: 'completed',
      errorCode: null,
    });
    expect(record.steps.map((s) => [s.type, s.name, s.status])).toEqual([
      ['persona', 'Developer', 'completed'],
      ['gate', 'tests', 'completed'],
      ['persona', 'Reviewer', 'completed'],
    ]);

    const [developer, gate] = record.steps;
    expect(developer.retries).toEqual([
      expect.objectContaining({ attempt: 1, errorCode: 'PROVIDER_INVOCATION' }),
    ]);
    expect(developer.usage.promptTokens).toBeGreaterThan(0);
    expect(gate.gates.map((g) => g.status)).toEqual(['fail', 'pass']);
    expect(
      gate.gates.every((g) => /^[a-f0-9]{64}$/.test(g.evidenceDigest ?? ''))
    ).toBe(true);
    expect(gate.escalations).toEqual([
      expect.objectContaining({
        persona: 'Debugger',
        round: 1,
        errorCode: 'GATE_FAILED',
      }),
    ]);
  });

  it('contains no content and no digests by default', async () => {
    const { recorder } = await runWith();
    const serialized = JSON.stringify(recorder.records);
    expect(serialized).not.toContain('confidential');
    expect(serialized).not.toContain('jane@example.org');
    expect(serialized).not.toContain('approved');
    expect(recorder.records[0].inputDigest).toBeNull();
    expect(recorder.records[0].steps[0].responseDigests).toEqual([]);
  });

  it('records content digests on request, still without content', async () => {
    const { recorder } = await runWith({ digestContent: true });
    const [record] = recorder.records;
    expect(record.inputDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(record.outputDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(record.steps[0].responseDigests).toHaveLength(1);
    expect(JSON.stringify(record)).not.toContain('jane@example.org');
  });
});
