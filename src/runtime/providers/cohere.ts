// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Cohere Provider
// Cohere Command models through the v2 Chat API
// ═══════════════════════════════════════════════════════════════════════════════
//
// Speaks Cohere's **v2** Chat API (`POST /v2/chat`) with the platform `fetch`:
// no Cohere SDK is a dependency of this package, and none is added for one
// endpoint.
//
// The request and response shapes below — `messages` with roles, `p` for
// nucleus sampling, `stop_sequences`, OpenAI-style function `tools`,
// `message.content[]` text parts, `message.tool_calls`, the upper-case
// `finish_reason` values, `usage.tokens` / `usage.billed_units`, and the SSE
// event types `content-delta` / `message-end` — come from Cohere's public API
// reference as known to us. They could **not** be exercised from the host this
// was written on (no network route to any provider): the tests prove this
// client is self-consistent with that reading of the protocol, not that the
// live API still answers that way.
//
// Replaces, in the runtime layer, the deprecated v1 client of
// `src/providers/cohere-provider.ts`.

import type {
  AIProvider,
  FinishReason,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
  ProviderCapabilities,
  TokenUsage,
  Tool,
  ToolCall,
} from './index';
import { historyRole, ownedModels } from './index';
import { providerError, validatedBaseUrl } from './request-helpers';
import { refuseImages } from './images';
import {
  confidenceFromLogprobs,
  MEAN_TOKEN_PROBABILITY,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
} from './confidence';

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface CohereProviderConfig {
  /** Cohere API key. */
  apiKey: string;

  /** Model used when a request names none. */
  defaultModel?: string;

  /**
   * API base, `https://api.cohere.com/v2` by default. Must be https; plain
   * http is accepted only for a loopback host (a local proxy or mock).
   */
  baseUrl?: string;

  /** The `fetch` used for every call; the platform's by default. */
  fetch?: typeof fetch;

  /**
   * Ask for token log-probabilities (`logprobs: true` on a buffered request)
   * so each answer's confidence is **measured** (ADR-052). Off by default:
   * it changes the request every call sends, and the shape of the answer it
   * reads was taken from Cohere's v2 reference and could not be exercised
   * from this host. Off, or when an answer carries none, the confidence is
   * the declared estimate. Never sent on a stream.
   */
  logprobs?: boolean;
}

const DEFAULT_BASE_URL = 'https://api.cohere.com/v2';
const DEFAULT_MODEL = 'command-a-03-2025';
const ERROR_DETAIL_LIMIT = 200;

// ─────────────────────────────────────────────────────────────────────────────
// Wire shapes (v2)
// ─────────────────────────────────────────────────────────────────────────────

interface CohereUsage {
  readonly tokens?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
  };
  readonly billed_units?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
  };
}

interface CohereChatResponse {
  readonly id?: string;
  readonly finish_reason?: string;
  readonly message?: {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
    }>;
    readonly tool_calls?: ReadonlyArray<{
      readonly id?: string;
      readonly function?: {
        readonly name?: string;
        readonly arguments?: string;
      };
    }>;
  };
  readonly usage?: CohereUsage;
  /** Present when `logprobs: true` was sent: per generated token group. */
  readonly logprobs?: ReadonlyArray<{
    readonly token_ids?: readonly number[];
    readonly text?: string;
    readonly logprobs?: readonly number[];
  }>;
}

interface CohereStreamEvent {
  readonly type?: string;
  readonly delta?: {
    readonly message?: { readonly content?: { readonly text?: string } };
    readonly finish_reason?: string;
    readonly usage?: CohereUsage;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider
// ─────────────────────────────────────────────────────────────────────────────

export class CohereProvider implements AIProvider {
  readonly name = 'cohere';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    vision: false,
    maxTokens: 4096,
    // Command A, Command R and Command R+ (08-2024) document a 128K context
    // window; Command R7B as well. The smallest common window is the honest one.
    maxContextWindow: 128_000,
    models: [
      'command-a-03-2025',
      'command-r-plus-08-2024',
      'command-r-08-2024',
      'command-r7b-12-2024',
    ],
    modelNamespace: ownedModels(
      'Cohere model ids (command-*, c4ai-*)',
      (model) => {
        const id = model.toLowerCase();
        return (
          id === 'command' ||
          id.startsWith('command-') ||
          id.startsWith('c4ai-')
        );
      }
    ),
    // Set in the constructor: measured only when `logprobs` is on.
    confidence: { measured: null, estimate: UNMEASURED_CONFIDENCE_ESTIMATE },
  };

  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly logprobs: boolean;

  constructor(config: CohereProviderConfig) {
    if (!config.apiKey) {
      throw new Error('Cohere API key is required');
    }
    this.apiKey = config.apiKey;
    this.defaultModel = config.defaultModel || DEFAULT_MODEL;
    this.baseUrl = validatedBaseUrl(
      'Cohere',
      config.baseUrl ?? DEFAULT_BASE_URL
    );
    this.fetchImpl = config.fetch ?? fetch;
    this.logprobs = config.logprobs === true;
    if (this.logprobs) {
      this.capabilities = {
        ...this.capabilities,
        confidence: {
          measured: MEAN_TOKEN_PROBABILITY,
          estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
        },
      };
    }
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const response = await this.post(request, false);
    let body: CohereChatResponse;
    try {
      body = (await response.json()) as CohereChatResponse;
    } catch (error) {
      throw new Error('Cohere API error: the response is not valid JSON', {
        cause: error,
      });
    }
    if (!body || typeof body !== 'object' || !body.message) {
      throw new Error('Cohere API error: the response carries no message');
    }

    const content = (body.message.content ?? [])
      .filter((part) => part.type === undefined || part.type === 'text')
      .map((part) => part.text ?? '')
      .join('');
    const toolCalls = this.parseToolCalls(body.message.tool_calls);

    return {
      content,
      finishReason: mapFinishReason(body.finish_reason),
      usage: toUsage(body.usage),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      confidence: stampConfidence(
        this.name,
        this.capabilities.confidence,
        this.logprobs ? measuredFrom(body.logprobs) : null
      ),
      metadata: {
        provider: 'cohere',
        model: request.model || this.defaultModel,
        finishReason: body.finish_reason,
        id: body.id,
      },
    };
  }

  /**
   * Stream response chunks.
   *
   * Text only. `GenerationChunk` has no field for a tool call, and the
   * runtime's capability loop (`generateWithCapabilities`) reads tool calls
   * from `generateResponse` alone — the streaming path never serves one, for
   * every provider. Tool-call deltas are therefore not requested to be
   * assembled here; a `message-end` whose reason is `TOOL_CALL` still arrives
   * as a `tool_use` finish, so a caller can see the model asked for one.
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const response = await this.post(request, true);
    if (!response.body) {
      throw new Error('Cohere API error: the stream has no body');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let ended = false;

    const handle = (line: string): GenerationChunk | null => {
      const trimmed = line.replace(/\r$/, '');
      if (!trimmed.startsWith('data:')) return null; // event:, id:, comments, blanks
      const data = trimmed.slice('data:'.length).trim();
      if (data === '' || data === '[DONE]') return null;
      let event: CohereStreamEvent;
      try {
        event = JSON.parse(data) as CohereStreamEvent;
      } catch (error) {
        throw new Error('Cohere API error: a stream event is not valid JSON', {
          cause: error,
        });
      }
      if (event.type === 'content-delta') {
        const text = event.delta?.message?.content?.text ?? '';
        return text ? { content: text, done: false } : null;
      }
      if (event.type === 'message-end') {
        return {
          content: '',
          done: true,
          finishReason: mapFinishReason(event.delta?.finish_reason),
          usage: toUsage(event.delta?.usage),
          confidence: stampConfidence(
            this.name,
            this.capabilities.confidence,
            null
          ),
        };
      }
      return null;
    };

    // Whether the body was read to its end. Any other exit — message-end
    // seen, the consumer stopping, a parse error — cancels the response, so
    // the server stops generating (and billing) into a reader nobody holds.
    let drained = false;
    try {
      while (!ended) {
        const { done, value } = await reader.read();
        if (done) {
          drained = true;
          buffer += decoder.decode();
        } else {
          buffer += decoder.decode(value, { stream: true });
        }
        const lines = buffer.split('\n');
        // The last piece may be a partial line; keep it unless the stream ended.
        buffer = done ? '' : (lines.pop() ?? '');
        for (const line of lines) {
          const chunk = handle(line);
          if (!chunk) continue;
          yield chunk;
          if (chunk.done) {
            ended = true;
            break;
          }
        }
        if (done) break;
      }
    } finally {
      if (!drained) {
        await reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }

    if (!ended) {
      // Fail closed: without `message-end` there is no finish reason and no
      // usage, so the answer cannot be told apart from a truncated one.
      throw new Error(
        'Cohere API error: the stream ended without a message-end event'
      );
    }
  }

  /**
   * Count tokens in text (approximate)
   */
  countTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private
  // ───────────────────────────────────────────────────────────────────────────

  private async post(
    request: GenerationRequest,
    stream: boolean
  ): Promise<Response> {
    // `vision: false` (ADR-063): images are refused, never dropped.
    refuseImages(this.name, request);
    const response = await this.fetchImpl(`${this.baseUrl}/chat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify(this.buildBody(request, stream)),
      ...(request.signal ? { signal: request.signal } : {}),
    });

    if (!response.ok) {
      throw providerError(
        await errorMessage(response),
        undefined,
        response.status
      );
    }
    return response;
  }

  private buildBody(
    request: GenerationRequest,
    stream: boolean
  ): Record<string, unknown> {
    const messages: Array<{ role: string; content: string }> = [];
    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    for (const msg of request.history ?? []) {
      messages.push({
        role: historyRole(msg, request.metadata?.persona),
        content: msg.content,
      });
    }
    messages.push({ role: 'user', content: request.prompt });

    const body: Record<string, unknown> = {
      model: request.model || this.defaultModel,
      messages,
      stream,
    };
    const optional: Record<string, unknown> = {
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      p: request.topP,
      frequency_penalty: request.frequencyPenalty,
      presence_penalty: request.presencePenalty,
      stop_sequences: request.stopSequences,
      tools:
        request.tools && request.tools.length > 0
          ? convertTools(request.tools)
          : undefined,
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value !== undefined) body[key] = value;
    }
    if (this.logprobs && !stream) body.logprobs = true;
    return body;
  }

  private parseToolCalls(
    calls: NonNullable<CohereChatResponse['message']>['tool_calls']
  ): ToolCall[] {
    const parsed: ToolCall[] = [];
    for (const [index, call] of (calls ?? []).entries()) {
      const name = call.function?.name;
      if (!name) {
        throw new Error(
          `Cohere API error: tool call #${index} carries no function name`
        );
      }
      let args: unknown;
      try {
        args = JSON.parse(call.function?.arguments ?? '{}');
      } catch (error) {
        throw new Error(
          `Cohere API error: the arguments of tool call "${name}" are not valid JSON`,
          { cause: error }
        );
      }
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error(
          `Cohere API error: the arguments of tool call "${name}" are not a JSON object`
        );
      }
      parsed.push({
        name,
        arguments: args as Record<string, unknown>,
        id: call.id ?? `cohere_call_${index}`,
      });
    }
    return parsed;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function convertTools(tools: readonly Tool[]) {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/**
 * The measured confidence of an answer's `logprobs`, or null when they are
 * absent or malformed: every token's log-probability, in order, flattened.
 */
function measuredFrom(logprobs: CohereChatResponse['logprobs']): number | null {
  if (!Array.isArray(logprobs)) return null;
  const values: number[] = [];
  for (const group of logprobs) {
    if (!group || !Array.isArray(group.logprobs)) return null;
    values.push(...group.logprobs);
  }
  return confidenceFromLogprobs(values);
}

function mapFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'COMPLETE':
    case 'STOP_SEQUENCE':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'TOOL_CALL':
      return 'tool_use';
    default:
      // ERROR, TIMEOUT, and anything this client does not know: an unknown
      // reason is not evidence of a clean stop.
      return 'error';
  }
}

function toUsage(usage: CohereUsage | undefined): TokenUsage {
  const counts = usage?.tokens ?? usage?.billed_units;
  const promptTokens = counts?.input_tokens ?? 0;
  const completionTokens = counts?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  };
}

/** `Cohere API error: HTTP <status>`, plus the API's own message when it sent one. */
async function errorMessage(response: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await response.json()) as { message?: unknown };
    if (body && typeof body.message === 'string' && body.message.trim()) {
      const text = body.message.trim();
      detail =
        text.length > ERROR_DETAIL_LIMIT
          ? `: ${text.slice(0, ERROR_DETAIL_LIMIT)}…`
          : `: ${text}`;
    }
  } catch {
    // Not JSON: the status alone is reported.
  }
  return `Cohere API error: HTTP ${response.status}${detail}`;
}
