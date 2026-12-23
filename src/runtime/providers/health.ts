/**
 * Provider Health Check System
 *
 * Implements circuit breaker pattern for provider reliability.
 *
 * A health check is a **real call** to the provider (by default one minimal
 * generation, `maxTokens: 1`), bounded by `probeTimeout`: a local computation
 * such as counting tokens says nothing about whether the vendor answers. A
 * probe is therefore a billed request; `ProviderRegistry` records its usage
 * on its cost trackers like any other call.
 */

import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from './index';

// ─────────────────────────────────────────────────────────────────────────────
// Health Status Types
// ─────────────────────────────────────────────────────────────────────────────

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy' | 'unknown';

export interface HealthCheckResult {
  readonly status: HealthStatus;
  readonly timestamp: Date;
  readonly latency?: number;
  readonly error?: string;
  readonly metadata?: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Circuit Breaker States
// ─────────────────────────────────────────────────────────────────────────────

type CircuitState = 'closed' | 'open' | 'half-open';

interface CircuitBreakerConfig {
  /** Number of failures before opening circuit */
  readonly failureThreshold: number;

  /** Time to wait before attempting recovery (ms) */
  readonly recoveryTimeout: number;

  /** Number of successful requests needed to close circuit */
  readonly successThreshold: number;

  /** Health check interval (ms) */
  readonly checkInterval: number;

  /** Longest a probe may take before it counts as a failure (ms) */
  readonly probeTimeout: number;

  /** The call a health check makes; {@link generationProbe} by default */
  readonly probe: HealthProbe;
}

/**
 * One health probe: resolves when the provider answered, rejects otherwise.
 * `signal` aborts when the probe times out.
 */
export type HealthProbe = (
  provider: AIProvider,
  signal: AbortSignal
) => Promise<void>;

/** The request a generation probe sends: one token, no tools, no history. */
export const HEALTH_PROBE_REQUEST: Omit<GenerationRequest, 'signal'> = {
  prompt: 'ping',
  maxTokens: 1,
};

/**
 * A probe that asks the provider for a one-token answer. An answer whose
 * finish reason is `error` or `cancelled` is a failed probe: the vendor
 * replied, but not with a usable answer. `onResponse` sees each answer
 * (the registry records its usage: a probe is billed).
 */
export function generationProbe(
  onResponse?: (
    request: GenerationRequest,
    response: GenerationResponse
  ) => void
): HealthProbe {
  return async (provider, signal) => {
    const request: GenerationRequest = { ...HEALTH_PROBE_REQUEST, signal };
    const response = await provider.generateResponse(request);
    onResponse?.(request, response);
    if (
      response.finishReason === 'error' ||
      response.finishReason === 'cancelled'
    ) {
      throw new Error(
        `health probe answered with finish reason "${response.finishReason}"`
      );
    }
  };
}

const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  recoveryTimeout: 30000, // 30 seconds
  successThreshold: 2,
  checkInterval: 300000, // 5 minutes
  probeTimeout: 10000, // 10 seconds
  probe: generationProbe(),
};

function assertInterval(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number of milliseconds`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider Health Monitor
// ─────────────────────────────────────────────────────────────────────────────

export class ProviderHealthMonitor {
  private readonly provider: AIProvider;
  private readonly config: CircuitBreakerConfig;

  private circuitState: CircuitState = 'closed';
  private failureCount = 0;
  private successCount = 0;
  private lastCheck: Date = new Date();
  private lastResult: HealthCheckResult;
  private checkIntervalId?: NodeJS.Timeout;
  private checkIntervalMs?: number;
  private recoveryTimeoutId?: NodeJS.Timeout;
  private inFlight?: Promise<HealthCheckResult>;

  constructor(
    provider: AIProvider,
    config: Partial<CircuitBreakerConfig> = {}
  ) {
    this.provider = provider;
    const given = Object.fromEntries(
      Object.entries(config).filter(([, value]) => value !== undefined)
    ) as Partial<CircuitBreakerConfig>;
    this.config = { ...DEFAULT_CIRCUIT_CONFIG, ...given };
    assertInterval('checkInterval', this.config.checkInterval);
    assertInterval('probeTimeout', this.config.probeTimeout);
    assertInterval('recoveryTimeout', this.config.recoveryTimeout);

    // Nothing has been measured yet: not "healthy" until a probe says so.
    this.lastResult = {
      status: 'unknown',
      timestamp: new Date(),
    };
  }

  /**
   * Start automatic health checks, every `intervalMs` when given (else the
   * configured `checkInterval`). Calling it again with another interval
   * restarts the schedule at that interval.
   */
  start(intervalMs?: number): void {
    const interval = intervalMs ?? this.config.checkInterval;
    assertInterval('intervalMs', interval);

    if (this.checkIntervalId) {
      if (this.checkIntervalMs === interval) {
        return; // Already started at this interval
      }
      clearInterval(this.checkIntervalId);
      this.checkIntervalId = undefined;
    }

    // Initial check
    void this.checkHealth();

    // Periodic checks. Unref'd: monitoring must not keep the process alive.
    this.checkIntervalMs = interval;
    this.checkIntervalId = setInterval(() => {
      void this.checkHealth();
    }, interval);
    this.checkIntervalId.unref?.();
  }

  /** The interval automatic checks run at, or undefined when stopped. */
  getCheckInterval(): number | undefined {
    return this.checkIntervalId ? this.checkIntervalMs : undefined;
  }

  /**
   * Stop automatic health checks
   */
  stop(): void {
    if (this.checkIntervalId) {
      clearInterval(this.checkIntervalId);
      this.checkIntervalId = undefined;
      this.checkIntervalMs = undefined;
    }

    if (this.recoveryTimeoutId) {
      clearTimeout(this.recoveryTimeoutId);
      this.recoveryTimeoutId = undefined;
    }
  }

  /**
   * Probe the provider now. Never rejects: a failed probe is recorded and
   * returned as `unhealthy`. Concurrent calls share the probe in flight, so a
   * scheduled check and a recovery check never send two requests at once.
   */
  checkHealth(): Promise<HealthCheckResult> {
    this.inFlight ??= this.runProbe().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async runProbe(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new Error(
            `health probe timed out after ${this.config.probeTimeout}ms`
          )
        );
      }, this.config.probeTimeout);
      timer.unref?.();
    });

    try {
      // Raced against the timeout: a provider that ignores the signal still
      // cannot hold the check open.
      await Promise.race([
        this.config.probe(this.provider, controller.signal),
        timeout,
      ]);

      const latency = Date.now() - startTime;

      // Successful health check
      this.recordSuccess();

      this.lastResult = {
        status: this.determineStatus(latency),
        timestamp: new Date(),
        latency,
      };
    } catch (error) {
      // Failed health check
      this.recordFailure();

      this.lastResult = {
        status: 'unhealthy',
        timestamp: new Date(),
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
    }

    this.lastCheck = new Date();
    return this.lastResult;
  }

  /**
   * Get current health status
   */
  getStatus(): HealthCheckResult {
    return this.lastResult;
  }

  /**
   * Check if provider is available for use
   */
  isAvailable(): boolean {
    return this.circuitState !== 'open';
  }

  /**
   * Get circuit breaker state
   */
  getCircuitState(): CircuitState {
    return this.circuitState;
  }

  /**
   * Get statistics
   */
  getStats() {
    return {
      circuitState: this.circuitState,
      failureCount: this.failureCount,
      successCount: this.successCount,
      lastCheck: this.lastCheck,
      lastResult: this.lastResult,
    };
  }

  /**
   * Reset circuit breaker (for testing or manual intervention)
   */
  reset(): void {
    this.circuitState = 'closed';
    this.failureCount = 0;
    this.successCount = 0;

    if (this.recoveryTimeoutId) {
      clearTimeout(this.recoveryTimeoutId);
      this.recoveryTimeoutId = undefined;
    }

    this.lastResult = {
      status: 'unknown',
      timestamp: new Date(),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Private Methods
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Record a successful request (for external use)
   */
  recordSuccess(): void {
    if (this.circuitState === 'half-open') {
      this.successCount++;

      if (this.successCount >= this.config.successThreshold) {
        // Close the circuit - provider is healthy again
        this.circuitState = 'closed';
        this.failureCount = 0;
        this.successCount = 0;
      }
    } else if (this.circuitState === 'closed') {
      // Reset failure count on success
      this.failureCount = 0;
    }
  }

  /**
   * Record a failed request (for external use)
   */
  recordFailure(error?: Error): void {
    if (this.circuitState === 'closed') {
      this.failureCount++;

      if (this.failureCount >= this.config.failureThreshold) {
        // Open the circuit - provider is unhealthy
        this.openCircuit();
      }
    } else if (this.circuitState === 'half-open') {
      // Failed during recovery, reopen circuit
      this.openCircuit();
    }
  }

  private openCircuit(): void {
    this.circuitState = 'open';
    this.successCount = 0;

    if (this.recoveryTimeoutId) {
      clearTimeout(this.recoveryTimeoutId);
    }

    // Schedule recovery attempt. Unref'd: it must not keep the process alive.
    this.recoveryTimeoutId = setTimeout(() => {
      this.recoveryTimeoutId = undefined;
      this.circuitState = 'half-open';
      this.successCount = 0;

      // Attempt health check to test recovery; a failure reopens the circuit
      void this.checkHealth();
    }, this.config.recoveryTimeout);
    this.recoveryTimeoutId.unref?.();
  }

  private determineStatus(latency: number): HealthStatus {
    // Healthy: < 1000ms
    // Degraded: 1000-5000ms
    // Unhealthy: > 5000ms or error

    if (latency < 1000) {
      return 'healthy';
    } else if (latency < 5000) {
      return 'degraded';
    } else {
      return 'unhealthy';
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Health Monitor Registry
// ─────────────────────────────────────────────────────────────────────────────

export class HealthMonitorRegistry {
  private readonly monitors = new Map<string, ProviderHealthMonitor>();

  /**
   * Register a health monitor for a provider
   */
  register(
    providerName: string,
    provider: AIProvider,
    config?: Partial<CircuitBreakerConfig>
  ): ProviderHealthMonitor {
    // If health monitor already exists, return existing one or recreate
    const existing = this.monitors.get(providerName);
    if (existing) {
      return existing;
    }

    const monitor = new ProviderHealthMonitor(provider, config);
    this.monitors.set(providerName, monitor);

    return monitor;
  }

  /**
   * Unregister a health monitor
   */
  unregister(providerName: string): boolean {
    const monitor = this.monitors.get(providerName);

    if (monitor) {
      monitor.stop();
      return this.monitors.delete(providerName);
    }

    return false;
  }

  /**
   * Get health monitor for a provider
   */
  get(providerName: string): ProviderHealthMonitor | undefined {
    return this.monitors.get(providerName);
  }

  /**
   * Get the monitors map (for internal use)
   */
  getMonitorsMap(): Map<string, ProviderHealthMonitor> {
    return this.monitors;
  }

  /**
   * Start all health monitors, at `intervalMs` when given (else each
   * monitor's configured interval)
   */
  startAll(intervalMs?: number): void {
    if (intervalMs !== undefined) assertInterval('intervalMs', intervalMs);
    for (const monitor of this.monitors.values()) {
      monitor.start(intervalMs);
    }
  }

  /**
   * Stop all health monitors
   */
  stopAll(): void {
    for (const monitor of this.monitors.values()) {
      monitor.stop();
    }
  }

  /**
   * Get health status for all providers
   */
  getAllStatus(): Map<string, HealthCheckResult> {
    const statuses = new Map<string, HealthCheckResult>();

    for (const [name, monitor] of this.monitors.entries()) {
      statuses.set(name, monitor.getStatus());
    }

    return statuses;
  }

  /**
   * Get list of healthy providers
   */
  getHealthyProviders(): string[] {
    const healthy: string[] = [];

    for (const [name, monitor] of this.monitors.entries()) {
      if (monitor.isAvailable() && monitor.getStatus().status === 'healthy') {
        healthy.push(name);
      }
    }

    return healthy;
  }

  /**
   * Start monitoring all providers, every `intervalMs` when given (else each
   * monitor's configured interval)
   */
  startMonitoring(intervalMs?: number): void {
    this.startAll(intervalMs);
  }

  /**
   * Stop monitoring all providers
   */
  stopMonitoring(): void {
    this.stopAll();
  }

  /**
   * Get health status for all providers
   */
  getStatus(): Map<string, HealthCheckResult> {
    return this.getAllStatus();
  }

  /**
   * Clear all monitors
   */
  clear(): void {
    this.stopAll();
    this.monitors.clear();
  }

  /**
   * Get number of monitored providers
   */
  get size(): number {
    return this.monitors.size;
  }
}
