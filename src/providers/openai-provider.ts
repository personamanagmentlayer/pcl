/**
 * PCL OpenAI Provider
 *
 * Implementation for OpenAI GPT models
 */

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
} from './provider-interface';
import { packageVersion } from '../package-version.js';

/**
 * OpenAI API configuration
 */
interface OpenAIConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
  organization?: string;
}

/**
 * OpenAI message format
 */
interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

/**
 * OpenAI completion request
 */
interface OpenAICompletionRequest {
  model: string;
  messages: OpenAIMessage[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  stream?: boolean;
  stream_options?: { include_usage: boolean };
  tools?: Array<{
    type: 'function';
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  }>;
}

/**
 * OpenAI completion response
 */
interface OpenAICompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices?: Array<{
    index: number;
    message: {
      role: 'assistant';
      content: string | null;
      tool_calls?: OpenAIToolCall[];
    };
    finish_reason: string | null;
  }>;
  usage?: OpenAIUsage;
}

interface OpenAIStreamEvent {
  choices?: Array<{
    delta?: { content?: string };
    finish_reason?: string | null;
  }>;
  usage?: OpenAIUsage | null;
  error?: { type?: unknown; code?: unknown };
}

function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

function parseStreamEvent(data: string): OpenAIStreamEvent {
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    // A dropped event is a hole in the answer that would pass as whole. The
    // parse error is not carried: it quotes the body.
    throw new Error('Provider openai: unreadable stream event');
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    throw new Error('Provider openai: unreadable stream event');
  }
  const parsed = event as OpenAIStreamEvent;
  if (parsed.error) {
    // Only the error kind is named: its message may quote the request.
    const kind = [parsed.error.type, parsed.error.code].find(
      (value): value is string => typeof value === 'string'
    );
    throw new Error(
      `Provider openai: the stream reported an error (${kind ?? 'unknown'})`
    );
  }
  return parsed;
}

/** `prompt_tokens` includes `prompt_tokens_details.cached_tokens`. */
interface OpenAIUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

/** OpenAI caches prompt prefixes automatically; only reads are reported. */
function convertOpenAIUsage(usage: OpenAIUsage | undefined): TokenUsage {
  if (!usage) {
    throw new Error('Provider openai: the response carries no token usage');
  }
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
  };
}

/**
 * Available OpenAI models
 */
const OPENAI_MODELS: ModelInfo[] = [
  {
    id: 'gpt-4-turbo-2024-04-09',
    name: 'GPT-4 Turbo',
    description: 'Most capable GPT-4 model, 128K context',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 10.0 / 1000000, // $10 per million
    outputTokenCost: 30.0 / 1000000, // $30 per million
    version: '2024-04-09',
  },
  {
    id: 'gpt-4-0125-preview',
    name: 'GPT-4 0125',
    description: 'GPT-4 with improved instruction following',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 10.0 / 1000000,
    outputTokenCost: 30.0 / 1000000,
    version: '2024-01-25',
  },
  {
    id: 'gpt-3.5-turbo-0125',
    name: 'GPT-3.5 Turbo',
    description: 'Fast and cost-effective model',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 16385,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.5 / 1000000, // $0.50 per million
    outputTokenCost: 1.5 / 1000000, // $1.50 per million
    version: '2024-01-25',
  },
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    description: 'High intelligence flagship model, multimodal',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 2.5 / 1000000, // $2.50 per million
    outputTokenCost: 10.0 / 1000000, // $10.00 per million
    version: '2024-05-13',
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o Mini',
    description: 'Affordable small model for fast tasks',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 16384,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.15 / 1000000, // $0.15 per million
    outputTokenCost: 0.6 / 1000000, // $0.60 per million
    version: '2024-07-18',
  },
];

/**
 * OpenAI provider implementation
 */
export class OpenAIProvider extends BaseProvider {
  readonly name = 'openai';
  readonly displayName = 'OpenAI';
  readonly version = packageVersion();

  private apiKey: string = '';
  private organization?: string;
  private baseUrl: string = 'https://api.openai.com/v1';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const openaiConfig = config as OpenAIConfig;
    this.apiKey = openaiConfig.apiKey;
    this.organization = openaiConfig.organization;
    if (openaiConfig.baseUrl) {
      this.baseUrl = openaiConfig.baseUrl;
    }

    // Cache models
    for (const model of OPENAI_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const openaiConfig = config as OpenAIConfig;
    if (!openaiConfig.apiKey) {
      throw new Error('OpenAI API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return OPENAI_MODELS;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 16384,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    };
  }

  protected async doComplete(
    request: CompletionRequest
  ): Promise<CompletionResponse> {
    const openaiRequest = this.convertRequest(request);

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(openaiRequest),
      signal: request.signal,
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const openaiResponse =
      await this.parseJsonResponse<OpenAICompletionResponse>(response);
    return this.convertResponse(openaiResponse);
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
        "Provider openai: a streamed response cannot carry a tool call; send a request with tools through complete(), or use the runtime's OpenAIProvider"
      );
    }
    const openaiRequest = this.convertRequest(request);
    openaiRequest.stream = true;
    // Without this option the stream never reports token usage.
    openaiRequest.stream_options = { include_usage: true };

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(openaiRequest),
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
    let usage: TokenUsage | undefined;
    let pendingFinish: StreamChunk['finishReason'] | null = null;
    let finished = false;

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

          const event = parseStreamEvent(data);
          const choice = event.choices?.[0];

          if (choice?.delta?.content) {
            yield {
              content: choice.delta.content,
              done: false,
            };
          }

          // With stream_options.include_usage, usage arrives in a final
          // chunk that has no choices, after the finish reason.
          if (choice?.finish_reason) {
            pendingFinish = this.convertFinishReason(choice.finish_reason);
          }
          if (event.usage) {
            usage = convertOpenAIUsage(event.usage);
          }
          if (pendingFinish && event.usage) {
            yield {
              content: '',
              done: true,
              finishReason: pendingFinish,
              usage,
            };
            pendingFinish = null;
            finished = true;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    // Endpoints that ignore stream_options never send a usage chunk: the
    // stream still ends, with usage left unknown rather than invented.
    if (pendingFinish && !finished) {
      yield { content: '', done: true, finishReason: pendingFinish, usage };
    }
  }

  async countTokens(text: string, model?: string): Promise<number> {
    // OpenAI uses approximately 4 characters per token
    // For precise counting, you would need to use tiktoken library
    return Math.ceil(text.length / 4);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (this.organization) {
      headers['OpenAI-Organization'] = this.organization;
    }
    return headers;
  }

  /**
   * Convert PCL request to OpenAI format
   */
  private convertRequest(request: CompletionRequest): OpenAICompletionRequest {
    const messages: OpenAIMessage[] = [];

    // Add system message if present
    if (request.system) {
      messages.push({
        role: 'system',
        content: request.system,
      });
    }

    // The history carries no call ids, and the API pairs each `tool` message
    // with the call it answers by id: ids are numbered in history order, and a
    // result answers the earliest unanswered call of the same name.
    const unanswered: Array<{ id: string; name: string }> = [];
    let callCount = 0;
    for (const message of request.messages) {
      switch (message.role) {
        case 'system':
          messages.push({ role: 'system', content: textOf(message.content) });
          break;
        case 'assistant': {
          const converted: OpenAIMessage = {
            role: 'assistant',
            content: textOf(message.content),
          };
          if (message.functionCall) {
            const id = `call_${callCount++}`;
            unanswered.push({ id, name: message.functionCall.name });
            converted.tool_calls = [
              {
                id,
                type: 'function',
                function: {
                  name: message.functionCall.name,
                  arguments: message.functionCall.arguments,
                },
              },
            ];
          }
          messages.push(converted);
          break;
        }
        case 'function': {
          const result = message.functionResponse;
          if (!result) {
            throw new Error(
              "Provider openai: a 'function' message must carry functionResponse { name, content }"
            );
          }
          const index = unanswered.findIndex(
            (call) => call.name === result.name
          );
          if (index === -1) {
            throw new Error(
              `Provider openai: the result of "${result.name}" answers no earlier assistant function call in the history`
            );
          }
          const [call] = unanswered.splice(index, 1);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: result.content,
          });
          break;
        }
        default:
          messages.push({ role: 'user', content: textOf(message.content) });
      }
    }

    const openaiRequest: OpenAICompletionRequest = {
      model: request.model,
      messages,
    };

    if (request.maxTokens !== undefined) {
      openaiRequest.max_tokens = request.maxTokens;
    }

    if (request.temperature !== undefined) {
      openaiRequest.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      openaiRequest.top_p = request.topP;
    }

    if (request.stopSequences) {
      openaiRequest.stop = request.stopSequences;
    }

    if (request.tools && request.tools.length > 0) {
      openaiRequest.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    return openaiRequest;
  }

  /**
   * Convert OpenAI response to PCL format
   */
  private convertResponse(
    response: OpenAICompletionResponse
  ): CompletionResponse {
    const choice = response.choices?.[0];
    if (!choice) {
      throw new Error('Provider openai: the response carries no choice');
    }

    const calls = choice.message.tool_calls ?? [];
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (calls.length > 1) {
      throw new Error(
        `Provider openai: the model requested ${calls.length} tool calls in one turn; this provider interface carries one. Use the runtime's OpenAIProvider, which carries several.`
      );
    }

    const result: CompletionResponse = {
      content: choice.message.content ?? '',
      finishReason: this.convertFinishReason(choice.finish_reason),
      usage: convertOpenAIUsage(response.usage),
      model: response.model,
    };

    if (calls.length === 1) {
      result.functionCall = {
        name: calls[0].function.name,
        arguments: calls[0].function.arguments,
      };
    }

    return result;
  }

  /**
   * Convert OpenAI finish reason to PCL format
   */
  private convertFinishReason(
    reason: string | null | undefined
  ): 'stop' | 'length' | 'function_call' | 'content_filter' | 'error' {
    // Allowlist: a reason this client does not know (absent, new, filtered)
    // is an error, never a silent `stop` that would pass a cut answer as whole.
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      case 'tool_calls':
      case 'function_call':
        return 'function_call';
      case 'content_filter':
        return 'content_filter';
      default:
        return 'error';
    }
  }
}
