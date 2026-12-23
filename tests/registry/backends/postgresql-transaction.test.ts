/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Which connection each PostgreSQL statement reaches during a transaction
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `beginTransaction()` used to check a client out of the pool and send BEGIN on
 * it while every other operation kept running on the pool: a rollback undid
 * nothing they wrote. The mock in `postgresql.test.ts` cannot see that — its
 * pool and its clients share one `query` mock.
 *
 * Here the pool and each client it hands out record their own statements, and a
 * small in-memory model of PostgreSQL's transaction rules sits behind them:
 * autocommit on the pool; BEGIN / COMMIT / ROLLBACK and savepoints on a client;
 * a failed statement aborting the transaction, after which COMMIT is answered
 * with the command tag ROLLBACK, as PostgreSQL does. It is a model, not a
 * server: it proves which connection each statement takes and what the backend
 * does with the answers, not that PostgreSQL accepts the SQL. No PostgreSQL
 * server is reachable from the development host.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import type { Artifact } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE MODEL SERVER
// ═══════════════════════════════════════════════════════════════════════════════

type Row = Record<string, unknown>;
type Write = { id: string; row: Row };

interface Result {
  rows: unknown[];
  rowCount: number;
  command: string;
}

class SqlError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
  }
}

/** Every statement sent, tagged with the connection that carried it. */
const log: { via: string; sql: string }[] = [];
/** Committed rows, by id. */
let committed: Map<string, Row>;
/** Statements the test wants to fail, matched on their text. */
let failWhen: ((sql: string) => boolean) | null;
/** Overrides the command tag a COMMIT reports. */
let commitTag: string | null;

function cmd(sql: string): string {
  return sql.trim().split(/\s+/)[0].toUpperCase();
}

/** The rows a connection sees: committed ones, then its own pending writes. */
function visible(pending: readonly Write[]): Map<string, Row> {
  const view = new Map(committed);
  for (const write of pending) view.set(write.id, write.row);
  return view;
}

/** Runs one data statement against `view`, returning the writes it makes. */
function execute(
  sql: string,
  params: unknown[] = [],
  view: Map<string, Row>
): { result: Result; writes: Write[] } {
  const text = sql.replace(/\s+/g, ' ').trim();
  const empty = (command: string): Result => ({
    rows: [],
    rowCount: 0,
    command,
  });

  if (text === 'SELECT version FROM pcl_schema_version') {
    return {
      // The schema migration 007 records (ADR-065).
      result: { rows: [{ version: 19 }], rowCount: 1, command: 'SELECT' },
      writes: [],
    };
  }

  if (text.startsWith('INSERT INTO artifacts')) {
    const [id, type, name, slug, , version] = params as string[];
    for (const row of view.values()) {
      if (slug !== null && row.slug === slug && row.deleted === false) {
        throw new SqlError('duplicate key value', '23505');
      }
    }
    const row: Row = {
      id,
      type,
      name,
      slug,
      description: null,
      version,
      author: null,
      author_email: null,
      organization: null,
      license: null,
      repository: null,
      homepage: null,
      custom: {},
      source: params[13],
      downloads: 0,
      stars: 0,
      views: 0,
      last_accessed: null,
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
      published: false,
      deleted: false,
    };
    return {
      result: { rows: [row], rowCount: 1, command: 'INSERT' },
      writes: [{ id, row }],
    };
  }

  if (/^INSERT INTO (tags|skills|keywords)/.test(text)) {
    return { result: empty('INSERT'), writes: [] };
  }

  // The search document (ADR-074): recomputed in the write's transaction;
  // the model keeps no tsvector, so it only acknowledges the statement.
  if (text.startsWith('UPDATE artifacts a SET search_document = CASE')) {
    return {
      result: {
        rows: [],
        rowCount: view.has(params[0] as string) ? 1 : 0,
        command: 'UPDATE',
      },
      writes: [],
    };
  }

  if (text.startsWith('UPDATE artifacts SET deleted = TRUE')) {
    const id = params[0] as string;
    const row = view.get(id);
    if (!row || row.deleted) return { result: empty('UPDATE'), writes: [] };
    return {
      result: { rows: [], rowCount: 1, command: 'UPDATE' },
      writes: [{ id, row: { ...row, deleted: true } }],
    };
  }

  if (text.startsWith('SELECT a.*') && text.includes('WHERE a.id = $1')) {
    const row = view.get(params[0] as string);
    return {
      result: row
        ? {
            rows: [{ ...row, tags: null, skills: null, keywords: null }],
            rowCount: 1,
            command: 'SELECT',
          }
        : empty('SELECT'),
      writes: [],
    };
  }

  throw new Error(`the model server does not know: ${text}`);
}

class ModelClient {
  readonly released: (Error | undefined)[] = [];
  private inTransaction = false;
  private aborted = false;
  private pending: Write[] = [];
  private savepoints: { name: string; mark: number }[] = [];

  constructor(readonly name: string) {}

  async query(sql: string, params?: unknown[]): Promise<Result> {
    log.push({ via: this.name, sql: sql.replace(/\s+/g, ' ').trim() });
    await Promise.resolve(); // answers arrive asynchronously, as on a socket
    const text = sql.trim().toUpperCase();

    if (text === 'BEGIN') {
      if (failWhen?.(sql)) throw new SqlError('BEGIN refused', '08006');
      this.inTransaction = true;
      return { rows: [], rowCount: 0, command: 'BEGIN' };
    }
    if (text === 'ROLLBACK') {
      if (failWhen?.(sql)) throw new SqlError('ROLLBACK refused', '08006');
      this.reset();
      return { rows: [], rowCount: 0, command: 'ROLLBACK' };
    }
    if (text === 'COMMIT') {
      if (failWhen?.(sql)) throw new SqlError('COMMIT refused', '08006');
      const tag = this.aborted ? 'ROLLBACK' : (commitTag ?? 'COMMIT');
      if (tag === 'COMMIT') {
        for (const write of this.pending) committed.set(write.id, write.row);
      }
      this.reset();
      return { rows: [], rowCount: 0, command: tag };
    }
    if (text.startsWith('ROLLBACK TO SAVEPOINT ')) {
      const name = text.slice('ROLLBACK TO SAVEPOINT '.length).toLowerCase();
      const savepoint = this.savepoints.find((s) => s.name === name);
      if (!savepoint) throw new SqlError(`no savepoint ${name}`, '3B001');
      this.pending.length = savepoint.mark;
      this.aborted = false;
      return { rows: [], rowCount: 0, command: 'ROLLBACK' };
    }

    if (this.aborted) {
      throw new SqlError('current transaction is aborted', '25P02');
    }

    try {
      if (text.startsWith('SAVEPOINT ')) {
        this.savepoints.push({
          name: text.slice('SAVEPOINT '.length).toLowerCase(),
          mark: this.pending.length,
        });
        return { rows: [], rowCount: 0, command: 'SAVEPOINT' };
      }
      if (text.startsWith('RELEASE SAVEPOINT ')) {
        const name = text.slice('RELEASE SAVEPOINT '.length).toLowerCase();
        const at = this.savepoints.findIndex((s) => s.name === name);
        if (at < 0) throw new SqlError(`no savepoint ${name}`, '3B001');
        this.savepoints.length = at;
        return { rows: [], rowCount: 0, command: 'RELEASE' };
      }
      if (failWhen?.(sql)) throw new SqlError('statement failed', 'XX000');

      const { result, writes } = execute(sql, params, visible(this.pending));
      if (this.inTransaction) this.pending.push(...writes);
      else for (const write of writes) committed.set(write.id, write.row);
      return result;
    } catch (error) {
      if (this.inTransaction) this.aborted = true;
      throw error;
    }
  }

  release(destroy?: Error): void {
    this.released.push(destroy);
  }

  private reset(): void {
    this.inTransaction = false;
    this.aborted = false;
    this.pending = [];
    this.savepoints = [];
  }
}

const clients: ModelClient[] = [];

const pool = {
  async query(sql: string, params?: unknown[]): Promise<Result> {
    log.push({ via: 'pool', sql: sql.replace(/\s+/g, ' ').trim() });
    await Promise.resolve();
    if (failWhen?.(sql)) throw new SqlError('statement failed', 'XX000');
    const { result, writes } = execute(sql, params, visible([]));
    for (const write of writes) committed.set(write.id, write.row);
    return result;
  },
  connect: vi.fn(async () => {
    const client = new ModelClient(`client#${clients.length + 1}`);
    clients.push(client);
    return client;
  }),
  end: vi.fn(async () => undefined),
};

vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return pool;
  }),
}));

// ═══════════════════════════════════════════════════════════════════════════════
//                              FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

function artifact(slug: string): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name: slug, slug, version: '1.0.0', tags: ['t'] },
    source: `persona ${slug} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

/** The connections that carried the statements logged since `from`. */
function carriers(from: number): string[] {
  return [...new Set(log.slice(from).map((entry) => entry.via))];
}

describe('PostgreSQLBackend transactions run every operation on their client', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    log.length = 0;
    clients.length = 0;
    committed = new Map();
    failWhen = null;
    commitTag = null;
    pool.connect.mockClear();
    pool.end.mockClear();

    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'registry',
      user: 'registry',
      password: 'unused',
    });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
  });

  async function create(slug: string): Promise<Artifact> {
    const created = await backend.create(artifact(slug));
    if (!created.ok) throw new Error(created.error.message);
    return created.value;
  }

  async function begin() {
    const tx = await backend.beginTransaction();
    if (!tx.ok) throw new Error(tx.error.message);
    return tx.value;
  }

  it('a rollback undoes the creates and deletes issued inside the transaction', async () => {
    // Outside any transaction, a create takes a client of its own (client#1).
    const before = await create('before');
    expect(clients).toHaveLength(1);

    const tx = await begin();
    const txClient = clients[1];
    expect(txClient.name).toBe('client#2');
    const mark = log.length;
    const inside = await create('inside');
    const deleted = await backend.delete(before.id);
    expect(deleted.ok && deleted.value).toBe(true);

    // Inside the transaction, everything went to its client — none to the
    // pool, none to a client of its own.
    expect(carriers(mark)).toEqual(['client#2']);
    expect(clients).toHaveLength(2);
    // The transaction's own reads see its writes.
    const seen = await backend.read(inside.id);
    expect(seen.ok && seen.value?.metadata.slug).toBe('inside');

    expect((await tx.rollback()).ok).toBe(true);

    const gone = await backend.read(inside.id);
    expect(gone.ok && gone.value).toBeNull();
    const restored = await backend.read(before.id);
    expect(restored.ok && restored.value?.deleted).toBe(false);
    expect(txClient.released).toEqual([undefined]);
  });

  it('a commit keeps them, and later operations run on the pool again', async () => {
    const tx = await begin();
    const inside = await create('inside');
    expect((await tx.commit()).ok).toBe(true);
    expect(clients[0].released).toEqual([undefined]);

    const mark = log.length;
    const read = await backend.read(inside.id);
    expect(read.ok && read.value?.metadata.slug).toBe('inside');
    expect(carriers(mark)).toEqual(['pool']);
  });

  it('creates under a savepoint, so a duplicate leaves the transaction usable', async () => {
    const tx = await begin();
    const kept = await create('kept');

    const clash = await backend.create(artifact('kept'));
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.error.code).toBe('DUPLICATE');

    const sent = log.map((entry) => entry.sql);
    expect(sent).toContain('SAVEPOINT pcl_savepoint_1');
    expect(sent).toContain('RELEASE SAVEPOINT pcl_savepoint_1');
    expect(sent).toContain('ROLLBACK TO SAVEPOINT pcl_savepoint_2');

    expect((await tx.commit()).ok).toBe(true);
    const read = await backend.read(kept.id);
    expect(read.ok && read.value?.metadata.slug).toBe('kept');
  });

  it('refuses to report a commit after an operation inside failed', async () => {
    const tx = await begin();
    const inside = await create('inside');

    failWhen = (sql) => sql.startsWith('UPDATE artifacts SET deleted');
    const deleted = await backend.delete(inside.id);
    expect(deleted.ok).toBe(false);
    failWhen = null;

    const committedResult = await tx.commit();
    expect(committedResult.ok).toBe(false);
    if (!committedResult.ok) {
      expect(committedResult.error.code).toBe('TRANSACTION_ERROR');
      expect(committedResult.error.message).toContain('not committed');
    }
    // Nothing of the transaction reached the committed state.
    expect(committed.size).toBe(0);
    expect(log.at(-1)).toEqual({ via: 'client#1', sql: 'ROLLBACK' });
    expect(clients[0].released).toEqual([undefined]);

    const again = await tx.commit();
    expect(again.ok).toBe(false);
  });

  it('reads the COMMIT command tag: a ROLLBACK answer is not a commit', async () => {
    const tx = await begin();
    await create('inside');
    commitTag = 'ROLLBACK';

    const result = await tx.commit();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('rolled it back');
  });

  it('refuses a second transaction while one is open, including a concurrent one', async () => {
    const [a, b] = await Promise.all([
      backend.beginTransaction(),
      backend.beginTransaction(),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(pool.connect).toHaveBeenCalledTimes(1);

    const third = await backend.beginTransaction();
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error.code).toBe('TRANSACTION_ERROR');

    const open = a.ok ? a.value : b.ok ? b.value : null;
    expect((await open!.rollback()).ok).toBe(true);
    expect((await backend.beginTransaction()).ok).toBe(true);
  });

  it('serialises concurrent operations inside the transaction', async () => {
    const tx = await begin();
    const mark = log.length;
    await Promise.all([create('one'), create('two'), create('three')]);

    // Each create's statements form one unbroken run between its SAVEPOINT
    // and its RELEASE: no other operation's statement lands inside it.
    const sent = log.slice(mark).map((entry) => entry.sql);
    let open: string | null = null;
    for (const sql of sent) {
      if (sql.startsWith('SAVEPOINT ')) {
        expect(open).toBeNull();
        open = sql.slice('SAVEPOINT '.length);
      } else if (sql.startsWith('RELEASE SAVEPOINT ')) {
        expect(sql.slice('RELEASE SAVEPOINT '.length)).toBe(open);
        open = null;
      } else {
        expect(open).not.toBeNull();
      }
    }
    expect((await tx.commit()).ok).toBe(true);
    expect(committed.size).toBe(3);
  });

  it('runs an operation queued behind the commit on the pool, not on the released client', async () => {
    const tx = await begin();
    const commit = tx.commit();
    const createdAfter = backend.create(artifact('after'));
    expect((await commit).ok).toBe(true);
    const created = await createdAfter;
    expect(created.ok).toBe(true);

    // The late create ran in a transaction of its own, on a second client.
    const afterCommit = log.findIndex((e) => e.sql === 'COMMIT');
    expect(log.slice(afterCommit + 1).some((e) => e.via === 'client#1')).toBe(
      false
    );
    expect(committed.size).toBe(1);
  });

  it('rolls an open transaction back on disconnect, and releases its client', async () => {
    const tx = await begin();
    await create('inside');

    const disconnected = await backend.disconnect();
    expect(disconnected.ok).toBe(true);
    expect(log.at(-1)).toEqual({ via: 'client#1', sql: 'ROLLBACK' });
    expect(clients[0].released).toEqual([undefined]);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(committed.size).toBe(0);

    const late = await tx.commit();
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.message).toContain('disconnected');
  });

  it('destroys a client whose BEGIN failed instead of returning it to the pool', async () => {
    failWhen = (sql) => sql === 'BEGIN';
    const tx = await backend.beginTransaction();
    expect(tx.ok).toBe(false);
    expect(clients[0].released).toHaveLength(1);
    expect(clients[0].released[0]).toBeInstanceOf(Error);

    // Nothing is left open: operations run on the pool, and a new
    // transaction can begin.
    failWhen = null;
    const mark = log.length;
    await backend.read('8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69');
    expect(carriers(mark)).toEqual(['pool']);
    expect((await backend.beginTransaction()).ok).toBe(true);
  });

  it('destroys the client when COMMIT itself fails', async () => {
    const tx = await begin();
    failWhen = (sql) => sql === 'COMMIT';
    const result = await tx.commit();
    expect(result.ok).toBe(false);
    expect(clients[0].released[0]).toBeInstanceOf(Error);
    const again = await tx.rollback();
    expect(again.ok).toBe(false);
  });
});
