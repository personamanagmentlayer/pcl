/**
 * A refused model id must not become an answer.
 *
 * `ModelNotOwnedError` being a `WorkflowConfigurationError` rather than a
 * provider failure is not a cosmetic choice, and these tests are the
 * measurement that says so. Each one runs the **same file** against a provider
 * that does not declare a namespace — which is the world before the guard,
 * since an undeclared namespace is unchecked — and then against one that does.
 *
 * Measured on 2026-10-10, before the guard:
 *
 * | case                                   | result                       |
 * | -------------------------------------- | ---------------------------- |
 * | `retry: { count: 2 }`                  | run failed · 3 vendor calls  |
 * | same, plus a declared `fallback:`      | **run SUCCEEDED** · 4 calls  |
 * | id exists at the wrong vendor          | **run SUCCEEDED**, wrong model |
 *
 * The second line is the one that matters. A deterministic configuration error
 * was classified as a transient provider failure, so the retry budget replayed
 * the identical wrong pair twice, and then the `fallback` persona answered — a
 * misconfigured run returning a plausible, unmarked answer from a persona the
 * file did not choose for that step. Not a wrong answer: an *unattributed* one.
 *
 * The third line is why the guard cannot rely on the vendor rejecting an
 * unknown id. Anthropic and OpenAI name their own models, so a foreign id does
 * 404 there. An Azure **deployment** name and an Ollama **tag** are chosen by
 * the operator, so a local model tagged `gpt-4o-mini` answers with HTTP 200
 * from something else entirely — which is exactly why those two providers
 * declare themselves `unconstrained` and why `requireModelOwnership` exists.
 */

import { describe, expect, it } from 'vitest';

import { analyze } from '../../src/semantic';
import { createRuntime } from '../../src/runtime';
import {
  ModelNotOwnedError,
  modelsNamed,
  type AIProvider,
  type GenerationChunk,
  type GenerationRequest,
  type GenerationResponse,
  type ProviderCapabilities,
} from '../../src/runtime/providers';
import { parseSourceAnalysed } from '../helpers/analysed';

/**
 * A stand-in vendor that refuses an id it does not serve, as a real API does.
 *
 * `declaresNamespace: false` reproduces the pre-guard world exactly: an
 * undeclared namespace is unchecked, by design, so the request reaches the
 * vendor and comes back as an unknown-model error.
 */
class Vendor implements AIProvider {
  calls = 0;
  readonly capabilities: ProviderCapabilities;

  constructor(
    readonly name: string,
    private readonly serves: (model: string) => boolean,
    declaresNamespace: boolean
  ) {
    this.capabilities = {
      streaming: true,
      toolCalling: false,
      vision: false,
      maxTokens: 4_096,
      maxContextWindow: 100_000,
      models: [],
      ...(declaresNamespace
        ? {
            modelNamespace: modelsNamed(`${name} ids (claude-*)`, 'claude-'),
          }
        : {}),
    };
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.calls += 1;
    const model = request.model ?? '(provider default)';
    if (!this.serves(model)) {
      throw new Error(`404 model_not_found: ${model}`);
    }
    return {
      content: `answer from ${this.name}/${model}`,
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      metadata: { provider: this.name, model },
    };
  }

  async *streamResponse(): AsyncIterable<GenerationChunk> {
    yield { content: 'x', done: true, finishReason: 'stop' };
  }

  countTokens(text: string): number {
    return text.length;
  }
}

function load(source: string, vendor: Vendor, requireOwnership = false) {
  const parsed = parseSourceAnalysed(source, { file: 'policies.pcl' });
  if (!parsed.ok) throw new Error('parseSource is expected to return Ok');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze is expected to return Ok');
  expect(analysis.value.errors.map((error) => error.code)).toEqual([]);

  const runtime = createRuntime({
    tierModels: { fast: { model: 'gpt-4o-mini' } },
    requireModelOwnership: requireOwnership,
  });
  runtime.setDefaultProvider(vendor);
  runtime.load(parsed.value.program);
  return runtime;
}

const RETRYING = `
persona P { intent: "x"  tier: fast }
workflow W { retry: { count: 2, delay: 1ms }  steps: P }
`;

const WITH_FALLBACK = `
persona P { intent: "x"  tier: fast }
persona Safe { intent: "the last resort" }
workflow W { retry: { count: 2, delay: 1ms }  fallback: Safe  steps: P }
`;

describe('a retry policy must not replay a wrong model/provider pair', () => {
  it('spends the retry budget on it when the provider cannot judge', async () => {
    // The pre-guard baseline, kept so the cost of the old behaviour is a
    // measurement in the suite rather than a claim in a commit message.
    const vendor = new Vendor(
      'anthropic',
      (model) => model.startsWith('claude-'),
      false
    );

    const result = await load(RETRYING, vendor).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    // One attempt plus two retries, each replaying a pair that cannot succeed.
    expect(vendor.calls).toBe(3);
  });

  it('never reaches the vendor once the provider declares its namespace', async () => {
    const vendor = new Vendor(
      'anthropic',
      (model) => model.startsWith('claude-'),
      true
    );

    const result = await load(RETRYING, vendor).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeInstanceOf(ModelNotOwnedError);
    expect(vendor.calls).toBe(0);
  });
});

describe('a declared fallback must not answer for a misconfigured step', () => {
  it('SUCCEEDS with an unattributed answer when the provider cannot judge', async () => {
    // The finding this whole classification exists to prevent, measured.
    // The vendor accepts its own default model, so once `fallback: Safe` runs
    // without a pinned model the run completes — and reports success.
    const vendor = new Vendor(
      'anthropic',
      (model) => model.startsWith('claude-') || model === '(provider default)',
      false
    );

    const result = await load(WITH_FALLBACK, vendor).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(true);
    expect(String(result.ok ? result.value : '')).toContain('provider default');
    expect(vendor.calls).toBe(4);
  });

  it('fails closed once the provider declares its namespace', async () => {
    // `ModelNotOwnedError` is a `WorkflowConfigurationError`, so it is neither
    // retryable nor fallback-eligible: the run fails rather than answering from
    // somewhere the file did not choose.
    const vendor = new Vendor(
      'anthropic',
      (model) => model.startsWith('claude-') || model === '(provider default)',
      true
    );

    const result = await load(WITH_FALLBACK, vendor).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeInstanceOf(ModelNotOwnedError);
    expect(vendor.calls).toBe(0);
  });
});

describe('a provider whose model ids are arbitrary answers from the wrong model', () => {
  it('SUCCEEDS with the wrong model when nothing can judge the id', async () => {
    // An Ollama tag or an Azure deployment name is whatever the operator chose,
    // so a foreign id is not rejected — it resolves to something else. No error
    // anywhere: the run reports success and the answer came from another model
    // than the file declared.
    const local = new Vendor('ollama', () => true, false);

    const result = await load(
      `persona P { intent: "x"  tier: fast }\nworkflow W { steps: P }`,
      local
    ).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(true);
    expect(String(result.ok ? result.value : '')).toContain(
      'ollama/gpt-4o-mini'
    );
    expect(local.calls).toBe(1);
  });

  it('is refused when the host demands ownership', async () => {
    const local = new Vendor('ollama', () => true, false);

    const result = await load(
      `persona P { intent: "x"  tier: fast }\nworkflow W { steps: P }`,
      local,
      true
    ).runWorkflow('W', 'hi', {});

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeInstanceOf(ModelNotOwnedError);
    expect(local.calls).toBe(0);
  });
});
