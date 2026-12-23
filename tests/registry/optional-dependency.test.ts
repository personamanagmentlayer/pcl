/**
 * The registry's network backends load their optional driver on first use
 * (2026-12-09). Without it, the first operation fails with
 * `OptionalDependencyError` naming the package — returned as the cause of an
 * `Err` by the cache (ADR-047) and the search engine (ADR-061) — never a miss, never an
 * empty search: a cache that answered "miss" forever, or a search that found
 * nothing, would hide a deployment that is missing a package.
 */

import { vi } from 'vitest';
import { RedisCache } from '../../src/registry/cache/redis-cache';
import { ElasticsearchBackend } from '../../src/registry/search/elasticsearch';
import {
  OptionalDependencyError,
  loadOptionalDependency,
} from '../../src/registry/optional-dependency';
import type { Result } from '../../src/types';

vi.mock('redis', () => {
  throw new Error("Cannot find package 'redis'");
});

vi.mock('@elastic/elasticsearch', () => {
  throw new Error("Cannot find package '@elastic/elasticsearch'");
});

async function refusal(
  call: Promise<unknown>
): Promise<OptionalDependencyError> {
  const error = await call.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(OptionalDependencyError);
  return error as OptionalDependencyError;
}

/** RedisCache answers `Result` (ADR-047): the refusal is an `Err`, not a throw. */
async function cacheRefusal(
  call: Promise<Result<unknown>>
): Promise<OptionalDependencyError> {
  const result = await call;
  if (result.ok) throw new Error('expected Err, got Ok — read as a miss');
  expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
  expect(result.error.cause).toBeInstanceOf(OptionalDependencyError);
  return result.error.cause as OptionalDependencyError;
}

describe('RedisCache without the redis package', () => {
  it('constructs without loading anything', () => {
    expect(() => new RedisCache()).not.toThrow();
  });

  it.each([
    ['get', (cache: RedisCache) => cache.get('k')],
    ['set', (cache: RedisCache) => cache.set('k', 1)],
    ['delete', (cache: RedisCache) => cache.delete('k')],
    ['invalidate', (cache: RedisCache) => cache.invalidate('*')],
    ['clear', (cache: RedisCache) => cache.clear()],
    ['connect', (cache: RedisCache) => cache.connect()],
  ])('%s fails naming the package — never a miss', async (_, call) => {
    const error = await cacheRefusal(call(new RedisCache()));
    expect(error.packageName).toBe('redis');
    expect(error.message).toContain('npm install redis');
    expect(error.message).toContain('RedisCache');
  });

  it('tries again on the next call, rather than remembering the failure', async () => {
    const cache = new RedisCache();
    await cacheRefusal(cache.get('a'));
    await cacheRefusal(cache.get('b'));
  });
});

describe('ElasticsearchBackend without the @elastic/elasticsearch package', () => {
  it('constructs without loading anything', () => {
    expect(() => new ElasticsearchBackend()).not.toThrow();
  });

  it.each([
    [
      'search',
      (backend: ElasticsearchBackend) =>
        backend.search({
          query: 'persona',
          pagination: { offset: 0, limit: 5 },
        }),
    ],
    ['remove', (backend: ElasticsearchBackend) => backend.remove('id')],
    ['clear', (backend: ElasticsearchBackend) => backend.clear()],
    ['initialize', (backend: ElasticsearchBackend) => backend.initialize()],
  ])(
    '%s answers Err naming the package — never an empty result',
    async (_, call) => {
      const error = await cacheRefusal(call(new ElasticsearchBackend()));
      expect(error.packageName).toBe('@elastic/elasticsearch');
      expect(error.message).toContain('npm install @elastic/elasticsearch');
    }
  );

  it('tries again on the next call, rather than remembering the failure', async () => {
    const backend = new ElasticsearchBackend();
    await cacheRefusal(backend.initialize());
    await cacheRefusal(backend.initialize());
  });
});

describe('loadOptionalDependency', () => {
  const fail = (error: unknown) => () => Promise.reject(error);
  const coded = (message: string, code: string) =>
    Object.assign(new Error(message), { code });

  it.each([
    [
      'Node ESM resolution',
      coded(
        "Cannot find package 'pg' imported from /x.js",
        'ERR_MODULE_NOT_FOUND'
      ),
    ],
    [
      'Node CJS resolution',
      coded("Cannot find module 'pg'", 'MODULE_NOT_FOUND'),
    ],
    ['the wording alone', new Error("Cannot find package 'pg'")],
    [
      "Vite's resolution",
      new Error('Could not resolve "pg" imported by "@pcl/sdk".'),
    ],
    [
      'a wrapped resolution error',
      new Error('loader failed', {
        cause: coded("Cannot find package 'pg'", 'ERR_MODULE_NOT_FOUND'),
      }),
    ],
  ])('reads %s as a missing package', async (_, cause) => {
    const error = await refusal(
      loadOptionalDependency('pg', 'The feature', fail(cause))
    );
    expect(error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
    expect(error.message).toBe(
      "The feature needs the package 'pg', an optional peer dependency that is not installed: run `npm install pg` to use it."
    );
    expect(error.cause).toBe(cause);
  });

  it.each([
    [
      'a package the driver itself lacks',
      coded(
        "Cannot find package 'bindings' imported from /node_modules/better-sqlite3/lib/database.js",
        'ERR_MODULE_NOT_FOUND'
      ),
    ],
    [
      'a package the driver lacks, under Vite',
      new Error('Could not resolve "bindings" imported by "better-sqlite3".'),
    ],
    [
      'a native binding that fails',
      new Error('The module was compiled against a different Node.js version'),
    ],
    ['a value that is not an error', 'boom'],
  ])(
    'reads %s as a package that failed to load — not one to install',
    async (_, cause) => {
      const error = await refusal(
        loadOptionalDependency('better-sqlite3', 'The feature', fail(cause))
      );
      expect(error.code).toBe('OPTIONAL_DEPENDENCY_FAILED');
      expect(error.message).not.toContain('npm install');
    }
  );

  it('reads no more than four links of a cause chain', async () => {
    let cause: Error = new Error("Cannot find package 'pg'");
    for (let i = 0; i < 4; i++) cause = new Error(`wrap ${i}`, { cause });
    const error = await refusal(
      loadOptionalDependency('pg', 'The feature', fail(cause))
    );
    expect(error.code).toBe('OPTIONAL_DEPENDENCY_FAILED');
  });

  it('returns the module when it loads', async () => {
    await expect(
      loadOptionalDependency('x', 'The feature', () =>
        Promise.resolve({ ok: 1 })
      )
    ).resolves.toEqual({ ok: 1 });
  });
});
