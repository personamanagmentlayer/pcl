/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Scripted Provider
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A deterministic AI provider for evaluations and tests.
 *
 * - Responses are scripted per persona and per call rank, so a run's outcome
 *   does not depend on scheduling or on a shared counter.
 * - Every request is recorded (without its signal) for assertions.
 * - Token usage is derived from text length only (4 characters per token),
 *   and prompt caching of the system prompt is simulated: the first request
 *   with a given persona, model and system prompt writes the cache, later ones
 *   read it.
 * - An unscripted call fails loudly instead of inventing a response.
 *
 * @module @pcl/eval/scripted-provider
 */

import type {
  AIProvider,
  FinishReason,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
  TokenUsage,
  ToolCall,
} from '../runtime/providers';
import {
  confidenceFromLogprobs,
  MEAN_TOKEN_PROBABILITY,
  stampConfidence,
} from '../runtime/providers/confidence';
import { refuseImages } from '../runtime/providers/images';
import { RETRIEVED_SOURCE } from '../runtime/retrieval';

export interface ScriptedTurn {
  /** Response text. */
  readonly content?: string;
  /** When set, the call fails with this message. */
  readonly error?: string;
  /** Defaults to `stop`. */
  readonly finishReason?: FinishReason;
  /** Overrides the derived token counts. */
  readonly usage?: Partial<TokenUsage>;
  /**
   * Capabilities this turn asks for (ADR-013 D9).
   *
   * A replay must be able to exercise a capability round, or the one part of a
   * send that calls out of the process would be the one part `pcl eval` cannot
   * reproduce. `id` is optional and derived from the rank when absent: a
   * scripted turn should not have to invent correlation ids.
   */
  readonly toolCalls?: readonly {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly id?: string;
  }[];
  /**
   * The log-probability of each generated token, as an API that returns
   * them would (ADR-052). The answer's confidence is then **measured** from
   * them by the same function a real provider uses, so a replay exercises
   * confidence-ranking merges on the path a run takes. Every value must be a
   * finite number ≤ 0; anything else fails the call rather than being
   * skipped.
   */
  readonly logprobs?: readonly number[];
}

/**
 * Turns by persona name; `*` applies to personas without their own script.
 *
 * A key may also be `Persona@provider`, which wins over `Persona`. That is what
 * lets **one** scripted provider serve a whole `providers { }` ensemble
 * (ADR-011 D10): every source of an ensemble receives the same request, with
 * the same persona in its metadata, so without the provider's own name in the
 * key they would all read the same turns and an ensemble could not be replayed
 * from a single instance. Registering one instance per source also works, and
 * did before this key existed.
 */
export type Script = Readonly<Record<string, readonly ScriptedTurn[]>>;

export interface ScriptedProviderOptions {
  readonly script: Script;
  readonly name?: string;
  /** Simulate caching of system prompts marked cacheable. Default: true. */
  readonly simulatePromptCache?: boolean;
  /** Prompts shorter than this many tokens are never cached. Default: 0. */
  readonly minCacheableTokens?: number;
  /**
   * The estimate stamped on a turn that scripts no `logprobs` (ADR-052).
   * Default: none — a replay does not pretend to know a vendor's estimate,
   * so a confidence-ranking team needs `logprobs` on every turn **and** a
   * host override, or this.
   */
  readonly confidenceEstimate?: number;
}

export interface RecordedRequest {
  readonly persona: string | undefined;
  /** 0-based rank of the call among the calls of the same persona. */
  readonly callIndex: number;
  readonly model: string | undefined;
  readonly prompt: string;
  readonly systemPrompt: string | undefined;
  readonly historyLength: number;
  readonly cacheSystemPrompt: boolean;
  readonly temperature: number | undefined;
  readonly maxTokens: number | undefined;
  /**
   * Names of the tools the request offered, in order.
   *
   * Recorded so an assertion can prove the tool policy governs what is
   * **offered** and not only what is refused afterwards (ADR-013 D3).
   */
  readonly tools: readonly string[];
  /**
   * The capability-result blocks in this request's history, in order.
   *
   * Recorded because what a capability result **looks like in the prompt** is a
   * security property (ADR-013 D5): escaped, delimited and announced as data.
   * A test asserting it from the outside is the only way to see what the model
   * actually read.
   */
  readonly capabilityBlocks: readonly string[];
  /**
   * The `<retrieved>` block this request carried, if any (ADR-066 D6): the
   * passages a persona's retrieval brought, exactly as the model read them.
   * Found by its sender, never by a substring — a message that merely
   * spells the tag is not one.
   */
  readonly retrievedBlocks: readonly string[];
  readonly runId: string | undefined;
  readonly stepId: string | undefined;
}

export const estimateTokens = (text: string): number =>
  text.length === 0 ? 0 : Math.ceil(text.length / 4);

export class ScriptedProvider implements AIProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    // A scripted turn can ask for a capability, so a replay covers the
    // capability loop; a provider that advertised no tool calling would be
    // offered no tools and could never ask.
    toolCalling: true,
    vision: false,
    maxTokens: 1_000_000,
    maxContextWindow: 1_000_000,
    models: [],
    // A replay serves whatever model the case pins, including a vendor id, so
    // nothing here may refuse one. Unchecked on purpose: an offline run is not
    // the place to decide which vendor owns a name.
    modelNamespace: {
      kind: 'unconstrained',
      why: 'a scripted provider replays whatever model an eval case pins',
    },
    // Set in the constructor from `confidenceEstimate`.
    confidence: { measured: MEAN_TOKEN_PROBABILITY, estimate: null },
  };

  private readonly script: Script;
  private readonly simulatePromptCache: boolean;
  private readonly minCacheableTokens: number;
  private readonly callCounts = new Map<string, number>();
  private readonly warmCache = new Set<string>();
  private readonly recorded: RecordedRequest[] = [];

  constructor(options: ScriptedProviderOptions) {
    this.script = options.script;
    this.name = options.name ?? 'scripted';
    this.simulatePromptCache = options.simulatePromptCache ?? true;
    this.minCacheableTokens = options.minCacheableTokens ?? 0;
    const estimate = options.confidenceEstimate;
    if (
      estimate !== undefined &&
      (!Number.isFinite(estimate) || estimate < 0 || estimate > 1)
    ) {
      throw new Error('confidenceEstimate must be a number in [0, 1]');
    }
    this.capabilities = {
      ...this.capabilities,
      confidence: {
        measured: MEAN_TOKEN_PROBABILITY,
        estimate: estimate ?? null,
      },
    };
  }

  /** Requests received so far, in order. */
  get requests(): readonly RecordedRequest[] {
    return this.recorded;
  }

  callCount(persona: string): number {
    return this.callCounts.get(persona) ?? 0;
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    if (request.signal?.aborted) {
      throw new Error('Request cancelled');
    }
    // `vision: false` (ADR-063): a scripted turn cannot have seen an image.
    refuseImages(this.name, request);

    const persona = request.metadata?.persona;
    // `Persona@provider` first, so one instance can script each source of an
    // ensemble; then the persona; then the catch-all.
    const scoped =
      persona !== undefined ? `${persona}@${this.name}` : undefined;
    const key =
      scoped !== undefined && this.script[scoped] !== undefined
        ? scoped
        : (persona ?? '*');
    const turns =
      (scoped !== undefined ? this.script[scoped] : undefined) ??
      (persona !== undefined ? this.script[persona] : undefined) ??
      this.script['*'];
    const callIndex = this.callCounts.get(key) ?? 0;
    this.callCounts.set(key, callIndex + 1);

    this.recorded.push({
      persona,
      callIndex,
      model: request.model,
      prompt: request.prompt,
      systemPrompt: request.systemPrompt,
      historyLength: request.history?.length ?? 0,
      cacheSystemPrompt: request.cache?.systemPrompt ?? false,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      tools: (request.tools ?? []).map((tool) => tool.name),
      capabilityBlocks: (request.history ?? [])
        .map((entry) => entry.content)
        .filter((content) => content.includes('<capability_result')),
      retrievedBlocks: (request.history ?? [])
        .filter((entry) => entry.from === RETRIEVED_SOURCE)
        .map((entry) => entry.content),
      runId: request.metadata?.runId,
      stepId: request.metadata?.stepId,
    });

    if (!turns) {
      throw new Error(`No script for persona "${key}"`);
    }
    if (callIndex >= turns.length) {
      throw new Error(
        `Script for persona "${key}" has ${turns.length} turn(s); call ${callIndex + 1} is unscripted`
      );
    }

    const turn = turns[callIndex];
    if (turn.error !== undefined) {
      throw new Error(turn.error);
    }

    const content = turn.content ?? '';
    const usage = { ...this.deriveUsage(request, content), ...turn.usage };
    const normalized: TokenUsage = {
      ...usage,
      totalTokens:
        turn.usage?.totalTokens ?? usage.promptTokens + usage.completionTokens,
    };

    let measured: number | null = null;
    if (turn.logprobs !== undefined) {
      measured = confidenceFromLogprobs(turn.logprobs);
      if (measured === null) {
        throw new Error(
          `Script for persona "${key}", call ${callIndex + 1}: logprobs must be a non-empty list of finite numbers <= 0`
        );
      }
    }
    const confidence = stampConfidence(
      this.name,
      this.capabilities.confidence,
      measured
    );

    const toolCalls: ToolCall[] = (turn.toolCalls ?? []).map((call, index) => ({
      name: call.name,
      arguments: call.arguments,
      id: call.id ?? `${key}-${callIndex}-${index}`,
    }));

    return {
      content,
      // A turn that asks for a capability finishes for that reason unless it
      // says otherwise: `stop` alongside a tool call is a contradiction a
      // provider would never send.
      finishReason:
        turn.finishReason ?? (toolCalls.length > 0 ? 'tool_use' : 'stop'),
      usage: normalized,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      metadata: { provider: this.name, model: request.model ?? 'scripted' },
    };
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const response = await this.generateResponse(request);
    yield {
      content: response.content,
      done: true,
      finishReason: response.finishReason,
      usage: response.usage,
      ...(response.confidence !== undefined
        ? { confidence: response.confidence }
        : {}),
    };
  }

  countTokens(text: string): number {
    return estimateTokens(text);
  }

  private deriveUsage(request: GenerationRequest, content: string): TokenUsage {
    const systemTokens = estimateTokens(request.systemPrompt ?? '');
    const historyTokens = (request.history ?? []).reduce(
      (sum, message) => sum + estimateTokens(message.content),
      0
    );
    const promptTokens =
      systemTokens + historyTokens + estimateTokens(request.prompt);
    const completionTokens = estimateTokens(content);

    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    if (
      this.simulatePromptCache &&
      request.cache?.systemPrompt &&
      systemTokens > 0 &&
      systemTokens >= this.minCacheableTokens
    ) {
      const cacheKey = JSON.stringify([
        request.metadata?.persona ?? '',
        request.model ?? '',
        request.systemPrompt,
      ]);
      if (this.warmCache.has(cacheKey)) {
        cacheReadTokens = systemTokens;
      } else {
        cacheWriteTokens = systemTokens;
        this.warmCache.add(cacheKey);
      }
    }

    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      cacheReadTokens,
      cacheWriteTokens,
    };
  }
}
