/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — The verified persona contract (ADR-005)
 *
 * The contract is applied in `PersonaInstance.process`, which every invocation
 * path reaches. These tests exercise the three paths separately anyway, since
 * what each does with the refusal differs: `send` returns an Err, a workflow
 * step fails the run, and a team member drops out of the quorum.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import {
  createRuntime,
  WorkflowExecutor,
  VerifierRegistry,
  type RuntimeEvent,
  type Verifier,
} from '../../src/runtime';
import type {
  AIProvider,
  GenerationChunk,
  GenerationResponse,
} from '../../src/runtime/providers';
import {
  PersonaContractError,
  WorkflowConfigurationError,
  isEscalatable,
  isFallbackEligible,
  isRetryable,
} from '../../src/runtime/workflow/errors';
import { parseAnalysed } from '../helpers/analysed';

/** A verifier that passes or fails according to the subject it is given. */
function subjectVerifier(
  id: string,
  decide: (subject: string) => 'pass' | 'fail'
): Verifier & { subjects: string[] } {
  const subjects: string[] = [];
  return {
    id,
    subjects,
    run(context) {
      subjects.push(context.subject);
      const status = decide(context.subject);
      return Promise.resolve({
        status,
        summary: status === 'pass' ? 'ok' : 'forbidden content',
        evidence: status === 'pass' ? undefined : { rule: 'demo' },
      });
    },
  };
}

interface Options {
  readonly script?: Script;
  readonly verifiers?: readonly Verifier[];
  readonly provider?: AIProvider;
}

function build(source: string, options: Options = {}) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const verifiers = new VerifierRegistry(options.verifiers ?? []);
  const runtime = createRuntime({ verifiers });
  runtime.setDefaultProvider(
    options.provider ?? new ScriptedProvider({ script: options.script ?? {} })
  );

  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);

  const of = <T extends RuntimeEvent['type']>(type: T) =>
    events.filter(
      (e): e is Extract<RuntimeEvent, { type: T }> => e.type === type
    );

  return { runtime, events, of, verifiers };
}

const CONTRACTED = `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.clean" }
}
`;

describe('load — a contract is resolved before the first invocation', () => {
  it('refuses a persona bound to a verifier the host never registered', () => {
    expect(() => build(CONTRACTED)).toThrow(WorkflowConfigurationError);
    expect(() => build(CONTRACTED)).toThrow(
      /binds contract "clean" to verifier "demo\.clean"/
    );
  });

  it('names the registered verifiers so the fix is obvious', () => {
    expect(() =>
      build(CONTRACTED, {
        verifiers: [subjectVerifier('demo.other', () => 'pass')],
      })
    ).toThrow(/Registered verifiers: demo\.other\./);
  });

  it('says so plainly when no registry was supplied at all', () => {
    expect(() => build(CONTRACTED)).toThrow(/No verifier is registered/);
  });

  it('loads when the verifier is registered', () => {
    expect(() =>
      build(CONTRACTED, {
        verifiers: [subjectVerifier('demo.clean', () => 'pass')],
      })
    ).not.toThrow();
  });
});

describe('send — the first path (ADR-005 D2)', () => {
  it('returns the response when the contract passes', async () => {
    const { runtime } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'safe answer' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'pass')],
    });
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe('safe answer');
  });

  it('refuses the output when the contract fails, and says why', async () => {
    const { runtime, of } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'leaked secret' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'fail')],
    });
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(PersonaContractError);
      const error = result.error as PersonaContractError;
      expect(error.contract).toBe('clean');
      expect(error.verifier).toBe('demo.clean');
      expect(error.attempts).toBe(1);
      // The rejected output never travels in the error.
      expect(error.message).not.toContain('leaked secret');
      expect(error.summary).toBe('forbidden content');
    }

    // Fail closed: nothing was emitted as a response.
    expect(of('persona:response')).toEqual([]);
    expect(of('persona:contract-failed')).toHaveLength(1);
  });

  it('never writes a rejected generation to memory', async () => {
    const { runtime } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'leaked secret' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'fail')],
    });
    runtime.activate('Guarded');
    await runtime.send('Guarded', 'hello');

    const memory = runtime.getPersona('Guarded')!.getState().memory.shortTerm;
    expect(memory.map((m) => m.content)).toEqual(['hello']);
  });

  it('counts the tokens of a rejected generation', async () => {
    const { runtime } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'leaked secret' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'fail')],
    });
    runtime.activate('Guarded');
    await runtime.send('Guarded', 'hello');

    // Accounting that hid rejected work would understate what the persona costs.
    expect(
      runtime.getPersona('Guarded')!.getState().stats.tokensUsed
    ).toBeGreaterThan(0);
  });
});

describe('workflow step — the second path', () => {
  const source = `${CONTRACTED}
workflow W {
  steps: Guarded
}
`;

  it('fails the run when the contract fails', async () => {
    const { runtime } = build(source, {
      script: { Guarded: [{ content: 'leaked secret' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'fail')],
    });

    const executor = new WorkflowExecutor({});
    const personas = new Map(
      runtime.getAllPersonas().map((p) => [p.getState().name, p])
    );
    const result = await executor.execute(
      runtime.getWorkflow('W')!,
      'task',
      personas,
      new Map(),
      {}
    );

    expect(result.ok).toBe(false);
    expect(executor.getState()!.status).toBe('failed');
  });

  it('completes the run when the contract passes', async () => {
    const { runtime } = build(source, {
      script: { Guarded: [{ content: 'safe' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'pass')],
    });

    const executor = new WorkflowExecutor({});
    const personas = new Map(
      runtime.getAllPersonas().map((p) => [p.getState().name, p])
    );
    const result = await executor.execute(
      runtime.getWorkflow('W')!,
      'task',
      personas,
      new Map(),
      {}
    );

    expect(result.ok).toBe(true);
  });
});

describe('team member — the third path', () => {
  const source = `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.clean" }
}
persona Plain { intent: "answer" }

team T {
  members: [Guarded, Plain]
  merge: append
  quorum: 2/2
}
`;

  it('drops the offending member and fails the quorum', async () => {
    const { runtime, of } = build(source, {
      script: {
        Guarded: [{ content: 'leaked secret' }],
        Plain: [{ content: 'fine' }],
      },
      verifiers: [
        subjectVerifier('demo.clean', (s) =>
          s.includes('leaked') ? 'fail' : 'pass'
        ),
      ],
    });
    runtime.activate('Guarded');
    runtime.activate('Plain');

    const result = await runtime.sendToTeam('T', 'hello');

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/Quorum not met/);

    // The member failure is reported as a contract violation, never as a
    // provider failure: a consumer can tell the two apart.
    const failures = of('team:member-failed');
    expect(failures.map((e) => [e.member, e.errorCode, e.willRetry])).toEqual([
      ['Guarded', 'PERSONA_CONTRACT', false],
    ]);
  });

  it('never merges the output of a member that failed its contract', async () => {
    const source2 = source.replace('quorum: 2/2', 'quorum: 1/2');
    const { runtime } = build(source2, {
      script: {
        Guarded: [{ content: 'leaked secret' }],
        Plain: [{ content: 'fine' }],
      },
      verifiers: [
        subjectVerifier('demo.clean', (s) =>
          s.includes('leaked') ? 'fail' : 'pass'
        ),
      ],
    });
    runtime.activate('Guarded');
    runtime.activate('Plain');

    const result = await runtime.sendToTeam('T', 'hello');

    if (!result.ok) throw result.error;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toContain('fine');
      expect(result.value.content).not.toContain('leaked secret');
    }
  });
});

describe('a declared quorum reaches the runtime', () => {
  // Found while proving ADR-005 D4: `Runtime.load` never read
  // `TeamQuorumDeclaration`, so every team silently required all its members
  // and `quorum: 1/2` changed nothing. These guard the wiring.
  const team = (quorum: string) => `
persona A { intent: "a" }
persona B { intent: "b" }
team T {
  members: [A, B]
  merge: append
  quorum: ${quorum}
}
`;

  it('carries the declared value instead of defaulting to every member', () => {
    const { runtime } = build(team('1/2'));
    expect(runtime.getTeam('T')!.getState().config.quorum).toEqual({
      required: 1,
      total: 2,
    });
  });

  it('leaves the quorum null when none is declared, requiring everyone', () => {
    const { runtime } = build(`
persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] }
`);
    expect(runtime.getTeam('T')!.getState().config.quorum).toBeNull();
  });

  it('refuses a quorum no member count can satisfy', () => {
    expect(() => build(team('3/3'))).toThrow(WorkflowConfigurationError);
  });
});

describe('a persona without a contract is untouched (ADR-005 driver 3)', () => {
  it('runs no verifier at all', async () => {
    const verifier = subjectVerifier('demo.clean', () => 'fail');
    const { runtime } = build('persona Plain { intent: "answer" }', {
      script: { Plain: [{ content: 'anything' }] },
      verifiers: [verifier],
    });
    runtime.activate('Plain');

    const result = await runtime.send('Plain', 'hello');

    expect(result.ok).toBe(true);
    expect(verifier.subjects).toEqual([]);
  });
});

describe('on_violation: regenerate (ADR-005 D4b)', () => {
  const source = (policy: string) => `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.clean" }
  on_violation: ${policy}
}
`;

  it('re-samples until the contract passes, and verifies each sample', async () => {
    const verifier = subjectVerifier('demo.clean', (s) =>
      s === 'good' ? 'pass' : 'fail'
    );
    const { runtime, of } = build(source('regenerate(2)'), {
      script: {
        Guarded: [{ content: 'bad' }, { content: 'good' }],
      },
      verifiers: [verifier],
    });
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe('good');
    expect(verifier.subjects).toEqual(['bad', 'good']);

    // The rejected attempt is announced, so the violation rate stays visible.
    const failures = of('persona:contract-failed');
    expect(
      failures.map((e) => [e.attempt, e.maxAttempts, e.willRegenerate])
    ).toEqual([[1, 3, true]]);
  });

  it('gives up at the declared bound and never exceeds it', async () => {
    const verifier = subjectVerifier('demo.clean', () => 'fail');
    const { runtime, of } = build(source('regenerate(1)'), {
      script: {
        Guarded: [{ content: 'a' }, { content: 'b' }, { content: 'c' }],
      },
      verifiers: [verifier],
    });
    runtime.activate('Guarded');

    const result = await runtime.send('Guarded', 'hello');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result.error as PersonaContractError).attempts).toBe(2);
    }
    // `regenerate(1)` means one extra sample: two generations, not three.
    expect(verifier.subjects).toEqual(['a', 'b']);
    expect(of('persona:contract-failed').map((e) => e.willRegenerate)).toEqual([
      true,
      false,
    ]);
  });

  it('defaults to fail: a persona without the policy re-samples nothing', async () => {
    const verifier = subjectVerifier('demo.clean', () => 'fail');
    const { runtime } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'a' }, { content: 'b' }] },
      verifiers: [verifier],
    });
    runtime.activate('Guarded');

    await runtime.send('Guarded', 'hello');
    expect(verifier.subjects).toEqual(['a']);
  });
});

describe('failure classification (ADR-005 D4)', () => {
  const error = new PersonaContractError(
    'P',
    'clean',
    'demo.clean',
    'fail',
    'summary',
    null,
    1
  );

  it('is never retried by the transient-fault machinery', () => {
    expect(isRetryable(error)).toBe(false);
  });

  it('is never recovered by a fallback persona', () => {
    expect(isFallbackEligible(error)).toBe(false);
  });

  it('can be escalated to a diagnosis persona', () => {
    expect(isEscalatable(error)).toBe(true);
  });

  it('is classified as its own code, not as a provider failure', () => {
    expect(error.code).toBe('PERSONA_CONTRACT');
  });
});

describe('streaming under contract (ADR-005 D3)', () => {
  it('buffers, enforces the contract, and announces the mode', async () => {
    const { runtime, of } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'safe answer' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'pass')],
    });
    runtime.activate('Guarded');
    const persona = runtime.getPersona('Guarded')!;

    const chunks: string[] = [];
    const stream = persona.processStream({
      id: 'm1',
      from: null,
      to: 'Guarded',
      content: 'hello',
      metadata: {},
      timestamp: new Date(),
    });
    for (
      let next = await stream.next();
      next.done !== true;
      next = await stream.next()
    ) {
      chunks.push(next.value.chunk);
      if (next.value.done) break;
    }

    expect(chunks).toEqual(['safe answer']);
    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['buffered', 'contract'],
    ]);
  });

  it('yields nothing at all when the contract fails', async () => {
    const { runtime, of } = build(CONTRACTED, {
      script: { Guarded: [{ content: 'leaked secret' }] },
      verifiers: [subjectVerifier('demo.clean', () => 'fail')],
    });
    runtime.activate('Guarded');
    const persona = runtime.getPersona('Guarded')!;

    const stream = persona.processStream({
      id: 'm1',
      from: null,
      to: 'Guarded',
      content: 'hello',
      metadata: {},
      timestamp: new Date(),
    });

    await expect(stream.next()).rejects.toBeInstanceOf(PersonaContractError);
    expect(of('persona:response')).toEqual([]);
  });

  it('announces the incremental mode when nothing forces buffering', async () => {
    const { runtime, of } = build('persona Plain { intent: "answer" }', {
      script: { Plain: [{ content: 'streamed' }] },
    });
    runtime.activate('Plain');
    const persona = runtime.getPersona('Plain')!;

    const stream = persona.processStream({
      id: 'm1',
      from: null,
      to: 'Plain',
      content: 'hello',
      metadata: {},
      timestamp: new Date(),
    });
    for (
      let next = await stream.next();
      next.done !== true;
      next = await stream.next()
    ) {
      if (next.value.done) break;
    }

    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['incremental', 'streaming'],
    ]);
  });
});

/**
 * A provider that really streams: `ScriptedProvider` yields the whole answer
 * as one chunk, which would make every hold-back assertion below pass without
 * exercising the window at all.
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
    private readonly size = 3
  ) {}

  generateResponse(): Promise<GenerationResponse> {
    return Promise.resolve({
      content: this.content,
      finishReason: 'stop' as const,
      usage: {
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
      },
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
              usage: {
                promptTokens: 1,
                completionTokens: 1,
                totalTokens: 2,
              },
            }
          : {}),
      };
    }
  }

  countTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }
}

/** A prefix-decidable verifier: fails as soon as `needle` appears. */
function prefixVerifier(
  id: string,
  needle: string,
  holdBackChars: number
): Verifier & { subjects: string[] } {
  const subjects: string[] = [];
  return {
    id,
    subjects,
    streaming: { holdBackChars },
    run(context) {
      subjects.push(context.subject);
      return Promise.resolve(
        context.subject.includes(needle)
          ? { status: 'fail', summary: 'forbidden token' }
          : { status: 'pass', summary: 'ok' }
      );
    },
  };
}

const streamOf = (runtime: ReturnType<typeof build>['runtime'], name: string) =>
  runtime.getPersona(name)!.processStream({
    id: 'm1',
    from: null,
    to: name,
    content: 'hello',
    metadata: {},
    timestamp: new Date(),
  });

async function drain(stream: ReturnType<typeof streamOf>) {
  const chunks: string[] = [];
  for (
    let next = await stream.next();
    next.done !== true;
    next = await stream.next()
  ) {
    chunks.push(next.value.chunk);
    if (next.value.done) break;
  }
  return chunks;
}

describe('incremental streaming under contract (ADR-005 D3)', () => {
  const source = (policy = '') => `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.prefix" }
${policy}
}
`;

  it('streams incrementally when every verifier decides on a prefix', async () => {
    const { runtime, of } = build(source(), {
      provider: new ChunkedProvider('hello world, all fine here'),
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
    });
    runtime.activate('Guarded');

    const chunks = await drain(streamOf(runtime, 'Guarded'));

    expect(chunks.join('')).toBe('hello world, all fine here');
    // Really incremental: more than the single chunk a buffered stream yields.
    expect(chunks.length).toBeGreaterThan(1);
    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['incremental', 'contract'],
    ]);
    expect(of('persona:stream-mode')[0].holdBackChars).toBe(4);
  });

  it('never releases the bytes carrying a violation', async () => {
    const { runtime, of } = build(source(), {
      provider: new ChunkedProvider(
        'a long clean opening that streams first, then BAD, then a tail'
      ),
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
    });
    runtime.activate('Guarded');

    const stream = streamOf(runtime, 'Guarded');
    const released: string[] = [];
    await expect(
      (async () => {
        for (
          let next = await stream.next();
          next.done !== true;
          next = await stream.next()
        ) {
          released.push(next.value.chunk);
          if (next.value.done) break;
        }
      })()
    ).rejects.toBeInstanceOf(PersonaContractError);

    // Discriminating on both sides: the stream had really begun delivering
    // before the violation appeared, and the violating bytes still never left.
    expect(released.length).toBeGreaterThan(1);
    expect(released.join('')).toContain('a long clean opening');
    expect(released.join('')).not.toContain('BAD');
    expect(of('persona:response')).toEqual([]);
    expect(of('persona:contract-failed')).toHaveLength(1);
  });

  it('holds back the window even when the output ends clean', async () => {
    // The tail withheld during the stream must still be delivered once the
    // complete output is verified, or the caller silently loses characters.
    const { runtime } = build(source(), {
      provider: new ChunkedProvider('abcdefghijklmnop'),
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 6)],
    });
    runtime.activate('Guarded');

    expect((await drain(streamOf(runtime, 'Guarded'))).join('')).toBe(
      'abcdefghijklmnop'
    );
  });

  it('a contract violation stays a contract failure, not a provider failure', async () => {
    const { runtime } = build(source(), {
      provider: new ChunkedProvider('BAD'),
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
    });
    runtime.activate('Guarded');

    await expect(drain(streamOf(runtime, 'Guarded'))).rejects.toSatisfy(
      (e: unknown) => e instanceof PersonaContractError
    );
  });

  it('buffers instead when a verifier needs the whole output', async () => {
    const { runtime, of } = build(source(), {
      script: { Guarded: [{ content: 'fine' }] },
      verifiers: [subjectVerifier('demo.prefix', () => 'pass')],
    });
    runtime.activate('Guarded');

    await drain(streamOf(runtime, 'Guarded'));
    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['buffered', 'contract'],
    ]);
  });

  it('buffers when a regeneration policy is declared, so the policy still works', async () => {
    // An incremental stream cannot withdraw bytes, so it would silently
    // disable `regenerate`.
    const { runtime, of } = build(source('  on_violation: regenerate(1)'), {
      script: { Guarded: [{ content: 'fine' }] },
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
    });
    runtime.activate('Guarded');

    await drain(streamOf(runtime, 'Guarded'));
    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['buffered', 'regenerate'],
    ]);
  });

  it('buffers on demand with on_stream: buffer', async () => {
    const { runtime, of } = build(source('  on_stream: buffer'), {
      script: { Guarded: [{ content: 'fine' }] },
      verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
    });
    runtime.activate('Guarded');

    await drain(streamOf(runtime, 'Guarded'));
    expect(of('persona:stream-mode').map((e) => [e.mode, e.reason])).toEqual([
      ['buffered', 'declared'],
    ]);
  });
});

describe('on_stream: refuse (ADR-005 D3)', () => {
  it('fails rather than buffering when the contract cannot stream', async () => {
    const { runtime } = build(
      `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.clean" }
  on_stream: refuse
}
`,
      {
        script: { Guarded: [{ content: 'fine' }] },
        verifiers: [subjectVerifier('demo.clean', () => 'pass')],
      }
    );
    runtime.activate('Guarded');

    await expect(drain(streamOf(runtime, 'Guarded'))).rejects.toThrow(
      /declares on_stream: refuse and cannot stream incrementally \(contract\)/
    );
  });

  it('still streams when the contract is prefix-decidable', async () => {
    const { runtime, of } = build(
      `
persona Guarded {
  intent: "answer"
  verify { clean: "demo.prefix" }
  on_stream: refuse
}
`,
      {
        script: { Guarded: [{ content: 'all fine' }] },
        verifiers: [prefixVerifier('demo.prefix', 'BAD', 4)],
      }
    );
    runtime.activate('Guarded');

    expect((await drain(streamOf(runtime, 'Guarded'))).join('')).toBe(
      'all fine'
    );
    expect(of('persona:stream-mode')[0].mode).toBe('incremental');
  });
});

describe('team conflict order (wired with its consumer)', () => {
  // `conflict: A > B` was inert at both ends: never extracted by
  // `Runtime.load`, never read by `TeamInstance`. Wiring the declaration
  // alone would have produced another inert field, so the selecting merges
  // consult it and `TeamStats.conflictsResolved` — a stat the MCP server
  // reports and nothing ever incremented — now counts.
  const team = (merge: string, conflict = 'conflict: B > A') => `
persona A { intent: "a" }
persona B { intent: "b" }
team T {
  members: [A, B]
  merge: ${merge}
  ${conflict}
}
`;

  const equallyConfident = {
    A: [{ content: 'from A' }],
    B: [{ content: 'from B' }],
  };
  // `majority` ranks on confidence (ADR-052): a scripted provider declares no
  // estimate, so the tie is made explicit — every answer carries 0.5.
  const equallyConfidentProvider = () =>
    new ScriptedProvider({ script: equallyConfident, confidenceEstimate: 0.5 });

  it('carries the declared order into the team config', () => {
    const { runtime } = build(team('primary'));
    expect(runtime.getTeam('T')!.getState().config.conflictOrder).toEqual([
      'B',
      'A',
    ]);
  });

  it('decides who stands in when the primary member drops out', async () => {
    // `merge: primary` consults the order only when the primary is absent —
    // here because its contract failed — instead of falling back to the
    // arbitrary arrival order.
    const { runtime } = build(
      `
persona A { intent: "a" verify { clean: "demo.clean" } }
persona B { intent: "b" }
persona C { intent: "c" }
team T {
  members: [A, B, C]
  merge: primary
  quorum: 2/3
  conflict: C > B > A
}
`,
      {
        script: {
          A: [{ content: 'from A' }],
          B: [{ content: 'from B' }],
          C: [{ content: 'from C' }],
        },
        verifiers: [subjectVerifier('demo.clean', () => 'fail')],
      }
    );
    for (const name of ['A', 'B', 'C']) runtime.activate(name);

    const result = await runtime.sendToTeam('T', 'hello');
    if (!result.ok) throw result.error;
    expect(result.value.content).toBe('from C');
  });

  it('defers to the declared primary rather than the first member listed', async () => {
    // `primary: B` was computed by the loader and thrown away, so the team
    // deferred to whichever member came first.
    const { runtime } = build(
      `
persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] primary: B merge: primary }
`,
      { script: equallyConfident }
    );
    runtime.activate('A');
    runtime.activate('B');

    const result = await runtime.sendToTeam('T', 'hello');
    if (!result.ok) throw result.error;
    expect(result.value.content).toBe('from B');
  });

  it('breaks a confidence tie in majority', async () => {
    const { runtime } = build(team('majority'), {
      provider: equallyConfidentProvider(),
    });
    runtime.activate('A');
    runtime.activate('B');

    const result = await runtime.sendToTeam('T', 'hello');
    if (!result.ok) throw result.error;
    expect(result.value.content).toBe('from B');
  });

  it('counts a resolved conflict in the team stats', async () => {
    const { runtime } = build(team('majority'), {
      provider: equallyConfidentProvider(),
    });
    runtime.activate('A');
    runtime.activate('B');
    await runtime.sendToTeam('T', 'hello');

    expect(runtime.getTeam('T')!.getState().stats.conflictsResolved).toBe(1);
  });

  it('counts nothing when the order agrees with arrival order', async () => {
    const { runtime } = build(team('majority', 'conflict: A > B'), {
      provider: equallyConfidentProvider(),
    });
    runtime.activate('A');
    runtime.activate('B');

    const result = await runtime.sendToTeam('T', 'hello');
    if (!result.ok) throw result.error;
    expect(result.value.content).toBe('from A');
    expect(runtime.getTeam('T')!.getState().stats.conflictsResolved).toBe(0);
  });

  it('keeps arrival order when no conflict is declared', async () => {
    const { runtime } = build(
      `
persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B] merge: majority }
`,
      { provider: equallyConfidentProvider() }
    );
    runtime.activate('A');
    runtime.activate('B');

    const result = await runtime.sendToTeam('T', 'hello');
    if (!result.ok) throw result.error;
    expect(result.value.content).toBe('from A');
  });
});
