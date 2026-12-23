// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Anthropic Provider
// Claude AI integration for persona execution
// ═══════════════════════════════════════════════════════════════════════════════

import Anthropic from '@anthropic-ai/sdk';
import {
  ANTHROPIC_MODEL_CATALOG,
  DEFAULT_ANTHROPIC_MODEL,
  rejectsSamplingParameters,
} from './anthropic-models';
import {
  providerError,
  requireApiKey,
  validatedBaseUrl,
} from './request-helpers';
import { stampConfidence, UNMEASURED_CONFIDENCE_ESTIMATE } from './confidence';
import { validateImages } from './images';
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
    // The Messages API returns no token log-probabilities (none in
    // @anthropic-ai/sdk 0.133.0, read 2026-12-17), so nothing is measured:
    // every answer carries the declared estimate (ADR-052).
    confidence: { measured: null, estimate: UNMEASURED_CONFIDENCE_ESTIMATE },
  };

  private client: Anthropic;
  private defaultModel: string;

  constructor(config: AnthropicProviderConfig) {
    // Without a key the SDK resolves one itself, on the first request, from
    // ANTHROPIC_API_KEY, a profile or a credentials file: not the host's.
    requireApiKey('Anthropic', config.apiKey);
    const baseURL = validatedBaseUrl(
      'Anthropic',
      config.baseURL ?? 'https://api.anthropic.com'
    );
    // Every option the SDK would otherwise take from `process.env` is pinned,
    // and the constructor runs with no ANTHROPIC_* variable visible: it merges
    // ANTHROPIC_CUSTOM_HEADERS over the authentication header (a shell's
    // `x-api-key` replaced the host's key, a gateway token exported for
    // another tool was sent along) and ANTHROPIC_LOG=debug prints request
    // bodies. `logLevel` is the SDK default, stated so no variable decides it.
    this.client = withoutAnthropicEnvironment(
      () =>
        new Anthropic({
          apiKey: config.apiKey,
          authToken: null,
          webhookKey: null,
          logLevel: 'warn',
          maxRetries: config.maxRetries ?? 2,
          baseURL,
        })
    );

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
        throw providerError(`Anthropic API error: ${error.message}`, error);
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
      let stopped = false;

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
          stopped = true;
          yield {
            content: '',
            done: true,
            finishReason: mapStopReason(stopReason),
            usage,
            confidence: this.confidence(),
          };
        }
      }
      if (!stopped) {
        // Fail closed: without message_stop the answer cannot be told apart
        // from a truncated one.
        throw new Error('the stream ended without message_stop');
      }
    } catch (error) {
      if (error instanceof Error) {
        throw providerError(
          `Anthropic streaming error: ${error.message}`,
          error
        );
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
    messages.push({ role: 'user', content: promptContent(request) });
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
        // The SDK types `input` as `unknown`: a value that is not an object is
        // refused, not coerced, so nothing runs on arguments the model never
        // gave (ADR-013).
        const input: unknown = block.input;
        if (
          typeof input !== 'object' ||
          input === null ||
          Array.isArray(input)
        ) {
          throw new Error(
            `Tool call "${block.name}" carried arguments that are not an object`
          );
        }
        toolCalls.push({
          name: block.name,
          arguments: input as Record<string, unknown>,
          id: block.id,
        });
      }
    }

    return {
      content,
      finishReason: mapStopReason(response.stop_reason),
      usage: toTokenUsage(response.usage, response.usage.output_tokens),
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      confidence: this.confidence(),
      metadata: {
        provider: 'anthropic',
        model: response.model,
        stopReason: response.stop_reason,
        id: response.id,
        ...(dropped.length > 0 && { droppedParameters: dropped }),
      },
    };
  }

  /** The declared estimate: this API measures nothing (ADR-052). */
  private confidence() {
    return stampConfidence(this.name, this.capabilities.confidence, null);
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
 * The final user turn: the prompt alone, or — with images (ADR-063) — one
 * base64 image block per image, in order, then the prompt as a text block.
 * Anthropic recommends images before the text that refers to them.
 */
function promptContent(
  request: GenerationRequest
): string | Anthropic.ContentBlockParam[] {
  if (request.images === undefined || request.images.length === 0) {
    return request.prompt;
  }
  validateImages(request.images);
  return [
    ...request.images.map(
      (image): Anthropic.ImageBlockParam => ({
        type: 'image',
        source: {
          type: 'base64',
          media_type: image.mediaType,
          data: image.data,
        },
      })
    ),
    { type: 'text', text: request.prompt },
  ];
}

/**
 * Runs `build` with every `ANTHROPIC_*` variable removed from `process.env`,
 * then puts them back. `build` is synchronous, so no other code can observe
 * the gap. @anthropic-ai/sdk 0.133.0 reads ANTHROPIC_CUSTOM_HEADERS only in
 * its constructor (client.js:117); if a later version read it per request,
 * `provider-hardening.test.ts`, which watches the request on the wire, fails.
 */
function withoutAnthropicEnvironment<T>(build: () => T): T {
  const hidden = Object.keys(process.env)
    .filter((name) => name.toUpperCase().startsWith('ANTHROPIC_'))
    .map((name) => [name, process.env[name] ?? ''] as const);
  for (const [name] of hidden) delete process.env[name];
  try {
    return build();
  } finally {
    for (const [name, value] of hidden) process.env[name] = value;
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
  // An allow-list: refusal, pause_turn, a missing reason and any value added
  // later are 'error', never a clean stop over an answer nobody said was done.
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'tool_use':
      return 'tool_use';
    default:
      return 'error';
  }
}
