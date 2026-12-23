// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Ollama Provider
// Local LLM inference with Ollama
// ═══════════════════════════════════════════════════════════════════════════════

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  Ollama,
  type Message as OllamaMessage,
  type Tool as OllamaTool,
} from 'ollama';
import type {
  AIProvider,
  ProviderCapabilities,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
  FinishReason,
  TokenUsage,
  Tool,
  ToolCall,
} from './index';
import { historyRole } from './index';
import { providerError, validatedBaseUrl } from './request-helpers';
import { imageTokens, validateImages } from './images';
import { ImagesRefusedError } from '../workflow/errors';
import { stampConfidence, UNMEASURED_CONFIDENCE_ESTIMATE } from './confidence';

// ─────────────────────────────────────────────────────────────────────────────
// Ollama Provider Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface OllamaProviderConfig {
  /** Default model to use (e.g., 'llama2', 'mistral', 'codellama') */
  defaultModel?: string;

  /** Ollama host URL, http or https (defaults to http://localhost:11434) */
  host?: string;

  /**
   * Bound on one request, in milliseconds, streamed or not (default 120000).
   * Reaching it aborts the request and fails it.
   */
  timeout?: number;
}

/**
 * The request a fetch belongs to. The Ollama client is shared by every call
 * this provider makes, concurrent ones included, and has no per-call signal of
 * its own; the fetch it is given reads the signal of the call it runs under.
 */
const currentSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/**
 * The fetch the Ollama client is built with: every request it sends carries
 * the provider's timeout, the client's own signal (a stream's `abort()`) and
 * the signal of the call it runs under — whichever fires first aborts it.
 * Exported for its test.
 */
export function boundedFetch(
  timeoutMs: number,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  return (input, init) => {
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (init?.signal) signals.push(init.signal);
    const caller = currentSignal.getStore();
    if (caller) signals.push(caller);
    return baseFetch(input, { ...init, signal: AbortSignal.any(signals) });
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Ollama Provider
// ─────────────────────────────────────────────────────────────────────────────

export class OllamaProvider implements AIProvider {
  readonly name = 'ollama';

  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    // Ollama's chat endpoint takes `tools` and answers `tool_calls` for the
    // models that support them; a model that does not is refused by the
    // server, loudly, rather than having its tools dropped here.
    toolCalling: true,
    vision: true, // Some Ollama models support vision (llava, bakllava)
    maxTokens: 4096, // Varies by model
    maxContextWindow: 8192, // Varies by model
    models: [
      'llama2',
      'mistral',
      'codellama',
      'llama3',
      'phi',
      'gemma',
      'qwen',
      'llava', // Vision model
    ],
    // An Ollama tag is whatever the operator pulled or built locally
    // (`my-finetune:latest`), so no scheme can decide what belongs here.
    modelNamespace: {
      kind: 'unconstrained',
      why: 'an Ollama model id is a local tag the operator chooses, so no naming scheme can judge it',
    },
    // The `ollama` client this package ships (0.6.3) types no log-probability
    // in a chat request or response, so nothing is measured: every answer
    // carries the declared estimate (ADR-052). Newer Ollama servers are
    // reported to return log-probabilities; that could not be verified from
    // this host, and a field the pinned client does not type is not read.
    confidence: { measured: null, estimate: UNMEASURED_CONFIDENCE_ESTIMATE },
  };

  private readonly client: Ollama;
  private readonly config: Required<OllamaProviderConfig>;

  constructor(config: OllamaProviderConfig = {}) {
    const timeout = config.timeout ?? 120_000;
    if (!Number.isInteger(timeout) || timeout <= 0) {
      throw new Error(
        'Ollama timeout must be a positive integer of milliseconds'
      );
    }
    this.config = {
      defaultModel: config.defaultModel ?? 'llama2',
      // The prompt goes there: http or https (a local server by design, so
      // http on any host), never credentials in the URL.
      host: validatedBaseUrl(
        'Ollama',
        config.host ?? 'http://localhost:11434',
        {
          http: 'any',
        }
      ),
      timeout,
    };

    this.client = new Ollama({
      host: this.config.host,
      fetch: boundedFetch(this.config.timeout),
    });
  }

  /**
   * Generate a complete response
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    const model = request.model || this.config.defaultModel;
    await this.requireVisionModel(model, request);
    const messages = this.buildMessages(request);

    try {
      const response = await currentSignal.run(request.signal, () =>
        this.client.chat({
          model,
          messages,
          ...(request.tools && request.tools.length > 0
            ? { tools: this.convertTools(request.tools) }
            : {}),
          options: {
            temperature: request.temperature ?? 0.7,
            num_predict: request.maxTokens,
            top_p: request.topP,
            stop: request.stopSequences as string[] | undefined,
          },
        })
      );

      const content = response.message.content;
      const toolCalls = this.parseToolCalls(response.message.tool_calls);

      return {
        content,
        finishReason:
          toolCalls.length > 0
            ? 'tool_use'
            : this.mapFinishReason(response.done, response.done_reason),
        usage: this.usageOf(
          response.prompt_eval_count,
          response.eval_count,
          messages,
          request.images,
          content
        ),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        confidence: this.confidence(),
        metadata: {
          model: response.model,
          created_at: response.created_at,
          total_duration: response.total_duration,
          load_duration: response.load_duration,
          prompt_eval_count: response.prompt_eval_count,
          eval_count: response.eval_count,
        },
      };
    } catch (error) {
      throw providerError(
        `Ollama generation failed: ${(error as Error).message}`,
        error
      );
    }
  }

  /**
   * Stream response chunks
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncIterable<GenerationChunk> {
    const model = request.model || this.config.defaultModel;
    await this.requireVisionModel(model, request);
    const messages = this.buildMessages(request);

    try {
      const stream = await currentSignal.run(request.signal, () =>
        this.client.chat({
          model,
          messages,
          options: {
            temperature: request.temperature ?? 0.7,
            num_predict: request.maxTokens,
            top_p: request.topP,
            stop: request.stopSequences as string[] | undefined,
          },
          stream: true,
        })
      );

      let text = '';
      let finished = false;
      for await (const chunk of stream) {
        const content = chunk.message.content;
        text += content;
        if (!chunk.done) {
          yield { content, done: false };
          continue;
        }
        finished = true;
        yield {
          content,
          done: true,
          finishReason: this.mapFinishReason(true, chunk.done_reason),
          usage: this.usageOf(
            chunk.prompt_eval_count,
            chunk.eval_count,
            messages,
            request.images,
            text
          ),
          confidence: this.confidence(),
        };
      }
      if (!finished) {
        // Fail closed: without its `done` chunk a stream cannot be told
        // apart from a truncated one.
        throw new Error('the stream ended without a done chunk');
      }
    } catch (error) {
      throw providerError(
        `Ollama streaming failed: ${(error as Error).message}`,
        error
      );
    }
  }

  /** The declared estimate: nothing is measured here (ADR-052). */
  private confidence() {
    return stampConfidence(this.name, this.capabilities.confidence, null);
  }

  /**
   * Count tokens in text (approximate)
   */
  countTokens(text: string): number {
    // Approximate token count for Llama-style models
    // ~4 characters per token on average
    return Math.ceil(text.length / 4);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Methods
  // ───────────────────────────────────────────────────────────────────────────

  private buildMessages(request: GenerationRequest): OllamaMessage[] {
    const messages: OllamaMessage[] = [];

    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    for (const msg of request.history ?? []) {
      messages.push({
        role: historyRole(msg, request.metadata?.persona),
        content: msg.content,
      });
    }
    // Images (ADR-063) travel on the user message, as base64, in order.
    messages.push({
      role: 'user',
      content: request.prompt,
      ...(request.images && request.images.length > 0
        ? { images: request.images.map((image) => image.data) }
        : {}),
    });

    return messages;
  }

  /**
   * Before images are sent: the model must say it reads them.
   *
   * Vision on Ollama belongs to the model, not to the server — `llava` reads
   * images, `llama2` does not — and a text-only model may answer without
   * them rather than fail. So the server is asked (`show`, whose
   * `capabilities` lists `vision` for a model that reads images) and a model
   * that does not list it is refused, as is a server too old to report
   * capabilities at all: unconfirmed is not confirmed.
   */
  private async requireVisionModel(
    model: string,
    request: GenerationRequest
  ): Promise<void> {
    if (request.images === undefined || request.images.length === 0) return;
    validateImages(request.images);
    let capabilities: unknown;
    try {
      const shown = await currentSignal.run(request.signal, () =>
        this.client.show({ model })
      );
      capabilities = shown.capabilities;
    } catch (error) {
      throw providerError(
        `Ollama could not describe model "${model}" before sending images: ${(error as Error).message}`,
        error
      );
    }
    if (!Array.isArray(capabilities) || !capabilities.includes('vision')) {
      throw new ImagesRefusedError(
        `Ollama model "${model}" does not declare the vision capability (${
          Array.isArray(capabilities)
            ? `it declares ${capabilities.join(', ') || 'none'}`
            : 'the server reports no capabilities'
        }), and the request carries images. They are refused rather than sent to a model that would answer without them.`
      );
    }
  }

  private convertTools(tools: readonly Tool[]): OllamaTool[] {
    return tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters as NonNullable<
          OllamaTool['function']['parameters']
        >,
      },
    }));
  }

  /**
   * Ollama's tool calls carry no id; one is derived from the position, which
   * is stable for a given answer and unique within it.
   */
  private parseToolCalls(
    calls: OllamaMessage['tool_calls'] | undefined
  ): ToolCall[] {
    return (calls ?? []).map((call, index) => {
      const args: unknown = call.function.arguments;
      // Refused by name rather than passed on as a typed lie: the runtime's
      // capability loop must never receive anything but an object.
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error(
          `Tool call "${call.function.name}" carried arguments that are not an object`
        );
      }
      return {
        id: `ollama-call-${index}`,
        name: call.function.name,
        arguments: args as Record<string, unknown>,
      };
    });
  }

  /**
   * The server's own counts when it reports them (`prompt_eval_count`,
   * `eval_count`), an approximation from the text otherwise.
   */
  private usageOf(
    promptCount: number | undefined,
    evalCount: number | undefined,
    messages: readonly OllamaMessage[],
    images: GenerationRequest['images'],
    completion: string
  ): TokenUsage {
    const promptTokens =
      promptCount ??
      this.countTokens(messages.map((m) => m.content).join(' ')) +
        imageTokens(images);
    const completionTokens = evalCount ?? this.countTokens(completion);
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  }

  /**
   * An **allow-list**. `stop` and `length` are what they say; an answer the
   * server marked `done` without a reason is `stop` (servers before
   * `done_reason` existed send none); anything else — `load`, a reason added
   * later, an answer not marked done — is `'error'`, never a clean `stop`.
   */
  private mapFinishReason(
    done: boolean | undefined,
    reason: string | undefined
  ): FinishReason {
    if (done !== true) return 'error';
    switch (reason) {
      case undefined:
      case 'stop':
        return 'stop';
      case 'length':
        return 'length';
      default:
        return 'error';
    }
  }

  /**
   * List available models from Ollama server
   */
  async listModels(): Promise<string[]> {
    try {
      const response = await this.client.list();
      return response.models.map((m) => m.name);
    } catch (error) {
      throw new Error(
        `Failed to list Ollama models: ${(error as Error).message}`,
        { cause: error }
      );
    }
  }

  /**
   * Pull a model from Ollama registry
   */
  async pullModel(model: string): Promise<void> {
    try {
      await this.client.pull({ model, stream: false });
    } catch (error) {
      throw new Error(
        `Failed to pull Ollama model '${model}': ${(error as Error).message}`,
        { cause: error }
      );
    }
  }

  /**
   * Check if Ollama server is running
   */
  async isServerRunning(): Promise<boolean> {
    try {
      await this.client.list();
      return true;
    } catch {
      return false;
    }
  }
}
