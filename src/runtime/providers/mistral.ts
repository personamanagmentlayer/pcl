// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Mistral AI Provider
// Mistral's chat completions endpoint, which speaks the OpenAI protocol
// ═══════════════════════════════════════════════════════════════════════════════
//
// Replaces `src/providers/mistral-provider.ts` (the deprecated layer) as the
// runtime's own Mistral client, so a host migrating off that layer has a
// target (ADR-051). Verified here against the OpenAI SDK's request shapes with
// a mocked client; never against the live API — this host has no network
// route to it.

import type { ProviderCapabilities } from './index';
import { modelsNamed } from './index';
import {
  OpenAICompatibleProvider,
  openAICompatibleClient,
} from './openai-compatible';

export interface MistralProviderConfig {
  /** Mistral API key (https://console.mistral.ai/) */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Base URL (defaults to https://api.mistral.ai/v1) */
  baseUrl?: string;
}

export class MistralProvider extends OpenAICompatibleProvider {
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: false,
    maxTokens: 8192,
    maxContextWindow: 128_000, // Mistral Large / Small / Nemo
    models: [
      'mistral-large-latest',
      'mistral-medium-latest',
      'mistral-small-latest',
      'codestral-latest',
      'open-mistral-nemo',
      'ministral-8b-latest',
    ],
    // Mistral's own ids. Bedrock's `mistral.<model>` uses a dot, and an Ollama
    // tag `mistral` has no dash, so neither is claimed here.
    modelNamespace: modelsNamed(
      'Mistral model ids (mistral-*, open-mistral-*, open-mixtral-*, codestral-*, ministral-*, pixtral-*, magistral-*, devstral-*)',
      'mistral-',
      'open-mistral-',
      'open-mixtral-',
      'codestral-',
      'ministral-',
      'pixtral-',
      'magistral-',
      'devstral-'
    ),
    // Mistral's chat API documents no `logprobs` and rejects request fields
    // it does not define, so this provider never requests it: every answer
    // carries the declared estimate (ADR-052).
    confidence: this.confidenceCapability(),
  };

  constructor(config: MistralProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Mistral API key is required');
    }
    super(
      {
        name: 'mistral',
        label: 'Mistral',
        generateError: 'Mistral generation failed',
        streamError: 'Mistral streaming failed',
        // Mistral reports usage on the final chunk on its own and rejects
        // request fields it does not define.
        streamUsageOption: false,
      },
      openAICompatibleClient({
        vendor: 'Mistral',
        apiKey: config.apiKey,
        baseURL: config.baseUrl ?? 'https://api.mistral.ai/v1',
      }),
      config.defaultModel ?? 'mistral-large-latest'
    );
  }
}
