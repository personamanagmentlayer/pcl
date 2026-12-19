// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - OpenAI-compatible chat completions, once
// ═══════════════════════════════════════════════════════════════════════════════
//
// OpenAI, DeepSeek, Mistral, Groq and Azure OpenAI all speak the Chat
// Completions protocol. Until 2026-12-17 three of them carried their own copy
// of the message building, tool conversion, finish-reason mapping and stream
// loop, and the copies had drifted: only OpenAI forwarded the cancellation
// signal or reported usage on a stream, so Ctrl+C did not abort a DeepSeek or
// an Azure call and a streamed DeepSeek answer was never charged to the token
// budget. One implementation, configured per vendor by a descriptor, is the
// fix; a second copy would drift again.
//
// What differs per vendor is data, not code: the provider name, the wording of
// its errors, whether the endpoint accepts `stream_options`, a historical
// default temperature, and — for Azure only — how a request names its model.

import OpenAI from 'openai';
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
import {
  historyRole,
  providerError,
  requestOptions,
  requireApiKey,
  validatedBaseUrl,
} from './request-helpers';
import {
  confidenceFromLogprobs,
  MEAN_TOKEN_PROBABILITY,
  stampConfidence,
  UNMEASURED_CONFIDENCE_ESTIMATE,
  type ConfidenceCapability,
} from './confidence';
import { refuseImages, validateImages } from './images';

/**
 * The OpenAI SDK client for a vendor, with **every** value the SDK would
 * otherwise read from `process.env` pinned. Left undefined, the SDK falls back
 * to `OPENAI_BASE_URL`, `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID`: a proxy URL
 * set in the shell for another tool would receive this key, possibly over
 * plain http, and an OpenAI organization id would be sent to Mistral or Groq.
 * The base URL is validated (https, or http on loopback), the organization is
 * the host's or none, the project none.
 *
 * Not covered: openai 4.x prints every request body (prompts included,
 * `Authorization` redacted) to stdout when `DEBUG=true`, read per request,
 * and offers no client option to turn it off.
 */
export function openAICompatibleClient(options: {
  readonly vendor: string;
  readonly apiKey: string;
  readonly baseURL: string;
  readonly organization?: string;
  readonly maxRetries?: number;
}): OpenAI {
  // Without a key the SDK sends OPENAI_API_KEY from the shell instead.
  requireApiKey(options.vendor, options.apiKey);
  return new OpenAI({
    apiKey: options.apiKey,
    baseURL: validatedBaseUrl(options.vendor, options.baseURL),
    organization: options.organization ?? null,
    project: null,
    ...(options.maxRetries !== undefined
      ? { maxRetries: options.maxRetries }
      : {}),
  });
}

/** What distinguishes one OpenAI-compatible vendor from another. */
export interface OpenAICompatibleDescriptor {
  /** Provider name, as `AIProvider.name` reports it. */
  readonly name: string;
  /** Vendor name as a person reads it (e.g. `Azure OpenAI`). */
  readonly label: string;
  /** Prefix of a failed `generateResponse` (e.g. `DeepSeek generation failed`). */
  readonly generateError: string;
  /** Prefix of a failed `streamResponse`. */
  readonly streamError: string;
  /**
   * Whether the endpoint accepts `stream_options: { include_usage: true }`.
   * An endpoint that rejects unknown fields must not be sent it; a stream's
   * `usage` is read whenever a chunk carries one either way.
   */
  readonly streamUsageOption: boolean;
  /**
   * Temperature sent when the request names none. `undefined` leaves the
   * vendor's own default. DeepSeek and Azure have sent 0.7 since they were
   * written; that is kept so an existing host's sampling does not change
   * under it.
   */
  readonly defaultTemperature?: number;
}

/**
 * What a host may set on an OpenAI-compatible provider whose endpoint
 * accepts `logprobs: true` and returns `choices[].logprobs.content[].logprob`
 * (ADR-052): OpenAI, Azure OpenAI and DeepSeek. Groq and Mistral take no such
 * option — Groq refuses the parameter, Mistral does not document it — so they
 * are never sent it.
 */
export interface OpenAICompatibleOptions {
  /**
   * Ask for token log-probabilities so each answer's confidence is
   * **measured** (ADR-052). Off by default: not every model accepts the
   * parameter — OpenAI's reasoning models and `deepseek-reasoner` refuse it
   * — so turning it on for one of them makes every call fail. Off, or when an
   * answer carries none (a tool call), the confidence is the declared
   * estimate.
   */
  readonly logprobs?: boolean;
}

/**
 * The Chat Completions provider every OpenAI-compatible vendor is an instance
 * of. Subclasses supply the client, the descriptor and the capabilities.
 */
export abstract class OpenAICompatibleProvider implements AIProvider {
  abstract readonly capabilities: ProviderCapabilities;

  /** Whether this instance sends `logprobs: true` (ADR-052). */
  protected readonly requestLogprobs: boolean;

  protected constructor(
    protected readonly descriptor: OpenAICompatibleDescriptor,
    protected readonly client: OpenAI,
    protected defaultModel: string,
    options: OpenAICompatibleOptions = {}
  ) {
    this.requestLogprobs = options.logprobs === true;
  }

  /**
   * The `confidence` capability a subclass declares: measured when this
   * instance requests log-probabilities, the declared estimate either way.
   */
  protected confidenceCapability(): ConfidenceCapability {
    return {
      measured: this.requestLogprobs ? MEAN_TOKEN_PROBABILITY : null,
      estimate: UNMEASURED_CONFIDENCE_ESTIMATE,
    };
  }

  get name(): string {
    return this.descriptor.name;
  }

  /**
   * The model a request is sent with. Azure overrides it: what it sends is a
   * deployment name, interpolated into the request path.
   */
  protected resolveModel(request: GenerationRequest): string {
    return request.model || this.defaultModel;
  }

  /**
   * The usage a stream chunk reports, if any. Standard endpoints put it in
   * `usage`; Groq overrides this for the `x_groq.usage` it sends instead.
   */
  protected chunkUsage(
    chunk: OpenAI.Chat.ChatCompletionChunk
  ): OpenAI.CompletionUsage | undefined {
    return chunk.usage ?? undefined;
  }

  /** Extra metadata a vendor reports with each answer. */
  protected extraMetadata(
    _request: GenerationRequest
  ): Record<string, unknown> {
    return {};
  }

  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.checkImages(request);
    try {
      const response = await this.client.chat.completions.create(
        this.body(request),
        ...requestOptions(request)
      );
      return this.parseResponse(response, request);
    } catch (error) {
      throw this.wrap(this.descriptor.generateError, error);
    }
  }

  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    this.checkImages(request);
    try {
      const stream = await this.client.chat.completions.create(
        {
          ...this.body(request),
          stream: true,
          // Usage arrives in a final chunk without choices.
          ...(this.descriptor.streamUsageOption
            ? { stream_options: { include_usage: true } }
            : {}),
        },
        ...requestOptions(request)
      );

      let finish: FinishReason | null = null;
      let usage: TokenUsage | undefined;
      let completed = false;
      // Every streamed token's log-probability, in order; null once a chunk
      // carrying content arrived without one — a mean over part of the
      // answer would measure a different answer. An empty list on a chunk
      // that carries text is the same absence (ADR-052 D2): that text would
      // be left out of the mean.
      let logprobs: number[] | null = this.requestLogprobs ? [] : null;

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (choice?.delta?.content) {
          const tokens = choice.logprobs?.content;
          if (logprobs !== null) {
            if (Array.isArray(tokens) && tokens.length > 0) {
              logprobs.push(...tokens.map((token) => token.logprob));
            } else {
              logprobs = null;
            }
          }
          yield { content: choice.delta.content, done: false };
        }
        if (choice?.finish_reason) {
          finish = this.mapFinishReason(choice.finish_reason);
        }
        const reported = this.chunkUsage(chunk);
        if (reported) {
          usage = this.usageOf(reported);
        }
        if (finish && usage) {
          yield {
            content: '',
            done: true,
            finishReason: finish,
            usage,
            confidence: this.stamp(logprobs),
          };
          completed = true;
          break;
        }
      }

      if (!finish) {
        // Fail closed: a stream that never said why it stopped cannot be told
        // apart from a truncated one, and the prefix already released would
        // otherwise pass for the whole answer.
        throw new Error('the stream ended without a finish reason');
      }
      if (!completed) {
        yield {
          content: '',
          done: true,
          finishReason: finish,
          confidence: this.stamp(logprobs),
        };
      }
    } catch (error) {
      throw this.wrap(this.descriptor.streamError, error);
    }
  }

  countTokens(text: string): number {
    // ~4 characters per token for GPT-style BPE tokenizers; an approximation.
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Images are validated, or refused by a vendor that declares no vision
   * (ADR-063) — before the `try` of the call, so the refusal keeps its class
   * instead of being wrapped as a vendor failure.
   */
  private checkImages(request: GenerationRequest): void {
    if (this.capabilities.vision) validateImages(request.images);
    else refuseImages(this.descriptor.name, request);
  }

  private body(request: GenerationRequest) {
    const temperature =
      request.temperature ?? this.descriptor.defaultTemperature;
    return {
      model: this.resolveModel(request),
      messages: this.buildMessages(request),
      max_tokens: request.maxTokens,
      temperature,
      top_p: request.topP,
      frequency_penalty: request.frequencyPenalty,
      presence_penalty: request.presencePenalty,
      stop: request.stopSequences as string[] | undefined,
      tools: request.tools ? this.convertTools(request.tools) : undefined,
      ...(this.requestLogprobs ? { logprobs: true } : {}),
    };
  }

  /**
   * The confidence an answer carries: measured from its tokens'
   * log-probabilities when they were requested and all returned, the declared
   * estimate otherwise (ADR-052).
   */
  private stamp(logprobs: readonly number[] | null) {
    return stampConfidence(
      this.descriptor.name,
      this.confidenceCapability(),
      logprobs === null ? null : confidenceFromLogprobs(logprobs)
    );
  }

  private buildMessages(
    request: GenerationRequest
  ): OpenAI.Chat.ChatCompletionMessageParam[] {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    for (const msg of request.history ?? []) {
      messages.push({
        role: historyRole(msg, request.metadata?.persona),
        content: msg.content,
      });
    }
    messages.push({ role: 'user', content: promptContent(request) });
    return messages;
  }

  private convertTools(
    tools: readonly Tool[]
  ): OpenAI.Chat.ChatCompletionTool[] {
    return tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters as OpenAI.FunctionParameters,
      },
    }));
  }

  private parseResponse(
    response: OpenAI.Chat.ChatCompletion,
    request: GenerationRequest
  ): GenerationResponse {
    const choice = response.choices[0];
    if (!choice) {
      throw new Error(`No response from ${this.descriptor.label}`);
    }

    const toolCalls: ToolCall[] = [];
    for (const toolCall of choice.message.tool_calls ?? []) {
      if (toolCall.type !== 'function') continue;
      toolCalls.push({
        name: toolCall.function.name,
        arguments: parseToolArguments(
          toolCall.function.name,
          toolCall.function.arguments
        ),
        id: toolCall.id,
      });
    }

    return {
      content: choice.message.content || '',
      finishReason: this.mapFinishReason(choice.finish_reason),
      usage: this.usageOf(response.usage),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      confidence: this.stamp(
        this.requestLogprobs && Array.isArray(choice.logprobs?.content)
          ? choice.logprobs.content.map((token) => token.logprob)
          : null
      ),
      metadata: {
        provider: this.descriptor.name,
        model: response.model,
        finishReason: choice.finish_reason,
        id: response.id,
        ...this.extraMetadata(request),
      },
    };
  }

  private usageOf(
    usage: OpenAI.CompletionUsage | undefined | null
  ): TokenUsage {
    // prompt_tokens includes the cached prefix.
    return {
      promptTokens: usage?.prompt_tokens || 0,
      completionTokens: usage?.completion_tokens || 0,
      totalTokens: usage?.total_tokens || 0,
      cacheReadTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    };
  }

  /**
   * An **allow-list**: `content_filter`, a missing reason and any value a
   * vendor adds later are `'error'`, which the runtime refuses with the raw
   * reason in `metadata.finishReason` — never a clean `stop` over an answer
   * nobody said was complete.
   */
  private mapFinishReason(reason: string | null): FinishReason {
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      case 'tool_calls':
      case 'function_call':
        return 'tool_use';
      default:
        return 'error';
    }
  }

  private wrap(prefix: string, error: unknown): unknown {
    return error instanceof Error
      ? providerError(`${prefix}: ${error.message}`, error)
      : error;
  }
}

/**
 * The final user turn: the prompt alone, or — with images (ADR-063) — one
 * `image_url` part per image, in order, each a `data:` URL of its bytes (Chat
 * Completions takes no other inline form), then the prompt as a text part:
 * the order every provider sends.
 */
function promptContent(
  request: GenerationRequest
): string | OpenAI.Chat.ChatCompletionContentPart[] {
  if (request.images === undefined || request.images.length === 0) {
    return request.prompt;
  }
  return [
    ...request.images.map(
      (image): OpenAI.Chat.ChatCompletionContentPartImage => ({
        type: 'image_url',
        image_url: { url: `data:${image.mediaType};base64,${image.data}` },
      })
    ),
    { type: 'text', text: request.prompt },
  ];
}

/**
 * A tool call's arguments, which the protocol carries as a JSON string the
 * model wrote. Malformed JSON is refused by name rather than surfacing as a
 * bare `SyntaxError` the host cannot attribute.
 */
function parseToolArguments(
  name: string,
  raw: string
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Tool call "${name}" carried arguments that are not JSON`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `Tool call "${name}" carried arguments that are not an object`
    );
  }
  return parsed as Record<string, unknown>;
}
