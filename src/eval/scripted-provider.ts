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
} from '../runtime/providers';

export interface ScriptedTurn {
  /** Response text. */
  readonly content?: string;
  /** When set, the call fails with this message. */
  readonly error?: string;
  /** Defaults to `stop`. */
  readonly finishReason?: FinishReason;
  /** Overrides the derived token counts. */
  readonly usage?: Partial<TokenUsage>;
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
  readonly runId: string | undefined;
  readonly stepId: string | undefined;
}

export const estimateTokens = (text: string): number =>
  text.length === 0 ? 0 : Math.ceil(text.length / 4);

export class ScriptedProvider implements AIProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: false,
    vision: false,
    maxTokens: 1_000_000,
    maxContextWindow: 1_000_000,
    models: [],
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

    return {
      content,
      finishReason: turn.finishReason ?? 'stop',
      usage: normalized,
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
