/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Providers — **deprecated layer**
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * @deprecated Use `src/runtime/providers` instead. This layer is maintained for
 * compatibility and will be removed in a major version.
 *
 * Two provider layers have coexisted since before the governed-execution work:
 * this one (a `Provider` interface over `CompletionRequest` /
 * `CompletionResponse`) and the runtime's own (`AIProvider` over
 * `GenerationRequest` / `GenerationResponse`). The runtime reaches this one
 * only through `runtime/providers/provider-adapter.ts`.
 *
 * **Why this one is the deprecated half**, decided on 2026-10-05 rather than
 * left as a status quo: every piece of infrastructure the language actually
 * governs with is built on the runtime's interface — health monitoring, the
 * fallback chain, the cost tracker, prompt caching, and the declared
 * `providers { }` mechanisms of ADR-011 (chain, route, ensemble). A persona's
 * contract, its streaming regime and its token budget all sit on `AIProvider`.
 * Converging the other way would mean rewriting all of that against this
 * interface.
 *
 * **Why deprecation rather than a merge.** Merging would mean reconciling
 * fifteen concrete API clients across the two layers, and none of them can be
 * exercised here: there is no network route to any provider and no way to add a
 * test double that proves a merged client still speaks the real protocol.
 * Unverified API clients in the layer every invocation passes through is not a
 * trade worth making, and a silent status quo is the one outcome the roadmap
 * forbids. So the choice is recorded, with its reason, and the adapter stays
 * until a major version removes it.
 *
 * **Migration** (ADR-051, 2026-12-17): every class here has its replacement
 * among `@pcl/sdk`'s root exports, each an `AIProvider` handed to
 * `createRuntime({ providers })`:
 *
 *   AnthropicProvider → AnthropicProvider     OllamaProvider  → OllamaProvider
 *   OpenAIProvider    → OpenAIProvider        MistralProvider → MistralProvider
 *   GoogleProvider    → GeminiProvider        GroqProvider    → GroqProvider
 *   DeepSeekProvider  → DeepSeekProvider      CohereProvider  → CohereProvider
 *
 * The runtime also ships `AzureOpenAIProvider` and `BedrockProvider`, which
 * this layer never had. Until 2026-12-17 Mistral, Groq and Cohere had no
 * replacement, so this note promised a migration three of eight classes could
 * not make; ADR-051 built them in the runtime layer rather than merging these
 * — the reasoning above still holds for the five that overlap.
 *
 * The configuration moves from `initialize(config)` to the constructor, and
 * the request shape from `CompletionRequest` to `GenerationRequest`. The
 * adapter (`createProviderAdapter`) remains for a host that already holds a
 * `Provider` from this layer, until the major version that removes both.
 */

// Export interfaces
export type {
  Provider,
  ProviderConfig,
  ProviderCapabilities,
  ProviderFactory,
  ProviderRegistryEntry,
  ModelInfo,
  Message,
  MessageRole,
  MessageContent,
  ToolDefinition,
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
  TokenUsage,
} from './provider-interface';

// Export base provider
export { BaseProvider } from './base-provider';

// Export registry
export {
  ProviderRegistry,
  getProviderRegistry,
  registerProvider,
  getProvider,
  listProviders,
} from './provider-registry';

// Export providers
export { AnthropicProvider } from './anthropic-provider';
export { OpenAIProvider } from './openai-provider';
export { GoogleProvider } from './google-provider';
export { DeepSeekProvider } from './deepseek-provider';
export { OllamaProvider } from './ollama-provider';
export { MistralProvider } from './mistral-provider';
export { GroqProvider } from './groq-provider';
export { CohereProvider } from './cohere-provider';

// Auto-register built-in providers
import { AnthropicProvider } from './anthropic-provider';
import { OpenAIProvider } from './openai-provider';
import { GoogleProvider } from './google-provider';
import { DeepSeekProvider } from './deepseek-provider';
import { OllamaProvider } from './ollama-provider';
import { MistralProvider } from './mistral-provider';
import { GroqProvider } from './groq-provider';
import { CohereProvider } from './cohere-provider';
import { registerProvider } from './provider-registry';
import { packageVersion } from '../package-version.js';

// Register Anthropic provider
registerProvider({
  factory: (config) => new AnthropicProvider(),
  metadata: {
    name: 'anthropic',
    displayName: 'Anthropic',
    description: 'Anthropic Claude models (3.5 Sonnet, 3.5 Haiku, 3 Opus)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://anthropic.com',
    documentation: 'https://docs.anthropic.com',
  },
});

// Register OpenAI provider
registerProvider({
  factory: (config) => new OpenAIProvider(),
  metadata: {
    name: 'openai',
    displayName: 'OpenAI',
    description: 'OpenAI GPT models (GPT-4 Turbo, GPT-4o, GPT-3.5 Turbo)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://openai.com',
    documentation: 'https://platform.openai.com/docs',
  },
});

// Register Google provider
registerProvider({
  factory: (config) => new GoogleProvider(),
  metadata: {
    name: 'google',
    displayName: 'Google',
    description:
      'Google Gemini models (Gemini 2.0 Flash, Gemini 1.5 Pro/Flash)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://ai.google.dev',
    documentation: 'https://ai.google.dev/docs',
  },
});

// Register DeepSeek provider
registerProvider({
  factory: (config) => new DeepSeekProvider(),
  metadata: {
    name: 'deepseek',
    displayName: 'DeepSeek',
    description: 'DeepSeek models (DeepSeek Chat, DeepSeek Coder)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://www.deepseek.com',
    documentation: 'https://platform.deepseek.com/api-docs',
  },
});

// Register Ollama provider
registerProvider({
  factory: (config) => new OllamaProvider(),
  metadata: {
    name: 'ollama',
    displayName: 'Ollama',
    description: 'Ollama local models (Llama, Mistral, Gemma, and more)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://ollama.com',
    documentation: 'https://github.com/ollama/ollama/blob/main/docs/api.md',
  },
});

// Register Mistral AI provider
registerProvider({
  factory: (config) => new MistralProvider(),
  metadata: {
    name: 'mistral',
    displayName: 'Mistral AI',
    description: 'Mistral AI models (Large, Small, Codestral, Nemo)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://mistral.ai',
    documentation: 'https://docs.mistral.ai',
  },
});

// Register Groq provider
registerProvider({
  factory: (config) => new GroqProvider(),
  metadata: {
    name: 'groq',
    displayName: 'Groq',
    description: 'Groq ultra-fast inference (Llama, Mixtral, Gemma)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://groq.com',
    documentation: 'https://console.groq.com/docs',
  },
});

// Register Cohere provider
registerProvider({
  factory: (config) => new CohereProvider(),
  metadata: {
    name: 'cohere',
    displayName: 'Cohere',
    description: 'Cohere models (Command R+, Command R, Command Light)',
    get version() {
      return packageVersion();
    },
    homepage: 'https://cohere.com',
    documentation: 'https://docs.cohere.com',
  },
});
