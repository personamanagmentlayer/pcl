/**
 * RedisCache against the `ICache` contract (ADR-047), over a mocked `redis`
 * client. No Redis server is reachable from this host, so what is proven is
 * the command sequence the cache sends and how it reads each answer — not the
 * behaviour of a live server.
 *
 * The properties that matter: a driver failure is an `Err`, never a miss or a
 * default; pattern operations walk `SCAN` to completion and never send
 * `KEYS`; a prefix's glob characters cannot widen what is dropped.
 */

import { RedisCache } from '../../../src/registry/cache/redis-cache';
import type { Result } from '../../../src/types';

const mockRedisClient = {
  connect: vi.fn(),
  quit: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  setEx: vi.fn(),
  del: vi.fn(),
  scan: vi.fn(),
  keys: vi.fn(),
  on: vi.fn(),
};

vi.mock('redis', () => ({
  createClient: vi.fn(() => mockRedisClient),
}));

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected Ok, got ${result.error.code}`);
  return result.value;
}

function failure<T>(result: Result<T>) {
  if (result.ok) throw new Error('expected Err, got Ok');
  return result.error;
}

/** `SCAN` answering the given pages in order, the last with cursor '0'. */
function scanPages(...pages: string[][]): void {
  pages.forEach((keys, index) => {
    mockRedisClient.scan.mockResolvedValueOnce({
      cursor: index === pages.length - 1 ? '0' : String(index + 1),
      keys,
    });
  });
}

describe('RedisCache', () => {
  let cache: RedisCache;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const mock of Object.values(mockRedisClient)) mock.mockReset();
    mockRedisClient.on.mockReturnValue(mockRedisClient);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    cache = new RedisCache({
      host: 'localhost',
      port: 6379,
      keyPrefix: 'test:',
      defaultTTL: 3600,
    });
  });

  afterEach(() => consoleError.mockRestore());

  describe('connection', () => {
    it('loads nothing until first used, then connects once', async () => {
      expect(mockRedisClient.on).not.toHaveBeenCalled();
      mockRedisClient.connect.mockResolvedValue(undefined);

      value(await cache.connect());
      value(await cache.connect());

      expect(mockRedisClient.connect).toHaveBeenCalledTimes(1);
      expect(cache.isReady()).toBe(true);
    });

    it('answers a failed connection with CACHE_ERROR, not a throw', async () => {
      mockRedisClient.connect.mockRejectedValue(new Error('ECONNREFUSED'));

      const error = failure(await cache.connect());

      expect(error.code).toBe('CACHE_ERROR');
      expect(error.message).toContain('ECONNREFUSED');
      expect(cache.isReady()).toBe(false);
      expect(value(await cache.stats()).errors).toBe(1);
    });

    it('disconnects, and answers a failed disconnect with CACHE_ERROR', async () => {
      mockRedisClient.connect.mockResolvedValue(undefined);
      value(await cache.connect());

      mockRedisClient.quit.mockRejectedValueOnce(new Error('quit failed'));
      expect(failure(await cache.disconnect()).code).toBe('CACHE_ERROR');

      mockRedisClient.quit.mockResolvedValue(undefined);
      value(await cache.disconnect());
      expect(cache.isReady()).toBe(false);
    });

    it('does not quit a client it never connected', async () => {
      value(await cache.disconnect());
      expect(mockRedisClient.quit).not.toHaveBeenCalled();
    });

    it('listens for client errors, counting them and logging the message only', async () => {
      let onError: (err: unknown) => void = () => {};
      mockRedisClient.on.mockImplementation((event, handler) => {
        if (event === 'error') onError = handler;
        return mockRedisClient;
      });
      mockRedisClient.connect.mockResolvedValue(undefined);
      value(await cache.connect());

      onError(new Error('socket closed'));

      expect(value(await cache.stats()).errors).toBe(1);
      expect(consoleError).toHaveBeenCalledWith(
        'Redis Client Error:',
        'socket closed'
      );
    });
  });

  describe('get', () => {
    it('reads the prefixed key and parses its JSON', async () => {
      const stored = { nested: { data: [1, 2, 3] } };
      mockRedisClient.get.mockResolvedValue(JSON.stringify(stored));

      expect(value(await cache.get('k'))).toEqual(stored);
      expect(mockRedisClient.get).toHaveBeenCalledWith('test:k');
    });

    it('answers Ok(null) for a miss', async () => {
      mockRedisClient.get.mockResolvedValue(null);
      expect(await cache.get('k')).toEqual({ ok: true, value: null });
    });

    it('keeps falsy values', async () => {
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify(''));
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify(0));
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify(false));

      expect(value(await cache.get('a'))).toBe('');
      expect(value(await cache.get('b'))).toBe(0);
      expect(value(await cache.get('c'))).toBe(false);
    });

    it('answers a server failure with CACHE_ERROR, never a miss', async () => {
      // The defect ADR-047 removes: this used to return null, so a host could
      // not tell "absent" from "Redis is down".
      mockRedisClient.get.mockRejectedValue(new Error('Redis down'));

      const error = failure(await cache.get('k'));

      expect(error.code).toBe('CACHE_ERROR');
      expect(error.message).toContain('Redis down');
      const stats = value(await cache.stats());
      expect(stats.errors).toBe(1);
      expect(stats.misses).toBe(0);
    });

    it('answers a corrupt entry with CACHE_ERROR, never a miss', async () => {
      mockRedisClient.get.mockResolvedValue('{not json');
      expect(failure(await cache.get('k')).code).toBe('CACHE_ERROR');
    });

    it('counts hits and misses and derives the hit rate', async () => {
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify('v'));
      mockRedisClient.get.mockResolvedValueOnce(null);

      await cache.get('hit');
      await cache.get('miss');

      const stats = value(await cache.stats());
      expect(stats.hits).toBe(1);
      expect(stats.misses).toBe(1);
      expect(stats.hitRate).toBe(50);
      expect(Number.isFinite(stats.avgLatency)).toBe(true);
    });
  });

  describe('set', () => {
    it('writes with the default ttl when none is given', async () => {
      mockRedisClient.setEx.mockResolvedValue('OK');

      value(await cache.set('k', { n: 1 }));

      expect(mockRedisClient.setEx).toHaveBeenCalledWith(
        'test:k',
        3600,
        JSON.stringify({ n: 1 })
      );
      expect(value(await cache.stats()).sets).toBe(1);
    });

    it('writes with the ttl given, rounded up to whole seconds', async () => {
      mockRedisClient.setEx.mockResolvedValue('OK');

      value(await cache.set('k', 'v', 1800));
      value(await cache.set('k', 'v', 0.2));

      expect(mockRedisClient.setEx).toHaveBeenNthCalledWith(
        1,
        'test:k',
        1800,
        '"v"'
      );
      expect(mockRedisClient.setEx).toHaveBeenNthCalledWith(
        2,
        'test:k',
        1,
        '"v"'
      );
    });

    it('writes without expiry for ttl 0, as ICache defines it', async () => {
      // It used to read `ttl || default`, so 0 took the default while
      // MemoryCache read it as "never": one contract, two meanings.
      mockRedisClient.set.mockResolvedValue('OK');

      value(await cache.set('k', 'v', 0));

      expect(mockRedisClient.set).toHaveBeenCalledWith('test:k', '"v"');
      expect(mockRedisClient.setEx).not.toHaveBeenCalled();
    });

    it('refuses a negative ttl with VALIDATION_ERROR and sends nothing', async () => {
      expect(failure(await cache.set('k', 'v', -1)).code).toBe(
        'VALIDATION_ERROR'
      );
      expect(mockRedisClient.setEx).not.toHaveBeenCalled();
      expect(mockRedisClient.set).not.toHaveBeenCalled();
    });

    it('answers a server failure with CACHE_ERROR, counted', async () => {
      mockRedisClient.setEx.mockRejectedValue(new Error('OOM'));

      expect(failure(await cache.set('k', 'v')).code).toBe('CACHE_ERROR');
      const stats = value(await cache.stats());
      expect(stats.errors).toBe(1);
      expect(stats.sets).toBe(0);
    });

    it('uses a custom prefix and default ttl', async () => {
      const custom = new RedisCache({ keyPrefix: 'custom:', defaultTTL: 7200 });
      mockRedisClient.setEx.mockResolvedValue('OK');

      value(await custom.set('k', 'v'));

      expect(mockRedisClient.setEx).toHaveBeenCalledWith(
        'custom:k',
        7200,
        '"v"'
      );
    });
  });

  describe('delete', () => {
    it('deletes the prefixed key and counts what the server deleted', async () => {
      mockRedisClient.del.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      value(await cache.delete('k'));
      value(await cache.delete('absent'));

      expect(mockRedisClient.del).toHaveBeenCalledWith('test:k');
      expect(value(await cache.stats()).deletes).toBe(1);
    });

    it('answers a server failure with CACHE_ERROR', async () => {
      mockRedisClient.del.mockRejectedValue(new Error('READONLY'));
      expect(failure(await cache.delete('k')).code).toBe('CACHE_ERROR');
    });
  });

  describe('invalidate and clear walk SCAN, never KEYS', () => {
    it('drops every page of matches and answers the count', async () => {
      scanPages(['test:user:1', 'test:user:2'], [], ['test:user:3']);
      mockRedisClient.del.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

      expect(value(await cache.invalidate('user:*'))).toBe(3);

      expect(mockRedisClient.scan).toHaveBeenCalledTimes(3);
      expect(mockRedisClient.scan).toHaveBeenNthCalledWith(1, '0', {
        MATCH: 'test:user:*',
        COUNT: 500,
      });
      expect(mockRedisClient.scan).toHaveBeenNthCalledWith(2, '1', {
        MATCH: 'test:user:*',
        COUNT: 500,
      });
      // An empty page is skipped, not sent as an empty DEL.
      expect(mockRedisClient.del).toHaveBeenCalledTimes(2);
      expect(mockRedisClient.keys).not.toHaveBeenCalled();
      expect(value(await cache.stats()).deletes).toBe(3);
    });

    it('answers 0 when nothing matches', async () => {
      scanPages([]);
      expect(value(await cache.invalidate('none:*'))).toBe(0);
      expect(mockRedisClient.del).not.toHaveBeenCalled();
    });

    it('clears only the keys under its own prefix', async () => {
      scanPages(['test:a', 'test:b']);
      mockRedisClient.del.mockResolvedValue(2);

      value(await cache.clear());

      expect(mockRedisClient.scan).toHaveBeenCalledWith('0', {
        MATCH: 'test:*',
        COUNT: 500,
      });
      expect(mockRedisClient.del).toHaveBeenCalledWith(['test:a', 'test:b']);
    });

    it('escapes glob characters in the prefix, so it cannot reach another one', async () => {
      const tenant = new RedisCache({ keyPrefix: 'tenant*[1]?:' });
      scanPages([]);

      value(await tenant.clear());

      expect(mockRedisClient.scan).toHaveBeenCalledWith('0', {
        MATCH: 'tenant\\*\\[1\\]\\?:*',
        COUNT: 500,
      });
    });

    it('answers a failure mid-walk with CACHE_ERROR', async () => {
      scanPages(['test:a'], ['test:b']);
      mockRedisClient.del
        .mockResolvedValueOnce(1)
        .mockRejectedValueOnce(new Error('connection lost'));

      expect(failure(await cache.invalidate('*')).code).toBe('CACHE_ERROR');
      expect(failure(await cache.clear()).code).toBe('CACHE_ERROR');
    });
  });

  it('reports a 0 hit rate before any read', async () => {
    expect(value(await new RedisCache().stats()).hitRate).toBe(0);
  });
});
