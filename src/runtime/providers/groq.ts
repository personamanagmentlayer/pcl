// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Groq Provider
// Groq's OpenAI-compatible inference endpoint
// ═══════════════════════════════════════════════════════════════════════════════
//
// Replaces `src/providers/groq-provider.ts` (the deprecated layer) as the
// runtime's own Groq client, so a host migrating off that layer has a target
// (ADR-051). Verified here against the OpenAI SDK's request shapes with a
// mocked client; never against the live API — this host has no network route
// to it.

import type OpenAI from 'openai';
import type { ProviderCapabilities } from './index';
import {
  OpenAICompatibleProvider,
  openAICompatibleClient,
} from './openai-compatible';

export interface GroqProviderConfig {
  /** Groq API key (https://console.groq.com/) */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Base URL (defaults to https://api.groq.com/openai/v1) */
  baseUrl?: string;
}

export class GroqProvider extends OpenAICompatibleProvider {
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: false,
    maxTokens: 32_768,
    maxContextWindow: 131_072, // Llama 3.3 70B on Groq
    models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
    ],
    // Groq hosts other vendors' open models under its own ids — `llama-*`,
    // `openai/gpt-oss-*`, `qwen/*`, `deepseek-r1-distill-*` — so any scheme
    // drawn for it would cross-claim DeepSeek's or Ollama's. Unchecked, and
    // said so, as an Ollama tag is.
    modelNamespace: {
      kind: 'unconstrained',
      why: "Groq serves other vendors' open models under ids that overlap their own schemes (llama-*, deepseek-*, openai/*)",
    },
    // Groq's API refuses `logprobs` (documented as unsupported, to our
    // knowledge — unverifiable from this host), so this provider never
    // requests it and every answer carries the declared estimate (ADR-052).
    confidence: this.confidenceCapability(),
  };

  constructor(config: GroqProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Groq API key is required');
    }
    super(
      {
        name: 'groq',
        label: 'Groq',
        generateError: 'Groq generation failed',
        streamError: 'Groq streaming failed',
        streamUsageOption: false,
      },
      openAICompatibleClient({
        vendor: 'Groq',
        apiKey: config.apiKey,
        baseURL: config.baseUrl ?? 'https://api.groq.com/openai/v1',
      }),
      config.defaultModel ?? 'llama-3.3-70b-versatile'
    );
  }

  /** Groq sends a stream's usage as `x_groq.usage` on its last chunk. */
  protected override chunkUsage(
    chunk: OpenAI.Chat.ChatCompletionChunk
  ): OpenAI.CompletionUsage | undefined {
    const groq = (chunk as { x_groq?: { usage?: OpenAI.CompletionUsage } })
      .x_groq;
    return chunk.usage ?? groq?.usage ?? undefined;
  }
}
