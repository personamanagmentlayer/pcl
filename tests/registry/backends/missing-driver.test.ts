/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Registry Tests: a backend whose database driver is not installed
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pg` and `better-sqlite3` are optional peer dependencies, imported lazily so
 * that installing PCL does not drag a native build or a database client in. A
 * host that reaches for one of these backends without the driver must be told
 * what to install, not handed a bare module-resolution error.
 */

import { vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import { OptionalDependencyError } from '../../../src/registry/optional-dependency';

vi.mock('pg', () => {
  throw new Error("Cannot find package 'pg'");
});

vi.mock('better-sqlite3', () => {
  throw new Error("Cannot find package 'better-sqlite3'");
});

describe('a registry backend whose driver is missing', () => {
  it('names the PostgreSQL driver and how to install it', async () => {
    const backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'pcl',
      user: 'pcl',
      password: 'pcl',
    });

    const result = await backend.connect();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The code says what is wrong — not a connection that failed, a package
    // that is absent — and the cause is the error that said so.
    expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
    expect(result.error.cause).toBeInstanceOf(OptionalDependencyError);
    expect(result.error.message).toContain('pg');
    expect(result.error.message).toContain('npm install pg');
    expect(backend.isConnected()).toBe(false);
  });

  it('names the SQLite driver and how to install it', async () => {
    const backend = new SQLiteBackend({ filename: ':memory:' });

    const result = await backend.connect();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
    expect(result.error.cause).toBeInstanceOf(OptionalDependencyError);
    expect(result.error.message).toContain('better-sqlite3');
    expect(result.error.message).toContain('npm install better-sqlite3');
    expect(backend.isConnected()).toBe(false);
  });
});
