/**
 * `TeamInstance.process` refuses a team with a member that has no provider
 * **before** the first member is called. Until 2026-12-17 the members that
 * had one were called — and spent — and the `WorkflowConfigurationError` of
 * the one that had none surfaced only afterwards, from `collectResponses`
 * (or, in a `chain`, after every member before it). The workflow executor and
 * `executeEntry` already refused it up front; `sendToTeam` did not.
 */

import { createRuntime, WorkflowConfigurationError } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

function teamRuntime(merge: string) {
  const parsed = parseAnalysed(`persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B]\n merge: ${merge} }`);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const runtime = createRuntime();
  runtime.load(parsed.value.program);
  runtime.activate('A');
  runtime.activate('B');
  const provider = new ScriptedProvider({
    script: { A: [{ content: 'a' }], B: [{ content: 'b' }] },
  });
  // A has a provider, B has none: no default provider is set.
  runtime.setPersonaProvider('A', provider);
  return { runtime, provider };
}

describe('a team member without a provider is refused before any call', () => {
  for (const merge of ['append', 'chain']) {
    it(`refuses under merge: ${merge}, A never called`, async () => {
      const { runtime, provider } = teamRuntime(merge);
      const result = await runtime.sendToTeam('T', 'hello');
      expect(result.ok).toBe(false);
      // Nothing was spent: A, which has a provider, was not called.
      expect(provider.requests).toHaveLength(0);
      if (result.ok) return;
      expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
      expect(result.error.message).toContain(
        "Team 'T': member 'B' has no AI provider configured"
      );
    });
  }

  it('answers once every member has a provider', async () => {
    const { runtime, provider } = teamRuntime('append');
    runtime.setPersonaProvider('B', provider);
    const result = await runtime.sendToTeam('T', 'hello');
    expect(result.ok).toBe(true);
    expect(provider.requests.map((request) => request.persona).sort()).toEqual([
      'A',
      'B',
    ]);
  });
});
