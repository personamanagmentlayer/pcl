// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Anthropic Provider
// Claude AI integration for persona execution
// ═══════════════════════════════════════════════════════════════════════════════

import Anthropic from '@anthropic-ai/sdk';
import {
  ANTHROPIC_MODEL_CATALOG,
  DEFAULT_ANTHROPIC_MODEL,
  rejectsSamplingParameters,
} from '../../providers/anthropic-models';
import {
  historyRole,
  modelsNamed,
  requestOptions,
  type AIProvider,
  type ProviderCapabilities,
  type GenerationRequest,
  type GenerationResponse,
  type GenerationChunk,
  type TokenUsage,
  type Tool,
  type ToolCall,
} from './index';

// ─────────────────────────────────────────────────────────────────────────────
// Anthropic Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface AnthropicProviderConfig {
  /** API key for Anthropic */
  apiKey: string;

  /** Default model to use */
  defaultModel?: string;

  /** Max retries on rate limit */
  maxRetries?: number;

  /** Base URL (for custom endpoints) */
  baseURL?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Anthropic Provider Implementation
// ─────────────────────────────────────────────────────────────────────────────

export class AnthropicProvider implements AIProvider {
  readonly name = 'anthropic';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: true,
    maxTokens: Math.max(
      ...ANTHROPIC_MODEL_CATALOG.map((m) => m.maxOutputTokens)
    ),
    maxContextWindow: Math.max(
      ...ANTHROPIC_MODEL_CATALOG.map((m) => m.contextWindow)
    ),
    models: ANTHROPIC_MODEL_CATALOG.map((m) => m.id),
    modelNamespace: modelsNamed('Anthropic model ids (claude-*)', 'claude-'),
  };

  private client: Anthropic;
  private defaultModel: string;

  constructor(config: AnthropicProviderConfig) {
    this.client = new Anthropic({
      apiKey: config.apiKey,
      maxRetries: config.maxRetries ?? 2,
      baseURL: config.baseURL,
    });

    this.defaultModel = config.defaultModel || DEFAULT_ANTHROPIC_MODEL;
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const { params, dropped } = this.buildParams(request);

    try {
      const response = await this.client.messages.create(
        params,
        ...requestOptions(request)
      );
      return this.parseResponse(response, dropped);
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Anthropic API error: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * Stream response chunks
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const { params } = this.buildParams(request);

    try {
      // `stream()` returns the stream synchronously; awaiting it also accepts
      // clients that resolve it asynchronously.
      const stream = await this.client.messages.stream(
        params,
        ...requestOptions(request)
      );

      let usage: TokenUsage | undefined;
      let startUsage: Anthropic.Usage | undefined;
      let stopReason: string | null = null;

      for await (const event of stream) {
        if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta'
        ) {
          yield { content: event.delta.text, done: false };
        } else if (event.type === 'message_start') {
          startUsage = event.message.usage;
        } else if (event.type === 'message_delta') {
          stopReason = event.delta.stop_reason ?? stopReason;
          if (startUsage) {
            usage = toTokenUsage(startUsage, event.usage.output_tokens);
          }
        } else if (event.type === 'message_stop') {
          yield {
            content: '',
            done: true,
            finishReason: mapStopReason(stopReason),
            usage,
          };
        }
      }
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Anthropic streaming error: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * Count tokens (approximate using Claude's estimation)
   */
  countTokens(text: string): number {
    // Claude uses ~4 characters per token on average
    // This is an approximation; use the official API for exact counts
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Helper Methods
  // ───────────────────────────────────────────────────────────────────────────

  private buildParams(request: GenerationRequest): {
    params: Anthropic.MessageCreateParamsNonStreaming;
    dropped: string[];
  } {
    const model = request.model || this.defaultModel;
    const dropped: string[] = [];
    const sampling = !rejectsSamplingParameters(model);
    if (!sampling) {
      if (request.temperature !== undefined) dropped.push('temperature');
      if (request.topP !== undefined) dropped.push('top_p');
    }

    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: request.maxTokens || 4096,
      system: this.buildSystem(request),
      messages: this.buildMessages(request),
      tools: request.tools ? this.convertTools(request.tools) : undefined,
      stop_sequences: request.stopSequences
        ? [...request.stopSequences]
        : undefined,
      ...(sampling && {
        temperature: request.temperature,
        top_p: request.topP,
      }),
    };

    return { params, dropped };
  }

  /**
   * The system prompt is the stable prefix of a persona's requests. With
   * `cache.systemPrompt`, it is sent as a text block with an ephemeral cache
   * breakpoint so later calls within the TTL read it from the cache.
   */
  private buildSystem(
    request: GenerationRequest
  ): string | Anthropic.TextBlockParam[] | undefined {
    if (!request.systemPrompt) return undefined;
    if (!request.cache?.systemPrompt) return request.systemPrompt;
    return [
      {
        type: 'text',
        text: request.systemPrompt,
        cache_control: { type: 'ephemeral' },
      },
    ];
  }

  private buildMessages(request: GenerationRequest): Anthropic.MessageParam[] {
    const persona = request.metadata?.persona;
    const messages: Anthropic.MessageParam[] = (request.history ?? []).map(
      (msg) => ({ role: historyRole(msg, persona), content: msg.content })
    );
    messages.push({ role: 'user', content: request.prompt });
    return messages;
  }

  private convertTools(tools: readonly Tool[]): Anthropic.Tool[] {
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters as Anthropic.Tool.InputSchema,
    }));
  }

  private parseResponse(
    response: Anthropic.Message,
    dropped: string[]
  ): GenerationResponse {
    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const block of response.content) {
      if (block.type === 'text') {
        content += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          name: block.name,
          arguments: block.input as Record<string, unknown>,
          id: block.id,
        });
      }
    }

    return {
      content,
      finishReason: mapStopReason(response.stop_reason),
      usage: toTokenUsage(response.usage, response.usage.output_tokens),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      metadata: {
        provider: 'anthropic',
        model: response.model,
        stopReason: response.stop_reason,
        id: response.id,
        ...(dropped.length > 0 && { droppedParameters: dropped }),
      },
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Configuration Methods
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Update the default model. Any model identifier is accepted: the API is
   * the authority on which models exist.
   */
  setDefaultModel(model: string): void {
    if (typeof model !== 'string' || model.trim() === '') {
      throw new Error('Model must be a non-empty string');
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

/**
 * Anthropic's `input_tokens` excludes cached tokens; the runtime reports all
 * input tokens in `promptTokens` and the cached parts separately.
 */
function toTokenUsage(
  usage: Anthropic.Usage,
  outputTokens: number
): TokenUsage {
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const promptTokens = usage.input_tokens + cacheWriteTokens + cacheReadTokens;
  return {
    promptTokens,
    completionTokens: outputTokens,
    totalTokens: promptTokens + outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/** A refusal is not a normal completion: it is reported as an error. */
function mapStopReason(
  reason: string | null
): GenerationResponse['finishReason'] {
  switch (reason) {
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_use';
    case 'refusal':
      return 'error';
    default:
      return 'stop';
  }
}
