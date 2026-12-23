/**
 * PCL Google Provider
 *
 * Implementation for Google Gemini models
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
 * Google API configuration
 */
interface GoogleConfig extends ProviderConfig {
  apiKey: string;
  baseUrl?: string;
}

interface GooglePart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GoogleContent {
  role: 'user' | 'model';
  parts: GooglePart[];
}

interface GoogleGenerateResponse {
  candidates?: Array<{
    content?: { parts?: GooglePart[] };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

function textOf(content: Message['content']): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

/** Gemini takes a call's arguments as an object; the history carries them as JSON text. */
function functionCallArgs(call: {
  name: string;
  arguments: string;
}): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    parsed = undefined;
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      `Provider google: the arguments of function call "${call.name}" in the history are not a JSON object`
    );
  }
  return parsed;
}

/**
 * Gemini takes a function result as an object. A result that is a JSON object
 * is sent as that object; anything else as `{ result }`, the text parsed when
 * it is JSON and kept as text otherwise.
 */
function functionResponseObject(content: string): Record<string, unknown> {
  let parsed: unknown = content;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Plain text result.
  }
  return isPlainObject(parsed) ? parsed : { result: parsed };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Available Google models
 */
const GOOGLE_MODELS: ModelInfo[] = [
  {
    id: 'gemini-2.0-flash-exp',
    name: 'Gemini 2.0 Flash (Experimental)',
    description: 'Next generation multimodal model',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 1000000, // 1M context
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: true,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.0, // Free during experimental
    outputTokenCost: 0.0,
    version: '2.0',
  },
  {
    id: 'gemini-1.5-pro',
    name: 'Gemini 1.5 Pro',
    description: 'Most capable model with 2M context',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 2000000, // 2M context
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: true,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 1.25 / 1000000, // $1.25 per million (128K and below)
    outputTokenCost: 5.0 / 1000000, // $5.00 per million
    version: '1.5',
  },
  {
    id: 'gemini-1.5-flash',
    name: 'Gemini 1.5 Flash',
    description: 'Fast and cost-effective model',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 1000000, // 1M context
      maxOutputTokens: 8192,
      temperature: true,
      topP: true,
      topK: true,
      stopSequences: true,
      chatHistory: true,
    },
    inputTokenCost: 0.075 / 1000000, // $0.075 per million (128K and below)
    outputTokenCost: 0.3 / 1000000, // $0.30 per million
    version: '1.5',
  },
];

/**
 * Google provider implementation
 */
export class GoogleProvider extends BaseProvider {
  readonly name = 'google';
  readonly displayName = 'Google';
  readonly version = packageVersion();

  private apiKey: string = '';
  private baseUrl: string = 'https://generativelanguage.googleapis.com/v1beta';

  protected async doInitialize(config: ProviderConfig): Promise<void> {
    const googleConfig = config as GoogleConfig;
    this.apiKey = googleConfig.apiKey;
    if (googleConfig.baseUrl) {
      this.baseUrl = googleConfig.baseUrl;
    }

    // Cache models
    for (const model of GOOGLE_MODELS) {
      this.models.set(model.id, model);
    }
  }

  protected validateConfig(config: ProviderConfig): void {
    const googleConfig = config as GoogleConfig;
    if (!googleConfig.apiKey) {
      throw new Error('Google API key is required');
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    return GOOGLE_MODELS;
  }

  /**
   * The key travels in the `x-goog-api-key` header, never in the URL: a query
   * string is written to proxy and server access logs.
   */
  private requestHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.apiKey,
    };
  }

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: true,
      functionCalling: true,
      vision: true,
      jsonMode: false,
      systemMessages: true,
      maxContextTokens: 2000000,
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
    const googleRequest = this.convertRequest(request);

    const response = await this.fetch(
      `${this.baseUrl}/models/${encodeURIComponent(request.model)}:generateContent`,
      {
        method: 'POST',
        headers: this.requestHeaders(),
        body: JSON.stringify(googleRequest),
      }
    );

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const googleResponse =
      await this.parseJsonResponse<GoogleGenerateResponse>(response);

    return this.convertResponse(googleResponse, request.model);
  }

  /**
   * Refuses a request with tools: a `StreamChunk` has no field for a function
   * call, so streaming it would end a turn on a call the caller never sees.
   */
  protected async *doStream(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk> {
    if (request.tools && request.tools.length > 0) {
      throw new Error(
        "Provider google: a streamed response cannot carry a function call; send a request with tools through complete(), or use the runtime's GeminiProvider"
      );
    }
    const googleRequest = this.convertRequest(request);

    const response = await this.fetch(
      `${this.baseUrl}/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: this.requestHeaders(),
        body: JSON.stringify(googleRequest),
      }
    );

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    if (!response.body) {
      throw new Error('Response body is null');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let totalTokens = 0;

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

          try {
            const event = JSON.parse(data) as {
              candidates: Array<{
                content: {
                  parts: GooglePart[];
                };
                finishReason?: string;
              }>;
              usageMetadata?: {
                totalTokenCount: number;
              };
            };

            const candidate = event.candidates?.[0];
            if (candidate) {
              const text = (candidate.content?.parts ?? [])
                .map((part) => part.text ?? '')
                .join('');

              if (text) {
                yield {
                  content: text,
                  done: false,
                };
              }

              if (candidate.finishReason) {
                if (event.usageMetadata) {
                  totalTokens = event.usageMetadata.totalTokenCount;
                }

                yield {
                  content: '',
                  done: true,
                  finishReason: this.convertFinishReason(
                    candidate.finishReason
                  ),
                  usage: totalTokens
                    ? {
                        inputTokens: 0, // Google doesn't split in stream
                        outputTokens: 0,
                        totalTokens,
                      }
                    : undefined,
                };
              }
            }
          } catch {
            // A dropped event is a hole in the answer that would pass as
            // whole. The parse error is not carried: it quotes the body.
            throw new Error('Provider google: unreadable stream event');
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async countTokens(text: string, model?: string): Promise<number> {
    // Google uses approximately 4 characters per token
    return Math.ceil(text.length / 4);
  }

  /**
   * Convert PCL request to Google format.
   *
   * A tool round trip travels as Gemini spells it: the model's call as a
   * `functionCall` part of a `model` turn, the host's result as a
   * `functionResponse` part of a `user` turn. A `system` message in the
   * history joins the system instruction rather than being dropped.
   */
  private convertRequest(request: CompletionRequest) {
    const contents: GoogleContent[] = [];
    const systemTexts: string[] = request.system ? [request.system] : [];

    for (const message of request.messages) {
      switch (message.role) {
        case 'system':
          systemTexts.push(textOf(message.content));
          break;
        case 'function': {
          const result = message.functionResponse;
          if (!result) {
            throw new Error(
              "Provider google: a 'function' message must carry functionResponse { name, content }"
            );
          }
          contents.push({
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: result.name,
                  response: functionResponseObject(result.content),
                },
              },
            ],
          });
          break;
        }
        case 'assistant': {
          const parts: GooglePart[] = [];
          const text = textOf(message.content);
          if (text || !message.functionCall) parts.push({ text });
          if (message.functionCall) {
            parts.push({
              functionCall: {
                name: message.functionCall.name,
                args: functionCallArgs(message.functionCall),
              },
            });
          }
          contents.push({ role: 'model', parts });
          break;
        }
        default:
          contents.push({
            role: 'user',
            parts: [{ text: textOf(message.content) }],
          });
      }
    }

    const googleRequest: Record<string, unknown> = {
      contents,
    };

    if (systemTexts.length > 0) {
      googleRequest.systemInstruction = {
        parts: systemTexts.map((text) => ({ text })),
      };
    }

    if (request.tools && request.tools.length > 0) {
      googleRequest.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          })),
        },
      ];
    }

    const generationConfig: Record<string, unknown> = {};

    if (request.maxTokens !== undefined) {
      generationConfig.maxOutputTokens = request.maxTokens;
    }

    if (request.temperature !== undefined) {
      generationConfig.temperature = request.temperature;
    }

    if (request.topP !== undefined) {
      generationConfig.topP = request.topP;
    }

    if (request.topK !== undefined) {
      generationConfig.topK = request.topK;
    }

    if (request.stopSequences) {
      generationConfig.stopSequences = request.stopSequences;
    }

    if (Object.keys(generationConfig).length > 0) {
      googleRequest.generationConfig = generationConfig;
    }

    return googleRequest;
  }

  /**
   * Convert Google response to PCL format
   */
  private convertResponse(
    response: GoogleGenerateResponse,
    model: string
  ): CompletionResponse {
    const candidate = response.candidates?.[0];
    if (!candidate) {
      // A prompt blocked before generation has no candidate at all.
      throw new Error(
        `Provider google: the response carries no candidate${response.promptFeedback?.blockReason ? ` (prompt blocked: ${response.promptFeedback.blockReason})` : ''}`
      );
    }

    let text = '';
    const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
    for (const part of candidate.content?.parts ?? []) {
      if (typeof part.text === 'string') text += part.text;
      if (part.functionCall) calls.push(part.functionCall);
    }
    // This interface carries one call per turn; keeping the first and
    // dropping the rest would answer a model that asked for actions never run.
    if (calls.length > 1) {
      throw new Error(
        `Provider google: the model requested ${calls.length} function calls in one turn; this provider interface carries one. Use the runtime's GeminiProvider, which carries several.`
      );
    }

    const finishReason = this.convertFinishReason(candidate.finishReason);
    const result: CompletionResponse = {
      content: text,
      // Gemini reports STOP for a turn that ends on a function call.
      finishReason:
        calls.length === 1 && finishReason === 'stop'
          ? 'function_call'
          : finishReason,
      usage: {
        inputTokens: response.usageMetadata?.promptTokenCount || 0,
        outputTokens: response.usageMetadata?.candidatesTokenCount || 0,
        totalTokens: response.usageMetadata?.totalTokenCount || 0,
      },
      model,
    };
    if (calls.length === 1) {
      result.functionCall = {
        name: calls[0].name,
        arguments: JSON.stringify(calls[0].args ?? {}),
      };
    }
    return result;
  }

  /**
   * Convert Google finish reason to PCL format
   */
  private convertFinishReason(
    reason: string | null | undefined
  ): 'stop' | 'length' | 'function_call' | 'content_filter' | 'error' {
    // Allowlist: a reason this client does not know (absent, new, filtered)
    // is an error, never a silent `stop` that would pass a cut answer as whole.
    switch (reason) {
      case 'STOP':
        return 'stop';
      case 'MAX_TOKENS':
        return 'length';
      case 'SAFETY':
        return 'content_filter';
      case 'RECITATION':
        return 'content_filter';
      default:
        return 'error';
    }
  }
}
