/**
 * PCL Mistral AI Provider
 *
 * Implementation for Mistral AI models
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
 * Mistral API configuration
 */
interface MistralConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
}

interface MistralUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

interface MistralChatResponse {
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
  usage?: MistralUsage;
}

interface MistralStreamEvent {
  choices?: Array<{
    delta?: { content?: string };
    finish_reason?: string | null;
  }>;
  usage?: MistralUsage | null;
  error?: { type?: unknown; code?: unknown };
}

/** Mistral takes a tool call id of exactly nine letters or digits. */
function mistralCallId(index: number): string {
  return `c${String(index).padStart(8, '0')}`;
}

function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

function convertUsage(usage: MistralUsage | undefined): TokenUsage {
  if (!usage) {
    throw new Error('Provider mistral: the response carries no token usage');
  }
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
  };
}

function parseStreamEvent(data: string): MistralStreamEvent {
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    // A dropped event is a hole in the answer that would pass as whole. The
    // parse error is not carried: it quotes the body.
    throw new Error('Provider mistral: unreadable stream event');
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    throw new Error('Provider mistral: unreadable stream event');
  }
  const parsed = event as MistralStreamEvent;
  if (parsed.error) {
    // Only the error kind is named: its message may quote the request.
    const kind = [parsed.error.type, parsed.error.code].find(
      (value): value is string => typeof value === 'string'
    );
    throw new Error(
      `Provider mistral: the stream reported an error (${kind ?? 'unknown'})`
    );
  }
  return parsed;
}

/**
 * Available Mistral models
 */
const MISTRAL_MODELS: ModelInfo[] = [
  {
    id: 'mistral-large-latest',
    name: 'Mistral Large',
    description: 'Flagship model with top-tier reasoning, 128K context',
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
    inputTokenCost: 2.0 / 1000000, // $2 per million
    outputTokenCost: 6.0 / 1000000, // $6 per million
    version: 'latest',
  },
  {
    id: 'mistral-small-latest',
    name: 'Mistral Small',
    description: 'Cost-efficient model for simple tasks, 128K context',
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
    inputTokenCost: 0.2 / 1000000, // $0.20 per million
    outputTokenCost: 0.6 / 1000000, // $0.60 per million
    version: 'latest',
  },
  {
    id: 'codestral-latest',
    name: 'Codestral',
    description: 'Specialized for code generation and completion, 32K context',
    capabilities: {
      streaming: true,
      functionCalling: false,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 32000,
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.2 / 1000000, // $0.20 per million
    outputTokenCost: 0.6 / 1000000, // $0.60 per million
    version: 'latest',
  },
  {
    id: 'open-mistral-nemo',
    name: 'Mistral Nemo',
    description: 'Open-weight model, 128K context, multilingual',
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
    inputTokenCost: 0.15 / 1000000, // $0.15 per million
    outputTokenCost: 0.15 / 1000000, // $0.15 per million
    version: '2024-07',
  },
];

/**
 * Mistral AI provider implementation
 */
export class MistralProvider extends BaseProvider {
  readonly name = 'mistral';
  readonly displayName = 'Mistral AI';
  readonly version = packageVersion();

  private apiKey: string = '';
  private baseUrl: string = 'https://api.mistral.ai/v1';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const mistralConfig = config as MistralConfig;
    this.apiKey = mistralConfig.apiKey;
    if (mistralConfig.baseUrl) {
      this.baseUrl = mistralConfig.baseUrl;
    }

    // Cache models
    for (const model of MISTRAL_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const mistralConfig = config as MistralConfig;
    if (!mistralConfig.apiKey) {
      throw new Error('Mistral API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return MISTRAL_MODELS;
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
    const mistralRequest = this.convertRequest(request);

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(mistralRequest),
      signal: request.signal,
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const mistralResponse =
      await this.parseJsonResponse<MistralChatResponse>(response);

    return this.convertResponse(mistralResponse, request.model);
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
        "Provider mistral: a streamed response cannot carry a tool call; send a request with tools through complete(), or use the runtime's MistralProvider"
      );
    }
    const mistralRequest = this.convertRequest(request);
    mistralRequest.stream = true;

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(mistralRequest),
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
            const usage = event.usage;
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
    // Approximate: Mistral uses similar tokenization to GPT
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert PCL request to Mistral format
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
            const id = mistralCallId(callCount++);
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
              "Provider mistral: a 'function' message must carry functionResponse { name, content }"
            );
          }
          const index = unanswered.findIndex(
            (call) => call.name === result.name
          );
          if (index === -1) {
            throw new Error(
              `Provider mistral: the result of "${result.name}" answers no earlier assistant function call in the history`
            );
          }
          const [call] = unanswered.splice(index, 1);
          messages.push({
            role: 'tool',
            name: call.name,
            tool_call_id: call.id,
            content: result.content,
          });
          break;
        }
        default:
          messages.push({ role: 'user', content: textOf(message.content) });
      }
    }

    const mistralRequest: Record<string, unknown> = {
      model: request.model,
      messages,
      stream: false,
    };

    if (request.maxTokens !== undefined) {
      mistralRequest.max_tokens = request.maxTokens;
    }

    if (request.temperature !== undefined) {
      mistralRequest.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      mistralRequest.top_p = request.topP;
    }

    if (request.stopSequences) {
      mistralRequest.stop = request.stopSequences;
    }

    if (request.tools && request.tools.length > 0) {
      mistralRequest.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    return mistralRequest;
  }

  /**
   * Convert Mistral response to PCL format
   */
  private convertResponse(
    response: MistralChatResponse,
    model: string
  ): CompletionResponse {
    const choice = response.choices?.[0];
    if (!choice) {
      throw new Error('Provider mistral: the response carries no choice');
    }

    const calls = choice.message.tool_calls ?? [];
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (calls.length > 1) {
      throw new Error(
        `Provider mistral: the model requested ${calls.length} tool calls in one turn; this provider interface carries one. Use the runtime's MistralProvider, which carries several.`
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
   * Convert Mistral finish reason to PCL format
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
      case 'model_length':
        return 'length';
      case 'tool_calls':
        return 'function_call';
      case 'content_filter':
        return 'content_filter';
      default:
        return 'error';
    }
  }
}
