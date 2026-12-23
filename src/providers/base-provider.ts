/**
 * PCL Base Provider
 *
 * Abstract base class providing common functionality for all providers
 */

import type {
  Provider,
  ProviderConfig,
  ProviderCapabilities,
  ModelInfo,
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
} from './provider-interface';

/**
 * Base provider implementation
 *
 * Provides common functionality like retry logic, error handling, and validation
 */
export abstract class BaseProvider implements Provider {
  abstract readonly name: string;
  abstract readonly displayName: string;
  abstract readonly version: string;

  protected config: ProviderConfig = {};
  protected initialized = false;
  protected models: Map<string, ModelInfo> = new Map();

  /**
   * Initialize the provider
   */
  async initialize(config: ProviderConfig): Promise<void> {
    this.config = {
      timeout: 30000, // 30s default
      maxRetries: 3,
      retryDelay: 1000, // 1s
      debug: false,
      ...config,
    };

    const { maxRetries, retryDelay } = this.config;
    if (
      maxRetries !== undefined &&
      (!Number.isInteger(maxRetries) || maxRetries < 0)
    ) {
      throw new RangeError(
        `Provider ${this.name}: maxRetries must be a non-negative integer`
      );
    }
    if (
      retryDelay !== undefined &&
      (!Number.isFinite(retryDelay) || retryDelay < 0)
    ) {
      throw new RangeError(
        `Provider ${this.name}: retryDelay must be a non-negative number`
      );
    }

    // Validate required config
    this.validateConfig(this.config);

    // Provider-specific initialization
    await this.doInitialize(this.config);

    this.initialized = true;

    if (this.config.debug) {
      console.log(`[${this.name}] Provider initialized`);
    }
  }

  /**
   * Provider-specific initialization logic
   */
  protected abstract doInitialize(config: ProviderConfig): Promise<void>;

  /**
   * Validate provider configuration
   */
  protected abstract validateConfig(config: ProviderConfig): void;

  /**
   * Get available models
   */
  abstract getModels(): Promise<ModelInfo[]>;

  /**
   * Get specific model info
   */
  async getModel(modelId: string): Promise<ModelInfo | null> {
    const models = await this.getModels();
    return models.find((m) => m.id === modelId) || null;
  }

  /**
   * Check if model is available
   */
  async hasModel(modelId: string): Promise<boolean> {
    const model = await this.getModel(modelId);
    return model !== null;
  }

  /**
   * Get provider capabilities
   */
  abstract getCapabilities(): ProviderCapabilities;

  /**
   * Generate completion (non-streaming)
   */
  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    this.assertInitialized();
    this.validateRequest(request);

    return this.withRetry(async () => {
      return this.doComplete(request);
    }, request.signal);
  }

  /**
   * Provider-specific completion logic
   */
  protected abstract doComplete(
    request: CompletionRequest
  ): Promise<CompletionResponse>;

  /**
   * Generate completion (streaming)
   */
  async *stream(request: CompletionRequest): AsyncIterable<StreamChunk> {
    this.assertInitialized();
    this.validateRequest(request);

    // Fail closed: a body that ends before its final chunk cannot be told
    // apart from a truncated answer, so it is an error, not a short success.
    let finished = false;
    for await (const chunk of this.doStream(request)) {
      if (finished) continue;
      if (chunk.done) finished = true;
      yield chunk;
    }
    if (!finished) {
      throw new Error(
        `Provider ${this.name}: the stream ended without a final chunk`
      );
    }
  }

  /**
   * Provider-specific streaming logic
   */
  protected abstract doStream(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk>;

  /**
   * Count tokens for text
   */
  abstract countTokens(text: string, model?: string): Promise<number>;

  /**
   * Validate API credentials
   */
  async validateCredentials(): Promise<boolean> {
    try {
      await this.getModels();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Shutdown provider
   */
  async shutdown(): Promise<void> {
    if (this.config.debug) {
      console.log(`[${this.name}] Provider shutting down`);
    }

    await this.doShutdown();
    this.initialized = false;
  }

  /**
   * Provider-specific shutdown logic
   */
  protected async doShutdown(): Promise<void> {
    // Override in subclass if needed
  }

  /**
   * Assert provider is initialized
   */
  protected assertInitialized(): void {
    if (!this.initialized) {
      throw new Error(
        `Provider ${this.name} not initialized. Call initialize() first.`
      );
    }
  }

  /**
   * Validate completion request
   */
  protected validateRequest(request: CompletionRequest): void {
    if (!request.model) {
      throw new Error('Model is required');
    }

    if (!request.messages || request.messages.length === 0) {
      throw new Error('At least one message is required');
    }

    // Validate message roles
    for (const message of request.messages) {
      if (
        !message.role ||
        !['system', 'user', 'assistant', 'function'].includes(message.role)
      ) {
        throw new Error(`Invalid message role: ${message.role}`);
      }
    }
  }

  /**
   * Retry logic with exponential backoff
   */
  protected async withRetry<T>(
    fn: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    // `??`, not `||`: `maxRetries: 0` means one attempt, and `retryDelay: 0`
    // means no wait. Anything that is not a non-negative integer is refused.
    const maxRetries = this.config.maxRetries ?? 3;
    const retryDelay = this.config.retryDelay ?? 1000;

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        // Don't retry on client errors (4xx except 408/429) or on cancelled requests
        if (this.isClientError(error) || signal?.aborted) {
          throw error;
        }

        // Last attempt, throw error
        if (attempt === maxRetries) {
          break;
        }

        // Exponential backoff; a server's Retry-After is honoured when longer
        const backoff = retryDelay * Math.pow(2, attempt);
        const delay = Math.max(backoff, this.retryAfterMs(error) ?? 0);
        if (this.config.debug) {
          console.log(
            `[${this.name}] Retry attempt ${attempt + 1}/${maxRetries} after ${delay}ms`
          );
        }
        await this.sleep(delay);
      }
    }

    throw lastError;
  }

  /**
   * Check if error is a client error (4xx) that shouldn't be retried.
   *
   * 429 (rate limited) and 408 (request timeout) are 4xx but transient: the
   * same request succeeds later, so they are retried with backoff.
   */
  protected isClientError(error: unknown): boolean {
    if (error && typeof error === 'object' && 'status' in error) {
      const status = (error as { status: number }).status;
      if (status === 408 || status === 429) return false;
      return status >= 400 && status < 500;
    }
    return false;
  }

  /** The wait a 429/503 asked for, in ms, capped at one minute. */
  private retryAfterMs(error: unknown): number | undefined {
    if (error && typeof error === 'object' && 'retryAfterMs' in error) {
      const value = (error as { retryAfterMs: unknown }).retryAfterMs;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return Math.min(value, MAX_RETRY_AFTER_MS);
      }
    }
    return undefined;
  }

  /**
   * Sleep for specified milliseconds
   */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Make HTTP request with timeout
   */
  protected async fetch(
    url: string,
    options: RequestInit = {}
  ): Promise<Response> {
    const timeout = this.config.timeout || 30000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // The caller's signal (a cancelled workflow run) aborts the request too.
    const external = options.signal ?? undefined;
    const onExternalAbort = () => controller.abort();
    if (external?.aborted) {
      controller.abort();
    } else {
      external?.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          ...this.config.headers,
          ...options.headers,
        },
      });

      return response;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(
          external?.aborted
            ? 'Request cancelled'
            : `Request timeout after ${timeout}ms`,
          { cause: error }
        );
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      external?.removeEventListener('abort', onExternalAbort);
    }
  }

  /**
   * Parse JSON response with error handling
   */
  protected async parseJsonResponse<T>(response: Response): Promise<T> {
    const contentType = response.headers.get('content-type');
    if (!contentType?.includes('application/json')) {
      const text = await response.text();
      throw new Error(`Expected JSON response, got: ${contentType}\n${text}`);
    }

    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new Error(`Failed to parse JSON response: ${error}`, {
        cause: error,
      });
    }
  }

  /**
   * Handle HTTP error responses
   */
  protected async handleErrorResponse(response: Response): Promise<never> {
    const status = response.status;
    const statusText = response.statusText;

    let errorMessage = `HTTP ${status}: ${statusText}`;

    try {
      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        const errorData = (await response.json()) as {
          error?: { message?: string };
          message?: string;
        };
        errorMessage =
          errorData.error?.message || errorData.message || errorMessage;
      } else {
        const text = await response.text();
        if (text) {
          errorMessage += `\n${text}`;
        }
      }
    } catch {
      // Ignore JSON parse errors
    }

    const error = new Error(errorMessage) as Error & {
      status: number;
      retryAfterMs?: number;
    };
    error.status = status;
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
    if (retryAfter !== undefined) error.retryAfterMs = retryAfter;
    throw error;
  }
}

const MAX_RETRY_AFTER_MS = 60_000;

/** `Retry-After` as delay-seconds or an HTTP date, in ms; undefined otherwise. */
function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - Date.now());
}
