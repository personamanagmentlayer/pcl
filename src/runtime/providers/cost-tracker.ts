/**
 * Provider Cost Tracking
 *
 * Track and calculate costs for provider usage.
 *
 * Prompt caching changes the price of input tokens: cache reads and cache
 * writes have their own rates. A model without known pricing is never priced
 * silently at zero in reports: `calculateCostBreakdown` and usage records say
 * whether pricing was known.
 */

import {
  ANTHROPIC_MODEL_CATALOG,
  type AnthropicModelSpec,
} from './anthropic-models';
import type { TokenUsage } from './index';
import { requireHandler } from '../events/dispatch';

// ─────────────────────────────────────────────────────────────────────────────
// Pricing Models
// ─────────────────────────────────────────────────────────────────────────────

export interface ModelPricing {
  /** Cost per 1M input tokens (USD) */
  readonly inputCostPer1M: number;

  /** Cost per 1M output tokens (USD) */
  readonly outputCostPer1M: number;

  /** Cost per 1M input tokens read from the prompt cache (USD); input rate if absent */
  readonly cacheReadCostPer1M?: number;

  /** Cost per 1M input tokens written to the prompt cache (USD); input rate if absent */
  readonly cacheWriteCostPer1M?: number;

  /** Model identifier */
  readonly modelId: string;

  /** Provider name */
  readonly provider: string;
}

const anthropicPricing = (model: AnthropicModelSpec): ModelPricing => ({
  modelId: model.id,
  provider: 'anthropic',
  inputCostPer1M: model.inputPer1M,
  outputCostPer1M: model.outputPer1M,
  cacheReadCostPer1M: model.cacheReadPer1M,
  cacheWriteCostPer1M: model.cacheWritePer1M,
});

const PRICING_TABLE: Record<string, ModelPricing> = {
  // Anthropic Claude — current models (see ./anthropic-models.ts)
  ...Object.fromEntries(
    ANTHROPIC_MODEL_CATALOG.map((model) => [model.id, anthropicPricing(model)])
  ),

  // Anthropic Claude — retired models, kept to price historical usage records
  'claude-3-5-sonnet-20241022': {
    modelId: 'claude-3-5-sonnet-20241022',
    provider: 'anthropic',
    inputCostPer1M: 3.0,
    outputCostPer1M: 15.0,
  },
  'claude-3-opus-20240229': {
    modelId: 'claude-3-opus-20240229',
    provider: 'anthropic',
    inputCostPer1M: 15.0,
    outputCostPer1M: 75.0,
  },
  'claude-3-haiku-20240307': {
    modelId: 'claude-3-haiku-20240307',
    provider: 'anthropic',
    inputCostPer1M: 0.25,
    outputCostPer1M: 1.25,
  },

  // The entries below were last verified on 2026-01-22. Cached input rates
  // are not recorded: cached tokens are priced at the input rate, which
  // over-estimates rather than under-estimates cost.

  // OpenAI GPT
  'gpt-4-turbo': {
    modelId: 'gpt-4-turbo',
    provider: 'openai',
    inputCostPer1M: 10.0,
    outputCostPer1M: 30.0,
  },
  'gpt-4': {
    modelId: 'gpt-4',
    provider: 'openai',
    inputCostPer1M: 30.0,
    outputCostPer1M: 60.0,
  },
  'gpt-3.5-turbo': {
    modelId: 'gpt-3.5-turbo',
    provider: 'openai',
    inputCostPer1M: 0.5,
    outputCostPer1M: 1.5,
  },

  // Google Gemini
  'gemini-1.5-pro': {
    modelId: 'gemini-1.5-pro',
    provider: 'google',
    inputCostPer1M: 3.5,
    outputCostPer1M: 10.5,
  },
  'gemini-1.5-flash': {
    modelId: 'gemini-1.5-flash',
    provider: 'google',
    inputCostPer1M: 0.075,
    outputCostPer1M: 0.3,
  },

  // DeepSeek
  'deepseek-chat': {
    modelId: 'deepseek-chat',
    provider: 'deepseek',
    inputCostPer1M: 0.14,
    outputCostPer1M: 0.28,
  },
  'deepseek-coder': {
    modelId: 'deepseek-coder',
    provider: 'deepseek',
    inputCostPer1M: 0.14,
    outputCostPer1M: 0.28,
  },

  // Ollama (local - free)
  ollama: {
    modelId: 'ollama',
    provider: 'ollama',
    inputCostPer1M: 0,
    outputCostPer1M: 0,
  },
};

/**
 * The default price list of every {@link CostCalculator}. Frozen, entries
 * included: it is public, and a write to it would silently reprice every
 * calculator built afterwards. Price a model with `setPricing`, or pass a
 * table of your own to the constructor.
 */
export const KNOWN_MODEL_PRICING: Readonly<Record<string, ModelPricing>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(PRICING_TABLE).map(([model, pricing]) => [
        model,
        Object.freeze({ ...pricing }),
      ])
    )
  );

// ─────────────────────────────────────────────────────────────────────────────
// Usage Record
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a usage record carries besides its counters. `persona` is the one key
 * the tracker reads: the declared name of the persona that made the call,
 * aggregated in `getStats().byPersona`. Identifiers only — never a prompt, a
 * response or a caller's input.
 */
export interface UsageMetadata {
  readonly persona?: string;
  readonly [key: string]: unknown;
}

export interface UsageRecord {
  readonly timestamp: Date;
  readonly provider: string;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly cost: number;
  /** False when the model had no pricing: `cost` is then 0 but unknown. */
  readonly pricingKnown: boolean;
  /**
   * False when the provider reported no usage for a call it answered: the
   * counters are then 0 but unknown, and the call is counted in
   * `unmeteredRequestCount` rather than hidden in a zero total.
   */
  readonly usageReported: boolean;
  readonly metadata?: UsageMetadata;
}

/** Options of a {@link CostTracker}. */
export interface CostTrackerOptions {
  /**
   * How many individual records are retained, oldest dropped first. The
   * totals and every grouping stay exact whatever is dropped: they are kept
   * incrementally, so a long-running server holds a bounded amount of memory
   * and still reports what it spent since it started. Default 10 000.
   */
  readonly maxRecords?: number;
  /**
   * How many distinct keys each grouping (provider, model, persona) holds;
   * past it, new keys are counted under `(other)`. A model id comes from the
   * request or, failing that, from the provider's answer, so a provider
   * naming a new model on every call cannot grow the groupings without
   * bound. Default 1 024.
   */
  readonly maxGroupKeys?: number;
}

/** The grouping a key falls into once a grouping is full. */
export const OVERFLOW_GROUP_KEY = '(other)';

const DEFAULT_MAX_RECORDS = 10_000;
const DEFAULT_MAX_GROUP_KEYS = 1_024;

/** One grouping's running totals. */
interface GroupTotals {
  cost: number;
  tokens: number;
  requests: number;
}

export interface CostBreakdown {
  /** False when no pricing is known for the model; every amount is then 0. */
  readonly known: boolean;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly total: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost Calculator
// ─────────────────────────────────────────────────────────────────────────────

export class CostCalculator {
  private readonly pricing: Map<string, ModelPricing> = new Map();

  constructor(
    knownPricing: Readonly<Record<string, ModelPricing>> = KNOWN_MODEL_PRICING
  ) {
    for (const [key, value] of Object.entries(knownPricing)) {
      this.pricing.set(key, value);
    }
  }

  /**
   * Calculate cost for token usage. Returns 0 for a model without pricing;
   * use {@link calculateCostBreakdown} to tell "free" from "unknown".
   */
  calculateCost(usage: TokenUsage, modelId: string): number {
    return this.calculateCostBreakdown(usage, modelId).total;
  }

  calculateCostBreakdown(usage: TokenUsage, modelId: string): CostBreakdown {
    const pricing = this.pricing.get(modelId);
    if (!pricing) {
      return {
        known: false,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        total: 0,
      };
    }

    const cacheReadTokens = Math.max(0, usage.cacheReadTokens ?? 0);
    const cacheWriteTokens = Math.max(0, usage.cacheWriteTokens ?? 0);
    const uncachedInput = Math.max(
      0,
      usage.promptTokens - cacheReadTokens - cacheWriteTokens
    );

    const perToken = (per1M: number) => per1M / 1_000_000;
    const input = uncachedInput * perToken(pricing.inputCostPer1M);
    const cacheRead =
      cacheReadTokens *
      perToken(pricing.cacheReadCostPer1M ?? pricing.inputCostPer1M);
    const cacheWrite =
      cacheWriteTokens *
      perToken(pricing.cacheWriteCostPer1M ?? pricing.inputCostPer1M);
    const output = usage.completionTokens * perToken(pricing.outputCostPer1M);

    return {
      known: true,
      input,
      cacheRead,
      cacheWrite,
      output,
      total: input + cacheRead + cacheWrite + output,
    };
  }

  /**
   * Add or update model pricing
   */
  setPricing(modelId: string, pricing: ModelPricing): void {
    this.pricing.set(modelId, pricing);
  }

  /**
   * Get pricing for a model
   */
  getPricing(modelId: string): ModelPricing | undefined {
    return this.pricing.get(modelId);
  }

  /**
   * Get all known pricing
   */
  getAllPricing(): Map<string, ModelPricing> {
    return new Map(this.pricing);
  }

  /**
   * Compare costs between models for given usage
   */
  compareCosts(usage: TokenUsage, modelIds: string[]): Map<string, number> {
    const costs = new Map<string, number>();

    for (const modelId of modelIds) {
      costs.set(modelId, this.calculateCost(usage, modelId));
    }

    return costs;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost Tracker
// ─────────────────────────────────────────────────────────────────────────────

export class CostTracker {
  /** The most recent records, at most `maxRecords` of them. */
  private readonly records: UsageRecord[] = [];
  private readonly calculator: CostCalculator;
  private readonly maxRecords: number;
  private readonly maxGroupKeys: number;

  // Running totals: exact whatever the record retention dropped.
  private totalCost = 0;
  private requestCount = 0;
  private totalTokens = 0;
  private totalPromptTokens = 0;
  private totalCompletionTokens = 0;
  private totalCacheReadTokens = 0;
  private totalCacheWriteTokens = 0;
  private unpricedRequestCount = 0;
  private unmeteredRequestCount = 0;
  private readonly unpricedModels = new Set<string>();
  private readonly byProvider = new Map<string, GroupTotals>();
  private readonly byModel = new Map<string, GroupTotals>();
  private readonly byPersona = new Map<string, GroupTotals>();
  /** Records dropped by retention, and the newest of them. */
  private droppedRecordCount = 0;
  private lastDroppedAt: Date | null = null;

  constructor(calculator?: CostCalculator, options: CostTrackerOptions = {}) {
    this.calculator = calculator || new CostCalculator();
    this.maxRecords = boundOption(
      'maxRecords',
      options.maxRecords,
      DEFAULT_MAX_RECORDS
    );
    this.maxGroupKeys = boundOption(
      'maxGroupKeys',
      options.maxGroupKeys,
      DEFAULT_MAX_GROUP_KEYS
    );
  }

  /**
   * Record a usage event
   */
  record(
    provider: string,
    model: string,
    usage: TokenUsage,
    metadata?: UsageMetadata
  ): UsageRecord {
    return this.add(provider, model, usage, true, metadata);
  }

  /**
   * Record a call the provider answered without reporting its usage.
   *
   * Counted — a call happened and may have been billed — but with no tokens
   * and no cost, and under `unmeteredRequestCount`, so a total that leaves it
   * out says so instead of reading as complete.
   */
  recordUnmetered(
    provider: string,
    model: string,
    metadata?: UsageMetadata
  ): UsageRecord {
    return this.add(
      provider,
      model,
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      false,
      metadata
    );
  }

  private add(
    provider: string,
    model: string,
    usage: TokenUsage,
    usageReported: boolean,
    metadata?: UsageMetadata
  ): UsageRecord {
    const breakdown = this.calculator.calculateCostBreakdown(usage, model);

    const record: UsageRecord = {
      timestamp: new Date(),
      provider,
      model,
      usage,
      cost: breakdown.total,
      pricingKnown: breakdown.known,
      usageReported,
      metadata,
    };

    this.records.push(record);
    if (this.records.length > this.maxRecords) {
      const dropped = this.records.shift()!;
      this.droppedRecordCount++;
      this.lastDroppedAt = dropped.timestamp;
    }

    this.totalCost += breakdown.total;
    this.requestCount++;
    this.totalTokens += usage.totalTokens;
    this.totalPromptTokens += usage.promptTokens;
    this.totalCompletionTokens += usage.completionTokens;
    this.totalCacheReadTokens += usage.cacheReadTokens ?? 0;
    this.totalCacheWriteTokens += usage.cacheWriteTokens ?? 0;
    if (!usageReported) {
      this.unmeteredRequestCount++;
    } else if (!breakdown.known) {
      this.unpricedRequestCount++;
      if (
        this.unpricedModels.has(model) ||
        this.unpricedModels.size < this.maxGroupKeys
      ) {
        this.unpricedModels.add(model);
      } else {
        this.unpricedModels.add(OVERFLOW_GROUP_KEY);
      }
    }
    this.addToGroup(this.byProvider, provider, record);
    this.addToGroup(this.byModel, model, record);
    if (typeof metadata?.persona === 'string') {
      this.addToGroup(this.byPersona, metadata.persona, record);
    }

    return record;
  }

  private addToGroup(
    group: Map<string, GroupTotals>,
    key: string,
    record: UsageRecord
  ): void {
    const slot =
      group.has(key) || group.size < this.maxGroupKeys
        ? key
        : OVERFLOW_GROUP_KEY;
    const totals = group.get(slot) ?? { cost: 0, tokens: 0, requests: 0 };
    totals.cost += record.cost;
    totals.tokens += record.usage.totalTokens;
    totals.requests += 1;
    group.set(slot, totals);
  }

  /**
   * Get total cost
   */
  getTotalCost(): number {
    return this.totalCost;
  }

  /**
   * Get cost for a specific provider
   */
  getProviderCost(provider: string): number {
    return this.byProvider.get(provider)?.cost ?? 0;
  }

  /**
   * Get cost for a specific model
   */
  getModelCost(model: string): number {
    return this.byModel.get(model)?.cost ?? 0;
  }

  /**
   * Get cost for a time period.
   *
   * Read from the retained records. A period reaching back to a record the
   * retention already dropped is refused rather than answered short: a sum
   * that silently left out the oldest calls would understate the spend.
   */
  getCostForPeriod(start: Date, end: Date): number {
    if (this.lastDroppedAt !== null && start <= this.lastDroppedAt) {
      throw new RangeError(
        `Cost for a period starting ${start.toISOString()} cannot be answered: ` +
          `${this.droppedRecordCount} older record(s) were dropped (retention keeps the ${this.maxRecords} most recent, ` +
          `the newest dropped is from ${this.lastDroppedAt.toISOString()}). ` +
          'Ask for a later start, or raise CostTrackerOptions.maxRecords.'
      );
    }
    return this.records
      .filter((r) => r.timestamp >= start && r.timestamp <= end)
      .reduce((sum, r) => sum + r.cost, 0);
  }

  /**
   * The retained usage records, oldest first: the most recent `maxRecords`.
   */
  getRecords(): readonly UsageRecord[] {
    return this.records;
  }

  /**
   * Get usage statistics
   */
  getStats() {
    const plain = (group: Map<string, GroupTotals>) =>
      Object.fromEntries(
        [...group].map(([key, totals]) => [key, { ...totals }])
      );

    return {
      totalCost: this.totalCost,
      totalTokens: this.totalTokens,
      totalPromptTokens: this.totalPromptTokens,
      totalCompletionTokens: this.totalCompletionTokens,
      totalCacheReadTokens: this.totalCacheReadTokens,
      totalCacheWriteTokens: this.totalCacheWriteTokens,
      requestCount: this.requestCount,
      /** Requests whose cost is unknown and therefore absent from totalCost. */
      unpricedRequestCount: this.unpricedRequestCount,
      unpricedModels: [...this.unpricedModels].sort(),
      /**
       * Requests the provider answered without reporting usage: their tokens
       * and cost are unknown and therefore absent from every total.
       */
      unmeteredRequestCount: this.unmeteredRequestCount,
      byProvider: plain(this.byProvider),
      byModel: plain(this.byModel),
      byPersona: plain(this.byPersona),
      /** Records retention dropped; every total above still counts them. */
      droppedRecordCount: this.droppedRecordCount,
      averageCostPerRequest: this.totalCost / this.requestCount || 0,
      averageTokensPerRequest: this.totalTokens / this.requestCount || 0,
    };
  }

  /**
   * Reset the tracker
   */
  reset(): void {
    this.records.length = 0;
    this.totalCost = 0;
    this.requestCount = 0;
    this.totalTokens = 0;
    this.totalPromptTokens = 0;
    this.totalCompletionTokens = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
    this.unpricedRequestCount = 0;
    this.unmeteredRequestCount = 0;
    this.unpricedModels.clear();
    this.byProvider.clear();
    this.byModel.clear();
    this.byPersona.clear();
    this.droppedRecordCount = 0;
    this.lastDroppedAt = null;
  }

  /**
   * Export records as JSON
   */
  exportJSON(): string {
    return JSON.stringify(
      {
        records: this.records,
        stats: this.getStats(),
      },
      null,
      2
    );
  }

  /**
   * Export records as CSV
   */
  exportCSV(): string {
    const headers = [
      'timestamp',
      'provider',
      'model',
      'promptTokens',
      'completionTokens',
      'totalTokens',
      'cacheReadTokens',
      'cacheWriteTokens',
      'cost',
      'pricingKnown',
      'usageReported',
    ];

    const rows = this.records.map((r) => [
      r.timestamp.toISOString(),
      csvCell(r.provider),
      csvCell(r.model),
      r.usage.promptTokens,
      r.usage.completionTokens,
      r.usage.totalTokens,
      r.usage.cacheReadTokens ?? 0,
      r.usage.cacheWriteTokens ?? 0,
      r.cost.toFixed(6),
      r.pricingKnown,
      r.usageReported,
    ]);

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }
}

/** A positive whole-number option, or its default; anything else throws. */
function boundOption(
  name: string,
  value: number | undefined,
  fallback: number
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(
      `CostTrackerOptions.${name} must be a whole number of at least 1 (got ${String(value)})`
    );
  }
  return value;
}

/**
 * One CSV cell from a name. Quoted when it holds a separator, a quote or a
 * line break, and defused when it starts like a spreadsheet formula — an
 * export is opened in a spreadsheet, and a name is not a formula.
 */
function csvCell(text: string): string {
  const defused = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(defused)
    ? `"${defused.replace(/"/g, '""')}"`
    : defused;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost Tracker Registry
// ─────────────────────────────────────────────────────────────────────────────

export class CostTrackerRegistry {
  private readonly trackers = new Map<string, CostTracker>();
  private readonly listeners = new Set<(record: UsageRecord) => void>();
  private readonly globalTracker: CostTracker;
  private readonly options: CostTrackerOptions;

  /** `options` apply to the global tracker and to every provider's. */
  constructor(options: CostTrackerOptions = {}) {
    this.options = options;
    this.globalTracker = new CostTracker(undefined, options);
  }

  /**
   * Record one provider call on the provider's tracker and on the global one
   * — the two every reading of the registry draws from (`getStats().global`,
   * `getStats().byProvider`, `getProviderCost`, `getModelCost`).
   *
   * `usage` undefined: the provider answered without reporting usage, and
   * the call is recorded as unmetered rather than as free.
   */
  recordCall(
    provider: string,
    model: string,
    usage: TokenUsage | undefined,
    metadata?: UsageMetadata
  ): void {
    let recorded: UsageRecord | undefined;
    for (const tracker of [this.getOrCreate(provider), this.globalTracker]) {
      recorded =
        usage === undefined
          ? tracker.recordUnmetered(provider, model, metadata)
          : tracker.record(provider, model, usage, metadata);
    }
    for (const listener of this.listeners) {
      // An observer that throws must not undo, or hide, a recorded call.
      try {
        listener(recorded!);
      } catch {
        // Observation is best effort; the registry's totals are not.
      }
    }
  }

  /**
   * Called once per {@link recordCall}, with the record the call made —
   * what `pcl_provider_cost_usd` is fed from. Returns the unsubscribe.
   */
  onRecord(listener: (record: UsageRecord) => void): () => void {
    this.listeners.add(requireHandler(listener, 'costTrackers.onRecord()'));
    return () => this.listeners.delete(listener);
  }

  /**
   * Get global cost tracker
   */
  getGlobal(): CostTracker {
    return this.globalTracker;
  }

  /**
   * Register a cost tracker for a provider
   */
  register(providerName: string): CostTracker {
    if (this.trackers.has(providerName)) {
      throw new Error(
        `Cost tracker already exists for provider: ${providerName}`
      );
    }

    const tracker = new CostTracker(undefined, this.options);
    this.trackers.set(providerName, tracker);

    return tracker;
  }

  /**
   * Get cost tracker for a provider
   */
  get(providerName: string): CostTracker | undefined {
    return this.trackers.get(providerName);
  }

  /**
   * Get or create cost tracker
   */
  getOrCreate(providerName: string): CostTracker {
    let tracker = this.trackers.get(providerName);

    if (!tracker) {
      tracker = new CostTracker(undefined, this.options);
      this.trackers.set(providerName, tracker);
    }

    return tracker;
  }

  /**
   * Get aggregated statistics across all trackers
   */
  getAggregatedStats() {
    const stats = this.globalTracker.getStats();
    const providerStats = new Map<
      string,
      ReturnType<CostTracker['getStats']>
    >();

    for (const [name, tracker] of this.trackers.entries()) {
      providerStats.set(name, tracker.getStats());
    }

    return {
      global: stats,
      byProvider: Object.fromEntries(providerStats),
    };
  }

  /**
   * Get statistics (alias for getAggregatedStats for HTTP API compatibility)
   */
  getStats() {
    return this.getAggregatedStats();
  }

  /**
   * Get cost for a specific provider
   */
  getProviderCost(providerName: string): number {
    const tracker = this.trackers.get(providerName);
    return tracker ? tracker.getStats().totalCost : 0;
  }

  /**
   * Get cost for a specific model (across all providers)
   */
  getModelCost(modelName: string): number {
    let totalCost = 0;

    for (const tracker of this.trackers.values()) {
      const stats = tracker.getStats();
      if (stats.byModel && stats.byModel[modelName]) {
        totalCost += stats.byModel[modelName].cost;
      }
    }

    return totalCost;
  }

  /**
   * Export cost data as CSV
   */
  exportCSV(): string {
    const stats = this.getAggregatedStats();
    const lines: string[] = [];

    // Header
    lines.push('Provider,Model,Requests,Tokens,Cost');

    // Global stats
    lines.push(
      `Global,All,${stats.global.requestCount},${stats.global.totalTokens},${stats.global.totalCost}`
    );

    // Per-provider stats
    for (const [provider, providerStats] of Object.entries(stats.byProvider)) {
      if (providerStats.byModel) {
        for (const [model, modelStats] of Object.entries(
          providerStats.byModel
        )) {
          lines.push(
            `${csvCell(provider)},${csvCell(model)},${modelStats.requests},${modelStats.tokens},${modelStats.cost}`
          );
        }
      } else {
        lines.push(
          `${csvCell(provider)},All,${providerStats.requestCount},${providerStats.totalTokens},${providerStats.totalCost}`
        );
      }
    }

    return lines.join('\n');
  }

  /**
   * Export cost data as JSON
   */
  exportJSON(): string {
    return JSON.stringify(this.getAggregatedStats(), null, 2);
  }

  /**
   * Reset all cost trackers (alias for resetAll for HTTP API compatibility)
   */
  reset(): void {
    this.resetAll();
  }

  /**
   * Reset all cost trackers
   */
  resetAll(): void {
    this.globalTracker.reset();

    for (const tracker of this.trackers.values()) {
      tracker.reset();
    }
  }

  /**
   * Clear all cost trackers
   */
  clear(): void {
    this.trackers.clear();
  }
}
