/**
 * PCL DeepSeek Provider
 *
 * Implementation for DeepSeek models (OpenAI-compatible API)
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
} from './provider-interface';
import { packageVersion } from '../package-version.js';

/**
 * DeepSeek API configuration
 */
interface DeepSeekConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
}

interface DeepSeekChatResponse {
  choices?: Array<{
    message: {
      content: string | null;
      role: string;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: string;
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

/**
 * Available DeepSeek models
 */
const DEEPSEEK_MODELS: ModelInfo[] = [
  {
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    description: 'High performance chat model',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 32000,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.14 / 1000000, // $0.14 per million
    outputTokenCost: 0.28 / 1000000, // $0.28 per million
    version: '1.0',
  },
  {
    id: 'deepseek-coder',
    name: 'DeepSeek Coder',
    description: 'Specialized coding model',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 32000,
      maxOutputTokens: 4096,
      temperature: true,
      topP: true,
      topK: false,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.14 / 1000000,
    outputTokenCost: 0.28 / 1000000,
    version: '1.0',
  },
];

/**
 * DeepSeek provider implementation
 * Uses OpenAI-compatible API format
 */
export class DeepSeekProvider extends BaseProvider {
  readonly name = 'deepseek';
  readonly displayName = 'DeepSeek';
  readonly version = packageVersion();

  private apiKey: string = '';
  private baseUrl: string = 'https://api.deepseek.com/v1';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const deepseekConfig = config as DeepSeekConfig;
    this.apiKey = deepseekConfig.apiKey;
    if (deepseekConfig.baseUrl) {
      this.baseUrl = deepseekConfig.baseUrl;
    }

    // Cache models
    for (const model of DEEPSEEK_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const deepseekConfig = config as DeepSeekConfig;
    if (!deepseekConfig.apiKey) {
      throw new Error('DeepSeek API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return DEEPSEEK_MODELS;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: true,
      functionCalling: true,
      vision: false,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 32000,
      maxOutputTokens: 4096,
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
    const deepseekRequest = this.convertRequest(request);

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(deepseekRequest),
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const deepseekResponse =
      await this.parseJsonResponse<DeepSeekChatResponse>(response);

    return this.convertResponse(deepseekResponse, request.model);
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
        "Provider deepseek: a streamed response cannot carry a tool call; send a request with tools through complete(), or use the runtime's DeepSeekProvider"
      );
    }
    const deepseekRequest = this.convertRequest(request);
    deepseekRequest.stream = true;

    const response = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(deepseekRequest),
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

          try {
            const event = JSON.parse(data) as {
              choices: Array<{
                delta: {
                  content?: string;
                };
                finish_reason?: string;
              }>;
            };

            const delta = event.choices[0]?.delta;
            const finishReason = event.choices[0]?.finish_reason;

            if (delta?.content) {
              yield {
                content: delta.content,
                done: false,
              };
            }

            if (finishReason) {
              yield {
                content: '',
                done: true,
                finishReason: this.convertFinishReason(finishReason),
              };
            }
          } catch {
            // A dropped event is a hole in the answer that would pass as
            // whole. The parse error is not carried: it quotes the body.
            throw new Error('Provider deepseek: unreadable stream event');
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async countTokens(text: string, model?: string): Promise<number> {
    // Approximate token count
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert PCL request to DeepSeek format (OpenAI-compatible)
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
              "Provider deepseek: a 'function' message must carry functionResponse { name, content }"
            );
          }
          const index = unanswered.findIndex(
            (call) => call.name === result.name
          );
          if (index === -1) {
            throw new Error(
              `Provider deepseek: the result of "${result.name}" answers no earlier assistant function call in the history`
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

    const deepseekRequest: Record<string, unknown> = {
      model: request.model,
      messages,
    };

    if (request.maxTokens !== undefined) {
      deepseekRequest.max_tokens = request.maxTokens;
    }

    if (request.temperature !== undefined) {
      deepseekRequest.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      deepseekRequest.top_p = request.topP;
    }

    if (request.stopSequences) {
      deepseekRequest.stop = request.stopSequences;
    }

    if (request.tools && request.tools.length > 0) {
      deepseekRequest.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    return deepseekRequest;
  }

  /**
   * Convert DeepSeek response to PCL format
   */
  private convertResponse(
    response: DeepSeekChatResponse,
    model: string
  ): CompletionResponse {
    const choice = response.choices?.[0];
    if (!choice) {
      throw new Error('Provider deepseek: the response carries no choice');
    }

    const calls = choice.message.tool_calls ?? [];
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (calls.length > 1) {
      throw new Error(
        `Provider deepseek: the model requested ${calls.length} tool calls in one turn; this provider interface carries one. Use the runtime's DeepSeekProvider, which carries several.`
      );
    }

    const result: CompletionResponse = {
      content: choice.message.content ?? '',
      finishReason: this.convertFinishReason(choice.finish_reason),
      usage: {
        inputTokens: response.usage.prompt_tokens,
        outputTokens: response.usage.completion_tokens,
        totalTokens: response.usage.total_tokens,
      },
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
   * Convert DeepSeek finish reason to PCL format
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
