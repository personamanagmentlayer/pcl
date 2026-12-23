/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the conversation a persona actually carries (ADR-017)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `shortTerm` used to record the **incoming** side only: `addToMemory` ran on
 * the message and never on the response, and a send's capability requests and
 * results lived inside that send's round loop and nowhere else. So a persona
 * could not see, on its second message, what it had answered on the first, nor
 * which tool it had already run, nor what that tool returned — and an agent
 * that cannot see what it has already executed executes it again.
 *
 * Each assertion below is a silent failure the old behaviour produced:
 *
 *   - both sides of the conversation, in the order they happened;
 *   - each capability request and each result, between the message and the
 *     answer, so a repeated question does not repeat the invocation;
 *   - a **refused** response is still never recorded — handing the model the
 *     answer a contract rejected would undo the refusal;
 *   - the capability rounds of a rejected attempt *are* recorded, because they
 *     ran, side effects included;
 *   - the declared context window counts messages of every kind, so the bound
 *     still means what it says;
 *   - and what is recorded is what the **next request** carries as history.
 *
 * Asserted as sequences of roles, never as lengths alone: a length assertion
 * passed for the whole life of the defect.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createRuntime,
  VerifierRegistry,
  type Verifier,
} from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { parseAnalysed } from '../helpers/analysed';

const LOOKUP = `capability Lookup {
  description: "Look one term up"
  input { term: String }
  output { found: Bool }
}`;

function build(options: {
  readonly source: string;
  readonly script: Script;
  readonly handlers?: Readonly<Record<string, CapabilityHandler>>;
  readonly verifiers?: readonly Verifier[];
}) {
  const parsed = parseAnalysed(options.source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);

  const provider = new ScriptedProvider({ script: options.script });
  const runtime = createRuntime({
    capabilities: new Map(Object.entries(options.handlers ?? {})),
    verifiers: new VerifierRegistry(options.verifiers ?? []),
  });
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);

  return { runtime, provider };
}

/**
 * The conversation as a sequence of origins.
 *
 * `null` is the caller, the persona's own name is the persona, and anything
 * else is the capability that answered — which is exactly what every provider
 * adapter reads through `historyRole` to decide user versus assistant.
 */
function origins(
  runtime: ReturnType<typeof build>['runtime'],
  persona: string
): string[] {
  return (runtime.getPersona(persona)?.getState().memory.shortTerm ?? []).map(
    (entry) => entry.from ?? 'caller'
  );
}

function contents(
  runtime: ReturnType<typeof build>['runtime'],
  persona: string
): string[] {
  return (runtime.getPersona(persona)?.getState().memory.shortTerm ?? []).map(
    (entry) => entry.content
  );
}

describe('both sides of the conversation', () => {
  it('records the message and the answer, in that order', async () => {
    const { runtime } = build({
      source: `persona A { intent: "answer" }`,
      script: {
        A: [{ content: 'first answer' }, { content: 'second answer' }],
      },
    });
    runtime.activate('A');

    await runtime.send('A', 'first question');
    await runtime.send('A', 'second question');

    expect(origins(runtime, 'A')).toEqual(['caller', 'A', 'caller', 'A']);
    expect(contents(runtime, 'A')).toEqual([
      'first question',
      'first answer',
      'second question',
      'second answer',
    ]);
  });

  it('hands the recorded answer to the next request as history', async () => {
    const { runtime, provider } = build({
      source: `persona A { intent: "answer" }`,
      script: { A: [{ content: 'the answer' }, { content: 'and again' }] },
    });
    runtime.activate('A');

    await runtime.send('A', 'one');
    await runtime.send('A', 'two');

    // The current message is the prompt, so the first call carries no history
    // and the second carries the first exchange — both halves of it.
    expect(provider.requests.map((request) => request.historyLength)).toEqual([
      0, 2,
    ]);
  });

  it('records the response under the persona name, so it replays as an assistant turn', async () => {
    const { runtime } = build({
      source: `persona A { intent: "answer" }`,
      script: { A: [{ content: 'mine' }] },
    });
    runtime.activate('A');

    await runtime.send('A', 'yours');

    const recorded = runtime.getPersona('A')!.getState().memory.shortTerm[1]!;
    expect(recorded.from).toBe('A');
    expect(recorded.to).toBeNull();
  });
});

describe('what the model already ran', () => {
  it('records each capability request and each result between message and answer', async () => {
    const { runtime } = build({
      source: `${LOOKUP}
persona A {
  intent: "answer"
  capabilities: [Lookup]
  max_capability_rounds: 1
}`,
      script: {
        A: [
          {
            content: 'looking it up',
            toolCalls: [{ name: 'Lookup', arguments: { term: 'tax' } }],
          },
          { content: 'it is declared' },
        ],
      },
      handlers: { Lookup: async () => ({ found: true }) },
    });
    runtime.activate('A');

    await runtime.send('A', 'is tax declared?');

    // caller asks · the persona asks for the tool · the tool answers · the
    // persona answers. All four, in that order.
    expect(origins(runtime, 'A')).toEqual(['caller', 'A', 'Lookup', 'A']);

    const recorded = contents(runtime, 'A');
    expect(recorded[1]).toContain('Requested capabilities: Lookup');
    expect(recorded[1]).toContain('{"term":"tax"}');
    expect(recorded[2]).toContain('capability_result');
    expect(recorded[2]).toContain('found');
  });

  it('records a refusal, so the next message does not repeat the same bad call', async () => {
    const { runtime } = build({
      source: `${LOOKUP}
persona A {
  intent: "answer"
  capabilities: [Lookup]
  max_capability_rounds: 1
}`,
      script: {
        A: [
          {
            content: 'looking it up',
            // Unknown field, and the declared one missing.
            toolCalls: [{ name: 'Lookup', arguments: { word: 'tax' } }],
          },
          { content: 'I could not look it up' },
        ],
      },
      handlers: { Lookup: async () => ({ found: true }) },
    });
    runtime.activate('A');

    await runtime.send('A', 'is tax declared?');

    expect(origins(runtime, 'A')).toEqual(['caller', 'A', 'Lookup', 'A']);
    expect(contents(runtime, 'A')[2]).toContain('REFUSED');
  });
});

describe('a refused answer is still not recorded', () => {
  const refuseAll: Verifier = {
    id: 'demo.refuse',
    run: () =>
      Promise.resolve({
        status: 'fail' as const,
        summary: 'refused for the test',
      }),
  };

  it('keeps the message and drops the rejected generation', async () => {
    const { runtime } = build({
      source: `persona A {
  intent: "answer"
  verify { clean: "demo.refuse" }
  on_violation: fail
}`,
      script: { A: [{ content: 'the forbidden answer' }] },
      verifiers: [refuseAll],
    });
    runtime.activate('A');

    const result = await runtime.send('A', 'ask');
    expect(result.ok).toBe(false);

    // The question happened; the answer never reached anyone, and recording it
    // would hand it back to the model on the next message.
    expect(origins(runtime, 'A')).toEqual(['caller']);
    expect(contents(runtime, 'A')).toEqual(['ask']);
  });

  it('still records the capability rounds a rejected attempt ran', async () => {
    const { runtime } = build({
      source: `${LOOKUP}
persona A {
  intent: "answer"
  capabilities: [Lookup]
  max_capability_rounds: 1
  verify { clean: "demo.refuse" }
  on_violation: fail
}`,
      script: {
        A: [
          {
            content: 'looking it up',
            toolCalls: [{ name: 'Lookup', arguments: { term: 'tax' } }],
          },
          { content: 'the forbidden answer' },
        ],
      },
      handlers: { Lookup: async () => ({ found: true }) },
      verifiers: [refuseAll],
    });
    runtime.activate('A');

    const result = await runtime.send('A', 'ask');
    expect(result.ok).toBe(false);

    // The invocation happened — the host's handler ran, with whatever side
    // effect it has. A record that hid it would invite the same call again.
    expect(origins(runtime, 'A')).toEqual(['caller', 'A', 'Lookup']);
  });
});

describe('the declared window still bounds the conversation', () => {
  it('counts messages of every kind, not exchanges', async () => {
    const { runtime } = build({
      source: `persona A { intent: "answer" }`,
      script: { A: [{ content: 'one' }, { content: 'two' }] },
    });
    // `context` is a session setting, not a declarable field — a file that
    // writes `context: minimal` gets E_SEMANTIC_021 saying the runtime does
    // not read it. So the window is set the way a session sets it.
    runtime.getPersona('A')!.configure({ contextSize: 'minimal' });
    runtime.activate('A');

    await runtime.send('A', 'first');
    await runtime.send('A', 'second');

    // `minimal` is two messages. Two exchanges are four, so the two oldest are
    // gone and the window holds the most recent pair.
    expect(contents(runtime, 'A')).toEqual(['second', 'two']);
  });
});
