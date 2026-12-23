/**
 * `mongodb` is an optional peer dependency. Without it, `connect()` says which
 * package is missing and how to install it — `OPTIONAL_DEPENDENCY_MISSING`
 * with the `OptionalDependencyError` as its cause — never a bare resolution
 * error and never a `CONNECTION_ERROR` that sends the operator looking at the
 * network.
 *
 * The module is mocked to fail the way Node fails, as `missing-driver.test.ts`
 * does for `pg` and `better-sqlite3`: under Vitest an absent package surfaces
 * as Vite's own `Could not resolve "mongodb"`, depending on its resolver cache,
 * which is not what a host running Node sees (`ERR_MODULE_NOT_FOUND`, probed
 * with tsx on 2026-12-18 and classified MISSING).
 */

import { vi } from 'vitest';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import { OptionalDependencyError } from '../../../src/registry/optional-dependency';

vi.mock('mongodb', () => {
  throw new Error("Cannot find package 'mongodb'");
});

describe('MongoDBBackend without the mongodb package', () => {
  it('constructs without loading anything', () => {
    expect(
      () => new MongoDBBackend({ uri: 'mongodb://localhost', database: 'pcl' })
    ).not.toThrow();
  });

  it('refuses to connect, naming the package and how to install it', async () => {
    const backend = new MongoDBBackend({
      uri: 'mongodb://localhost:27017',
      database: 'pcl',
    });
    const result = await backend.connect();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
    expect(result.error.message).toContain('npm install mongodb');
    expect(result.error.cause).toBeInstanceOf(OptionalDependencyError);
    expect((result.error.cause as OptionalDependencyError).packageName).toBe(
      'mongodb'
    );
    expect(backend.isConnected()).toBe(false);

    const read = await backend.read('x');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('CONNECTION_ERROR');
  });

  it('tries again on the next connect, rather than remembering the failure', async () => {
    const backend = new MongoDBBackend({ uri: 'mongodb://x', database: 'p' });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await backend.connect();
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
    }
  });
});
