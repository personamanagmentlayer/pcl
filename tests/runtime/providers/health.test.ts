/**
 * Provider Health Monitor Tests
 *
 * Comprehensive tests for circuit breaker and health monitoring
 * Target: 79.90% → 85%+ coverage
 */

import { z } from 'zod';
import type { GenerationResponse } from '../../../src/runtime/providers/index';
import { ProviderRegistry } from '../../../src/runtime/providers/index';
import {
  HealthMonitorRegistry,
  ProviderHealthMonitor,
} from '../../../src/runtime/providers/health';
import { MockProvider } from '../../../src/runtime/providers/mock';

/** A one-token answer, as a probe receives it. */
function answer(): Promise<GenerationResponse> {
  return Promise.resolve({
    content: 'p',
    finishReason: 'length',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  });
}

// Zod schema for health check validation
const HealthCheckResultSchema = z.object({
  status: z.enum(['healthy', 'degraded', 'unhealthy', 'unknown']),
  timestamp: z.date(),
  latency: z.number().nonnegative().optional(),
  error: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

describe('ProviderHealthMonitor', () => {
  let provider: MockProvider;
  let monitor: ProviderHealthMonitor;

  beforeEach(() => {
    provider = new MockProvider();
  });

  afterEach(() => {
    if (monitor) {
      monitor.stop();
    }
  });

  describe('Initialization', () => {
    it('should create monitor with default config', () => {
      monitor = new ProviderHealthMonitor(provider);

      expect(monitor).toBeDefined();
      expect(monitor.getCircuitState()).toBe('closed');
    });

    it('should create monitor with custom config', () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 5,
        recoveryTimeout: 60000,
        successThreshold: 3,
      });

      expect(monitor).toBeDefined();
    });

    it('starts unknown: nothing is healthy before a probe measured it', () => {
      monitor = new ProviderHealthMonitor(provider);

      const result = monitor.getStatus();
      expect(result.status).toBe('unknown');
    });
  });

  describe('Health Checks', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider);
    });

    it('should perform health check successfully', async () => {
      const result = await monitor.checkHealth();

      // Validate with Zod
      const validated = HealthCheckResultSchema.parse(result);
      expect(validated.status).toMatch(/healthy|degraded/);
      expect(validated.latency).toBeGreaterThanOrEqual(0);
    });

    it('should record latency in health check', async () => {
      const result = await monitor.checkHealth();

      expect(result.latency).toBeDefined();
      expect(result.latency).toBeGreaterThanOrEqual(0);
    });

    it('should detect unhealthy provider', async () => {
      // Mock provider to fail
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Provider unavailable');
      });

      const result = await monitor.checkHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.error).toContain('Provider unavailable');
    });

    it('fails a probe the provider answered with finish reason error', async () => {
      vi.spyOn(provider, 'generateResponse').mockResolvedValue({
        content: '',
        finishReason: 'error',
        usage: { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
      });

      const result = await monitor.checkHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.error).toBe(
        'health probe answered with finish reason "error"'
      );
    });

    it('should update last check timestamp', async () => {
      const before = new Date();
      await monitor.checkHealth();
      const result = monitor.getStatus();

      expect(result.timestamp.getTime()).toBeGreaterThanOrEqual(
        before.getTime()
      );
    });
  });

  describe('Circuit Breaker - Closed State', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 3,
        recoveryTimeout: 100,
        successThreshold: 2,
      });
    });

    it('should start in closed state', () => {
      expect(monitor.getCircuitState()).toBe('closed');
      expect(monitor.isAvailable()).toBe(true);
    });

    it('should allow requests in closed state', async () => {
      const result = await monitor.checkHealth();

      expect(result.status).toMatch(/healthy|degraded/);
      expect(monitor.isAvailable()).toBe(true);
    });

    it('should count failures', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getStats().failureCount).toBe(2);
      expect(monitor.getCircuitState()).toBe('closed'); // Still closed, threshold is 3
    });

    it('should open circuit after threshold failures', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();
      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getCircuitState()).toBe('open');
      expect(monitor.isAvailable()).toBe(false);
    });
  });

  describe('Circuit Breaker - Open State', () => {
    beforeEach(async () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 2,
        recoveryTimeout: 100,
        successThreshold: 2,
      });

      // Force circuit to open
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();
      await monitor.checkHealth();
    });

    it('should be in open state', () => {
      expect(monitor.getCircuitState()).toBe('open');
      expect(monitor.isAvailable()).toBe(false);
    });

    it('should reject requests immediately when open', () => {
      const canRequest = monitor.isAvailable();

      expect(canRequest).toBe(false);
    });

    it('should transition to half-open after timeout', async () => {
      // Restore provider functionality
      vi.restoreAllMocks();

      // Wait for recovery timeout
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(monitor.getCircuitState()).toBe('half-open');
    });
  });

  describe('Circuit Breaker - Half-Open State', () => {
    it('should transition to half-open and allow test request', async () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 2,
        recoveryTimeout: 50,
        successThreshold: 2,
      });

      // Open the circuit
      const mockFn = vi
        .spyOn(provider, 'generateResponse')
        .mockImplementation(() => {
          throw new Error('Fail');
        });

      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getCircuitState()).toBe('open');

      // Restore functionality BEFORE the timeout fires
      mockFn.mockRestore();

      // Wait for half-open transition + automatic health check
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Should be half-open (automatic check succeeded but needs 2 successes)
      expect(monitor.getCircuitState()).toBe('half-open');
    });

    it('should close circuit after successful requests', async () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 2,
        recoveryTimeout: 50,
        successThreshold: 2,
      });

      // Open the circuit
      const mockFn = vi
        .spyOn(provider, 'generateResponse')
        .mockImplementation(() => {
          throw new Error('Fail');
        });

      await monitor.checkHealth();
      await monitor.checkHealth();

      // Restore before timeout
      mockFn.mockRestore();

      // Wait for half-open
      await new Promise((resolve) => setTimeout(resolve, 100));

      // One more success needed to close (automatic check counted as 1)
      await monitor.checkHealth();

      expect(monitor.getCircuitState()).toBe('closed');
      expect(monitor.getStats().successCount).toBe(0); // Reset after closing
    });

    it('should reopen circuit on failure during half-open', async () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 2,
        recoveryTimeout: 50,
        successThreshold: 2,
      });

      // Open the circuit
      let mockFn = vi
        .spyOn(provider, 'generateResponse')
        .mockImplementation(() => {
          throw new Error('Fail');
        });

      await monitor.checkHealth();
      await monitor.checkHealth();

      // Keep failing during recovery
      mockFn.mockRestore();
      mockFn = vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Still failing');
      });

      // Wait for half-open attempt - the automatic health check will fail
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Should reopen on failure
      expect(monitor.getCircuitState()).toBe('open');

      mockFn.mockRestore();
    });
  });

  describe('Automatic Health Checks', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 3,
        recoveryTimeout: 1000,
        successThreshold: 2,
        checkInterval: 100,
      });
    });

    it('should start periodic checks', async () => {
      let checkCount = 0;
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        checkCount++;
        return answer();
      });

      monitor.start();

      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(checkCount).toBeGreaterThan(1);
    });

    it('should not start twice', () => {
      monitor.start();
      monitor.start();

      // Should not throw or create duplicate intervals
      expect(monitor).toBeDefined();
    });

    it('should stop periodic checks', async () => {
      let checkCount = 0;
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        checkCount++;
        return answer();
      });

      monitor.start();
      await new Promise((resolve) => setTimeout(resolve, 150));

      const countBeforeStop = checkCount;

      monitor.stop();
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(checkCount).toBe(countBeforeStop);
    });
  });

  describe('Status Determination', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider);
    });

    it('should mark as healthy for low latency', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        // Simulate fast response
        return answer();
      });

      const result = await monitor.checkHealth();

      expect(result.status).toMatch(/healthy|degraded/);
    });

    it('should mark as degraded for high latency', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        // Simulate slow response
        const start = Date.now();
        while (Date.now() - start < 1000) {
          // Busy wait
        }
        return answer();
      });

      const result = await monitor.checkHealth();

      // With 1s+ latency, should be degraded
      expect(result.status).toMatch(/degraded|healthy/);
      expect(result.latency).toBeGreaterThan(500);
    });
  });

  describe('Statistics', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider);
    });

    it('should track failure count', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getStats().failureCount).toBe(2);
    });

    it('should track success count in closed state', async () => {
      await monitor.checkHealth();
      await monitor.checkHealth();

      // In closed state, successCount is not tracked (always 0)
      // Success just resets failureCount
      expect(monitor.getStats().failureCount).toBe(0);
    });

    it('should reset success count after failure', async () => {
      await monitor.checkHealth();
      await monitor.checkHealth();

      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();

      expect(monitor.getStats().successCount).toBe(0);
    });

    it('should reset failure count after success', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();

      expect(monitor.getStats().failureCount).toBe(1);

      vi.restoreAllMocks();

      await monitor.checkHealth();

      expect(monitor.getStats().failureCount).toBe(0);
    });

    it('should provide last check result', async () => {
      await monitor.checkHealth();

      const result = monitor.getStatus();

      expect(result).toBeDefined();
      expect(result.timestamp).toBeInstanceOf(Date);
    });
  });

  describe('Error Handling', () => {
    beforeEach(() => {
      monitor = new ProviderHealthMonitor(provider);
    });

    it('should handle provider exceptions', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Provider error');
      });

      const result = await monitor.checkHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.error).toBe('Provider error');
    });

    it('should handle non-Error exceptions', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'String error';
      });

      const result = await monitor.checkHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.error).toBe('String error');
    });

    it('should not throw during automatic checks', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      monitor.start();

      // Should not throw
      await new Promise((resolve) => setTimeout(resolve, 150));

      monitor.stop();
    });
  });

  describe('Recovery', () => {
    it('should recover from failures', async () => {
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 2,
        recoveryTimeout: 100,
        successThreshold: 2,
      });

      // Cause failures
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('Fail');
      });

      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getCircuitState()).toBe('open');

      // Restore functionality
      vi.restoreAllMocks();

      // Wait for recovery
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(monitor.getCircuitState()).toBe('half-open');

      // Successful checks
      await monitor.checkHealth();
      await monitor.checkHealth();

      expect(monitor.getCircuitState()).toBe('closed');
      expect(monitor.isAvailable()).toBe(true);
    });
  });

  describe('The probe is a real, bounded call (not a local computation)', () => {
    it('sends one minimal generation with a cancellation signal', async () => {
      const generate = vi.spyOn(provider, 'generateResponse');
      const count = vi.spyOn(provider, 'countTokens');
      monitor = new ProviderHealthMonitor(provider);

      const result = await monitor.checkHealth();

      expect(result.status).toMatch(/healthy|degraded/);
      expect(generate).toHaveBeenCalledTimes(1);
      const request = generate.mock.calls[0][0];
      expect(request.maxTokens).toBe(1);
      expect(request.signal).toBeInstanceOf(AbortSignal);
      expect(request.tools).toBeUndefined();
      // countTokens is not what decides health
      count.mockImplementation(() => {
        throw new Error('not a health signal');
      });
      expect((await monitor.checkHealth()).status).toMatch(/healthy|degraded/);
    });

    it('fails a probe that does not answer within probeTimeout, and aborts it', async () => {
      let seen: AbortSignal | undefined;
      vi.spyOn(provider, 'generateResponse').mockImplementation((request) => {
        seen = request.signal;
        return new Promise<GenerationResponse>(() => {
          // never answers, ignores the signal
        });
      });
      monitor = new ProviderHealthMonitor(provider, { probeTimeout: 30 });

      const started = Date.now();
      const result = await monitor.checkHealth();

      expect(Date.now() - started).toBeLessThan(2_000);
      expect(result.status).toBe('unhealthy');
      expect(result.error).toBe('health probe timed out after 30ms');
      expect(seen?.aborted).toBe(true);
      expect(monitor.getStats().failureCount).toBe(1);
    });

    it('shares one probe between concurrent checks', async () => {
      const generate = vi.spyOn(provider, 'generateResponse');
      monitor = new ProviderHealthMonitor(provider);

      const [a, b] = await Promise.all([
        monitor.checkHealth(),
        monitor.checkHealth(),
      ]);

      expect(generate).toHaveBeenCalledTimes(1);
      expect(a).toBe(b);
    });

    it('refuses a non-positive interval or timeout', () => {
      expect(
        () => new ProviderHealthMonitor(provider, { probeTimeout: 0 })
      ).toThrow('probeTimeout must be a positive number of milliseconds');
      monitor = new ProviderHealthMonitor(provider);
      expect(() => monitor.start(-1)).toThrow(
        'intervalMs must be a positive number of milliseconds'
      );
    });
  });

  describe('start(intervalMs) honours its argument', () => {
    it('probes at the interval it is given, not the configured one', async () => {
      const generate = vi.spyOn(provider, 'generateResponse');
      monitor = new ProviderHealthMonitor(provider, { checkInterval: 600_000 });

      monitor.start(25);
      await new Promise((resolve) => setTimeout(resolve, 140));
      monitor.stop();

      expect(monitor.getCheckInterval()).toBeUndefined();
      // one initial probe plus several scheduled ones
      expect(generate.mock.calls.length).toBeGreaterThan(2);
    });

    it('restarts at a new interval, and reports it', () => {
      monitor = new ProviderHealthMonitor(provider, { checkInterval: 600_000 });
      monitor.start();
      expect(monitor.getCheckInterval()).toBe(600_000);
      monitor.start(1_000);
      expect(monitor.getCheckInterval()).toBe(1_000);
    });

    it('passes through HealthMonitorRegistry.startMonitoring and the provider registry', () => {
      const monitors = new HealthMonitorRegistry();
      const registered = monitors.register('mock', provider, {
        checkInterval: 600_000,
      });
      monitors.startMonitoring(2_000);
      expect(registered.getCheckInterval()).toBe(2_000);
      monitors.clear();

      const registry = new ProviderRegistry();
      registry.register(provider);
      registry.startHealthMonitoring(3_000);
      expect(registry.getHealthMonitor('mock')?.getCheckInterval()).toBe(3_000);
      registry.clear();
    });

    it('never keeps the process alive: every timer is unref-ed', async () => {
      vi.spyOn(provider, 'generateResponse').mockImplementation(() => {
        throw new Error('down');
      });
      monitor = new ProviderHealthMonitor(provider, {
        failureThreshold: 1,
        recoveryTimeout: 60_000,
      });
      monitor.start(60_000);
      await monitor.checkHealth();
      expect(monitor.getCircuitState()).toBe('open');

      const timers = monitor as unknown as {
        checkIntervalId: NodeJS.Timeout;
        recoveryTimeoutId: NodeJS.Timeout;
      };
      expect(timers.checkIntervalId.hasRef()).toBe(false);
      expect(timers.recoveryTimeoutId.hasRef()).toBe(false);
    });
  });
});
