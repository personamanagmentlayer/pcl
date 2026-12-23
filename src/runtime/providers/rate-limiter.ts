/**
 * Provider Rate Limiter
 *
 * Sliding-window limits on requests and tokens per provider
 */

import { WorkflowConfigurationError } from '../workflow/errors';

// ─────────────────────────────────────────────────────────────────────────────
// Rate Limiter Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface RateLimiterConfig {
  /** Maximum requests per time window */
  readonly maxRequests: number;

  /** Time window in milliseconds */
  readonly windowMs: number;

  /** Maximum tokens to generate per time window */
  readonly maxTokens?: number;

  /** Whether to queue requests when limit is reached */
  readonly queueRequests: boolean;

  /** Maximum queue size (0 = unlimited) */
  readonly maxQueueSize: number;
}

const DEFAULT_RATE_LIMITER_CONFIG: RateLimiterConfig = {
  maxRequests: 60,
  windowMs: 60000, // 1 minute
  queueRequests: true,
  maxQueueSize: 100,
};

const RATE_LIMITER_KEYS: readonly (keyof RateLimiterConfig)[] = [
  'maxRequests',
  'windowMs',
  'maxTokens',
  'queueRequests',
  'maxQueueSize',
];

/** Spellings from other libraries, each pointed at the key that means it. */
const RATE_LIMITER_KEY_HINTS: Readonly<Record<string, string>> = {
  requestsPerMinute: 'maxRequests with windowMs: 60000',
  requestsPerSecond: 'maxRequests with windowMs: 1000',
  tokensPerMinute: 'maxTokens with windowMs: 60000',
  enableQueuing: 'queueRequests',
  enableQueueing: 'queueRequests',
  maxQueue: 'maxQueueSize',
};

/**
 * Resolves a rate-limiter configuration against the defaults, refusing
 * anything it would not honour.
 *
 * An unknown key is refused rather than dropped: `{ requestsPerMinute: 2 }`
 * used to be accepted and leave the default 60 requests per minute in force,
 * a limit nobody declared. A key given as `undefined` means "not set" and
 * keeps its default — spread as is, it erased `maxRequests` and disabled the
 * request limit altogether.
 *
 * @throws WorkflowConfigurationError naming the key and the valid keys.
 */
export function resolveRateLimiterConfig(
  config: Partial<RateLimiterConfig> = {}
): RateLimiterConfig {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new WorkflowConfigurationError(
      `Rate limiter configuration must be an object with the keys ${RATE_LIMITER_KEYS.join(', ')}; got ${config === null ? 'null' : Array.isArray(config) ? 'an array' : typeof config}.`
    );
  }

  const unknown = Object.keys(config).filter(
    (key) => !(RATE_LIMITER_KEYS as readonly string[]).includes(key)
  );
  if (unknown.length > 0) {
    const hints = unknown
      .filter((key) => Object.hasOwn(RATE_LIMITER_KEY_HINTS, key))
      .map((key) => ` For ${key}, use ${RATE_LIMITER_KEY_HINTS[key]}.`)
      .join('');
    throw new WorkflowConfigurationError(
      `Rate limiter configuration has unknown key(s) ${unknown.map((key) => `"${key}"`).join(', ')}; ` +
        `the valid keys are ${RATE_LIMITER_KEYS.join(', ')}.${hints}`
    );
  }

  const resolved: Record<string, unknown> = { ...DEFAULT_RATE_LIMITER_CONFIG };
  for (const key of RATE_LIMITER_KEYS) {
    if (config[key] !== undefined) resolved[key] = config[key];
  }
  const result = resolved as unknown as RateLimiterConfig;

  if (!Number.isSafeInteger(result.maxRequests) || result.maxRequests < 1) {
    throw new WorkflowConfigurationError(
      `Rate limiter maxRequests must be an integer of 1 or more, got ${String(result.maxRequests)}.`
    );
  }
  if (!Number.isFinite(result.windowMs) || result.windowMs <= 0) {
    throw new WorkflowConfigurationError(
      `Rate limiter windowMs must be a finite number of milliseconds greater than 0, got ${String(result.windowMs)}.`
    );
  }
  if (
    result.maxTokens !== undefined &&
    (!Number.isFinite(result.maxTokens) || result.maxTokens <= 0)
  ) {
    throw new WorkflowConfigurationError(
      `Rate limiter maxTokens must be a finite number greater than 0, got ${String(result.maxTokens)}.`
    );
  }
  if (typeof result.queueRequests !== 'boolean') {
    throw new WorkflowConfigurationError(
      `Rate limiter queueRequests must be true or false, got ${String(result.queueRequests)}.`
    );
  }
  if (!Number.isSafeInteger(result.maxQueueSize) || result.maxQueueSize < 0) {
    throw new WorkflowConfigurationError(
      `Rate limiter maxQueueSize must be an integer of 0 or more (0 = unlimited), got ${String(result.maxQueueSize)}.`
    );
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Request Info
// ─────────────────────────────────────────────────────────────────────────────

interface RequestInfo {
  readonly timestamp: number;
  /** Tokens counted for this request; replaced once by its settlement. */
  tokens: number;
  /** Set when the request leaves the window: a late settlement changes nothing. */
  expired: boolean;
}

interface QueuedRequest {
  readonly resolve: (reservation: RateLimitReservation) => void;
  readonly reject: (error: Error) => void;
  readonly timestamp: number;
  readonly tokens: number;
}

/**
 * What {@link RateLimiter.acquire} grants: one request slot and `tokens`
 * counted against the token window. A caller that reserved an estimate
 * replaces it with what the call actually used, once, through `settle`.
 */
export interface RateLimitReservation {
  /** Tokens currently counted for this request. */
  readonly tokens: number;
  /**
   * Count `actualTokens` for this request instead of the reservation. Called
   * at most once; a request that already left the window changes nothing.
   */
  settle(actualTokens: number): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// Rate Limiter (sliding window)
// ─────────────────────────────────────────────────────────────────────────────

export class RateLimiter {
  private readonly config: RateLimiterConfig;
  private readonly requests: RequestInfo[] = [];
  private readonly queue: QueuedRequest[] = [];
  private tokenCount = 0;
  private processIntervalId?: NodeJS.Timeout;
  private stopped = false;

  constructor(config: Partial<RateLimiterConfig> = {}) {
    this.config = resolveRateLimiterConfig(config);

    // Start processing queue
    if (this.config.queueRequests) {
      this.startQueueProcessor();
    }
  }

  /**
   * Acquire permission to make a request that counts `tokens` against the
   * token window (`maxTokens`). Resolves with the reservation, which the
   * caller settles with the tokens the call really used.
   */
  async acquire(tokens = 0): Promise<RateLimitReservation> {
    this.assertTokens(tokens, 'acquire');
    const now = Date.now();

    // Clean old requests outside time window
    this.cleanOldRequests(now);

    // Check if we can proceed immediately — never ahead of a waiting request
    if (this.queue.length === 0 && this.canProceed(tokens)) {
      return this.reservationFor(this.recordRequest(now, tokens));
    }

    // Check if queueing is enabled
    if (!this.config.queueRequests || this.stopped) {
      throw new Error(
        this.requests.length >= this.config.maxRequests
          ? `Rate limit exceeded: ${this.requests.length}/${this.config.maxRequests} requests in ${this.config.windowMs}ms window`
          : `Rate limit exceeded: ${this.tokenCount} + ${tokens} tokens over ${this.config.maxTokens} in ${this.config.windowMs}ms window`
      );
    }

    // Check queue size limit
    if (
      this.config.maxQueueSize > 0 &&
      this.queue.length >= this.config.maxQueueSize
    ) {
      throw new Error(
        `Rate limiter queue full (${this.config.maxQueueSize} requests)`
      );
    }

    // Queue the request
    return new Promise<RateLimitReservation>((resolve, reject) => {
      this.queue.push({
        resolve,
        reject,
        timestamp: now,
        tokens,
      });
    });
  }

  /**
   * Try to acquire without waiting
   */
  tryAcquire(tokens = 0): boolean {
    this.assertTokens(tokens, 'tryAcquire');
    const now = Date.now();

    this.cleanOldRequests(now);

    if (this.queue.length === 0 && this.canProceed(tokens)) {
      this.recordRequest(now, tokens);
      return true;
    }

    return false;
  }

  /**
   * Get current usage statistics
   */
  getStats() {
    const now = Date.now();
    this.cleanOldRequests(now);

    return {
      requestsInWindow: this.requests.length,
      maxRequests: this.config.maxRequests,
      tokensUsed: this.tokenCount,
      maxTokens: this.config.maxTokens,
      queueSize: this.queue.length,
      utilizationPercent:
        (this.requests.length / this.config.maxRequests) * 100,
    };
  }

  /**
   * Reset the rate limiter
   */
  reset(): void {
    for (const request of this.requests) request.expired = true;
    this.requests.length = 0;
    this.tokenCount = 0;

    // Reject all queued requests
    for (const queued of this.queue) {
      queued.reject(new Error('Rate limiter reset'));
    }
    this.queue.length = 0;
  }

  /**
   * Stop the rate limiter. A later `acquire` that would have to wait is
   * refused: nothing would ever release it.
   */
  stop(): void {
    this.stopped = true;
    if (this.processIntervalId) {
      clearInterval(this.processIntervalId);
      this.processIntervalId = undefined;
    }

    // Reject all queued requests
    for (const queued of this.queue) {
      queued.reject(new Error('Rate limiter stopped'));
    }
    this.queue.length = 0;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Methods
  // ───────────────────────────────────────────────────────────────────────────

  private assertTokens(tokens: number, operation: string): void {
    if (!Number.isFinite(tokens) || tokens < 0) {
      throw new RangeError(
        `RateLimiter.${operation}: tokens must be a non-negative finite number`
      );
    }
    // A request larger than the whole window can never be admitted: refused
    // now rather than queued forever.
    const { maxTokens } = this.config;
    if (maxTokens !== undefined && tokens > maxTokens) {
      throw new Error(
        `Rate limit exceeded: a request of ${tokens} tokens exceeds the ${maxTokens}-token window`
      );
    }
  }

  private canProceed(tokens: number): boolean {
    // Check request count limit
    if (this.requests.length >= this.config.maxRequests) {
      return false;
    }

    // Check token limit if specified
    const { maxTokens } = this.config;
    if (maxTokens !== undefined && this.tokenCount + tokens > maxTokens) {
      return false;
    }

    return true;
  }

  private recordRequest(now: number, tokens: number): RequestInfo {
    const request: RequestInfo = { timestamp: now, tokens, expired: false };
    this.requests.push(request);
    this.tokenCount += tokens;
    return request;
  }

  private reservationFor(request: RequestInfo): RateLimitReservation {
    let settled = false;
    return {
      get tokens() {
        return request.tokens;
      },
      settle: (actualTokens: number) => {
        if (settled) {
          throw new Error('RateLimitReservation.settle: already settled');
        }
        if (!Number.isFinite(actualTokens) || actualTokens < 0) {
          throw new RangeError(
            'RateLimitReservation.settle: tokens must be a non-negative finite number'
          );
        }
        settled = true;
        if (request.expired) return;
        this.tokenCount += actualTokens - request.tokens;
        request.tokens = actualTokens;
      },
    };
  }

  private cleanOldRequests(now: number): void {
    const cutoff = now - this.config.windowMs;

    // Requests are in timestamp order: drop from the front while expired.
    while (this.requests.length > 0 && this.requests[0].timestamp < cutoff) {
      const removed = this.requests.shift()!;
      removed.expired = true;
      this.tokenCount -= removed.tokens;
    }
  }

  private startQueueProcessor(): void {
    // Process queue every 100ms. Unref'd: a limiter nobody waits on must not
    // keep the process alive.
    this.processIntervalId = setInterval(() => {
      this.processQueue();
    }, 100);
    this.processIntervalId.unref?.();
  }

  private processQueue(): void {
    const now = Date.now();

    this.cleanOldRequests(now);

    // Process in arrival order, each request with its own token count
    while (this.queue.length > 0) {
      const head = this.queue[0];
      if (!this.canProceed(head.tokens)) {
        break;
      }

      this.queue.shift();
      head.resolve(this.reservationFor(this.recordRequest(now, head.tokens)));
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Rate Limiter Registry
// ─────────────────────────────────────────────────────────────────────────────

export class RateLimiterRegistry {
  private readonly limiters = new Map<string, RateLimiter>();

  /**
   * Register a rate limiter for a provider
   */
  register(
    providerName: string,
    config?: Partial<RateLimiterConfig>
  ): RateLimiter {
    if (this.limiters.has(providerName)) {
      throw new Error(
        `Rate limiter already exists for provider: ${providerName}`
      );
    }

    const limiter = new RateLimiter(config);
    this.limiters.set(providerName, limiter);

    return limiter;
  }

  /**
   * Unregister a rate limiter
   */
  unregister(providerName: string): boolean {
    const limiter = this.limiters.get(providerName);

    if (limiter) {
      limiter.stop();
      return this.limiters.delete(providerName);
    }

    return false;
  }

  /**
   * Get rate limiter for a provider
   */
  get(providerName: string): RateLimiter | undefined {
    return this.limiters.get(providerName);
  }

  /**
   * Get or create rate limiter
   */
  getOrCreate(
    providerName: string,
    config?: Partial<RateLimiterConfig>
  ): RateLimiter {
    let limiter = this.limiters.get(providerName);

    if (!limiter) {
      limiter = new RateLimiter(config);
      this.limiters.set(providerName, limiter);
    }

    return limiter;
  }

  /**
   * Get all rate limiter stats
   */
  getAllStats(): Map<string, ReturnType<RateLimiter['getStats']>> {
    const stats = new Map<string, ReturnType<RateLimiter['getStats']>>();

    for (const [name, limiter] of this.limiters.entries()) {
      stats.set(name, limiter.getStats());
    }

    return stats;
  }

  /**
   * Alias for getAllStats()
   */
  getStats(): Map<string, ReturnType<RateLimiter['getStats']>> {
    return this.getAllStats();
  }

  /**
   * Reset all rate limiters
   */
  resetAll(): void {
    for (const limiter of this.limiters.values()) {
      limiter.reset();
    }
  }

  /**
   * Stop all rate limiters
   */
  stopAll(): void {
    for (const limiter of this.limiters.values()) {
      limiter.stop();
    }
  }

  /**
   * Clear all rate limiters
   */
  clear(): void {
    this.stopAll();
    this.limiters.clear();
  }

  /**
   * Get number of rate limiters
   */
  get size(): number {
    return this.limiters.size;
  }
}
