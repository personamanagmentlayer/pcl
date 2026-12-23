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

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source: { type: 'base64' | 'url'; media_type: string; data: string };
    }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | { type: 'tool_result'; tool_use_id: string; content: string };

/**
 * Anthropic message format
 */
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

function textOf(content: Message['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) && content.type === 'text') return content.text;
  return JSON.stringify(content);
}

/** Anthropic takes a call's input as an object; the history carries it as JSON text. */
function toolUseInput(call: {
  name: string;
  arguments: string;
}): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Provider anthropic: the arguments of function call "${call.name}" in the history are not a JSON object`
    );
  }
  return parsed as Record<string, unknown>;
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

  /**
   * Refuses a request with tools: a `StreamChunk` has no field for a tool
   * call, so streaming it would end a turn on a call the caller never sees.
   */
  protected async *doStream(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk> {
    if (request.tools && request.tools.length > 0) {
      throw new Error(
        "Provider anthropic: a streamed response cannot carry a tool call; send a request with tools through complete(), or use the runtime's AnthropicProvider"
      );
    }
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

          let event;
          try {
            event = JSON.parse(data);
          } catch {
            // A dropped event is a hole in the answer that would pass as
            // whole. The parse error is not carried: it quotes the body.
            throw new Error('Provider anthropic: unreadable stream event');
          }
          if (typeof event !== 'object' || event === null) {
            throw new Error('Provider anthropic: unreadable stream event');
          }

          if (event.type === 'error') {
            // Only the error type is named: its message may quote the request.
            const kind =
              typeof event.error?.type === 'string'
                ? event.error.type
                : 'unknown';
            throw new Error(
              `Provider anthropic: the stream reported an error (${kind})`
            );
          }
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
              finishReason: this.convertFinishReason(stopReason ?? 'end_turn'),
              usage: startUsage
                ? convertAnthropicUsage(startUsage, totalOutputTokens)
                : undefined,
            };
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
    const systemTexts: string[] = request.system ? [request.system] : [];

    // The history carries no call ids, and the API pairs each tool_result
    // with the tool_use it answers by id: ids are numbered in history order,
    // and a result answers the earliest unanswered call of the same name.
    const unanswered: Array<{ id: string; name: string }> = [];
    let callCount = 0;

    for (const message of request.messages) {
      if (message.role === 'system') {
        // Anthropic has no system turn: it joins the system prompt.
        systemTexts.push(textOf(message.content));
        continue;
      }

      if (message.role === 'function') {
        const result = message.functionResponse;
        if (!result) {
          throw new Error(
            "Provider anthropic: a 'function' message must carry functionResponse { name, content }"
          );
        }
        const index = unanswered.findIndex((call) => call.name === result.name);
        if (index === -1) {
          throw new Error(
            `Provider anthropic: the result of "${result.name}" answers no earlier assistant function call in the history`
          );
        }
        const [call] = unanswered.splice(index, 1);
        messages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: call.id,
              content: result.content,
            },
          ],
        });
        continue;
      }

      if (message.role === 'assistant' && message.functionCall) {
        const id = `call_${callCount++}`;
        unanswered.push({ id, name: message.functionCall.name });
        const blocks: AnthropicContentBlock[] = [];
        const text = textOf(message.content);
        if (text) blocks.push({ type: 'text', text });
        blocks.push({
          type: 'tool_use',
          id,
          name: message.functionCall.name,
          input: toolUseInput(message.functionCall),
        });
        messages.push({ role: 'assistant', content: blocks });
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

    if (request.cache?.systemPrompt && systemTexts.length > 0) {
      // A cache breakpoint on the last system block lets later calls of the
      // same persona read the whole system prompt from the cache within the TTL.
      anthropicRequest.system = systemTexts.map((text, index) =>
        index === systemTexts.length - 1
          ? {
              type: 'text' as const,
              text,
              cache_control: { type: 'ephemeral' as const },
            }
          : { type: 'text' as const, text }
      );
    } else if (systemTexts.length === 1) {
      anthropicRequest.system = systemTexts[0];
    } else if (systemTexts.length > 1) {
      anthropicRequest.system = systemTexts.map((text) => ({
        type: 'text' as const,
        text,
      }));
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

    if (request.tools && request.tools.length > 0) {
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

    const toolUses = response.content.filter((c) => c.type === 'tool_use');
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (toolUses.length > 1) {
      throw new Error(
        `Provider anthropic: the model requested ${toolUses.length} tool calls in one turn; this provider interface carries one. Use the runtime's AnthropicProvider, which carries several.`
      );
    }
    const toolUse = toolUses[0];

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
