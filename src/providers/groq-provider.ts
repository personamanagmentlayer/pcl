/**
 * PCL Groq Provider
 *
 * Implementation for Groq ultra-fast inference
 * OpenAI-compatible API
 */

import { BaseProvider } from './base-provider';
import type {
  ProviderConfig,
  ProviderCapabilities,
  ModelInfo,
  CompletionRequest,
  CompletionResponse,
  Message,
  StreamChunk,
  TokenUsage,
} from './provider-interface';
import { packageVersion } from '../package-version.js';

/**
 * Groq API configuration
 */
interface GroqConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
}

interface GroqUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

interface GroqChatResponse {
  choices?: Array<{
    message: {
      role: string;
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: string;
  }>;
  usage?: GroqUsage;
}

interface GroqStreamEvent {
  choices?: Array<{
    delta?: { content?: string };
    finish_reason?: string | null;
  }>;
  usage?: GroqUsage | null;
  x_groq?: { usage?: GroqUsage };
  error?: { type?: unknown; code?: unknown };
}

function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

function convertUsage(usage: GroqUsage | undefined): TokenUsage {
  if (!usage) {
    throw new Error('Provider groq: the response carries no token usage');
  }
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
  };
}

function parseStreamEvent(data: string): GroqStreamEvent {
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    // A dropped event is a hole in the answer that would pass as whole. The
    // parse error is not carried: it quotes the body.
    throw new Error('Provider groq: unreadable stream event');
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    throw new Error('Provider groq: unreadable stream event');
  }
  const parsed = event as GroqStreamEvent;
  if (parsed.error) {
    // Only the error kind is named: its message may quote the request.
    const kind = [parsed.error.type, parsed.error.code].find(
      (value): value is string => typeof value === 'string'
    );
    throw new Error(
      `Provider groq: the stream reported an error (${kind ?? 'unknown'})`
    );
  }
  return parsed;
}

/**
 * Available Groq models
 */
const GROQ_MODELS: ModelInfo[] = [
  {
    id: 'llama-3.3-70b-versatile',
    name: 'Llama 3.3 70B',
    description: 'Meta Llama 3.3 70B with ultra-fast inference',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 8192,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.59 / 1000000, // $0.59 per million
    outputTokenCost: 0.79 / 1000000, // $0.79 per million
    version: '3.3',
  },
  {
    id: 'llama-3.1-70b-versatile',
    name: 'Llama 3.1 70B',
    description: 'Meta Llama 3.1 70B with 128K context',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.59 / 1000000,
    outputTokenCost: 0.79 / 1000000,
    version: '3.1',
  },
  {
    id: 'llama-3.1-8b-instant',
    name: 'Llama 3.1 8B Instant',
    description: 'Ultra-fast Llama 3.1 8B for quick responses',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.05 / 1000000, // $0.05 per million
    outputTokenCost: 0.08 / 1000000, // $0.08 per million
    version: '3.1',
  },
  {
    id: 'mixtral-8x7b-32768',
    name: 'Mixtral 8x7B',
    description: 'Mistral Mixtral 8x7B with 32K context',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 32768,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.24 / 1000000, // $0.24 per million
    outputTokenCost: 0.24 / 1000000, // $0.24 per million
    version: '0.1',
  },
  {
    id: 'gemma2-9b-it',
    name: 'Gemma 2 9B',
    description: 'Google Gemma 2 9B instruction-tuned',
    capabilities: {
      streaming: true,
      functionCalling: false,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 8192,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.2 / 1000000, // $0.20 per million
    outputTokenCost: 0.2 / 1000000, // $0.20 per million
    version: '2',
  },
];

/**
 * Groq provider implementation
 * Uses OpenAI-compatible API for ultra-fast inference
 */
export class GroqProvider extends BaseProvider {
  readonly name = 'groq';
  readonly displayName = 'Groq';
  readonly version = packageVersion();

  private apiKey: string = '';
  private baseUrl: string = 'https://api.groq.com/openai/v1';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const groqConfig = config as GroqConfig;
    this.apiKey = groqConfig.apiKey;
    if (groqConfig.baseUrl) {
      this.baseUrl = groqConfig.baseUrl;
    }

    // Cache models
    for (const model of GROQ_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const groqConfig = config as GroqConfig;
    if (!groqConfig.apiKey) {
      throw new Error('Groq API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return GROQ_MODELS;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 128000,
      maxOutputTokens: 8192,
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
    const groqRequest = this.convertRequest(request);

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(groqRequest),
      signal: request.signal,
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const groqResponse =
      await this.parseJsonResponse<GroqChatResponse>(response);

    return this.convertResponse(groqResponse, request.model);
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
        "Provider groq: a streamed response cannot carry a tool call; send a request with tools through complete(), or use the runtime's GroqProvider"
      );
    }
    const groqRequest = this.convertRequest(request);
    groqRequest.stream = true;

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(groqRequest),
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

          if (choice?.finish_reason) {
            // Groq sends a stream's usage as `x_groq.usage` on its last chunk.
            const usage = event.usage ?? event.x_groq?.usage;
            yield {
              content: '',
              done: true,
              finishReason: this.convertFinishReason(choice.finish_reason),
              usage: usage ? convertUsage(usage) : undefined,
            };
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async countTokens(text: string, model?: string): Promise<number> {
    // Approximate: similar to OpenAI tokenization
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert PCL request to Groq (OpenAI-compatible) format
   */
  private convertRequest(request: CompletionRequest) {
    const messages: Array<Record<string, unknown>> = [];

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
          const converted: Record<string, unknown> = {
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
              "Provider groq: a 'function' message must carry functionResponse { name, content }"
            );
          }
          const index = unanswered.findIndex(
            (call) => call.name === result.name
          );
          if (index === -1) {
            throw new Error(
              `Provider groq: the result of "${result.name}" answers no earlier assistant function call in the history`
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

    const groqRequest: Record<string, unknown> = {
      model: request.model,
      messages,
      stream: false,
    };

    if (request.maxTokens !== undefined) {
      groqRequest.max_tokens = request.maxTokens;
    }

    if (request.temperature !== undefined) {
      groqRequest.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      groqRequest.top_p = request.topP;
    }

    if (request.stopSequences) {
      groqRequest.stop = request.stopSequences;
    }

    if (request.tools && request.tools.length > 0) {
      groqRequest.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    return groqRequest;
  }

  /**
   * Convert Groq response to PCL format
   */
  private convertResponse(
    response: GroqChatResponse,
    model: string
  ): CompletionResponse {
    const choice = response.choices?.[0];
    if (!choice) {
      throw new Error('Provider groq: the response carries no choice');
    }

    const calls = choice.message.tool_calls ?? [];
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (calls.length > 1) {
      throw new Error(
        `Provider groq: the model requested ${calls.length} tool calls in one turn; this provider interface carries one. Use the runtime's GroqProvider, which carries several.`
      );
    }

    const result: CompletionResponse = {
      content: choice.message.content ?? '',
      finishReason: this.convertFinishReason(choice.finish_reason),
      usage: convertUsage(response.usage),
      model,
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
   * Convert Groq finish reason to PCL format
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
