/**
 * A driver that is installed and fails to load — a native binding built for
 * another Node — is not a missing driver: reinstalling it would not help, so
 * the code says it failed, and the cause carries why.
 */

import { vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import { OptionalDependencyError } from '../../../src/registry/optional-dependency';

vi.mock('better-sqlite3', () => {
  throw new Error(
    'The module was compiled against a different Node.js version'
  );
});

vi.mock('pg', () => {
  throw new Error("Cannot find module 'pg-types'");
});

describe('a registry backend whose driver is installed and fails to load', () => {
  it.each([
    ['SQLite', () => new SQLiteBackend({ filename: ':memory:' })],
    [
      'PostgreSQL',
      () =>
        new PostgreSQLBackend({
          host: 'localhost',
          port: 5432,
          database: 'pcl',
          user: 'pcl',
          password: 'pcl',
        }),
    ],
  ])(
    '%s reports OPTIONAL_DEPENDENCY_FAILED with the load error as cause',
    async (_, make) => {
      const backend = make();
      const result = await backend.connect();

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_FAILED');
      expect(result.error.cause).toBeInstanceOf(OptionalDependencyError);
      expect((result.error.cause as Error).cause).toBeInstanceOf(Error);
      expect(backend.isConnected()).toBe(false);
    }
  );
});
