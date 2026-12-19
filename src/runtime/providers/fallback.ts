/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Provider Fallback Chain (ADR-011, ROADMAP 10.2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Failover between the providers of one persona: the next provider is tried
 * only when the previous one failed. One request still yields one answer, so
 * this is resilience, never an ensemble (ADR-011 D1).
 *
 * Until 2026-10-04 `strategy` and `maxRetries` were declared, defaulted, given
 * setters that callers used — and **read by no execution path**: every call
 * tried each provider exactly once in declaration order. They are read here.
 *
 * Three further defects were fixed in the same pass, because this module is
 * where a request's last line of defence lives:
 *
 *   1. **A timeout left its timer pending** (`Promise.race` with an uncleared
 *      `setTimeout`) and never cancelled the provider call, so a 30-second
 *      timeout kept a handle and a request alive behind the answer that had
 *      already been returned. The attempt now runs under an `AbortController`
 *      linked to the caller's signal, and the timer is always cleared.
 *   2. **Failures were untyped** (`new Error('Request timeout')`), so a chain
 *      exhaustion could not take its place in the failure taxonomy that decides
 *      retry / escalate / fallback. They are `ProviderInvocationError` and
 *      `WorkflowCancelledError` now.
 *   3. **Streaming spliced two models together**: a provider that failed *after
 *      yielding chunks* fell through to the next one, which went on yielding
 *      into the same stream, and the consumer was never told. A released byte
 *      cannot be withdrawn (the rule of ADR-005 D8/6.9), so fallback applies
 *      only **before the first chunk**.
 *
 * @module @pcl/runtime/providers/fallback
 */

import { PROVIDER_ORDERS, type ProviderOrder } from '../../types';
import {
  ProviderInvocationError,
  WorkflowCancelledError,
} from '../workflow/errors';
import { computeBackoffDelay, type BackoffPolicy } from '../workflow/backoff';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
  GenerationChunk,
} from './index';
import type { ProviderHealthMonitor } from './health';

// ─────────────────────────────────────────────────────────────────────────────
// Fallback Strategy
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How the chain orders the providers it will try.
 *
 * - `sequential` — declaration order. The order in the file is the policy.
 * - `health-based` — healthy before degraded before unhealthy, ties broken by
 *   the fewest recorded failures, then by declaration order.
 * - `fastest` — ascending observed health-check latency. A provider with **no
 *   measurement is ranked last, not first**: an unknown latency is not a fast
 *   one, and ranking it first would make a cold provider look preferable.
 *
 * Every order is a total order with declaration order as the final tiebreak, so
 * the chain is deterministic for identical health data.
 */
export type FallbackStrategy = ProviderOrder;

/** Attempts per provider are `maxRetries + 1`; this bounds the retries. */
export const FALLBACK_RETRY_LIMITS = { min: 0, max: 10 } as const;

const DEFAULT_BACKOFF: BackoffPolicy = {
  strategy: 'exponential',
  delayMs: 100,
  maxDelayMs: 5_000,
  jitter: true,
};

export interface FallbackConfig {
  /** How the chain orders the providers it tries. */
  readonly strategy: FallbackStrategy;

  /**
   * Retries **per provider**, so a provider is attempted `maxRetries + 1`
   * times. Bounded by {@link FALLBACK_RETRY_LIMITS}: an unbounded retry count
   * would make the worst-case call count of a send unknowable, which the
   * language refuses everywhere else (E_SEMANTIC_011/012).
   *
   * Defaults to `0` — one attempt per provider, which is what the chain did
   * while this field was never read.
   */
  readonly maxRetries: number;

  /** Delay between retries of the same provider. */
  readonly backoff: BackoffPolicy;

  /** Timeout for each provider attempt (ms) */
  readonly timeout: number;

  /** Whether to skip unhealthy providers */
  readonly skipUnhealthy: boolean;
}

const DEFAULT_FALLBACK_CONFIG: FallbackConfig = {
  strategy: 'sequential',
  maxRetries: 0,
  backoff: DEFAULT_BACKOFF,
  timeout: 30000, // 30 seconds
  skipUnhealthy: true,
};

// ─────────────────────────────────────────────────────────────────────────────
// Fallback Result
// ─────────────────────────────────────────────────────────────────────────────

export interface FallbackResult<T> {
  readonly result: T;
  readonly provider: string;
  readonly attemptCount: number;
  readonly errors: Array<{ provider: string; error: Error }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Fallback Chain
// ─────────────────────────────────────────────────────────────────────────────

export class FallbackChain {
  private readonly providers: Map<string, AIProvider>;
  private readonly healthMonitors: Map<string, ProviderHealthMonitor>;
  private readonly providerOrder: string[];
  private readonly config: FallbackConfig;

  constructor(
    providers: Map<string, AIProvider>,
    providerOrder: string[],
    healthMonitors: Map<string, ProviderHealthMonitor> = new Map(),
    config: Partial<FallbackConfig> = {}
  ) {
    this.providers = providers;
    this.providerOrder = providerOrder;
    this.healthMonitors = healthMonitors;
    this.config = { ...DEFAULT_FALLBACK_CONFIG, ...config };

    // Checked here rather than clamped at use: a caller asking for 500 retries
    // has misunderstood the field, and quietly giving them 10 would hide that.
    // The bound exists so the worst-case call count of a send stays knowable,
    // the same reason every iterative construct in the language carries one.
    const retries = this.config.maxRetries;
    if (
      !Number.isInteger(retries) ||
      retries < FALLBACK_RETRY_LIMITS.min ||
      retries > FALLBACK_RETRY_LIMITS.max
    ) {
      throw new RangeError(
        `Fallback maxRetries must be an integer between ${FALLBACK_RETRY_LIMITS.min} and ${FALLBACK_RETRY_LIMITS.max}, got ${String(retries)}`
      );
    }
    if (this.config.timeout <= 0 || !Number.isFinite(this.config.timeout)) {
      throw new RangeError(
        `Fallback timeout must be a positive number of milliseconds, got ${String(this.config.timeout)}`
      );
    }
    // Validated, not trusted to the type: a caller spreading `{ strategy:
    // undefined }` over the defaults **overrides** them with undefined, and the
    // ordering switch then fell through and returned undefined. Found by a test
    // on the real call path; the type had made it look impossible.
    if (
      !(PROVIDER_ORDERS as readonly string[]).includes(this.config.strategy)
    ) {
      throw new RangeError(
        `Unknown fallback strategy ${JSON.stringify(this.config.strategy)}: expected one of ${PROVIDER_ORDERS.join(', ')}`
      );
    }

    // Validate all providers exist
    for (const name of providerOrder) {
      if (!providers.has(name)) {
        throw new Error(`Provider '${name}' not found in registry`);
      }
    }
  }

  /**
   * Generate a response, falling back provider by provider.
   *
   * `attemptCount` counts **every** attempt made, retries included, so a caller
   * can see what a success cost rather than only which provider produced it.
   */
  async generateResponse(
    request: GenerationRequest
  ): Promise<FallbackResult<GenerationResponse>> {
    const errors: Array<{ provider: string; error: Error }> = [];
    const order = this.getAvailableProviders();

    if (order.length === 0) {
      throw this.exhausted(request, errors, 'no provider is available');
    }

    let attempts = 0;

    for (const providerName of order) {
      const provider = this.providers.get(providerName)!;

      for (let attempt = 0; attempt <= this.retries(); attempt++) {
        this.assertNotAborted(request);

        if (attempt > 0) {
          await this.pause(
            computeBackoffDelay(this.config.backoff, attempt),
            request
          );
        }

        attempts++;
        try {
          const result = await this.attemptWithTimeout(
            (signal) => provider.generateResponse({ ...request, signal }),
            request
          );

          return {
            result,
            provider: providerName,
            attemptCount: attempts,
            errors,
          };
        } catch (error) {
          // A cancelled run is not a provider failure: trying the next one
          // would be doing work the caller already called off.
          if (error instanceof WorkflowCancelledError) throw error;

          errors.push({
            provider: providerName,
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      }
    }

    throw this.exhausted(request, errors, `${order.length} provider(s) failed`);
  }

  /**
   * Stream a response, falling back **only before the first chunk**.
   *
   * Once a chunk has been yielded the consumer holds bytes from one specific
   * model. Continuing into the next provider would splice two models into one
   * stream, silently — so a failure after the first chunk is a failure, and it
   * says that bytes were already released. A released byte cannot be withdrawn,
   * which is the same rule that makes a persona under `regenerate` buffer
   * (ADR-005 D8).
   */
  async *streamResponse(
    request: GenerationRequest
  ): AsyncGenerator<FallbackResult<GenerationChunk>, void, unknown> {
    const errors: Array<{ provider: string; error: Error }> = [];
    const order = this.getAvailableProviders();

    if (order.length === 0) {
      throw this.exhausted(request, errors, 'no provider is available');
    }

    let attempts = 0;

    for (const providerName of order) {
      const provider = this.providers.get(providerName)!;

      for (let attempt = 0; attempt <= this.retries(); attempt++) {
        this.assertNotAborted(request);

        if (attempt > 0) {
          await this.pause(
            computeBackoffDelay(this.config.backoff, attempt),
            request
          );
        }

        attempts++;
        let released = 0;

        try {
          for await (const chunk of provider.streamResponse(request)) {
            released++;
            yield {
              result: chunk,
              provider: providerName,
              attemptCount: attempts,
              errors,
            };
          }
          return;
        } catch (error) {
          if (error instanceof WorkflowCancelledError) throw error;

          const failure =
            error instanceof Error ? error : new Error(String(error));
          errors.push({ provider: providerName, error: failure });

          if (released > 0) {
            throw new ProviderInvocationError(
              this.personaOf(request),
              providerName,
              {
                cause: new Error(
                  `stream failed after ${released} chunk(s) had been released, so no other provider may continue it: ${failure.message}`
                ),
              }
            );
          }
        }
      }
    }

    throw this.exhausted(request, errors, `${order.length} provider(s) failed`);
  }

  /**
   * Get ordered list of providers
   */
  getProviderOrder(): readonly string[] {
    return this.providerOrder;
  }

  /**
   * Attempts each provider may receive for one request: `maxRetries + 1`. With
   * {@link getProviderOrder}, the worst-case call count of a send — what a
   * token budget reserves for it.
   */
  attemptsPerProvider(): number {
    return this.retries() + 1;
  }

  /**
   * The providers to try, in the order {@link FallbackStrategy} asks for.
   *
   * Health filtering comes first — an unavailable provider is not reordered,
   * it is not tried — and declaration order is the final tiebreak of every
   * strategy, so the result is deterministic for identical health data.
   */
  private getAvailableProviders(): string[] {
    const available = this.config.skipUnhealthy
      ? this.providerOrder.filter((name) => {
          const monitor = this.healthMonitors.get(name);
          return !monitor || monitor.isAvailable();
        })
      : [...this.providerOrder];

    switch (this.config.strategy) {
      case 'sequential':
        return available;

      case 'fastest':
        return this.sortByDeclarationOrder(available, (name) => {
          const latency = this.healthMonitors.get(name)?.getStatus().latency;
          // No measurement ranks last: an unknown latency is not a fast one.
          return latency ?? Number.POSITIVE_INFINITY;
        });

      case 'health-based':
        return this.sortByDeclarationOrder(available, (name) => {
          const monitor = this.healthMonitors.get(name);
          if (!monitor) return 0;
          const rank = HEALTH_RANK[monitor.getStatus().status] ?? 2;
          // Failures break a tie between two providers of equal status, and
          // are scaled so they can never outrank a worse status.
          return rank * 1_000 + Math.min(monitor.getStats().failureCount, 999);
        });

      default: {
        // Unreachable: the constructor refuses an unknown strategy. Kept
        // because the previous version of this switch had no default and
        // returned `undefined` for one, which surfaced three frames away as
        // "cannot read properties of undefined".
        const unreachable: never = this.config.strategy;
        throw new RangeError(
          `Unknown fallback strategy ${JSON.stringify(unreachable)}`
        );
      }
    }
  }

  /** Stable sort by `score`, ties keeping the order the chain was declared in. */
  private sortByDeclarationOrder(
    names: readonly string[],
    score: (name: string) => number
  ): string[] {
    return names
      .map((name, index) => ({ name, index, score: score(name) }))
      .sort((a, b) => a.score - b.score || a.index - b.index)
      .map((entry) => entry.name);
  }

  /** Retries per provider. Validated by the constructor, so read as declared. */
  private retries(): number {
    return this.config.maxRetries;
  }

  private personaOf(request: GenerationRequest): string {
    return request.metadata?.persona ?? '(unnamed)';
  }

  /** Refuses to start an attempt the caller has already called off. */
  private assertNotAborted(request: GenerationRequest): void {
    if (request.signal?.aborted) throw new WorkflowCancelledError();
  }

  /**
   * One attempt, under a timeout that **cancels** it and always releases its
   * timer.
   *
   * The previous implementation raced the call against an uncleared
   * `setTimeout` and never told the provider to stop: the timer stayed pending
   * and the request ran on behind an answer that had already been returned.
   */
  private async attemptWithTimeout<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    request: GenerationRequest
  ): Promise<T> {
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort();
    request.signal?.addEventListener('abort', onCallerAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new ProviderInvocationError(this.personaOf(request), '(timeout)', {
            cause: new Error(
              `no response within ${this.config.timeout}ms; the attempt was cancelled`
            ),
          })
        );
      }, this.config.timeout);
    });

    // The deadline is **raced**, not merely signalled: a provider that ignores
    // its AbortSignal would otherwise make the timeout inert, and a timeout
    // that depends on the goodwill of the thing it is bounding is not a
    // timeout. The signal is aborted as well, so a provider that does honour
    // it stops working instead of finishing into the void.
    const attempt = fn(controller.signal);
    // The loser of the race must not surface as an unhandled rejection.
    attempt.catch(() => undefined);

    try {
      return await Promise.race([attempt, deadline]);
    } catch (error) {
      if (
        request.signal?.aborted &&
        !(error instanceof ProviderInvocationError)
      ) {
        throw new WorkflowCancelledError();
      }
      throw error;
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /** Backoff delay, interruptible by the caller's signal. */
  private pause(delayMs: number, request: GenerationRequest): Promise<void> {
    if (delayMs <= 0) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        request.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);

      function onAbort(): void {
        clearTimeout(timer);
        reject(new WorkflowCancelledError());
      }

      request.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * The chain is out of providers.
   *
   * Classified as a provider failure so it takes its place in the taxonomy
   * (retryable, fallback-eligible, escalatable) instead of arriving as a bare
   * `Error` nothing can route. Every attempt travels in the cause.
   */
  private exhausted(
    request: GenerationRequest,
    errors: ReadonlyArray<{ provider: string; error: Error }>,
    summary: string
  ): Error {
    const detail = errors
      .map((entry) => `${entry.provider}: ${entry.error.message}`)
      .join('; ');

    return new ProviderInvocationError(
      this.personaOf(request),
      errors.at(-1)?.provider ?? '(none)',
      {
        cause: new AggregateError(
          errors.map((entry) => entry.error),
          `fallback chain exhausted — ${summary}${detail ? `: ${detail}` : ''}`
        ),
      }
    );
  }
}

/** Lower is preferred. Unknown statuses rank with `degraded`. */
const HEALTH_RANK: Record<string, number> = {
  healthy: 0,
  degraded: 2,
  unhealthy: 4,
};

// ─────────────────────────────────────────────────────────────────────────────
// Fallback Chain Builder
// ─────────────────────────────────────────────────────────────────────────────

export class FallbackChainBuilder {
  private providerOrder: string[] = [];
  private config: {
    strategy?: FallbackStrategy;
    maxRetries?: number;
    backoff?: BackoffPolicy;
    timeout?: number;
    skipUnhealthy?: boolean;
  } = {};

  /**
   * Add providers in order
   */
  withProviders(...providers: string[]): this {
    this.providerOrder = providers;
    return this;
  }

  /**
   * Set fallback strategy
   */
  withStrategy(strategy: FallbackStrategy): this {
    this.config.strategy = strategy;
    return this;
  }

  /**
   * Set retries per provider: a provider is attempted `retries + 1` times.
   *
   * Bounded by {@link FALLBACK_RETRY_LIMITS}, and the bound is checked when the
   * chain is built rather than quietly clamped here: a caller asking for 500
   * retries has misunderstood something, and silently giving them 10 would hide
   * it.
   */
  withMaxRetries(retries: number): this {
    this.config.maxRetries = retries;
    return this;
  }

  /** Set the delay policy between retries of the same provider. */
  withBackoff(backoff: BackoffPolicy): this {
    this.config.backoff = backoff;
    return this;
  }

  /**
   * Set timeout per provider
   */
  withTimeout(timeout: number): this {
    this.config.timeout = timeout;
    return this;
  }

  /**
   * Set whether to skip unhealthy providers
   */
  withSkipUnhealthy(skip: boolean): this {
    this.config.skipUnhealthy = skip;
    return this;
  }

  /**
   * Build the fallback chain
   */
  build(
    providers: Map<string, AIProvider>,
    healthMonitors?: Map<string, ProviderHealthMonitor>
  ): FallbackChain {
    if (this.providerOrder.length === 0) {
      throw new Error('Fallback chain must have at least one provider');
    }

    return new FallbackChain(
      providers,
      this.providerOrder,
      healthMonitors,
      this.config
    );
  }
}
