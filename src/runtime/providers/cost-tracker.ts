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
} from '../../providers/anthropic-models';
import type { TokenUsage } from './index';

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

export const KNOWN_MODEL_PRICING: Record<string, ModelPricing> = {
  // Anthropic Claude — current models (see providers/anthropic-models.ts)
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

// ─────────────────────────────────────────────────────────────────────────────
// Usage Record
// ─────────────────────────────────────────────────────────────────────────────

export interface UsageRecord {
  readonly timestamp: Date;
  readonly provider: string;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly cost: number;
  /** False when the model had no pricing: `cost` is then 0 but unknown. */
  readonly pricingKnown: boolean;
  readonly metadata?: Record<string, unknown>;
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
    knownPricing: Record<string, ModelPricing> = KNOWN_MODEL_PRICING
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
  private readonly records: UsageRecord[] = [];
  private readonly calculator: CostCalculator;
  private totalCost = 0;

  constructor(calculator?: CostCalculator) {
    this.calculator = calculator || new CostCalculator();
  }

  /**
   * Record a usage event
   */
  record(
    provider: string,
    model: string,
    usage: TokenUsage,
    metadata?: Record<string, unknown>
  ): UsageRecord {
    const breakdown = this.calculator.calculateCostBreakdown(usage, model);

    const record: UsageRecord = {
      timestamp: new Date(),
      provider,
      model,
      usage,
      cost: breakdown.total,
      pricingKnown: breakdown.known,
      metadata,
    };

    this.records.push(record);
    this.totalCost += breakdown.total;

    return record;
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
    return this.records
      .filter((r) => r.provider === provider)
      .reduce((sum, r) => sum + r.cost, 0);
  }

  /**
   * Get cost for a specific model
   */
  getModelCost(model: string): number {
    return this.records
      .filter((r) => r.model === model)
      .reduce((sum, r) => sum + r.cost, 0);
  }

  /**
   * Get cost for a time period
   */
  getCostForPeriod(start: Date, end: Date): number {
    return this.records
      .filter((r) => r.timestamp >= start && r.timestamp <= end)
      .reduce((sum, r) => sum + r.cost, 0);
  }

  /**
   * Get all usage records
   */
  getRecords(): readonly UsageRecord[] {
    return this.records;
  }

  /**
   * Get usage statistics
   */
  getStats() {
    const sum = (select: (r: UsageRecord) => number) =>
      this.records.reduce((total, r) => total + select(r), 0);

    const totalTokens = sum((r) => r.usage.totalTokens);
    const totalPromptTokens = sum((r) => r.usage.promptTokens);
    const totalCompletionTokens = sum((r) => r.usage.completionTokens);
    const totalCacheReadTokens = sum((r) => r.usage.cacheReadTokens ?? 0);
    const totalCacheWriteTokens = sum((r) => r.usage.cacheWriteTokens ?? 0);

    // Group by provider
    const byProvider = new Map<string, { cost: number; tokens: number }>();
    for (const record of this.records) {
      const existing = byProvider.get(record.provider) || {
        cost: 0,
        tokens: 0,
      };
      byProvider.set(record.provider, {
        cost: existing.cost + record.cost,
        tokens: existing.tokens + record.usage.totalTokens,
      });
    }

    // Group by model
    const byModel = new Map<
      string,
      { cost: number; tokens: number; requests: number }
    >();
    for (const record of this.records) {
      const existing = byModel.get(record.model) || {
        cost: 0,
        tokens: 0,
        requests: 0,
      };
      byModel.set(record.model, {
        cost: existing.cost + record.cost,
        tokens: existing.tokens + record.usage.totalTokens,
        requests: existing.requests + 1,
      });
    }

    const unpriced = this.records.filter((r) => !r.pricingKnown);

    return {
      totalCost: this.totalCost,
      totalTokens,
      totalPromptTokens,
      totalCompletionTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      requestCount: this.records.length,
      /** Requests whose cost is unknown and therefore absent from totalCost. */
      unpricedRequestCount: unpriced.length,
      unpricedModels: [...new Set(unpriced.map((r) => r.model))].sort(),
      byProvider: Object.fromEntries(byProvider),
      byModel: Object.fromEntries(byModel),
      averageCostPerRequest: this.totalCost / this.records.length || 0,
      averageTokensPerRequest: totalTokens / this.records.length || 0,
    };
  }

  /**
   * Reset the tracker
   */
  reset(): void {
    this.records.length = 0;
    this.totalCost = 0;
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
    ];

    const rows = this.records.map((r) => [
      r.timestamp.toISOString(),
      r.provider,
      r.model,
      r.usage.promptTokens,
      r.usage.completionTokens,
      r.usage.totalTokens,
      r.usage.cacheReadTokens ?? 0,
      r.usage.cacheWriteTokens ?? 0,
      r.cost.toFixed(6),
      r.pricingKnown,
    ]);

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cost Tracker Registry
// ─────────────────────────────────────────────────────────────────────────────

export class CostTrackerRegistry {
  private readonly trackers = new Map<string, CostTracker>();
  private readonly globalTracker: CostTracker;

  constructor() {
    this.globalTracker = new CostTracker();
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

    const tracker = new CostTracker();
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
      tracker = new CostTracker();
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
            `${provider},${model},${modelStats.requests},${modelStats.tokens},${modelStats.cost}`
          );
        }
      } else {
        lines.push(
          `${provider},All,${providerStats.requestCount},${providerStats.totalTokens},${providerStats.totalCost}`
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
