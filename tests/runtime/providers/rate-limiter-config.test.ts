/**
 * A rate-limiter configuration is honoured whole or refused.
 *
 * `{ requestsPerMinute: 2 }` used to be accepted, its key dropped, and the
 * default 60 requests per minute left in force: four calls out of four went
 * through a limit the host believed was two.
 */

import { RateLimiter as BucketLimiter } from '../../../src/runtime/backpressure';
import { ProviderRegistry } from '../../../src/runtime/providers/index';
import { MockProvider } from '../../../src/runtime/providers/mock';
import {
  RateLimiter,
  RateLimiterRegistry,
  resolveRateLimiterConfig,
} from '../../../src/runtime/providers/rate-limiter';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';

const VALID_KEYS =
  'the valid keys are maxRequests, windowMs, maxTokens, queueRequests, maxQueueSize.';

const loose = (value: unknown) => value as never;

describe('rate limiter configuration', () => {
  const limiters: RateLimiter[] = [];
  afterEach(() => {
    for (const limiter of limiters.splice(0)) limiter.stop();
  });

  it('refuses the documented-elsewhere spellings, naming the valid keys and the replacement', () => {
    const build = () =>
      new RateLimiter(
        loose({
          requestsPerMinute: 2,
          tokensPerMinute: 1000,
          enableQueuing: true,
        })
      );
    expect(build).toThrow(WorkflowConfigurationError);
    expect(build).toThrow(
      'Rate limiter configuration has unknown key(s) "requestsPerMinute", "tokensPerMinute", "enableQueuing"; ' +
        VALID_KEYS +
        ' For requestsPerMinute, use maxRequests with windowMs: 60000.' +
        ' For tokensPerMinute, use maxTokens with windowMs: 60000.' +
        ' For enableQueuing, use queueRequests.'
    );
  });

  it('refuses an unknown key with no known replacement', () => {
    expect(() => new RateLimiter(loose({ maxRequest: 5 }))).toThrow(
      `Rate limiter configuration has unknown key(s) "maxRequest"; ${VALID_KEYS}`
    );
  });

  it('refuses a key inherited from the prototype as unknown, not as a hint', () => {
    expect(() => new RateLimiter(loose({ toString: 1 }))).toThrow(
      `unknown key(s) "toString"; ${VALID_KEYS}`
    );
  });

  it.each([
    [{ maxRequests: 0 }, 'maxRequests must be an integer of 1 or more, got 0'],
    [
      { maxRequests: 1.5 },
      'maxRequests must be an integer of 1 or more, got 1.5',
    ],
    [
      { maxRequests: '2' },
      'maxRequests must be an integer of 1 or more, got 2',
    ],
    [
      { windowMs: 0 },
      'windowMs must be a finite number of milliseconds greater than 0, got 0',
    ],
    [
      { windowMs: Infinity },
      'windowMs must be a finite number of milliseconds greater than 0, got Infinity',
    ],
    [
      { maxTokens: -1 },
      'maxTokens must be a finite number greater than 0, got -1',
    ],
    [{ queueRequests: 'yes' }, 'queueRequests must be true or false, got yes'],
    [
      { maxQueueSize: -1 },
      'maxQueueSize must be an integer of 0 or more (0 = unlimited), got -1',
    ],
  ])('refuses the value in %j', (config, message) => {
    expect(() => new RateLimiter(loose(config))).toThrow(message);
  });

  it.each([null, [], 'fast'])('refuses %j as a configuration', (config) => {
    expect(() => resolveRateLimiterConfig(loose(config))).toThrow(
      /^Rate limiter configuration must be an object/
    );
  });

  it('keeps the default for a key given as undefined instead of erasing the limit', () => {
    const limiter = new RateLimiter({
      maxRequests: undefined,
      windowMs: 60_000,
      queueRequests: false,
    });
    limiters.push(limiter);
    expect(limiter.getStats().maxRequests).toBe(60);
    for (let i = 0; i < 60; i++) expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  it('refuses through RateLimiterRegistry without registering anything', () => {
    const registry = new RateLimiterRegistry();
    expect(() =>
      registry.register('p', loose({ requestsPerMinute: 2 }))
    ).toThrow(WorkflowConfigurationError);
    expect(() => registry.getOrCreate('p', loose({ rpm: 2 }))).toThrow(
      WorkflowConfigurationError
    );
    expect(registry.size).toBe(0);
  });
});

describe('ProviderRegistry.register rate limiter', () => {
  const registries: ProviderRegistry[] = [];
  const registry = () => {
    const created = new ProviderRegistry();
    registries.push(created);
    return created;
  };
  afterEach(() => {
    for (const created of registries.splice(0)) created.clear();
  });

  it('refuses { requestsPerMinute } before registering the provider at all', () => {
    const providers = registry();
    expect(() =>
      providers.register(
        new MockProvider(),
        loose({ rateLimiter: { requestsPerMinute: 2 } })
      )
    ).toThrow(/unknown key\(s\) "requestsPerMinute"/);

    // Nothing half-registered: no provider, no probe, no limiter.
    expect(providers.get('mock')).toBeUndefined();
    expect(providers.getHealthMonitor('mock')).toBeUndefined();
    expect(providers.getRateLimiter('mock')).toBeUndefined();
  });

  it('keeps an already registered provider intact when its replacement is refused', () => {
    const providers = registry();
    const original = new MockProvider();
    providers.register(original, { rateLimiter: { maxRequests: 3 } });

    expect(() =>
      providers.register(new MockProvider(), loose({ rateLimiter: { rpm: 1 } }))
    ).toThrow(WorkflowConfigurationError);

    expect(providers.get('mock')).toBe(original);
    expect(providers.getRateLimitStats('mock')?.maxRequests).toBe(3);
  });

  it('refuses an unknown registration option such as rateLimit', () => {
    expect(() =>
      registry().register(
        new MockProvider(),
        loose({ rateLimit: { maxRequests: 2 } })
      )
    ).toThrow(
      'ProviderRegistry.register: unknown option(s) "rateLimit"; the only option is rateLimiter.'
    );
  });

  it('still limits with the real keys: the third call in the window is refused', async () => {
    const providers = registry();
    providers.register(new MockProvider(), {
      rateLimiter: { maxRequests: 2, windowMs: 60_000, queueRequests: false },
    });

    await providers.generateWithTracking('mock', { prompt: 'one' });
    await providers.generateWithTracking('mock', { prompt: 'two' });
    await expect(
      providers.generateWithTracking('mock', { prompt: 'three' })
    ).rejects.toThrow('Rate limit exceeded: 2/2 requests in 60000ms window');
  });
});

describe('backpressure RateLimiter options', () => {
  it('refuses an unknown key instead of ignoring it', () => {
    expect(
      () => new BucketLimiter(loose({ requestsPerSecond: 1, burst: 5 }))
    ).toThrow(
      'Rate limiter options have unknown key(s) "burst"; the valid keys are requestsPerSecond, burstSize, maxQueue.'
    );
  });

  it('refuses a non-object', () => {
    expect(() => new BucketLimiter(loose(null))).toThrow(
      WorkflowConfigurationError
    );
  });

  it('accepts its own keys', () => {
    expect(
      () =>
        new BucketLimiter({ requestsPerSecond: 1, burstSize: 5, maxQueue: 2 })
    ).not.toThrow();
  });
});
