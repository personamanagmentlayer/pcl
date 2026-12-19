/**
 * PCL Anthropic Provider
 *
 * Implementation for Anthropic Claude models
 */

import {
  ANTHROPIC_MODEL_CATALOG,
  rejectsSamplingParameters,
} from '../runtime/providers/anthropic-models';
import { BaseProvider } from './base-provider';
import type {
  ProviderConfig,
  ProviderCapabilities,
  ModelInfo,
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
  Message,
  TokenUsage,
  ToolDefinition,
} from './provider-interface';
import { packageVersion } from '../package-version.js';

/**
 * Anthropic API configuration
 */
interface AnthropicConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
}

/**
 * Anthropic message format
 */
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content:
    | string
    | Array<{
        type: 'text' | 'image';
        text?: string;
        source?: {
          type: 'base64' | 'url';
          media_type: string;
          data: string;
        };
      }>;
}

/**
 * Anthropic completion request
 */
interface AnthropicCompletionRequest {
  model: string;
  messages: AnthropicMessage[];
  system?:
    | string
    | Array<{
        type: 'text';
        text: string;
        cache_control?: { type: 'ephemeral' };
      }>;
  max_tokens: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: Array<{
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
  }>;
  metadata?: Record<string, unknown>;
}

/**
 * Anthropic completion response
 */
interface AnthropicCompletionResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  content: Array<{
    type: 'text' | 'tool_use';
    text?: string;
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
  }>;
  model: string;
  stop_reason:
    | 'end_turn'
    | 'max_tokens'
    | 'stop_sequence'
    | 'tool_use'
    | 'pause_turn'
    | 'refusal';
  stop_sequence?: string | null;
  usage: AnthropicUsage;
}

/** `input_tokens` excludes the cached parts of the prompt. */
interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** Reports all input tokens, with the cached parts broken out. */
function convertAnthropicUsage(
  usage: Pick<
    AnthropicUsage,
    'input_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens'
  >,
  outputTokens: number
): TokenUsage {
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const inputTokens = usage.input_tokens + cacheWriteTokens + cacheReadTokens;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/**
 * Available Anthropic models
 */
const ANTHROPIC_MODELS: ModelInfo[] = ANTHROPIC_MODEL_CATALOG.map((model) => {
  const sampling = !rejectsSamplingParameters(model.id);
  return {
    id: model.id,
    name: model.name,
    description: `${model.name} (${model.contextWindow.toLocaleString('en-US')}-token context)`,
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      temperature: sampling,
      topP: sampling,
      topK: sampling,
      stopSequences: true,
      chatHistory: true,
    },
    // ModelInfo costs are per token.
    inputTokenCost: model.inputPer1M / 1_000_000,
    outputTokenCost: model.outputPer1M / 1_000_000,
  };
});

/**
 * Anthropic provider implementation
 */
export class AnthropicProvider extends BaseProvider {
  readonly name = 'anthropic';
  readonly displayName = 'Anthropic';
  readonly version = packageVersion();

  private apiKey: string = '';
  private baseUrl: string = 'https://api.anthropic.com/v1';
  private readonly apiVersion = '2023-06-01';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const anthropicConfig = config as AnthropicConfig;
    this.apiKey = anthropicConfig.apiKey;
    if (anthropicConfig.baseUrl) {
      this.baseUrl = anthropicConfig.baseUrl;
    }

    // Cache models
    for (const model of ANTHROPIC_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const anthropicConfig = config as AnthropicConfig;
    if (!anthropicConfig.apiKey) {
      throw new Error('Anthropic API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return ANTHROPIC_MODELS;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 200000,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: true,
      stopSequences: true,
      chatHistory: true,
    };
  }

  protected async doComplete(
    request: CompletionRequest
  ): Promise<CompletionResponse> {
    const anthropicRequest = this.convertRequest(request);

    const response = await this.fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': this.apiVersion,
      },
      body: JSON.stringify(anthropicRequest),
      signal: request.signal,
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const anthropicResponse =
      await this.parseJsonResponse<AnthropicCompletionResponse>(response);
    return this.convertResponse(anthropicResponse);
  }

  protected async *doStream(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk> {
    const anthropicRequest = this.convertRequest(request);
    anthropicRequest.stream = true;

    const response = await this.fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': this.apiVersion,
      },
      body: JSON.stringify(anthropicRequest),
      signal: request.signal,
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    if (!response.body) {
      throw new Error('Response body is null');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let startUsage: AnthropicUsage | null = null;
    let totalOutputTokens = 0;
    let stopReason: string | null = null;

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim() || !line.startsWith('data: ')) {
            continue;
          }

          const data = line.slice(6);
          if (data === '[DONE]') {
            continue;
          }

          try {
            const event = JSON.parse(data);

            if (event.type === 'content_block_delta' && event.delta?.text) {
              yield {
                content: event.delta.text,
                done: false,
              };
            } else if (event.type === 'message_start' && event.message?.usage) {
              // Input and cache counts are final in message_start.
              startUsage = event.message.usage as AnthropicUsage;
            } else if (event.type === 'message_delta') {
              if (event.usage) {
                totalOutputTokens = event.usage.output_tokens;
              }
              stopReason = event.delta?.stop_reason ?? stopReason;
            } else if (event.type === 'message_stop') {
              yield {
                content: '',
                done: true,
                finishReason: this.convertFinishReason(
                  stopReason ?? 'end_turn'
                ),
                usage: startUsage
                  ? convertAnthropicUsage(startUsage, totalOutputTokens)
                  : undefined,
              };
            }
          } catch (error) {
            if (this.config.debug) {
              console.error('[anthropic] Failed to parse SSE event:', error);
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async countTokens(text: string, model?: string): Promise<number> {
    // Anthropic uses approximately 4 characters per token
    // This is a rough estimate - for precise counting, use the Anthropic tokenizer API
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert PCL request to Anthropic format
   */
  private convertRequest(
    request: CompletionRequest
  ): AnthropicCompletionRequest {
    const messages: AnthropicMessage[] = [];

    for (const message of request.messages) {
      if (message.role === 'system') {
        // System messages handled separately in Anthropic
        continue;
      }

      const content = Array.isArray(message.content)
        ? message.content.map((c) => {
            if (typeof c === 'string') {
              return { type: 'text' as const, text: c };
            } else if (c.type === 'text') {
              return { type: 'text' as const, text: c.text };
            } else if (c.type === 'image' && c.source) {
              return {
                type: 'image' as const,
                source: {
                  type:
                    c.source.type === 'base64'
                      ? ('base64' as const)
                      : ('url' as const),
                  media_type: c.source.mediaType || 'image/png',
                  data: c.source.data || c.source.url || '',
                },
              };
            }
            return { type: 'text' as const, text: '' };
          })
        : typeof message.content === 'string'
          ? message.content
          : message.content.type === 'text'
            ? message.content.text
            : '';

      messages.push({
        role: message.role === 'user' ? 'user' : 'assistant',
        content,
      });
    }

    const anthropicRequest: AnthropicCompletionRequest = {
      model: request.model,
      messages,
      max_tokens: request.maxTokens || 4096,
    };

    if (request.system) {
      // A cache breakpoint on the system prompt lets later calls of the same
      // persona read it from the prompt cache within the TTL.
      anthropicRequest.system = request.cache?.systemPrompt
        ? [
            {
              type: 'text',
              text: request.system,
              cache_control: { type: 'ephemeral' },
            },
          ]
        : request.system;
    }

    // Current models reject sampling parameters with HTTP 400.
    if (!rejectsSamplingParameters(request.model)) {
      if (request.temperature !== undefined) {
        anthropicRequest.temperature = request.temperature;
      }

      if (request.topP !== undefined) {
        anthropicRequest.top_p = request.topP;
      }

      if (request.topK !== undefined) {
        anthropicRequest.top_k = request.topK;
      }
    }

    if (request.stopSequences) {
      anthropicRequest.stop_sequences = request.stopSequences;
    }

    if (request.tools) {
      anthropicRequest.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
    }

    if (request.metadata) {
      anthropicRequest.metadata = request.metadata;
    }

    return anthropicRequest;
  }

  /**
   * Convert Anthropic response to PCL format
   */
  private convertResponse(
    response: AnthropicCompletionResponse
  ): CompletionResponse {
    // Extract text content
    const textContent = response.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text || '')
      .join('');

    // Extract tool use if present
    const toolUse = response.content.find((c) => c.type === 'tool_use');

    const result: CompletionResponse = {
      content: textContent,
      finishReason: this.convertFinishReason(response.stop_reason),
      usage: convertAnthropicUsage(
        response.usage,
        response.usage.output_tokens
      ),
      model: response.model,
    };

    if (toolUse) {
      result.functionCall = {
        name: toolUse.name || '',
        arguments: JSON.stringify(toolUse.input || {}),
      };
    }

    return result;
  }

  /**
   * Convert Anthropic finish reason to PCL format
   */
  private convertFinishReason(
    reason: string | null | undefined
  ): 'stop' | 'length' | 'function_call' | 'content_filter' | 'error' {
    // Allowlist: a reason this client does not know (absent, new, filtered)
    // is an error, never a silent `stop` that would pass a cut answer as whole.
    switch (reason) {
      case 'end_turn':
        return 'stop';
      case 'max_tokens':
        return 'length';
      case 'tool_use':
        return 'function_call';
      case 'stop_sequence':
        return 'stop';
      case 'refusal':
        // A declined request is not a completion: report it as an error.
        return 'error';
      default:
        return 'error';
    }
  }
}
