/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — constraints, bound and unbound (ADR-005 D7, ROADMAP 6.5)
 *
 * The runtime half of the binding: a bound constraint is announced to the model
 * as verified *and* is actually verified; an unbound one is announced as what
 * it is. The system prompt is where a persona author's words meet the model, so
 * an overclaim there is the one that does real damage.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { parse } from '../../src/parser';
import {
  createRuntime,
  VerifierRegistry,
  type RuntimeEvent,
  type Verifier,
} from '../../src/runtime';
import type {
  AIProvider,
  GenerationChunk,
  GenerationResponse,
} from '../../src/runtime/providers';
import { PersonaContractError } from '../../src/runtime/workflow/errors';

function subjectVerifier(
  id: string,
  decide: (subject: string) => 'pass' | 'fail'
): Verifier {
  return {
    id,
    run: (context) =>
      Promise.resolve({
        status: decide(context.subject),
        summary: 'demo',
      }),
  };
}

function build(
  source: string,
  script: Script,
  verifiers: readonly Verifier[] = []
) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({
    verifiers: new VerifierRegistry(verifiers),
  });
  const provider = new ScriptedProvider({ script });
  runtime.setDefaultProvider(provider);

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  return { runtime, provider, events };
}

const BOUND = `
persona Guarded {
  intent: "answer"
  verify { secrets: "demo.clean" }
  constraints {
    "never put a credential in the answer" -> secrets
    "prefer short answers"
  }
}
`;

async function promptOf(source: string, verifiers: readonly Verifier[] = []) {
  const { runtime, provider } = build(
    source,
    { Guarded: [{ content: 'fine' }] },
    verifiers
  );
  runtime.activate('Guarded');
  await runtime.send('Guarded', 'hello');
  return provider.requests[0].systemPrompt ?? '';
}

describe('the system prompt states which constraints are checked', () => {
  it('announces a bound constraint as verified, with the consequence', async () => {
    const prompt = await promptOf(BOUND, [
      subjectVerifier('demo.clean', () => 'pass'),
    ]);

    expect(prompt).toContain('These constraints are verified automatically');
    expect(prompt).toContain('never put a credential in the answer');
    expect(prompt).toContain('rejected and never reaches anyone');
  });

  it('keeps an unbound constraint in the plain list', async () => {
    const prompt = await promptOf(BOUND, [
      subjectVerifier('demo.clean', () => 'pass'),
    ]);

    const verified = prompt.indexOf('verified automatically');
    const plain = prompt.indexOf('You must adhere to these constraints');
    expect(verified).toBeGreaterThanOrEqual(0);
    expect(plain).toBeGreaterThanOrEqual(0);

    // "prefer short answers" must sit under the plain heading, not the verified
    // one: telling a model a sentence is enforced when nothing checks it is the
    // overclaim the binding exists to avoid.
    expect(prompt.indexOf('prefer short answers')).toBeGreaterThan(plain);
  });

  it('claims nothing is verified when no constraint is bound', async () => {
    const prompt = await promptOf(`
persona Guarded {
  intent: "answer"
  constraints { "be brief" }
}
`);

    expect(prompt).not.toContain('verified automatically');
    expect(prompt).toContain('You must adhere to these constraints');
    expect(prompt).toContain('be brief');
  });
});

describe('a bound constraint is a control, not a sentence', () => {
  it('refuses the output when the contract it names fails', async () => {
    const { runtime } = build(
      BOUND,
      { Guarded: [{ content: 'here is your key' }] },
      [subjectVerifier('demo.clean', () => 'fail')]
    );
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(PersonaContractError);
    // The contract name in the error is the one the constraint points at, so a
    // reader of the event stream can trace the refusal back to the sentence.
    expect((result.error as PersonaContractError).contract).toBe('secrets');
  });

  it('returns the output when it passes', async () => {
    const { runtime } = build(BOUND, { Guarded: [{ content: 'short' }] }, [
      subjectVerifier('demo.clean', () => 'pass'),
    ]);
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');
    expect(result.ok).toBe(true);
  });

  it('adds no verifier of its own: the contract set is the verify block', async () => {
    // Binding a sentence does not create a check; it points at one. Two
    // constraints on the same contract must still run it once.
    const ran: string[] = [];
    const { runtime } = build(
      `
persona Guarded {
  intent: "answer"
  verify { secrets: "demo.clean" }
  constraints {
    "one" -> secrets
    "two" -> secrets
  }
}
`,
      { Guarded: [{ content: 'ok' }] },
      [
        {
          id: 'demo.clean',
          run: (context) => {
            ran.push(context.gate);
            return Promise.resolve({ status: 'pass' as const, summary: 'ok' });
          },
        },
      ]
    );
    runtime.activate('Guarded');
    await runtime.send('Guarded', 'hello');

    expect(ran).toEqual(['secrets']);
  });
});

/**
 * A provider that really streams: `ScriptedProvider` yields the whole answer as
 * one chunk, which would make the hold-back assertion below pass without ever
 * exercising the window.
 */
class ChunkedProvider implements AIProvider {
  readonly name = 'chunked';
  readonly capabilities = {
    streaming: true,
    toolCalling: false,
    vision: false,
    maxTokens: 1_000_000,
    maxContextWindow: 1_000_000,
    models: [],
  };

  constructor(
    private readonly content: string,
    private readonly size = 8
  ) {}

  generateResponse(): Promise<GenerationResponse> {
    return Promise.resolve({
      content: this.content,
      finishReason: 'stop' as const,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });
  }

  async *streamResponse(): AsyncIterable<GenerationChunk> {
    const pieces: string[] = [];
    for (let i = 0; i < this.content.length; i += this.size) {
      pieces.push(this.content.slice(i, i + this.size));
    }
    for (const [index, content] of pieces.entries()) {
      const last = index === pieces.length - 1;
      yield {
        content,
        done: last,
        ...(last
          ? {
              finishReason: 'stop' as const,
              usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
            }
          : {}),
      };
    }
  }

  countTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  estimateCost(): number {
    return 0;
  }
}

describe('streaming under a manifest contract', () => {
  const TOOLS = `
persona Guarded {
  intent: "answer"
  tools: { allowlist: [{ id: "web.search" }] }
}
`;

  function streamingRuntime(content: string) {
    const parsed = parse(TOOLS);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const runtime = createRuntime({});
    runtime.setDefaultProvider(new ChunkedProvider(content));

    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(parsed.value.program);
    runtime.activate('Guarded');

    return { runtime, events };
  }

  async function drain(content: string) {
    const { runtime, events } = streamingRuntime(content);
    const stream = runtime.getPersona('Guarded')!.processStream({
      id: 'm1',
      from: null,
      to: 'Guarded',
      content: 'hello',
      metadata: {},
      timestamp: new Date(),
    });

    const chunks: string[] = [];
    let error: unknown = null;
    try {
      for (
        let next = await stream[Symbol.asyncIterator]().next();
        next.done !== true;
        next = await stream[Symbol.asyncIterator]().next()
      ) {
        chunks.push(next.value.chunk);
        if (next.value.done) break;
      }
    } catch (thrown) {
      error = thrown;
    }
    return { chunks, error, events };
  }

  it('still streams incrementally: the policy decides on a prefix', async () => {
    const { error, events } = await drain(
      'Looking it up with [[tool:web.search]] and here is the answer.'
    );

    expect(error).toBeNull();
    const mode = events.find((e) => e.type === 'persona:stream-mode');
    // A whole-output verifier would have forced buffering; this one declares a
    // hold-back window, so incrementality survives the contract (ADR-005 D3).
    expect(mode).toMatchObject({ mode: 'incremental', reason: 'contract' });
  });

  it('never releases the announcement it is about to refuse', async () => {
    const { chunks, error } = await drain(
      'Working on it now, please hold on a moment. [[tool:shell.exec]] and here is the rest.'
    );

    expect(error).toBeInstanceOf(PersonaContractError);
    // The hold-back window is what makes this true: the violating span was
    // still inside it when the verifier saw the prefix.
    expect(chunks.join('')).not.toContain('shell.exec');
    expect(chunks.join('')).not.toContain('[[tool:');
  });
});
