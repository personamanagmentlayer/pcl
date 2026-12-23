/**
 * A provider is never asked for a model that is not its own.
 *
 * The defect these tests close was measured, not theorised. A persona
 * declaring `tier: fast` and `providers { … route: cost }` compiled with **zero
 * diagnostics**, the route picked the cheaper source, and that source received
 * the *other* vendor's model id — the tier won the model while the block won
 * the provider. The vendor answered with an unknown model three layers down.
 *
 * Three guards now stand, and each is tested for being load-bearing:
 *   1. the file does not compile (`E_SEMANTIC_046`);
 *   2. a declared chain or route carries no tier model, so each source uses its
 *      own default;
 *   3. whatever the origin of a model id, a provider that does not own it is
 *      never called (`ModelNotOwnedError`).
 *
 * Guard 3 is the invariant and the other two are its reachable causes: the
 * fix is not "stop the one path we found" but "a foreign model id cannot be
 * assembled into a request at all".
 */

import { describe, expect, it } from 'vitest';

import { analyze } from '../../src/semantic';
import { createRuntime } from '../../src/runtime';
import {
  intersectModelNamespace,
  ModelNotOwnedError,
  modelsNamed,
  providerOwnsModel,
  type AIProvider,
  type GenerationChunk,
  type GenerationRequest,
  type GenerationResponse,
  type ProviderCapabilities,
} from '../../src/runtime/providers';
import {
  isEscalatable,
  isFallbackEligible,
  isRetryable,
  ProviderInvocationError,
  WorkflowConfigurationError,
} from '../../src/runtime/workflow/errors';
import {
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

// ═══════════════════════════════════════════════════════════════════════════════
//                                   FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

/** Records every model id it is asked for, so "never called" is checkable. */
class Recorder implements AIProvider {
  readonly seen: (string | undefined)[] = [];
  readonly capabilities: ProviderCapabilities;

  constructor(
    readonly name: string,
    namespace: ProviderCapabilities['modelNamespace']
  ) {
    this.capabilities = {
      streaming: true,
      toolCalling: false,
      vision: false,
      maxTokens: 4_096,
      maxContextWindow: 100_000,
      models: [],
      modelNamespace: namespace,
    };
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.seen.push(request.model);
    return {
      content: 'ok',
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      metadata: { provider: this.name, model: request.model },
    };
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    this.seen.push(request.model);
    yield { content: 'ok', done: true, finishReason: 'stop' };
  }

  countTokens(text: string): number {
    return text.length;
  }
}

const anthropicLike = (): Recorder =>
  new Recorder('anthropic', modelsNamed('Anthropic ids (claude-*)', 'claude-'));
const openaiLike = (): Recorder =>
  new Recorder('openai', modelsNamed('OpenAI ids (gpt-*)', 'gpt-'));

/**
 * The program, parsed and **not** analyzed.
 *
 * For the runtime guards whose compile-time twin makes them unreachable from a
 * valid file: the runtime must hold on its own, because a `Runtime` can be
 * handed an AST the analyzer never saw.
 */
function parseOnly(source: string) {
  const parsed = parseSourceAnalysed(source, { file: 'ownership.pcl' });
  if (!parsed.ok) throw new Error('parseSource is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

function compile(source: string) {
  const parsed = parseSourceAnalysed(source, { file: 'ownership.pcl' });
  if (!parsed.ok) throw new Error('parseSource is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze is expected to return Ok');
  return {
    program: parsed.value.program,
    codes: analysis.value.errors.map((error) => error.code),
    messages: analysis.value.errors.map((error) => error.message),
  };
}

const METRICS = new Map([
  ['anthropic', { costPer1M: 5 }],
  ['openai', { costPer1M: 0.6 }],
]);

// ═══════════════════════════════════════════════════════════════════════════════
//                        GUARD 1 — THE FILE DOES NOT COMPILE
// ═══════════════════════════════════════════════════════════════════════════════

describe('a persona may not declare both tier and providers { }', () => {
  it('refuses the combination that used to compile silently', () => {
    const { codes, messages } = compile(`
persona Routed {
  intent: "probe"
  tier: fast
  providers { anthropic  openai  route: cost }
}
`);

    expect(codes).toEqual(['E_SEMANTIC_046']);
    expect(messages[0]).toContain('both tier and providers');
  });

  it('refuses a chain just as it refuses a route', () => {
    const { codes } = compile(`
persona Chained {
  intent: "probe"
  tier: deep
  providers { anthropic  openai  order: sequential }
}
`);

    expect(codes).toEqual(['E_SEMANTIC_046']);
  });

  it('refuses an inherited tier under a declared block', () => {
    // The check reads the **effective** persona: a parent can supply the half
    // that conflicts, and a check on the child's own members would miss it.
    const { codes } = compile(`
persona Parent { intent: "p"  tier: fast }
persona Child extends Parent {
  intent: "c"
  providers { anthropic  openai  route: cost }
}
`);

    expect(codes).toEqual(['E_SEMANTIC_046']);
  });

  it('refuses an inherited block under a declared tier', () => {
    const { codes } = compile(`
persona Parent {
  intent: "p"
  providers { anthropic  openai  route: cost }
}
persona Child extends Parent { intent: "c"  tier: fast }
`);

    expect(codes).toEqual(['E_SEMANTIC_046']);
  });

  it('accepts either one alone', () => {
    expect(compile(`persona A { intent: "a"  tier: fast }`).codes).toEqual([]);
    expect(
      compile(
        `persona B { intent: "b"  providers { anthropic  openai  route: cost } }`
      ).codes
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            GUARD 2 — A DECLARED BLOCK CARRIES NO TIER MODEL
// ═══════════════════════════════════════════════════════════════════════════════

describe('a declared providers block leaves the model to each source', () => {
  itByHost(
    'sends no tier model when a route wins the provider, analyzer or not',
    async () => {
      // Loaded **without** `analyze`, and that is the whole point of the test.
      //
      // `E_SEMANTIC_046` makes this combination unwritable in a file that
      // compiles, so the runtime guard is only reachable the way the code comment
      // claims: an AST that never went through the analyzer — a document loader,
      // a host assembling one, this test. A guard whose only test went through
      // `pcl check` would be a guard nothing exercises, which is how
      // `E_SEMANTIC_033` came to be true at compile time and false at hot swap.
      const program = parseOnly(`
persona Routed {
  intent: "probe"
  tier: fast
  providers { anthropic  openai  route: cost }
}
workflow W { steps: Routed }
`);
      const anthropic = anthropicLike();
      const openai = openaiLike();
      const runtime = createRuntime({
        providers: new Map<string, AIProvider>([
          ['anthropic', anthropic],
          ['openai', openai],
        ]),
        providerMetrics: METRICS,
        tierModels: { fast: { model: 'claude-haiku-4-5' } },
      });
      runtime.setDefaultProvider(anthropic);
      runtime.load(program, hostVouched());

      const result = await runtime.runWorkflow('W', 'hi', {});

      expect(result.ok).toBe(true);
      // The cheaper source answered, and it was asked for no model at all.
      expect(openai.seen).toEqual([undefined]);
      expect(anthropic.seen).toEqual([]);
    }
  );

  it('still applies the tier model when the tier won the provider', async () => {
    // The other half of the invariant: the pairing is intact here, so dropping
    // the model would be a different silent degradation.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const anthropic = anthropicLike();
    const runtime = createRuntime({
      tierModels: { fast: { model: 'claude-haiku-4-5' } },
    });
    runtime.setDefaultProvider(anthropic);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(true);
    expect(anthropic.seen).toEqual(['claude-haiku-4-5']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   GUARD 3 — THE INVARIANT, WHATEVER THE ORIGIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('a provider is never called with a model it does not own', () => {
  it('refuses before the call when the host pairs a foreign model', async () => {
    // No `providers { }` here at all: the host mapped a tier to an OpenAI model
    // while its default provider is Anthropic. Nothing in the file is wrong,
    // and the call must still not happen.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const anthropic = anthropicLike();
    const runtime = createRuntime({
      tierModels: { fast: { model: 'gpt-4o-mini' } },
    });
    runtime.setDefaultProvider(anthropic);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    // Refused *before* the provider: the proof is that it saw nothing.
    expect(anthropic.seen).toEqual([]);
    if (!result.ok) {
      expect(result.error.message).toContain('gpt-4o-mini');
      expect(result.error.message).toContain('claude-');
    }
  });

  it('refuses on the streaming path too, and is not reclassified', async () => {
    // The streaming path is the one that could have turned this refusal into a
    // retry budget, and it is the reason the error's base class matters.
    //
    // `processStream` calls `buildRequest` **inside** its try, and that catch
    // rethrows a `WorkflowError` unwrapped while wrapping anything else in
    // `ProviderInvocationError` — which is retryable, escalatable AND
    // fallback-eligible. With a plain `Error` base, a step with `retry:` or a
    // declared `fallback` would have replayed the same wrong pair, or answered
    // from a persona the file did not choose for that step. The buffered path
    // builds its request outside the try and was never exposed.
    //
    // So this test pins the end-to-end streaming behaviour, not only the class:
    // reverting the base class must fail a test that actually streams.
    const { program } = compile(`
persona Streamed {
  intent: "probe"
  tier: fast
}
workflow W { steps: Streamed }
`);
    const anthropic = anthropicLike();
    const runtime = createRuntime({
      tierModels: { fast: { model: 'gpt-4o-mini' } },
    });
    runtime.setDefaultProvider(anthropic);
    runtime.load(program);

    const streamed = runtime.getPersona('Streamed');
    // Asserted, not assumed: a fixture that silently stopped loading would
    // make this test pass by never reaching the guard it exists to check.
    expect(streamed).toBeDefined();

    const stream = streamed!.processStream({
      id: 'm1',
      from: 'test',
      to: 'Streamed',
      content: 'hello',
      metadata: {},
      timestamp: new Date(),
    });

    // Captured once: a generator that has thrown is finished, so a second
    // `next()` resolves with `done` instead of rejecting again.
    let thrown: unknown;
    try {
      await stream.next();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ModelNotOwnedError);
    // Not wrapped as a provider failure, which is what would have made a
    // declared `retry:` or `fallback:` eligible to act on it.
    expect(thrown).not.toBeInstanceOf(ProviderInvocationError);
    expect(isRetryable(thrown)).toBe(false);
    expect(isFallbackEligible(thrown)).toBe(false);
    // And nothing was streamed: refused before the request left the process.
    expect(anthropic.seen).toEqual([]);
  });

  it('is classified as a configuration failure, so no policy replays it', () => {
    // The mismatch is a function of the configuration: identical on every
    // attempt. Retrying it would replay the same wrong pair, and a `fallback`
    // after it would answer from a persona the file did not choose for this
    // step. `isRetryable` is an allowlist, so the exclusion holds either way —
    // what the class buys is a **named** failure in the run record instead of
    // `UNCLASSIFIED`, which the taxonomy header says cannot happen.
    const error = new ModelNotOwnedError(
      'anthropic',
      'gpt-4o-mini',
      'Anthropic ids (claude-*)',
      'probe'
    );

    expect(error).toBeInstanceOf(WorkflowConfigurationError);
    expect(error.code).toBe('WORKFLOW_CONFIGURATION');
    expect(isRetryable(error)).toBe(false);
    expect(isEscalatable(error)).toBe(false);
    expect(isFallbackEligible(error)).toBe(false);
  });

  it('names the provider, the model and the scheme', () => {
    const anthropic = anthropicLike();

    expect(() =>
      createRuntime().load(compile(`persona P { intent: "p" }`).program)
    ).not.toThrow();

    const error = new ModelNotOwnedError(
      anthropic.name,
      'gpt-4o-mini',
      'Anthropic ids (claude-*)',
      'Persona "P" would have sent it.'
    );

    expect(error.provider).toBe('anthropic');
    expect(error.model).toBe('gpt-4o-mini');
    expect(error.message).toContain('Anthropic ids (claude-*)');
  });

  it('is load-bearing: without the namespace the foreign model goes through', async () => {
    // The mutation that proves the guard. A provider declaring no namespace is
    // unchecked **by design** — a host's own `AIProvider` keeps working — and
    // this test pins that documented hole so it stays a decision rather than
    // becoming a surprise.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const unchecked = new Recorder('custom', undefined);
    const runtime = createRuntime({
      tierModels: { fast: { model: 'gpt-4o-mini' } },
    });
    runtime.setDefaultProvider(unchecked);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(true);
    expect(unchecked.seen).toEqual(['gpt-4o-mini']);
  });

  it('refuses a provider that cannot judge, when the host demands it', async () => {
    // The hole above is honest but it was **unobservable**: a host could not
    // tell whether it had the protection, and could not demand it. It mattered
    // most for `ProviderAdapter`, which declares itself unconstrained for every
    // provider of the deprecated layer — a host routing through it lost the
    // guarantee without ever opting out. `requireModelOwnership` is the same
    // shape as `requireSignatures`: off by default, no guarantee by default,
    // and a host that turns it on gets it from every provider or a refusal
    // naming the one that could not answer.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const unchecked = new Recorder('custom', undefined);
    const runtime = createRuntime({
      tierModels: { fast: { model: 'gpt-4o-mini' } },
      requireModelOwnership: true,
    });
    runtime.setDefaultProvider(unchecked);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    expect(unchecked.seen).toEqual([]);
    if (!result.ok) {
      expect(result.error.message).toContain('no declared namespace');
      expect(result.error.message).toContain('requireModelOwnership');
    }
  });

  it('refuses an unconstrained provider too, and names why it could not judge', async () => {
    // `unconstrained` is a provider saying "my ids are arbitrary", which under
    // this flag is exactly as unacceptable as declaring nothing: the refusal
    // carries the provider's own stated reason so the host can see whether it
    // is a provider it should still be using.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const local = new Recorder('ollama', {
      kind: 'unconstrained',
      why: 'a local tag the operator chooses',
    });
    const runtime = createRuntime({
      tierModels: { fast: { model: 'gpt-4o-mini' } },
      requireModelOwnership: true,
    });
    runtime.setDefaultProvider(local);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    expect(local.seen).toEqual([]);
    if (!result.ok) {
      expect(result.error.message).toContain(
        'a local tag the operator chooses'
      );
    }
  });

  it('leaves a provider that can judge alone when the flag is on', async () => {
    // The flag must not become a blanket refusal: a declared namespace that
    // owns the model is still a pass, or turning the guarantee on would mean
    // turning the runtime off.
    const { program } = compile(`
persona Tiered { intent: "probe"  tier: fast }
workflow W { steps: Tiered }
`);
    const anthropic = anthropicLike();
    const runtime = createRuntime({
      tierModels: { fast: { model: 'claude-haiku-4-5' } },
      requireModelOwnership: true,
    });
    runtime.setDefaultProvider(anthropic);
    runtime.load(program);

    const result = await runtime.runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(true);
    expect(anthropic.seen).toEqual(['claude-haiku-4-5']);
  });

  it('treats an unconstrained namespace as unchecked, not as a refusal', () => {
    const local = new Recorder('ollama', {
      kind: 'unconstrained',
      why: 'a local tag the operator chooses',
    });

    expect(providerOwnsModel(local, 'anything-at-all')).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          NAMESPACE COMPOSITION
// ═══════════════════════════════════════════════════════════════════════════════

describe('the namespace of a provider built from others', () => {
  it('owns nothing when its members are two different vendors', () => {
    const namespace = intersectModelNamespace([anthropicLike(), openaiLike()]);

    expect(namespace.kind).toBe('owned');
    if (namespace.kind !== 'owned') return;
    expect(namespace.owns('claude-haiku-4-5')).toBe(false);
    expect(namespace.owns('gpt-4o-mini')).toBe(false);
  });

  it('keeps the namespace when every member is the same vendor', () => {
    const namespace = intersectModelNamespace([
      anthropicLike(),
      anthropicLike(),
    ]);

    expect(namespace.kind).toBe('owned');
    if (namespace.kind !== 'owned') return;
    expect(namespace.owns('claude-haiku-4-5')).toBe(true);
    expect(namespace.owns('gpt-4o-mini')).toBe(false);
  });

  it('does not let a member that cannot judge veto the others', () => {
    // An unconstrained member carries no evidence either way. Inventing a
    // refusal from no evidence would break a vendor-plus-local-mirror chain.
    const namespace = intersectModelNamespace([
      anthropicLike(),
      new Recorder('ollama', {
        kind: 'unconstrained',
        why: 'a local tag',
      }),
    ]);

    expect(namespace.kind).toBe('owned');
    if (namespace.kind !== 'owned') return;
    expect(namespace.owns('claude-haiku-4-5')).toBe(true);
    expect(namespace.owns('gpt-4o-mini')).toBe(false);
  });

  it('is unconstrained only when no member can judge', () => {
    const namespace = intersectModelNamespace([
      new Recorder('a', undefined),
      new Recorder('b', { kind: 'unconstrained', why: 'arbitrary' }),
    ]);

    expect(namespace.kind).toBe('unconstrained');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   WHAT EVERY SHIPPED PROVIDER DECLARES
// ═══════════════════════════════════════════════════════════════════════════════

describe('the model namespace of the shipped providers', () => {
  it('does not accept another vendor id', async () => {
    const { AnthropicProvider } =
      await import('../../src/runtime/providers/anthropic');
    const { OpenAIProvider } =
      await import('../../src/runtime/providers/openai');
    const anthropic = new AnthropicProvider({ apiKey: 'test-key-not-used' });
    const openai = new OpenAIProvider({ apiKey: 'test-key-not-used' });

    expect(providerOwnsModel(anthropic, 'claude-haiku-4-5')).toBe(true);
    expect(providerOwnsModel(anthropic, 'gpt-4o-mini')).toBe(false);
    expect(providerOwnsModel(openai, 'gpt-4o-mini')).toBe(true);
    expect(providerOwnsModel(openai, 'o3-mini')).toBe(true);
    expect(providerOwnsModel(openai, 'claude-haiku-4-5')).toBe(false);
  });

  it('accepts a current model the stale catalogue does not list', async () => {
    // The reason ownership is a scheme and not a list:
    // `capabilities.models` stops at `gpt-4-turbo-preview`.
    const { OpenAIProvider } =
      await import('../../src/runtime/providers/openai');
    const openai = new OpenAIProvider({ apiKey: 'test-key-not-used' });

    expect(openai.capabilities.models).not.toContain('gpt-4o-mini');
    expect(providerOwnsModel(openai, 'gpt-4o-mini')).toBe(true);
    expect(() => openai.setDefaultModel('gpt-4o-mini')).not.toThrow();
    expect(() => openai.setDefaultModel('claude-haiku-4-5')).toThrow(
      ModelNotOwnedError
    );
  });
});
