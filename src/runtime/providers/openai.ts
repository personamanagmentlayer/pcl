// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - OpenAI Provider
// GPT/ChatGPT integration for persona execution
// ═══════════════════════════════════════════════════════════════════════════════

import type { ProviderCapabilities } from './index';
import { ModelNotOwnedError, ownedModels, providerOwnsModel } from './index';
import {
  OpenAICompatibleProvider,
  openAICompatibleClient,
} from './openai-compatible';

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface OpenAIProviderConfig {
  /** API key for OpenAI */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Organization ID (optional) */
  organization?: string;

  /** Base URL (for custom endpoints) */
  baseURL?: string;

  /** Max retries on rate limit */
  maxRetries?: number;

  /**
   * Ask for token log-probabilities so each answer's confidence is measured
   * (ADR-052). Off by default — see `OpenAICompatibleOptions.logprobs`.
   */
  logprobs?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI Provider Implementation
// ─────────────────────────────────────────────────────────────────────────────

export class OpenAIProvider extends OpenAICompatibleProvider {
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: true,
    maxTokens: 4096,
    maxContextWindow: 128_000, // GPT-4 Turbo context window
    models: [
      'gpt-4-turbo-preview',
      'gpt-4-0125-preview',
      'gpt-4-1106-preview',
      'gpt-4',
      'gpt-4-0613',
      'gpt-3.5-turbo',
      'gpt-3.5-turbo-0125',
      'gpt-3.5-turbo-1106',
    ],
    // Declared as a scheme, not from the list above: that list stops three
    // model generations back, and a vendor's naming outlives its catalogue.
    //
    // The reasoning-model family is matched with a boundary rather than as a
    // bare prefix. `o1`, `o3`, `o4` as prefixes owned `o1anything` and
    // `o4-whatever` — no collision with another shipped provider today, but a
    // namespace that claims arbitrary strings is one cross-claim away from
    // sending someone else's model id here.
    modelNamespace: ownedModels(
      'OpenAI model ids (gpt-*, o1/o3/o4 and -suffixed, chatgpt-*, text-embedding-*)',
      (model) => {
        const id = model.toLowerCase();
        return (
          id.startsWith('gpt-') ||
          id.startsWith('chatgpt-') ||
          id.startsWith('text-embedding-') ||
          /^o[134](?:-|$)/.test(id)
        );
      }
    ),
    // Measured from `logprobs` when the host turns it on (ADR-052).
    confidence: this.confidenceCapability(),
  };

  constructor(config: OpenAIProviderConfig) {
    super(
      {
        name: 'openai',
        label: 'OpenAI',
        generateError: 'OpenAI API error',
        streamError: 'OpenAI streaming error',
        streamUsageOption: true,
      },
      openAICompatibleClient({
        vendor: 'OpenAI',
        apiKey: config.apiKey,
        organization: config.organization,
        baseURL: config.baseURL ?? 'https://api.openai.com/v1',
        maxRetries: config.maxRetries ?? 2,
      }),
      config.defaultModel || 'gpt-4-turbo-preview',
      { logprobs: config.logprobs }
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Configuration Methods
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Update the default model
   */
  setDefaultModel(model: string): void {
    // Checked against the **namespace**, not against `capabilities.models`.
    //
    // That list stops at `gpt-4-turbo-preview`, three model generations back,
    // so this method refused `gpt-4o-mini` — a model the provider serves — while
    // the constructor's `defaultModel` was never checked at all. One path
    // validated against a stale catalogue and the other not validated: the
    // catalogue is a catalogue, and the naming scheme is what is stable.
    if (!providerOwnsModel(this, model)) {
      throw new ModelNotOwnedError(
        this.name,
        model,
        this.capabilities.modelNamespace?.kind === 'owned'
          ? this.capabilities.modelNamespace.describe
          : 'no declared namespace',
        'setDefaultModel refused it.'
      );
    }
    this.defaultModel = model;
  }

  /**
   * Get the current default model
   */
  getDefaultModel(): string {
    return this.defaultModel;
  }
}
