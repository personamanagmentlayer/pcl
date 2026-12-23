/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Backpressure Control
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Flow control mechanisms for async pipelines to prevent overwhelming downstream consumers
 *
 * @packageDocumentation
 * @module @pcl/runtime/backpressure
 * @version 1.0.0
 */

import { WorkflowConfigurationError } from './workflow/errors.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface BackpressureOptions {
  readonly highWaterMark: number;
  readonly lowWaterMark: number;
  readonly strategy: 'pause' | 'drop' | 'buffer';
  readonly maxBufferSize?: number;
}

export interface BackpressureStats {
  readonly buffered: number;
  readonly dropped: number;
  readonly paused: boolean;
  readonly highWaterMarkReached: number;
  readonly lowWaterMarkReached: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BACKPRESSURE CONTROLLER
// ═══════════════════════════════════════════════════════════════════════════════

const DEFAULT_OPTIONS: BackpressureOptions = {
  highWaterMark: 100,
  lowWaterMark: 25,
  strategy: 'buffer',
  maxBufferSize: 1000,
};

/**
 * Backpressure controller for async streams
 */
export class BackpressureController<T> {
  private readonly options: BackpressureOptions;
  private buffer: T[] = [];
  private paused = false;
  private stats = {
    dropped: 0,
    highWaterMarkReached: 0,
    lowWaterMarkReached: 0,
  };
  private pauseResolvers: Array<() => void> = [];

  constructor(options: Partial<BackpressureOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /**
   * Push a value into the stream
   * Returns false if backpressure should be applied
   */
  push(value: T): boolean {
    // Check buffer size
    if (this.buffer.length >= this.options.highWaterMark) {
      this.stats.highWaterMarkReached++;

      switch (this.options.strategy) {
        case 'drop':
          // Drop oldest value
          this.buffer.shift();
          this.stats.dropped++;
          this.buffer.push(value);
          return false;

        case 'buffer':
          // Check max buffer size
          if (
            this.options.maxBufferSize &&
            this.buffer.length >= this.options.maxBufferSize
          ) {
            // Drop oldest to make room
            this.buffer.shift();
            this.stats.dropped++;
          }
          this.buffer.push(value);
          this.paused = true;
          return false;

        case 'pause':
          // Don't add to buffer, signal backpressure
          this.paused = true;
          return false;
      }
    }

    // Buffer has space
    this.buffer.push(value);

    // Check if we've fallen below low water mark
    if (this.paused && this.buffer.length <= this.options.lowWaterMark) {
      this.stats.lowWaterMarkReached++;
      this.resume();
    }

    return true;
  }

  /**
   * Pull a value from the stream
   */
  async pull(): Promise<T | null> {
    // Wait if paused
    if (this.paused && this.buffer.length === 0) {
      await this.waitForResume();
    }

    // Get value from buffer
    const value = this.buffer.shift();

    // Check if we should resume
    if (this.paused && this.buffer.length <= this.options.lowWaterMark) {
      this.stats.lowWaterMarkReached++;
      this.resume();
    }

    return value ?? null;
  }

  /**
   * Check if backpressure is active
   */
  isPaused(): boolean {
    return this.paused;
  }

  /**
   * Get current buffer size
   */
  size(): number {
    return this.buffer.length;
  }

  /**
   * Get backpressure statistics
   */
  getStats(): BackpressureStats {
    return {
      buffered: this.buffer.length,
      dropped: this.stats.dropped,
      paused: this.paused,
      highWaterMarkReached: this.stats.highWaterMarkReached,
      lowWaterMarkReached: this.stats.lowWaterMarkReached,
    };
  }

  /**
   * Reset statistics
   */
  resetStats(): void {
    this.stats = {
      dropped: 0,
      highWaterMarkReached: 0,
      lowWaterMarkReached: 0,
    };
  }

  /**
   * Clear the buffer
   */
  clear(): void {
    this.buffer = [];
    this.resume();
  }

  private resume(): void {
    if (!this.paused) return;

    this.paused = false;

    // Resolve all waiting pulls
    for (const resolve of this.pauseResolvers) {
      resolve();
    }
    this.pauseResolvers = [];
  }

  private waitForResume(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pauseResolvers.push(resolve);
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BACKPRESSURE STREAM
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Apply backpressure control to an async stream.
 *
 * The source is read ahead into a {@link BackpressureController}. Under
 * `buffer` the reader waits while the controller is paused; under `pause` a
 * refused value is offered again once the consumer has drained; under `drop`
 * it never waits. A source error is raised to the consumer after the values
 * read before it; a consumer that stops early stops the reading.
 */
export async function* withBackpressure<T>(
  source: AsyncIterable<T>,
  options: Partial<BackpressureOptions> = {}
): AsyncIterableIterator<T> {
  const controller = new BackpressureController<T>(options);
  const { strategy, highWaterMark } = { ...DEFAULT_OPTIONS, ...options };
  if (strategy === 'pause' && !(highWaterMark >= 1)) {
    throw new WorkflowConfigurationError(
      `withBackpressure: the 'pause' strategy needs a highWaterMark of at least 1 (got ${highWaterMark}); no value could ever be accepted.`
    );
  }

  let done = false;
  let stopped = false;
  let failure: { readonly error: unknown } | null = null;
  let waiters: Array<() => void> = [];
  const notify = (): void => {
    const woken = waiters;
    waiters = [];
    for (const wake of woken) wake();
  };
  const changed = (): Promise<void> =>
    new Promise<void>((resolve) => waiters.push(resolve));

  void (async () => {
    try {
      for await (const value of source) {
        if (stopped) return;
        if (controller.push(value)) {
          notify();
          continue;
        }
        notify();
        if (strategy === 'buffer') {
          while (controller.isPaused() && !stopped) await changed();
        } else if (strategy === 'pause') {
          // Refused, not stored: offered again once the consumer drained.
          while (!stopped) {
            await changed();
            if (!controller.isPaused() && controller.push(value)) {
              notify();
              break;
            }
          }
        }
      }
    } catch (error) {
      failure = { error };
    } finally {
      done = true;
      notify();
    }
  })();

  try {
    while (true) {
      if (controller.size() > 0) {
        const value = (await controller.pull()) as T;
        notify();
        yield value;
        continue;
      }
      if (failure !== null)
        throw (failure as { readonly error: unknown }).error;
      if (done) return;
      await changed();
    }
  } finally {
    stopped = true;
    notify();
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              RATE LIMITER
// ═══════════════════════════════════════════════════════════════════════════════

export interface RateLimitOptions {
  /** Refill rate. Must be finite and strictly positive. */
  readonly requestsPerSecond: number;
  /** Bucket capacity; defaults to `requestsPerSecond`. Finite, strictly positive. */
  readonly burstSize?: number;
  /**
   * How many `acquire()` calls may wait at once. A call that would be the
   * `maxQueue + 1`-th waiter is refused with `RateLimitQueueFullError` instead
   * of being queued. `0` means no call ever waits. Defaults to
   * {@link DEFAULT_RATE_LIMIT_MAX_QUEUE}.
   */
  readonly maxQueue?: number;
}

const RATE_LIMIT_OPTION_KEYS: readonly (keyof RateLimitOptions)[] = [
  'requestsPerSecond',
  'burstSize',
  'maxQueue',
];

/** Waiters a limiter accepts when `maxQueue` is not declared. */
export const DEFAULT_RATE_LIMIT_MAX_QUEUE = 100;

/** Longest delay `setTimeout` honours; anything above it fires after 1ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * An `acquire()` was refused because `maxQueue` callers were already waiting.
 *
 * This is load shedding, not a configuration defect: the same call may succeed
 * once the queue drains. The limiter never retries on the caller's behalf — a
 * bound that retried internally would not bound anything.
 */
export class RateLimitQueueFullError extends Error {
  constructor(
    readonly maxQueue: number,
    readonly requested: number
  ) {
    super(
      `Rate limiter refused acquire(${requested}): ${maxQueue} caller(s) already waiting, ` +
        `which is the declared maxQueue. Retry later, or raise maxQueue.`
    );
    this.name = 'RateLimitQueueFullError';
  }
}

interface RateLimitWaiter {
  readonly count: number;
  readonly resolve: () => void;
}

/**
 * Token bucket rate limiter with a bounded FIFO queue.
 *
 * Fail-closed on every input that cannot be honoured:
 * - an invalid configuration (rate or burst not finite and positive, a refill
 *   of the whole bucket longer than a timer can wait, a negative or fractional
 *   `maxQueue`) throws `WorkflowConfigurationError` at construction;
 * - a request that can never be satisfied (`count` above the burst, negative or
 *   not finite) throws `WorkflowConfigurationError` immediately — it is
 *   deterministic, so retrying it would only hide it;
 * - a request arriving while `maxQueue` callers already wait is refused with
 *   `RateLimitQueueFullError`.
 *
 * Waiters are served strictly in arrival order, and `tryAcquire` never jumps
 * ahead of a waiter.
 */
export class RateLimiter {
  private tokens: number;
  private readonly maxTokens: number;
  private readonly refillRate: number;
  private readonly maxQueue: number;
  private lastRefill: number;
  private readonly waiters: RateLimitWaiter[] = [];
  private drainTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: RateLimitOptions) {
    if (typeof options !== 'object' || options === null) {
      throw new WorkflowConfigurationError(
        `Rate limiter options must be an object with the keys ${RATE_LIMIT_OPTION_KEYS.join(', ')}.`
      );
    }
    const unknown = Object.keys(options).filter(
      (key) => !(RATE_LIMIT_OPTION_KEYS as readonly string[]).includes(key)
    );
    if (unknown.length > 0) {
      throw new WorkflowConfigurationError(
        `Rate limiter options have unknown key(s) ${unknown.map((key) => `"${key}"`).join(', ')}; ` +
          `the valid keys are ${RATE_LIMIT_OPTION_KEYS.join(', ')}.`
      );
    }
    const rps = options.requestsPerSecond;
    if (typeof rps !== 'number' || !Number.isFinite(rps) || rps <= 0) {
      throw new WorkflowConfigurationError(
        `Rate limiter requestsPerSecond must be a finite number greater than 0, got ${String(rps)}.`
      );
    }
    const burst = options.burstSize ?? rps;
    if (typeof burst !== 'number' || !Number.isFinite(burst) || burst <= 0) {
      throw new WorkflowConfigurationError(
        `Rate limiter burstSize must be a finite number greater than 0, got ${String(burst)}.`
      );
    }
    const fullRefillMs = (burst / rps) * 1000;
    if (fullRefillMs > MAX_TIMER_DELAY_MS) {
      throw new WorkflowConfigurationError(
        `Rate limiter cannot refill a burst of ${burst} at ${rps} request(s)/s: ` +
          `that takes ${Math.ceil(fullRefillMs)}ms, above the ${MAX_TIMER_DELAY_MS}ms a timer can wait. ` +
          `Raise requestsPerSecond or lower burstSize.`
      );
    }
    const maxQueue = options.maxQueue ?? DEFAULT_RATE_LIMIT_MAX_QUEUE;
    if (!Number.isSafeInteger(maxQueue) || maxQueue < 0) {
      throw new WorkflowConfigurationError(
        `Rate limiter maxQueue must be an integer of 0 or more, got ${String(maxQueue)}.`
      );
    }

    this.maxTokens = burst;
    this.tokens = burst;
    this.refillRate = rps / 1000; // tokens per millisecond
    this.maxQueue = maxQueue;
    this.lastRefill = Date.now();
  }

  /**
   * Acquire `count` tokens, waiting in FIFO order if necessary.
   *
   * Rejects with `WorkflowConfigurationError` when `count` can never be
   * satisfied, and with `RateLimitQueueFullError` when `maxQueue` callers are
   * already waiting. The longest wait is bounded by the refill of a full
   * bucket times the queue depth.
   */
  acquire(count: number = 1): Promise<void> {
    try {
      this.checkCount(count);
    } catch (error) {
      return Promise.reject(error);
    }

    this.refill();
    if (this.waiters.length === 0 && this.tokens >= count) {
      this.tokens -= count;
      return Promise.resolve();
    }

    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new RateLimitQueueFullError(this.maxQueue, count));
    }

    return new Promise<void>((resolve) => {
      this.waiters.push({ count, resolve });
      this.scheduleDrain();
    });
  }

  /**
   * Try to acquire tokens without waiting. Returns `false` when the bucket is
   * short or when callers are already waiting (it never jumps the queue).
   * Throws `WorkflowConfigurationError` when `count` can never be satisfied.
   */
  tryAcquire(count: number = 1): boolean {
    this.checkCount(count);
    this.refill();

    if (this.waiters.length === 0 && this.tokens >= count) {
      this.tokens -= count;
      return true;
    }

    return false;
  }

  /** Number of `acquire()` calls currently waiting. */
  queued(): number {
    return this.waiters.length;
  }

  private checkCount(count: number): void {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) {
      throw new WorkflowConfigurationError(
        `Rate limiter cannot acquire ${String(count)} token(s): the count must be a finite number of 0 or more.`
      );
    }
    if (count > this.maxTokens) {
      throw new WorkflowConfigurationError(
        `Rate limiter cannot acquire ${count} token(s): the burst size is ${this.maxTokens}, ` +
          `so the bucket never holds that many. Split the request or raise burstSize.`
      );
    }
  }

  /** Serve waiters in order, then re-arm one timer for the new head. */
  private drain(): void {
    this.drainTimer = undefined;
    this.refill();

    let head = this.waiters[0];
    while (head !== undefined && this.tokens >= head.count) {
      this.tokens -= head.count;
      this.waiters.shift();
      head.resolve();
      head = this.waiters[0];
    }

    this.scheduleDrain();
  }

  private scheduleDrain(): void {
    const head = this.waiters[0];
    if (head === undefined || this.drainTimer !== undefined) return;

    // count <= maxTokens and the constructor bounded a full refill, so this
    // delay is finite and within what a timer can wait.
    const waitMs = Math.max(
      1,
      Math.ceil((head.count - this.tokens) / this.refillRate)
    );
    this.drainTimer = setTimeout(() => this.drain(), waitMs);
  }

  /**
   * Get current token count
   */
  available(): number {
    this.refill();
    return this.tokens;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const tokensToAdd = elapsed * this.refillRate;

    this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd);
    this.lastRefill = now;
  }
}

/**
 * Apply rate limiting to an async stream
 */
export async function* withRateLimit<T>(
  source: AsyncIterable<T>,
  options: RateLimitOptions
): AsyncIterableIterator<T> {
  const limiter = new RateLimiter(options);

  for await (const value of source) {
    await limiter.acquire();
    yield value;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create a backpressure controller
 */
export function createBackpressureController<T>(
  options?: Partial<BackpressureOptions>
): BackpressureController<T> {
  return new BackpressureController<T>(options);
}

/**
 * Create a rate limiter (token bucket with a bounded FIFO queue).
 *
 * @throws WorkflowConfigurationError when the options cannot be honoured —
 *   see {@link RateLimiter}.
 */
export function createRateLimiter(options: RateLimitOptions): RateLimiter {
  return new RateLimiter(options);
}
