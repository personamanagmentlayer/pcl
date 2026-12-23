/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A real SQLite engine behind the `better-sqlite3` surface, for tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `better-sqlite3` is an optional peer dependency that is not installed on the
 * development host, and there is no network route to install it. Until this
 * file, every SQLite test drove a mock statement that returned whatever the
 * test told it to, so no SQL the backend writes had ever been executed.
 *
 * Node ships its own SQLite (`node:sqlite`, unflagged from 22.13 — the floor of
 * this package's `engines`). This adapter puts it behind the subset of the
 * `better-sqlite3` API the backend uses, so the backend's SQL runs against a
 * real SQLite engine.
 *
 * **What this proves and what it does not.** It proves the SQL: syntax,
 * constraints, triggers, ordering, binding rules (booleans and `undefined`
 * cannot be bound — the same refusal `better-sqlite3` makes). It does not prove
 * the `better-sqlite3` binding itself; the API contract below is reproduced
 * from its documentation and source, including how `transaction()` nests as a
 * SAVEPOINT inside an open transaction and what `pragma(…, { simple: true })`
 * returns.
 *
 * **The schema.** None is applied here. The database opens empty, exactly as a
 * new file does, and the backend's own `connect()` migrates it from the shipped
 * `scripts/migrations/sqlite/001_initial_schema.sql` — so every test that
 * connects through this adapter exercises that file, unmodified, on a real
 * engine.
 */

import { DatabaseSync } from 'node:sqlite';

type Params = unknown[];

class Statement {
  constructor(
    private readonly statement: ReturnType<DatabaseSync['prepare']>
  ) {}

  run(...params: Params): { changes: number; lastInsertRowid: number } {
    const result = this.statement.run(...(params as never[]));
    return {
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowid),
    };
  }

  get(...params: Params): unknown {
    return this.statement.get(...(params as never[]));
  }

  all(...params: Params): unknown[] {
    return this.statement.all(...(params as never[]));
  }

  pluck(): this {
    throw new Error('pluck() is not used by the backend and not adapted');
  }
}

/** The `better-sqlite3` `Database` surface over `node:sqlite`. */
export class NodeSqliteDatabase {
  private readonly db: DatabaseSync;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
  }

  prepare(sql: string): Statement {
    return new Statement(this.db.prepare(sql));
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }

  /**
   * `better-sqlite3`'s `pragma()`: every row, or with `{ simple: true }` the
   * first column of the first row.
   */
  pragma(pragma: string, options?: { simple?: boolean }): unknown {
    const rows = this.db.prepare(`PRAGMA ${pragma}`).all();
    if (!options?.simple) return rows;
    const first = rows[0] as Record<string, unknown> | undefined;
    return first === undefined ? undefined : Object.values(first)[0];
  }

  get inTransaction(): boolean {
    return this.db.isTransaction;
  }

  /**
   * `better-sqlite3`'s `transaction()`: BEGIN/COMMIT at top level, and a
   * SAVEPOINT/RELEASE when a transaction is already open, with ROLLBACK (or
   * ROLLBACK TO + RELEASE) when the function throws.
   */
  transaction<T>(fn: () => T): () => T {
    return () => {
      const nested = this.db.isTransaction;
      this.db.exec(nested ? 'SAVEPOINT "_bs3."' : 'BEGIN');
      try {
        const result = fn();
        this.db.exec(nested ? 'RELEASE "_bs3."' : 'COMMIT');
        return result;
      } catch (error) {
        if (this.db.isTransaction) {
          if (nested) {
            this.db.exec('ROLLBACK TO "_bs3."');
            this.db.exec('RELEASE "_bs3."');
          } else {
            this.db.exec('ROLLBACK');
          }
        }
        throw error;
      }
    };
  }
}
