// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - DeepSeek Provider
// DeepSeek AI models with OpenAI-compatible API
// ═══════════════════════════════════════════════════════════════════════════════

import type { ProviderCapabilities } from './index';
import { modelsNamed } from './index';
import {
  OpenAICompatibleProvider,
  openAICompatibleClient,
} from './openai-compatible';

// ─────────────────────────────────────────────────────────────────────────────
// DeepSeek Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface DeepSeekProviderConfig {
  /** DeepSeek API key (get from https://platform.deepseek.com/) */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Base URL (defaults to DeepSeek's API endpoint) */
  baseUrl?: string;

  /**
   * Ask for token log-probabilities so each answer's confidence is measured
   * (ADR-052). Off by default — see `OpenAICompatibleOptions.logprobs`.
   */
  logprobs?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// DeepSeek Provider
// ─────────────────────────────────────────────────────────────────────────────

export class DeepSeekProvider extends OpenAICompatibleProvider {
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: false, // DeepSeek doesn't support vision yet
    maxTokens: 8192,
    maxContextWindow: 64_000, // 64K tokens for DeepSeek
    models: ['deepseek-chat', 'deepseek-coder'],
    modelNamespace: modelsNamed('DeepSeek model ids (deepseek-*)', 'deepseek-'),
    // Measured from `logprobs` when the host turns it on (ADR-052);
    // `deepseek-reasoner` refuses the parameter.
    confidence: this.confidenceCapability(),
  };

  constructor(config: DeepSeekProviderConfig) {
    if (!config.apiKey) {
      throw new Error('DeepSeek API key is required');
    }
    super(
      {
        name: 'deepseek',
        label: 'DeepSeek',
        generateError: 'DeepSeek generation failed',
        streamError: 'DeepSeek streaming failed',
        streamUsageOption: true,
        defaultTemperature: 0.7,
      },
      // DeepSeek uses an OpenAI-compatible API
      openAICompatibleClient({
        vendor: 'DeepSeek',
        apiKey: config.apiKey,
        baseURL: config.baseUrl ?? 'https://api.deepseek.com/v1',
      }),
      config.defaultModel ?? 'deepseek-chat',
      { logprobs: config.logprobs }
    );
  }
}
