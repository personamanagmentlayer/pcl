/**
 * PCL Runtime - Provider Adapter
 *
 * Bridges the new provider system (src/providers/) with the runtime interface
 * Allows the runtime to use the new 8-provider system with all its features
 */

import type {
  Provider,
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
  Message as NewMessage,
  ModelInfo,
  ToolDefinition,
  TokenUsage as ProviderTokenUsage,
} from '../../providers/provider-interface';

import {
  historyRole,
  type AIProvider,
  type GenerationRequest,
  type GenerationResponse,
  type GenerationChunk,
  type ProviderCapabilities as RuntimeCapabilities,
  type ToolCall,
  type TokenUsage,
  type FinishReason,
} from './index';
import { refuseImages } from './images';

export interface ProviderAdapterOptions {
  /**
   * Model used when a request does not select one (no tier mapping). Without
   * it such requests fail instead of sending a placeholder model name.
   */
  readonly defaultModel?: string;
}

/**
 * Adapter that wraps a new Provider to work with the runtime AIProvider interface
 */
export class ProviderAdapter implements AIProvider {
  /**
   * Model catalogue, once `refreshModels()` has read it. `capabilities` is a
   * synchronous member of `AIProvider`, so it can only report what is already
   * known: until the catalogue is loaded it reports the provider's own declared
   * limits and no model list, rather than a list that fills in later.
   */
  private modelCatalogue: readonly ModelInfo[] | null = null;

  constructor(
    private readonly provider: Provider,
    private readonly options: ProviderAdapterOptions = {}
  ) {}

  get name(): string {
    return this.provider.name;
  }

  /** True once the model catalogue has been read. */
  get modelsLoaded(): boolean {
    return this.modelCatalogue !== null;
  }

  /**
   * Reads the provider's model catalogue so `capabilities` can report the model
   * ids and the largest context window across them. Call it once after
   * construction; a failure is the caller's to handle, not swallowed here.
   */
  async refreshModels(): Promise<void> {
    this.modelCatalogue = await this.provider.getModels();
  }

  get capabilities(): RuntimeCapabilities {
    const caps = this.provider.getCapabilities();
    const catalogue = this.modelCatalogue ?? [];

    const maxContextWindow = catalogue.reduce(
      (widest, model) => Math.max(widest, model.capabilities.maxContextTokens),
      caps.maxContextTokens
    );
    const maxTokens = catalogue.reduce(
      (largest, model) => Math.max(largest, model.capabilities.maxOutputTokens),
      caps.maxOutputTokens
    );

    return {
      streaming: caps.streaming,
      toolCalling: caps.functionCalling,
      // Never the adapted provider's own flag (ADR-063): of the deprecated
      // layer's clients only one reads an image part, the others would drop
      // or stringify it, and none can be exercised from here. An adapter
      // that promised vision would answer about images nobody sent.
      vision: false,
      maxTokens,
      maxContextWindow,
      models: catalogue.map((model) => model.id),
      // The bridged `Provider` interface has no notion of an owned namespace,
      // and the catalogue is loaded asynchronously, so there is nothing here
      // that can decide. Unchecked, with the reason, rather than a scheme
      // guessed from a provider name.
      modelNamespace: {
        kind: 'unconstrained',
        why: `the adapted provider "${this.provider.name}" declares no model namespace`,
      },
    };
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const completionRequest = this.convertToCompletionRequest(request);
    const response = await this.provider.complete(completionRequest);
    return this.convertToGenerationResponse(response);
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const completionRequest = this.convertToCompletionRequest(request);
    for await (const chunk of this.provider.stream(completionRequest)) {
      yield this.convertToGenerationChunk(chunk);
    }
  }

  countTokens(text: string): number {
    // This is async in the provider but sync in runtime
    // We'll use a rough estimate for now (4 chars per token)
    // The provider's countTokens will be called async if needed
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert runtime GenerationRequest to provider CompletionRequest
   */
  private convertToCompletionRequest(
    request: GenerationRequest
  ): CompletionRequest {
    refuseImages(this.provider.name, request);
    const model = request.model ?? this.options.defaultModel;
    if (!model) {
      throw new Error(
        `No model selected for provider "${this.provider.name}": map the persona's tier to a model (createRuntime({ tierModels })) or create the adapter with { defaultModel }`
      );
    }

    const messages: NewMessage[] = [];
    const persona = request.metadata?.persona;
    for (const msg of request.history ?? []) {
      messages.push({ role: historyRole(msg, persona), content: msg.content });
    }
    messages.push({ role: 'user', content: request.prompt });

    const tools: ToolDefinition[] | undefined = request.tools?.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: 'object' as const,
        properties: tool.parameters.properties,
        required: tool.parameters.required
          ? [...tool.parameters.required]
          : undefined,
      },
    }));

    // request.metadata (persona, run and step ids) stays inside the runtime:
    // it is correlation data, not something to send to a third-party API.
    return {
      model,
      messages,
      system: request.systemPrompt,
      maxTokens: request.maxTokens,
      temperature: request.temperature,
      topP: request.topP,
      stopSequences: request.stopSequences
        ? [...request.stopSequences]
        : undefined,
      tools,
      cache: request.cache,
      signal: request.signal,
    };
  }

  /**
   * Convert provider CompletionResponse to runtime GenerationResponse
   */
  private convertToGenerationResponse(
    response: CompletionResponse
  ): GenerationResponse {
    const toolCalls: ToolCall[] | undefined = response.functionCall
      ? [
          {
            name: response.functionCall.name,
            arguments: JSON.parse(response.functionCall.arguments),
            id: `call_${Date.now()}`,
          },
        ]
      : undefined;

    return {
      content: response.content,
      finishReason: this.convertFinishReason(response.finishReason),
      usage: this.convertTokenUsage(response.usage),
      toolCalls,
      metadata: { ...response.metadata, model: response.model },
    };
  }

  /**
   * Convert provider StreamChunk to runtime GenerationChunk
   */
  private convertToGenerationChunk(chunk: StreamChunk): GenerationChunk {
    return {
      content: chunk.content,
      done: chunk.done,
      finishReason: chunk.finishReason
        ? this.convertFinishReason(chunk.finishReason)
        : undefined,
      usage: chunk.usage ? this.convertTokenUsage(chunk.usage) : undefined,
    };
  }

  /**
   * Convert provider finish reason to runtime finish reason
   */
  private convertFinishReason(
    reason: 'stop' | 'length' | 'function_call' | 'content_filter' | 'error'
  ): FinishReason {
    switch (reason) {
      case 'function_call':
        return 'tool_use';
      case 'content_filter':
      case 'error':
        return 'error';
      default:
        return reason; // 'stop', 'length'
    }
  }

  /**
   * Convert provider token usage to runtime token usage
   */
  private convertTokenUsage(usage: ProviderTokenUsage): TokenUsage {
    return {
      promptTokens: usage.inputTokens,
      completionTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      ...(usage.cacheReadTokens !== undefined && {
        cacheReadTokens: usage.cacheReadTokens,
      }),
      ...(usage.cacheWriteTokens !== undefined && {
        cacheWriteTokens: usage.cacheWriteTokens,
      }),
    };
  }
}

/**
 * Create an AIProvider adapter from a new Provider instance.
 *
 * The returned adapter reports the provider's declared limits and no model
 * list. To have `capabilities.models` populated, use
 * {@link createProviderAdapterWithModels}, or call `refreshModels()` on a
 * `ProviderAdapter` you construct yourself.
 */
export function createProviderAdapter(
  provider: Provider,
  options: ProviderAdapterOptions = {}
): AIProvider {
  return new ProviderAdapter(provider, options);
}

/**
 * Same adapter, with the model catalogue already read, so `capabilities`
 * reports the model ids and the widest context window from the first call.
 * Rejects if the provider cannot list its models.
 */
export async function createProviderAdapterWithModels(
  provider: Provider,
  options: ProviderAdapterOptions = {}
): Promise<AIProvider> {
  const adapter = new ProviderAdapter(provider, options);
  await adapter.refreshModels();
  return adapter;
}
