// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Provider System
// Multi-LLM provider abstraction for AI persona execution
// ═══════════════════════════════════════════════════════════════════════════════

import type { Message } from '../index';
import type { ConfidenceCapability, ProviderConfidence } from './confidence';
import type { RouteOutcome } from './declared-route';
import { imageTokens, type ImageInput } from './images';
import { CostTracker, CostTrackerRegistry } from './cost-tracker';
import { recordedModel, registryKey, reportedUsage } from './cost-meter';
import { WorkflowConfigurationError } from '../workflow/errors';
import { FallbackChain, FallbackChainBuilder } from './fallback';
import {
  generationProbe,
  HealthMonitorRegistry,
  ProviderHealthMonitor,
} from './health';
import { httpStatusOf } from './request-helpers';
import {
  RateLimiter,
  RateLimiterRegistry,
  resolveRateLimiterConfig,
  type RateLimiterConfig,
} from './rate-limiter';

// ─────────────────────────────────────────────────────────────────────────────
// Provider Capabilities
// ─────────────────────────────────────────────────────────────────────────────

export interface ProviderCapabilities {
  /** Provider supports streaming responses */
  readonly streaming: boolean;

  /** Provider supports tool/function calling */
  readonly toolCalling: boolean;

  /**
   * The provider sends `GenerationRequest.images` to its model (ADR-063).
   * False means a request carrying images is refused — by the runtime before
   * anything is spent, and by the provider itself if called directly — never
   * sent with the images dropped. True says the provider can carry them; a
   * model behind it that cannot read images is the vendor's to refuse.
   */
  readonly vision: boolean;

  /** Maximum tokens the provider can generate */
  readonly maxTokens: number;

  /** Maximum context window size in tokens */
  readonly maxContextWindow: number;

  /** Supported models */
  readonly models: readonly string[];

  /**
   * Which model ids belong to this provider (see {@link ModelNamespace}).
   *
   * Optional, and absent means **unchecked**: a host that ships its own
   * `AIProvider` keeps working unchanged, and gets no guarantee — the same
   * explicit trade `requireSignatures` makes. Every provider shipped here
   * declares one.
   */
  readonly modelNamespace?: ModelNamespace;

  /**
   * What confidence this provider stamps on its answers (ADR-052): how it
   * measures one, if it can, and the estimate it falls back to.
   *
   * Optional, and absent means **none**: a host-written `AIProvider` that does
   * not declare it stamps nothing, so a team that ranks on confidence
   * (`merge: majority`, `merge: weighted`) refuses it unless the host declares
   * a value in `RuntimeConfig.confidence`. Every provider shipped here
   * declares one.
   */
  readonly confidence?: ConfidenceCapability;
}

/**
 * Whether a model id belongs to a provider.
 *
 * **A decision, not a catalogue**, and that distinction is the whole design.
 * `models` above is a catalogue, and a catalogue goes stale:
 * `OpenAIProvider.capabilities.models` stops at `gpt-4-turbo-preview`, three
 * model generations back, so `setDefaultModel('gpt-4o-mini')` throws today for
 * a model that provider serves perfectly well. A vendor's naming scheme
 * outlives its catalogue, so ownership is asked, never looked up.
 *
 * A decision also composes: a chain or a route owns a model only if every
 * member does ({@link intersectModelNamespace}), which a pattern could not
 * express — and that intersection is what stops a model id from crossing a
 * vendor boundary.
 *
 * `unconstrained` is for a provider whose model ids are genuinely arbitrary —
 * an Ollama tag, an Azure deployment name. It means unchecked, said out loud
 * with its reason rather than left to be discovered.
 */
export type ModelNamespace =
  | {
      readonly kind: 'owned';
      /** True when this provider is the one that serves `model`. */
      readonly owns: (model: string) => boolean;
      /** Human-readable scheme, for the message a refusal carries. */
      readonly describe: string;
    }
  | { readonly kind: 'unconstrained'; readonly why: string };

/** A namespace from a predicate over the model id. */
export function ownedModels(
  describe: string,
  owns: (model: string) => boolean
): ModelNamespace {
  return { kind: 'owned', owns, describe };
}

/** A namespace from a prefix list, which is how most vendors name models. */
export function modelsNamed(
  describe: string,
  ...prefixes: readonly string[]
): ModelNamespace {
  const lowered = prefixes.map((prefix) => prefix.toLowerCase());
  return ownedModels(describe, (model) => {
    const id = model.toLowerCase();
    return lowered.some((prefix) => id.startsWith(prefix));
  });
}

/**
 * The namespace of a provider that delegates to several others.
 *
 * A model is owned only when **every** member owns it: the wrapper may send to
 * any of them, so a model only some would accept is one it cannot promise.
 * Narrowing is the only safe direction — the same rule
 * `intersectCapabilities` follows for the other six capabilities.
 *
 * Two consequences worth stating. A chain or route over two vendors owns
 * **nothing**, so a pinned model is refused rather than handed to whichever
 * source the rule picked — exactly the defect this exists to close. And a
 * member that cannot judge (`unconstrained`) does not veto the others: it is
 * treated as owning everything, because a provider with arbitrary model ids
 * carries no evidence either way, and inventing a refusal from no evidence
 * would break a legitimate vendor-plus-local-mirror chain.
 */
export function intersectModelNamespace(
  members: readonly AIProvider[]
): ModelNamespace {
  const judges = members
    .map((member) => member.capabilities.modelNamespace)
    .filter(
      (namespace): namespace is Extract<ModelNamespace, { kind: 'owned' }> =>
        namespace?.kind === 'owned'
    );

  if (judges.length === 0) {
    const names = members.map((member) => member.name).join(', ');
    return {
      kind: 'unconstrained',
      why: `no member declares a model namespace (${names || 'no member'})`,
    };
  }

  return ownedModels(
    judges.map((namespace) => namespace.describe).join(' and '),
    (model) => judges.every((namespace) => namespace.owns(model))
  );
}

/**
 * Refused: a model id that does not belong to the provider about to be called.
 *
 * Raised **before** the request leaves the process, so the failure names the
 * mismatch instead of arriving as a vendor 404 three layers down — and so it
 * is never a silent cross-vendor call.
 *
 * A `WorkflowConfigurationError`, which is the classification and not a
 * detail: the mismatch is a function of the configuration, so it is identical
 * on every attempt. `isRetryable` is an allowlist and would have excluded it
 * either way, but an unclassified error would have been reported as
 * `UNCLASSIFIED` in the run record while the taxonomy header promises that
 * every failure the executor can observe is classified.
 */
export class ModelNotOwnedError extends WorkflowConfigurationError {
  constructor(
    readonly provider: string,
    readonly model: string,
    readonly namespace: string,
    context: string
  ) {
    super(
      `Provider "${provider}" was asked for model "${model}", which is not one of its own (${namespace}). ` +
        `${context} A provider is never sent a model id it does not serve: the call is refused here rather than failing as an unknown model at the vendor.`
    );
    // `WorkflowError` already sets `name` from the most derived constructor.
  }
}

/**
 * Whether `provider` may be asked for `model`.
 *
 * `true` when no namespace is declared or the provider is unconstrained: that
 * is unchecked, which the type documents, not a pass this function invented.
 */
export function providerOwnsModel(
  provider: AIProvider,
  model: string
): boolean {
  const namespace = provider.capabilities.modelNamespace;
  if (namespace === undefined || namespace.kind === 'unconstrained') {
    return true;
  }
  return namespace.owns(model);
}

/**
 * The one ownership rule, or a `ModelNotOwnedError` (ADR-048 D2).
 *
 * Called wherever a provider and a model id meet: when a persona is built,
 * before `setPersonaProvider` / `setDefaultProvider` change anything, and in
 * `buildRequest` as the final net. One function, so the three moments cannot
 * judge differently. `requireOwnership` is the host's
 * `requireModelOwnership`: a provider that cannot judge is then refused
 * rather than trusted.
 */
export function assertProviderOwnsModel(
  provider: AIProvider,
  model: string,
  requireOwnership: boolean,
  context: string
): void {
  const namespace = provider.capabilities.modelNamespace;
  if (requireOwnership && namespace?.kind !== 'owned') {
    throw new ModelNotOwnedError(
      provider.name,
      model,
      namespace === undefined
        ? 'no declared namespace'
        : `unconstrained: ${namespace.why}`,
      `${context} This runtime was created with requireModelOwnership: true, so a provider that cannot judge a model id is refused rather than trusted.`
    );
  }
  if (providerOwnsModel(provider, model)) return;
  throw new ModelNotOwnedError(
    provider.name,
    model,
    namespace?.kind === 'owned' ? namespace.describe : 'no declared namespace',
    context
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tool Definition
// ─────────────────────────────────────────────────────────────────────────────

export interface Tool {
  /** Unique tool identifier */
  readonly name: string;

  /** Human-readable description */
  readonly description: string;

  /** JSON schema for tool parameters */
  readonly parameters: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
  };
}

export interface ToolCall {
  /** Tool that was called */
  readonly name: string;

  /** Arguments passed to the tool */
  readonly arguments: Record<string, unknown>;

  /** Unique ID for this tool call */
  readonly id: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Generation Request/Response
// ─────────────────────────────────────────────────────────────────────────────

export interface GenerationRequest {
  /** The main prompt/user message */
  readonly prompt: string;

  /**
   * Images sent with the prompt, in order, as part of the same user turn
   * (ADR-063). Only a provider whose `capabilities.vision` is true accepts
   * them; the shape and bounds are those of `validateImages`.
   */
  readonly images?: readonly ImageInput[];

  /** System prompt (persona instructions) */
  readonly systemPrompt?: string;

  /** Conversation history */
  readonly history?: readonly Message[];

  /** Temperature for randomness (0.0-1.0) */
  readonly temperature?: number;

  /** Maximum tokens to generate */
  readonly maxTokens?: number;

  /** Available tools for function calling */
  readonly tools?: readonly Tool[];

  /** Stop sequences to end generation */
  readonly stopSequences?: readonly string[];

  /** Model to use (provider-specific) */
  readonly model?: string;

  /** Top-p nucleus sampling */
  readonly topP?: number;

  /** Frequency penalty */
  readonly frequencyPenalty?: number;

  /** Presence penalty */
  readonly presencePenalty?: number;

  /**
   * Asks the provider to cache the stable prefix of the request. Providers
   * without explicit cache control ignore it (OpenAI caches automatically).
   */
  readonly cache?: { readonly systemPrompt: boolean };

  /**
   * Correlation data for tracing and tests. Providers must not forward it to
   * external APIs.
   */
  readonly metadata?: {
    readonly persona?: string;
    readonly runId?: string;
    readonly stepId?: string;
    /**
     * The request's topic (ADR-019): the key a pinned route table reads
     * (ADR-067 D4). Never forwarded to a provider's API either.
     */
    readonly topic?: string;
  };

  /** Cancels the request when the workflow run is aborted or times out. */
  readonly signal?: AbortSignal;
}

// `historyRole` and `requestOptions` live in a leaf module so a provider base
// class can import them without a cycle through this file (see there).
export { historyRole, requestOptions } from './request-helpers';

// Image input (ADR-063), in a leaf module for the same reason: its shape, its
// bounds, and the validation every provider and the runtime share.
export { IMAGE_LIMITS, IMAGE_MEDIA_TYPES } from './images';
export type { ImageInput, ImageMediaType } from './images';

// The confidence contract (ADR-052), in a leaf module for the same reason.
// What a host needs to write an `AIProvider` that stamps one: the arithmetic,
// the stamp, and the shared estimate.
export {
  confidenceFromLogprobs,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from './confidence';
export type {
  ConfidenceCapability,
  ConfidenceOverride,
  ConfidenceOverrides,
  ConfidenceSource,
  ProviderConfidence,
  ProviderConfidenceSource,
  ResponseConfidence,
} from './confidence';

export type FinishReason =
  | 'stop'
  | 'length'
  | 'tool_use'
  | 'error'
  | 'cancelled';

export interface TokenUsage {
  /**
   * All input tokens of the request, cached or not
   * (Anthropic: input_tokens + cache_creation_input_tokens +
   * cache_read_input_tokens; OpenAI: prompt_tokens).
   */
  readonly promptTokens: number;

  /** Tokens in the completion */
  readonly completionTokens: number;

  /** Total tokens used */
  readonly totalTokens: number;

  /** Part of `promptTokens` served from the provider's prompt cache. */
  readonly cacheReadTokens?: number;

  /** Part of `promptTokens` written to the provider's prompt cache. */
  readonly cacheWriteTokens?: number;
}

export interface GenerationResponse {
  /** Generated content */
  readonly content: string;

  /** Why generation finished */
  readonly finishReason: FinishReason;

  /** Token usage statistics */
  readonly usage: TokenUsage;

  /** Tool calls requested by the model */
  readonly toolCalls?: readonly ToolCall[];

  /** Provider-specific metadata */
  readonly metadata?: Record<string, unknown>;

  /**
   * Set by a composite provider only (an ensemble, a chain — see
   * `MultiCallProvider` in `token-budget.ts`): the tokens of the provider
   * calls this answer made whose cost no provider reported — a call that
   * failed after reaching its provider, kept at its worst case; a call
   * answered without usage, at its worst case or more. Never part of
   * {@link usage}, which states only what was reported, and never priced.
   *
   * The persona settles its token budget on `usage.totalTokens` plus this.
   * Present, even as 0, it says `usage` covers every other call of the send.
   */
  readonly unreportedCallTokens?: number;

  /**
   * The answer's confidence as this provider knows it (ADR-052): measured
   * from the API's own signal, or the provider's declared estimate — and
   * absent when it has neither. Never invented: the runtime applies the
   * host's overrides on top (`resolveConfidence`).
   */
  readonly confidence?: ProviderConfidence;
  /**
   * Set by a declared route (ADR-011 D11, ADR-067 C10): which source its rule
   * picked for this request, and why. Carried by the answer rather than kept
   * on the route, so two requests in flight cannot read each other's choice.
   */
  readonly route?: RouteOutcome;
  /**
   * Set by a declared chain or route: the **declared** name of the provider
   * that answered — the host's registry key the `.pcl` writes, never the
   * client's own label. What a calibration table (ADR-067 D11) is keyed by
   * and what an observation records. Carried by the answer, never kept on
   * the provider, so two calls in flight cannot read each other's.
   */
  readonly answeredBy?: string;
}

export interface GenerationChunk {
  /** Content delta for this chunk */
  readonly content: string;

  /** Whether this is the final chunk */
  readonly done: boolean;

  /** Finish reason if done */
  readonly finishReason?: FinishReason;

  /** Token usage, when the provider reports it (final chunk) */
  readonly usage?: TokenUsage;

  /**
   * On the final chunk of a composite provider's stream only: what
   * {@link GenerationResponse.unreportedCallTokens} says of a buffered answer.
   */
  readonly unreportedCallTokens?: number;

  /**
   * On the final chunk only: what {@link GenerationResponse.confidence} says
   * of a buffered answer.
   */
  readonly confidence?: ProviderConfidence;
  /** On the final chunk only: what {@link GenerationResponse.route} says. */
  readonly route?: RouteOutcome;
  /** On the final chunk only: what {@link GenerationResponse.answeredBy} says. */
  readonly answeredBy?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// AI Provider Interface
// ─────────────────────────────────────────────────────────────────────────────

export interface AIProvider {
  /** Provider name (e.g., 'anthropic', 'openai', 'mock') */
  readonly name: string;

  /** Provider capabilities */
  readonly capabilities: ProviderCapabilities;

  /**
   * Generate a complete response
   */
  generateResponse(request: GenerationRequest): Promise<GenerationResponse>;

  /**
   * Stream response chunks as they're generated
   */
  streamResponse(request: GenerationRequest): AsyncIterable<GenerationChunk>;

  /**
   * Count tokens in a string (approximate)
   */
  countTokens(text: string): number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider Registry
// ─────────────────────────────────────────────────────────────────────────────

export class ProviderRegistry {
  private readonly providers = new Map<string, AIProvider>();
  private defaultProvider: string | null = null;

  // Registry enhancements
  private readonly healthMonitors = new HealthMonitorRegistry();
  private readonly rateLimiters = new RateLimiterRegistry();
  private readonly costTrackers = new CostTrackerRegistry();

  /**
   * Register a provider with automatic health monitoring and rate limiting
   */
  register(
    provider: AIProvider,
    config?: { rateLimiter?: Partial<RateLimiterConfig> }
  ): void {
    // Refused before anything changes: a provider half-registered — in the
    // map and probed, its declared limit never built — would run unlimited.
    if (config !== undefined) {
      const unknown = Object.keys(config).filter(
        (key) => key !== 'rateLimiter'
      );
      if (unknown.length > 0) {
        throw new WorkflowConfigurationError(
          `ProviderRegistry.register: unknown option(s) ${unknown.map((key) => `"${key}"`).join(', ')}; the only option is rateLimiter.`
        );
      }
    }
    const rateLimiter = resolveRateLimiterConfig(config?.rateLimiter);

    // If provider already exists, clean up old resources
    if (this.providers.has(provider.name)) {
      this.healthMonitors.unregister(provider.name);
      this.rateLimiters.unregister(provider.name);
    }

    this.providers.set(provider.name, provider);

    // Set first provider as default
    this.defaultProvider ??= provider.name;

    // Automatically create health monitor. Its probe is a real, billed call:
    // the usage is recorded on this registry's cost trackers.
    this.healthMonitors.register(provider.name, provider, {
      probe: generationProbe((request, response) =>
        this.recordUsage(provider.name, request, response)
      ),
    });

    // Automatically create rate limiter with new config
    this.rateLimiters.register(provider.name, rateLimiter);

    // Automatically create cost tracker (reuse if exists)
    this.costTrackers.getOrCreate(provider.name);
  }

  /**
   * Unregister a provider and clean up resources
   */
  unregister(name: string): boolean {
    const result = this.providers.delete(name);

    // Clear default if it was the unregistered provider
    if (this.defaultProvider === name) {
      this.defaultProvider = this.providers.keys().next().value || null;
    }

    // Clean up health monitor and rate limiter (its queue timer included)
    this.healthMonitors.unregister(name);
    this.rateLimiters.unregister(name);

    return result;
  }

  /**
   * Get a provider by name
   */
  get(name: string): AIProvider | undefined {
    return this.providers.get(name);
  }

  /**
   * Get the default provider
   */
  getDefault(): AIProvider {
    if (
      this.defaultProvider === null ||
      !this.providers.has(this.defaultProvider)
    ) {
      throw new Error('No default provider available');
    }

    return this.providers.get(this.defaultProvider)!;
  }

  /**
   * Set the default provider
   */
  setDefault(name: string): void {
    if (!this.providers.has(name)) {
      throw new Error(`Provider '${name}' not registered`);
    }

    this.defaultProvider = name;
  }

  /**
   * Get all registered provider names
   */
  list(): string[] {
    return Array.from(this.providers.keys());
  }

  /**
   * Check if a provider is registered
   */
  has(name: string): boolean {
    return this.providers.has(name);
  }

  /**
   * Get number of registered providers
   */
  get size(): number {
    return this.providers.size;
  }

  /**
   * Clear all providers and reset all registries
   */
  clear(): void {
    this.providers.clear();
    this.defaultProvider = null;

    // Clear all enhancement registries
    this.healthMonitors.clear();
    this.rateLimiters.clear();
    this.costTrackers.clear();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Health Monitoring
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Get health monitor for a provider
   */
  getHealthMonitor(name: string): ProviderHealthMonitor | undefined {
    return this.healthMonitors.get(name);
  }

  /**
   * Check if a provider is healthy and available
   */
  isProviderHealthy(name: string): boolean {
    const monitor = this.healthMonitors.get(name);
    return monitor?.isAvailable() ?? false;
  }

  /**
   * Get health status for all providers
   */
  getHealthStatus() {
    return this.healthMonitors.getStatus();
  }

  /**
   * Start health monitoring for all providers: one real probe per provider
   * every `intervalMs` (default: each monitor's configured interval, 5 min).
   * Each probe is a billed one-token generation.
   */
  startHealthMonitoring(intervalMs?: number): void {
    this.healthMonitors.startMonitoring(intervalMs);
  }

  /**
   * Stop health monitoring
   */
  stopHealthMonitoring(): void {
    this.healthMonitors.stopMonitoring();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Rate Limiting
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Get rate limiter for a provider
   */
  getRateLimiter(name: string): RateLimiter | undefined {
    return this.rateLimiters.get(name);
  }

  /**
   * Get rate limit statistics for a provider
   */
  getRateLimitStats(name: string) {
    const limiter = this.rateLimiters.get(name);
    return limiter?.getStats();
  }

  /**
   * Get rate limit statistics for all providers
   */
  getAllRateLimitStats() {
    return this.rateLimiters.getStats();
  }

  /**
   * Reset rate limiter for a provider
   */
  resetRateLimiter(name: string): void {
    const limiter = this.rateLimiters.get(name);
    limiter?.reset();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Cost Tracking
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Get cost tracker for a provider
   */
  getCostTracker(name: string): CostTracker | undefined {
    return this.costTrackers.get(name);
  }

  /**
   * Get global cost tracker
   */
  getGlobalCostTracker(): CostTracker {
    return this.costTrackers.getGlobal();
  }

  /**
   * Get cost statistics for a provider
   */
  getProviderCost(name: string): number {
    const tracker = this.costTrackers.get(name);
    return tracker?.getTotalCost() ?? 0;
  }

  /**
   * Get aggregated cost statistics
   */
  getCostStats() {
    return this.costTrackers.getAggregatedStats();
  }

  /**
   * Reset cost tracking for all providers
   */
  resetCostTracking(): void {
    this.costTrackers.resetAll();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Fallback Chains
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Create a fallback chain builder
   */
  createFallbackChain(): FallbackChainBuilder {
    return new FallbackChainBuilder();
  }

  /**
   * Build a fallback chain with health-aware provider selection
   */
  buildFallbackChain(builder: FallbackChainBuilder): FallbackChain {
    return builder.build(this.providers, this.healthMonitors.getMonitorsMap());
  }

  /**
   * Create a simple sequential fallback chain
   */
  createSequentialFallback(...providerNames: string[]): FallbackChain {
    return this.createFallbackChain()
      .withProviders(...providerNames)
      .withStrategy('sequential')
      .build(this.providers, this.healthMonitors.getMonitorsMap());
  }

  /**
   * Create a health-based fallback chain (tries healthiest providers first)
   */
  createHealthBasedFallback(...providerNames: string[]): FallbackChain {
    return this.createFallbackChain()
      .withProviders(...providerNames)
      .withStrategy('health-based')
      .build(this.providers, this.healthMonitors.getMonitorsMap());
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Enhanced Provider Operations
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Generate response with rate limiting, health tracking and cost tracking.
   *
   * Rate limiting counts tokens: the request reserves its estimated input
   * plus `maxTokens` (input only when `maxTokens` is absent, so an uncapped
   * answer can overshoot the window by one response), and the reservation is
   * replaced by the usage the provider reports. A failed call, or one that
   * reports no usage, keeps its reservation: it may have been billed.
   *
   * The circuit breaker sees every outcome: a success closes a half-open
   * circuit; a failure counts against the provider unless its HTTP status
   * says the request itself was wrong (4xx other than 401, 403, 408, 429).
   *
   * Cost is recorded under the model the request named, else the one the
   * provider reported, else `(unspecified)` — never priced at zero in
   * silence: an unknown model is counted in `unpricedRequestCount`, a call
   * without usage in `unmeteredRequestCount`.
   */
  async generateWithTracking(
    providerName: string,
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const provider = this.get(providerName);
    if (!provider) {
      throw new Error(`Provider '${providerName}' not found`);
    }

    // Check health
    if (!this.isProviderHealthy(providerName)) {
      throw new Error(`Provider '${providerName}' is unhealthy`);
    }

    // Rate limiting, requests and tokens
    const reservation = await this.getRateLimiter(providerName)?.acquire(
      estimateRequestTokens(provider, request)
    );

    const monitor = this.getHealthMonitor(providerName);
    let response: GenerationResponse;
    try {
      response = await provider.generateResponse(request);
    } catch (error) {
      if (countsAgainstHealth(error)) {
        monitor?.recordFailure(error as Error);
      }
      throw error;
    }

    monitor?.recordSuccess();
    const usage = this.recordUsage(providerName, request, response);
    if (usage !== undefined) {
      reservation?.settle(usage.totalTokens);
    }
    return response;
  }

  /** Records one answered call on this registry's trackers; returns its usage. */
  private recordUsage(
    providerName: string,
    request: GenerationRequest,
    response: GenerationResponse
  ): TokenUsage | undefined {
    const usage = reportedUsage(response.usage);
    this.costTrackers.recordCall(
      registryKey(providerName),
      recordedModel(request, response.metadata?.model),
      usage
    );
    return usage;
  }

  /**
   * Get available (healthy) providers
   */
  getAvailableProviders(): string[] {
    return this.list().filter((name) => this.isProviderHealthy(name));
  }
}

/**
 * Tokens a request may consume before it is sent: its input as the provider
 * counts it, plus the output cap when one is set.
 */
function estimateRequestTokens(
  provider: AIProvider,
  request: GenerationRequest
): number {
  const input = [
    request.systemPrompt ?? '',
    ...(request.history ?? []).map((message) => message.content),
    request.prompt,
  ].join('\n');
  const counted = provider.countTokens(input);
  if (!Number.isFinite(counted) || counted < 0) {
    throw new Error(
      `Provider '${provider.name}' counted ${String(counted)} tokens for a request; a token count must be a non-negative number`
    );
  }
  const cap = request.maxTokens;
  return (
    Math.ceil(counted) +
    imageTokens(request.images) +
    (cap !== undefined && cap > 0 ? cap : 0)
  );
}

/**
 * Whether a failed call says something about the provider's health. A 4xx
 * other than 401/403 (credentials), 408 (timeout) and 429 (rate limited) is
 * the caller's request being wrong: the provider answered correctly.
 */
function countsAgainstHealth(error: unknown): boolean {
  const status = httpStatusOf(error);
  if (status === undefined || status >= 500) return true;
  if (status >= 400) return [401, 403, 408, 429].includes(status);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Default Registry Instance
// ─────────────────────────────────────────────────────────────────────────────

export const providers = new ProviderRegistry();

// ─────────────────────────────────────────────────────────────────────────────
// Provider Implementations
// ─────────────────────────────────────────────────────────────────────────────

// The provider layer (ADR-051): every concrete client the runtime ships, each
// an `AIProvider`. `src/providers` is the deprecated layer; each of its
// classes has its replacement here (its `GoogleProvider` is `GeminiProvider`).
export { MockProvider } from './mock';
export type { MockProviderConfig } from './mock';

export { AnthropicProvider } from './anthropic';
export { AzureOpenAIProvider } from './azure';
export { BedrockProvider } from './bedrock';
export { CohereProvider } from './cohere';
export { DeepSeekProvider } from './deepseek';
export { GeminiProvider } from './gemini';
export { GroqProvider } from './groq';
export { MistralProvider } from './mistral';
export { OllamaProvider } from './ollama';
export { OpenAIProvider } from './openai';

export type { AnthropicProviderConfig } from './anthropic';
export type { AzureOpenAIProviderConfig } from './azure';
export type { BedrockProviderConfig } from './bedrock';
export type { CohereProviderConfig } from './cohere';
export type { DeepSeekProviderConfig } from './deepseek';
export type { GeminiProviderConfig } from './gemini';
export type { GroqProviderConfig } from './groq';
export type { MistralProviderConfig } from './mistral';
export type { OllamaProviderConfig } from './ollama';
export type { OpenAIProviderConfig } from './openai';

// The bridge from the deprecated layer, for a host that still holds a
// `Provider` from `src/providers` (removed with that layer, ADR-051).
export {
  createProviderAdapter,
  createProviderAdapterWithModels,
  ProviderAdapter,
} from './provider-adapter';

// ─────────────────────────────────────────────────────────────────────────────
// Registry Enhancements
// ─────────────────────────────────────────────────────────────────────────────

// Health Monitoring
export {
  HealthMonitorRegistry,
  ProviderHealthMonitor,
  type HealthCheckResult,
  type HealthStatus,
} from './health';

// Fallback Chains
export {
  FallbackChain,
  FallbackChainBuilder,
  type FallbackConfig,
  type FallbackResult,
  type FallbackStrategy,
} from './fallback';

// Rate Limiting
export {
  RateLimiter,
  RateLimiterRegistry,
  type RateLimiterConfig,
} from './rate-limiter';

// Cost Tracking
export {
  CostCalculator,
  CostTracker,
  CostTrackerRegistry,
  KNOWN_MODEL_PRICING,
  type ModelPricing,
  type UsageRecord,
} from './cost-tracker';
