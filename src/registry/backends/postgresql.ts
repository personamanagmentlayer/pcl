/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * PostgreSQL Backend Implementation (Phase 1.2B)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * PostgreSQL registry backend over a `pg` connection pool (an optional peer
 * dependency).
 *
 * **What it implements.** The whole `IBackend` contract: CRUD, queries
 * (filters, sorting, pagination) and versions, every value bound as a
 * parameter. Provenance (signatures, approvals) and `custom` filters are
 * refused rather than dropped. It does not search: no `search()` method
 * exists here.
 *
 * **Transactions.** `beginTransaction()` checks one client out of the pool and
 * sends `BEGIN` on it. Until that transaction commits or rolls back, every
 * operation of this backend runs on that client — one at a time, in the order
 * they were issued — so a rollback undoes them; `create` and `update`, which
 * are atomic on their own, run inside it under a `SAVEPOINT`, so one that fails
 * leaves the transaction usable. With no transaction open, operations run on
 * the pool. One transaction at a time: a second `beginTransaction` is refused.
 * A transaction in which an operation failed is never reported committed: the
 * server answers such a `COMMIT` with `ROLLBACK`, and the commit says so.
 * `disconnect()` rolls an open transaction back before closing the pool.
 *
 * **Its schema.** Applied by hand: `scripts/migrations/postgresql/
 * 001_initial_schema.sql`, then `003_object_access.sql`,
 * `005_artifact_stars.sql`, `007_accounts_and_yank.sql` and
 * `009_artifact_files.sql`, which records schema version 9 in
 * `pcl_schema_version`. `connect()` reads that version and refuses any other —
 * a database 009 never reached fails there, by name, not at its first write.
 *
 * **Files (ADR-067 D12).** An artefact's and a version's files are a JSONB
 * column each (009), bound as JSON text and validated on every write and every
 * read; NULL — every row written before 009 — reads as no files.
 *
 * **Accounts and yanks (ADR-065).** Accounts and refresh sessions are tables
 * of their own; username and email uniqueness is decided by the unique
 * indexes `accounts_username_key` / `accounts_email_key` (on `lower(...)`),
 * and a violation is mapped to the field by constraint name. `takeSession` is
 * one `DELETE … RETURNING`, so two concurrent calls cannot both spend one
 * session. A version's yank is three columns; `QueryFilter.yanked` is a WHERE
 * clause over `versions`, applied before `LIMIT`.
 *
 * **Object access (ADR-059).** An artefact's owner is a column, its editors and
 * viewers rows of `access_grants`; `QueryFilter.readableBy` is a WHERE clause,
 * applied before `LIMIT`. Versions are recorded by `RegistryManager` only: 003
 * drops the trigger that snapshotted the outgoing version on every change.
 *
 * **Errors.** A driver that is absent or fails to load answers its own code
 * (`OPTIONAL_DEPENDENCY_MISSING` / `_FAILED`); every error built from a caught
 * exception carries it as `cause`.
 *
 * **What is not verified.** None of this SQL has run against a PostgreSQL
 * server: `pg` is not installed on the development host and no server is
 * reachable from it. `tests/registry/backends/postgresql.test.ts` checks the
 * SQL text, the bound parameters and the row mapping against a mock pool;
 * `postgresql-transaction.test.ts` checks, against a pool whose clients record
 * what each one was sent, which connection every statement reaches.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/postgresql
 * @version 2.0.0
 */

import { accessListProblem } from '../access';
import {
  accountProblem,
  accountUpdateProblem,
  newVersionYankProblem,
  sessionProblem,
  versionYankProblem,
} from '../accounts';
import {
  artifactFilesColumn,
  artifactFilesUpdateProblem,
  storedArtifactFiles,
} from '../files';
import { provenanceRefusal } from '../provenance';
import {
  loadOptionalDependency,
  OptionalDependencyError,
} from '../optional-dependency';
import { compareVersionsDesc } from '../version/order';
import { randomUUID } from 'node:crypto';
import type { PCLError, Result } from '../../types';
import { Err, Ok } from '../../types';
import type {
  AccessKind,
  Account,
  AccountLookup,
  AccountUpdate,
  Artifact,
  ArtifactAccess,
  ArtifactStats,
  ArtifactType,
  ArtifactUpdate,
  IBackend,
  NewAccount,
  NewArtifact,
  NewVersion,
  Query,
  QueryFilter,
  QuerySort,
  Session,
  SessionBounds,
  StarState,
  Transaction,
  Version,
  VersionYank,
} from '../interfaces';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * PostgreSQL connection configuration
 */
export interface PostgreSQLConfig {
  /** Database host */
  host: string;
  /** Database port */
  port: number;
  /** Database name */
  database: string;
  /** Database user */
  user: string;
  /** Database password */
  password: string;
  /** Maximum number of connections in pool */
  max?: number;
  /** Connection timeout (ms) */
  connectionTimeoutMillis?: number;
  /** Idle timeout (ms) */
  idleTimeoutMillis?: number;
  /** SSL configuration */
  ssl?: boolean | object;
}

/**
 * Database row representation of Artifact
 */
interface ArtifactRow {
  id: string;
  type: string;
  name: string;
  slug: string | null;
  description: string | null;
  version: string;
  author: string | null;
  author_email: string | null;
  organization: string | null;
  license: string | null;
  repository: string | null;
  homepage: string | null;
  custom: object;
  source: string;
  downloads: number;
  stars: number;
  views: number;
  last_accessed: Date | null;
  created_at: Date;
  updated_at: Date;
  published: boolean;
  deleted: boolean;
  tags?: string[];
  skills?: string[];
  keywords?: string[];
  access_owner?: string | null;
  editors?: string[] | null;
  viewers?: string[] | null;
  /** JSONB, parsed by the driver; null or absent for none (009). */
  files?: unknown;
}

/**
 * Database row representation of a Version
 */
interface VersionRow {
  artifact_id: string;
  version: string;
  source: string;
  changelog: string | null;
  created_at: Date;
  published: boolean;
  yanked?: boolean | null;
  yank_reason?: string | null;
  yanked_at?: Date | null;
  /** JSONB, parsed by the driver; null for none (009). */
  files?: unknown;
}

/** The columns every version read selects. */
const VERSION_COLUMNS =
  'artifact_id, version, source, changelog, created_at, published, yanked, yank_reason, yanked_at, files';

/** Database row representation of an Account. */
interface AccountRow {
  id: string;
  username: string;
  email: string;
  password_hash: string;
  full_name: string | null;
  roles: string[] | null;
  created_at: Date;
  updated_at: Date;
}

/** Database row representation of a Session. */
interface SessionRow {
  digest: string;
  account_id: string;
  expires_at: Date;
}

/** The columns every account read selects. */
const ACCOUNT_COLUMNS =
  'id, username, email, password_hash, full_name, roles, created_at, updated_at';

/**
 * The account field a unique violation names, from the constraint the server
 * reports — never from the message text, which the server localises.
 */
const ACCOUNT_CONSTRAINTS: Readonly<
  Record<string, 'id' | 'username' | 'email'>
> = {
  accounts_pkey: 'id',
  accounts_username_key: 'username',
  accounts_email_key: 'email',
};

/** The constraint a driver error names, when it names one. */
function constraintOf(error: unknown): string | undefined {
  const constraint = (error as { constraint?: unknown } | null)?.constraint;
  return typeof constraint === 'string' ? constraint : undefined;
}

/**
 * The columns a sort may name, keyed by the contract's field.
 *
 * A closed map rather than interpolation: the field reaches SQL text, so only
 * these six spellings can ever get there. `name` compares under the `"C"`
 * collation — code-point order, the order the SQLite backend's BINARY collation
 * and the JSON-file backend's `<` give — rather than under the database's
 * locale, which would make the order depend on how the server was initialised.
 */
const SORT_COLUMNS: Readonly<Record<QuerySort['field'], string>> = {
  name: 'a.name COLLATE "C"',
  createdAt: 'a.created_at',
  updatedAt: 'a.updated_at',
  downloads: 'a.downloads',
  stars: 'a.stars',
  views: 'a.views',
};

/**
 * Ties — and every row when no sort is named — break on creation time, then on
 * id: the schema has no insertion counter, and a reproducible order is owed
 * even between two rows written in the same microsecond.
 */
const TIE_BREAK = 'a.created_at ASC, a.id ASC';

/** Metadata fields stored in a scalar column, and that column. */
const METADATA_COLUMNS = [
  ['name', 'name'],
  ['slug', 'slug'],
  ['description', 'description'],
  ['version', 'version'],
  ['author', 'author'],
  ['authorEmail', 'author_email'],
  ['organization', 'organization'],
  ['license', 'license'],
  ['repository', 'repository'],
  ['homepage', 'homepage'],
] as const;

/** The label tables, and their label column. */
const LABEL_TABLES = [
  ['tags', 'tag'],
  ['skills', 'skill'],
  ['keywords', 'keyword'],
] as const;

/**
 * One artefact with its aggregated labels — the row shape `rowToArtifact`
 * reads. Shared by `read` and `find` so both answer the same shape.
 */
const ARTIFACT_SELECT = `SELECT a.*,
          ARRAY_AGG(DISTINCT t.tag) FILTER (WHERE t.tag IS NOT NULL) AS tags,
          ARRAY_AGG(DISTINCT s.skill) FILTER (WHERE s.skill IS NOT NULL) AS skills,
          ARRAY_AGG(DISTINCT k.keyword) FILTER (WHERE k.keyword IS NOT NULL) AS keywords,
          (SELECT ARRAY_AGG(g.principal ORDER BY g.ord) FROM access_grants g WHERE g.artifact_id = a.id AND g.role = 'editor') AS editors,
          (SELECT ARRAY_AGG(g.principal ORDER BY g.ord) FROM access_grants g WHERE g.artifact_id = a.id AND g.role = 'viewer') AS viewers
        FROM artifacts a
        LEFT JOIN tags t ON a.id = t.artifact_id
        LEFT JOIN skills s ON a.id = s.artifact_id
        LEFT JOIN keywords k ON a.id = k.artifact_id`;

const NO_SPAN = {
  start: { line: 0, column: 0, offset: 0 },
  end: { line: 0, column: 0, offset: 0 },
};

function failure(
  code: PCLError['code'],
  message: string,
  cause?: unknown
): PCLError {
  return cause === undefined
    ? { code, message, span: NO_SPAN }
    : { code, message, span: NO_SPAN, cause: asError(cause) };
}

/**
 * The schema version migration 009 records in `pcl_schema_version` (003
 * recorded 3; 005 added `artifact_stars`, ADR-056, and recorded 5; 007 added
 * accounts, sessions and version yanks, ADR-065, and recorded 7; 009 adds the
 * files of artefacts and versions, ADR-067 D12), and the only one this
 * backend runs on: every statement below names its objects.
 */
const SCHEMA_VERSION = 9;

/** What to apply to a database at each earlier schema version. */
const NEXT_MIGRATIONS: Readonly<Record<number, string>> = {
  3: '005_artifact_stars.sql, then 007_accounts_and_yank.sql and 009_artifact_files.sql,',
  5: '007_accounts_and_yank.sql, then 009_artifact_files.sql,',
  7: '009_artifact_files.sql',
};

/** Refuses files no store keeps (ADR-067 D12), before anything is written. */
function filesRefusal(
  files: Parameters<typeof artifactFilesUpdateProblem>[0]
): PCLError | null {
  const problem = artifactFilesUpdateProblem(files);
  return problem === null
    ? null
    : {
        ...failure('VALIDATION_ERROR', `Invalid files: ${problem}`),
        details: { field: 'files' },
      };
}

/** Refuses an access list that cannot be enforced, before anything is written. */
function accessRefusal(access: ArtifactAccess | undefined): PCLError | null {
  if (access === undefined) return null;
  const problem = accessListProblem(access);
  return problem === null
    ? null
    : failure('VALIDATION_ERROR', `Invalid access list: ${problem}`);
}

/**
 * The access list a row carries, absent on an unowned artefact. Grants with no
 * owner are refused: this backend never writes them, and guessing an owner
 * would grant what nobody granted.
 */
function accessOf(row: ArtifactRow): { access?: ArtifactAccess } {
  const editors = row.editors ?? [];
  const viewers = row.viewers ?? [];
  if (row.access_owner === null || row.access_owner === undefined) {
    if (editors.length > 0 || viewers.length > 0) {
      throw new Error(
        'the artifact has access grants but no owner; refusing to read an access list nobody owns'
      );
    }
    return {};
  }
  return { access: { owner: row.access_owner, editors, viewers } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True when `id` can name a row of this schema.
 *
 * Identifiers are `UUID` columns: PostgreSQL rejects any other string with a
 * type error (`22P02`) instead of finding nothing, which made "is there an
 * artefact with this id" fail on a malformed id where every other backend
 * answers "no". A string that is not a UUID names no row, so the answer is
 * given without asking the server.
 */
function isUuid(id: string): boolean {
  return UUID.test(id);
}

/** The PostgreSQL SQLSTATE of a driver error, when there is one. */
/** A unique violation on a table's primary key (`<table>_pkey`), not on the slug. */
function isPrimaryKey(error: unknown): boolean {
  const constraint = (error as { constraint?: unknown } | null)?.constraint;
  return typeof constraint === 'string' && constraint.endsWith('_pkey');
}

function sqlState(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Refuses a query this backend cannot answer faithfully, before any SQL runs:
 * a `custom` filter it has no way to evaluate (ignoring it would report every
 * artefact as a match), a sort outside the contract, or pagination that is not
 * a pair of non-negative integers.
 */
function queryRefusal(
  query: Query,
  checks: { sort: boolean; pagination: boolean }
): PCLError | null {
  const custom = query.filter?.custom;
  if (custom !== undefined && Object.keys(custom).length > 0) {
    return failure(
      'NOT_IMPLEMENTED',
      'The PostgreSQL registry backend does not filter on custom metadata: ' +
        'ignoring the filter would report every artefact as a match.'
    );
  }

  if (checks.sort && query.sort !== undefined) {
    const { field, order } = query.sort;
    if (!Object.prototype.hasOwnProperty.call(SORT_COLUMNS, field)) {
      return failure(
        'VALIDATION_ERROR',
        `Cannot sort by "${String(field)}": expected one of ${Object.keys(SORT_COLUMNS).join(', ')}`
      );
    }
    if (order !== 'asc' && order !== 'desc') {
      return failure(
        'VALIDATION_ERROR',
        `Cannot sort in order "${String(order)}": expected asc or desc`
      );
    }
  }

  if (checks.pagination && query.pagination !== undefined) {
    const { offset, limit } = query.pagination;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 0
    ) {
      return failure(
        'VALIDATION_ERROR',
        `Invalid pagination (offset ${String(offset)}, limit ${String(limit)}): both must be non-negative integers`
      );
    }
  }

  return null;
}

/** Drops repeated labels, keeping first occurrences in order. */
function uniqueLabels(labels: readonly string[] | undefined): string[] {
  return labels ? [...new Set(labels)] : [];
}

/** What `pg` answers to a query: the rows, and the command tag it ran. */
interface QueryResult {
  rows: unknown[];
  rowCount: number;
  /**
   * The command tag (`pg`'s `Result.command`): `COMMIT` for a commit that
   * committed, `ROLLBACK` for one the server turned into a rollback because
   * the transaction had failed.
   */
  command?: string;
}

/** Anything a statement can be sent to: the pool, or one client of it. */
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
}

/**
 * PostgreSQL client interface (compatible with pg Pool)
 */
interface PostgreSQLClient extends Queryable {
  connect(): Promise<PostgreSQLConnection>;
  end(): Promise<void>;
}

/**
 * PostgreSQL connection interface
 */
interface PostgreSQLConnection extends Queryable {
  /** Returns the client to the pool; an error destroys it instead. */
  release(destroy?: Error): void;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              POSTGRESQL TRANSACTION
// ═══════════════════════════════════════════════════════════════════════════════

/** How a transaction ended, once it has. */
type TransactionEnd =
  | 'committed'
  | 'rolled back'
  | 'rolled back when the backend disconnected'
  | 'ended by a failed COMMIT or ROLLBACK';

/**
 * A transaction handle. It holds no connection: the backend owns the client
 * and the queue every operation passes through, and ends the transaction on
 * the handle's behalf.
 */
class PostgreSQLTransaction implements Transaction {
  public readonly id: string = randomUUID();
  /** Null while open. */
  public ended: TransactionEnd | null = null;

  constructor(
    private readonly end: (
      transaction: PostgreSQLTransaction,
      statement: 'COMMIT' | 'ROLLBACK'
    ) => Promise<Result<void>>
  ) {}

  commit(): Promise<Result<void>> {
    return this.finish('COMMIT');
  }

  rollback(): Promise<Result<void>> {
    return this.finish('ROLLBACK');
  }

  private async finish(
    statement: 'COMMIT' | 'ROLLBACK'
  ): Promise<Result<void>> {
    if (this.ended !== null) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Transaction ${this.id} already ${this.ended}`
        )
      );
    }
    return this.end(this, statement);
  }
}

/** The open transaction, and the client every operation runs on meanwhile. */
interface ActiveTransaction {
  readonly transaction: PostgreSQLTransaction;
  readonly client: PostgreSQLConnection;
  /**
   * Set when a statement failed inside the transaction and was not undone by
   * its savepoint. PostgreSQL then aborts the transaction, and a `COMMIT`
   * commits nothing: the commit is refused instead of reported done.
   */
  failed: boolean;
  /** Numbers the savepoints `create` and `update` take inside it. */
  savepoints: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              POSTGRESQL BACKEND
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * PostgreSQL registry backend (see the module header for what is and is not
 * verified).
 */
export class PostgreSQLBackend implements IBackend {
  private pool: PostgreSQLClient | null = null;
  private connected = false;

  /** The open transaction, or null: operations then run on the pool. */
  private active: ActiveTransaction | null = null;
  /** True between `beginTransaction`'s check and its `BEGIN` landing. */
  private beginning = false;
  /**
   * The tail of the queue operations take while a transaction is open: one
   * client runs one statement sequence at a time, and a savepoint must not
   * have another operation's statements land inside it.
   */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: PostgreSQLConfig) {}

  /** Runs `task` after every task queued before it, whatever they returned. */
  private serialise<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The pool, or a thrown error naming why there is none. */
  private requirePool(): PostgreSQLClient {
    if (!this.pool) throw new Error('Backend not connected');
    return this.pool;
  }

  /**
   * Runs `work` on the connection this backend currently uses: the open
   * transaction's client — queued behind every operation issued before it —
   * or the pool when no transaction is open.
   *
   * Which one is decided when the work runs, not when it is queued: an
   * operation queued behind a commit runs on the pool, never on a client
   * already returned to it.
   */
  private async run<T>(work: (db: Queryable) => Promise<T>): Promise<T> {
    if (!this.active) return work(this.requirePool());
    return this.serialise(async () => {
      const active = this.active;
      if (!active) return work(this.requirePool());
      try {
        return await work(active.client);
      } catch (error) {
        active.failed = true;
        throw error;
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CONNECTION
  // ═══════════════════════════════════════════════════════════════════════════

  async connect(): Promise<Result<void>> {
    if (this.connected && this.pool) {
      return Ok(undefined);
    }

    try {
      // `pg` is an optional peer dependency: this backend is only reachable
      // when the host installed it, so the import stays lazy.
      const { Pool } = await loadOptionalDependency(
        'pg',
        'The PostgreSQL registry backend',
        () => import('pg')
      );

      this.pool = new Pool({
        host: this.config.host,
        port: this.config.port,
        database: this.config.database,
        user: this.config.user,
        password: this.config.password,
        max: this.config.max || 20,
        connectionTimeoutMillis: this.config.connectionTimeoutMillis || 5000,
        idleTimeoutMillis: this.config.idleTimeoutMillis || 30000,
        ssl: this.config.ssl,
      }) as unknown as PostgreSQLClient;

      // The round trip that proves the connection also proves the schema:
      // every statement this backend sends names objects migration 003
      // creates, so a database without them fails here, by name, rather than
      // at the first write.
      const pool = this.pool;
      const refused = await this.schemaRefusal(pool);
      if (refused) {
        this.pool = null;
        try {
          await pool.end();
        } catch {
          // The refusal is the error reported; closing is its cleanup.
        }
        return Err(refused);
      }
      this.connected = true;

      return Ok(undefined);
    } catch (error) {
      const pool = this.pool;
      this.pool = null;
      if (pool) {
        try {
          await pool.end();
        } catch {
          // The connection failure is the error reported.
        }
      }
      if (error instanceof OptionalDependencyError) {
        return Err({
          code: error.code,
          message: error.message,
          span: NO_SPAN,
          cause: error,
        });
      }
      return Err(
        failure(
          'CONNECTION_ERROR',
          `Failed to connect to PostgreSQL: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Null when the database is at {@link SCHEMA_VERSION}; otherwise the
   * refusal, naming the migration to apply. A missing version table
   * (`42P01`) means 003 was never applied.
   */
  private async schemaRefusal(pool: Queryable): Promise<PCLError | null> {
    let result: QueryResult;
    try {
      result = await pool.query('SELECT version FROM pcl_schema_version');
    } catch (error) {
      if (sqlState(error) !== '42P01') throw error;
      return failure(
        'CONNECTION_ERROR',
        'The PostgreSQL registry schema is not migrated: apply ' +
          'scripts/migrations/postgresql/001_initial_schema.sql, then ' +
          '003_object_access.sql, 005_artifact_stars.sql, 007_accounts_and_yank.sql and 009_artifact_files.sql, to this database.',
        error
      );
    }
    const versions = (result.rows as { version?: unknown }[]).map((row) =>
      Number(row.version)
    );
    if (versions.length === 1 && versions[0] === SCHEMA_VERSION) return null;
    return failure(
      'CONNECTION_ERROR',
      versions.length === 1 && Number.isSafeInteger(versions[0])
        ? `The PostgreSQL registry schema is at version ${versions[0]}; this backend runs on version ${SCHEMA_VERSION} only.${NEXT_MIGRATIONS[versions[0]] !== undefined ? ` Apply scripts/migrations/postgresql/${NEXT_MIGRATIONS[versions[0]]} to this database.` : ''}`
        : `The PostgreSQL registry schema version cannot be read (pcl_schema_version holds ${versions.length} rows); this backend runs on version ${SCHEMA_VERSION} only.`
    );
  }

  async disconnect(): Promise<Result<void>> {
    if (!this.connected || !this.pool) {
      return Ok(undefined);
    }

    // An open transaction is rolled back, never committed implicitly, and its
    // client released: `pool.end()` waits for every checked-out client, so a
    // client left out would hang the disconnect.
    await this.abortOpenTransaction();

    try {
      await this.pool.end();
      this.pool = null;
      this.connected = false;
      return Ok(undefined);
    } catch (error) {
      return Err(
        failure(
          'CONNECTION_ERROR',
          `Failed to disconnect from PostgreSQL: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async create(artifact: NewArtifact): Promise<Result<Artifact>> {
    // Refused rather than dropped: this schema has explicit columns, so a
    // signature it does not know is a signature it discards — and an artefact
    // that reads as unsigned is worse than one that would not store (ADR-012
    // D6).
    const refusal =
      provenanceRefusal(artifact, 'PostgreSQL') ??
      accessRefusal(artifact.access) ??
      filesRefusal(artifact.files);
    if (refusal) return Err(refusal);

    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const id = artifact.id ?? randomUUID();
    try {
      const tags = uniqueLabels(artifact.metadata.tags);
      const skills = uniqueLabels(artifact.metadata.skills);
      const keywords = uniqueLabels(artifact.metadata.keywords);

      // One transaction: an artefact whose labels failed to insert must not be
      // left behind half-written.
      const row = await this.withTransaction(async (client) => {
        const inserted = await client.query(
          `INSERT INTO artifacts (
          id, type, name, slug, description, version, author, author_email,
          organization, license, repository, homepage, custom, source,
          downloads, stars, views, published, deleted, access_owner, files
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
        RETURNING *`,
          [
            id,
            artifact.type,
            artifact.metadata.name,
            artifact.metadata.slug || null,
            artifact.metadata.description || null,
            artifact.metadata.version,
            artifact.metadata.author || null,
            artifact.metadata.authorEmail || null,
            artifact.metadata.organization || null,
            artifact.metadata.license || null,
            artifact.metadata.repository || null,
            artifact.metadata.homepage || null,
            artifact.metadata.custom || {},
            artifact.source,
            artifact.stats.downloads,
            artifact.stats.stars,
            artifact.stats.views,
            artifact.published,
            artifact.deleted,
            artifact.access?.owner ?? null,
            // JSON text, not the array: `pg` would send an array as a
            // PostgreSQL array literal, not as JSON.
            artifactFilesColumn(artifact.files),
          ]
        );
        await this.insertLabels(client, id, { tags, skills, keywords });
        await this.insertGrants(client, id, artifact.access);
        return inserted.rows[0] as ArtifactRow;
      });

      // Labels in the shape `read` gives them: no skills or keywords reads as
      // absent, not as an empty list.
      return Ok(
        this.rowToArtifact(
          {
            ...row,
            access_owner: artifact.access?.owner ?? null,
            editors: artifact.access ? [...artifact.access.editors] : null,
            viewers: artifact.access ? [...artifact.access.viewers] : null,
          },
          tags,
          skills.length > 0 ? skills : undefined,
          keywords.length > 0 ? keywords : undefined
        )
      );
    } catch (error: unknown) {
      if (sqlState(error) === '23505') {
        return Err(
          failure(
            'DUPLICATE',
            isPrimaryKey(error)
              ? `Artifact with ID "${id}" already exists`
              : `Artifact with slug "${artifact.metadata.slug}" already exists`,
            error
          )
        );
      }

      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create artifact: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Writes an artefact's labels, every value bound.
   *
   * The labels used to be spliced into the SQL text as `('${id}', '${tag}')`,
   * so a tag containing a quote broke the insert and a crafted one ran its own
   * SQL. One `UNNEST` of a bound array per table replaces that.
   */
  private async insertLabels(
    client: Queryable,
    id: string,
    labels: { tags: string[]; skills: string[]; keywords: string[] }
  ): Promise<void> {
    for (const [table, column] of LABEL_TABLES) {
      const values = labels[table];
      if (values.length === 0) continue;
      await client.query(
        `INSERT INTO ${table} (artifact_id, ${column}) SELECT $1::uuid, UNNEST($2::text[])`,
        [id, values]
      );
    }
  }

  /**
   * Writes the editors and viewers of an access list, in order, every value
   * bound; the owner is a column of `artifacts`.
   */
  private async insertGrants(
    client: Queryable,
    id: string,
    access: ArtifactAccess | undefined
  ): Promise<void> {
    if (!access) return;
    for (const [role, principals] of [
      ['editor', access.editors],
      ['viewer', access.viewers],
    ] as const) {
      if (principals.length === 0) continue;
      await client.query(
        `INSERT INTO access_grants (artifact_id, principal, role)
        SELECT $1::uuid, u.p, $3 FROM UNNEST($2::text[]) WITH ORDINALITY AS u(p, n) ORDER BY u.n`,
        [id, [...principals], role]
      );
    }
  }

  /**
   * Runs `work` atomically.
   *
   * With a transaction open, inside it, under a SAVEPOINT on its client: the
   * work commits or rolls back with that transaction, and a failure undoes
   * only the work, leaving the transaction usable. A savepoint that cannot be
   * undone marks the transaction failed, so it can no longer report a commit.
   *
   * With none open, inside BEGIN/COMMIT on a client of its own.
   */
  private withTransaction<T>(
    work: (client: Queryable) => Promise<T>
  ): Promise<T> {
    if (!this.active) return this.ownTransaction(work);
    return this.serialise(async () => {
      const active = this.active;
      return active
        ? this.inSavepoint(active, work)
        : this.ownTransaction(work);
    });
  }

  private async inSavepoint<T>(
    active: ActiveTransaction,
    work: (client: Queryable) => Promise<T>
  ): Promise<T> {
    // A name built from a counter, never from input.
    const name = `pcl_savepoint_${++active.savepoints}`;
    try {
      await active.client.query(`SAVEPOINT ${name}`);
    } catch (error) {
      active.failed = true;
      throw error;
    }

    try {
      const result = await work(active.client);
      await active.client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      try {
        await active.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
        await active.client.query(`RELEASE SAVEPOINT ${name}`);
      } catch {
        // The work's error is the one reported; this one decides only that
        // the transaction can no longer commit.
        active.failed = true;
      }
      throw error;
    }
  }

  /**
   * BEGIN/COMMIT on one pooled client, rolling back when `work` throws. A
   * client whose ROLLBACK also failed is destroyed rather than returned to the
   * pool in an unknown transaction state.
   */
  private async ownTransaction<T>(
    work: (client: Queryable) => Promise<T>
  ): Promise<T> {
    const client = await this.requirePool().connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        broken =
          rollbackError instanceof Error
            ? rollbackError
            : new Error(String(rollbackError));
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    if (!isUuid(id)) return Ok(null);

    try {
      const result = await this.run((db) =>
        db.query(
          `${ARTIFACT_SELECT}
        WHERE a.id = $1
        GROUP BY a.id`,
          [id]
        )
      );

      if (result.rows.length === 0) {
        return Ok(null);
      }

      const row = result.rows[0] as ArtifactRow;
      return Ok(this.rowToArtifact(row, row.tags, row.skills, row.keywords));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read artifact: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Merges an update into a stored artefact, field by field.
   *
   * Every field `ArtifactUpdate` can name is written — metadata, labels,
   * statistics, flags — because a field accepted and not stored is a field
   * silently dropped: this method used to write three of them and answer
   * success for the rest. Fields the update does not name keep their value;
   * labels it names replace the stored ones wholesale, as the memory backend's
   * object merge does. The row and its labels change in one transaction.
   */
  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    // Same reason as `create`: provenance this schema cannot hold is refused,
    // never discarded.
    const refusal =
      provenanceRefusal(updates, 'PostgreSQL') ??
      accessRefusal(updates.access) ??
      filesRefusal(updates.files);
    if (refusal) return Err(refusal);

    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    // The slug a restore would bring back to life, for a conflict message.
    let storedSlug: string | undefined;
    try {
      const existing = await this.read(id);
      if (!existing.ok) return Err(existing.error);
      if (!existing.value) {
        return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
      }
      storedSlug = existing.value.metadata.slug;

      const fields: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };

      if (updates.type !== undefined) set('type', updates.type);

      const metadata = updates.metadata;
      if (metadata) {
        for (const [key, column] of METADATA_COLUMNS) {
          const value = metadata[key];
          if (value !== undefined) set(column, value);
        }
        // Serialised here rather than left to the driver: `pg` would send a
        // JavaScript array as a PostgreSQL array literal, not as JSON.
        if (metadata.custom !== undefined) {
          set('custom', JSON.stringify(metadata.custom));
        }
      }

      if (updates.source !== undefined) set('source', updates.source);
      // Absent leaves the files, null removes them (ADR-067 D12).
      if (updates.files !== undefined) {
        set('files', artifactFilesColumn(updates.files));
      }
      if (updates.published !== undefined) set('published', updates.published);
      if (updates.deleted !== undefined) set('deleted', updates.deleted);
      if (updates.access !== undefined) {
        set('access_owner', updates.access.owner);
      }

      const stats = updates.stats;
      if (stats) {
        if (stats.downloads !== undefined) set('downloads', stats.downloads);
        if (stats.stars !== undefined) set('stars', stats.stars);
        if (stats.views !== undefined) set('views', stats.views);
        if (stats.lastAccessed !== undefined) {
          set('last_accessed', stats.lastAccessed);
        }
      }

      await this.withTransaction(async (client) => {
        // `updated_at` moves on every update, as it does on the memory
        // backend, including one that only replaces labels.
        values.push(id);
        await client.query(
          `UPDATE artifacts SET ${[...fields, 'updated_at = NOW()'].join(', ')} WHERE id = $${values.length}`,
          values
        );

        const replaced = {
          tags: metadata?.tags,
          skills: metadata?.skills,
          keywords: metadata?.keywords,
        };
        for (const [table] of LABEL_TABLES) {
          if (replaced[table] === undefined) continue;
          await client.query(`DELETE FROM ${table} WHERE artifact_id = $1`, [
            id,
          ]);
        }
        await this.insertLabels(client, id, {
          tags: uniqueLabels(replaced.tags),
          skills: uniqueLabels(replaced.skills),
          keywords: uniqueLabels(replaced.keywords),
        });

        if (updates.access !== undefined) {
          await client.query(
            'DELETE FROM access_grants WHERE artifact_id = $1',
            [id]
          );
          await this.insertGrants(client, id, updates.access);
        }
      });

      return this.read(id) as Promise<Result<Artifact>>;
    } catch (error: unknown) {
      if (sqlState(error) === '23505') {
        return Err(
          failure(
            'DUPLICATE',
            `Artifact with slug "${updates.metadata?.slug ?? storedSlug}" already exists`,
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to update artifact: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async delete(id: string): Promise<Result<boolean>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    // A string that is not a UUID names no row: nothing to delete.
    if (!isUuid(id)) return Ok(false);

    try {
      const result = await this.run((db) =>
        db.query(
          'UPDATE artifacts SET deleted = TRUE, updated_at = NOW() WHERE id = $1 AND deleted = FALSE',
          [id]
        )
      );

      return Ok(result.rowCount > 0);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete artifact: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    if (!isUuid(id)) {
      return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
    }
    // One statement: the increment happens in the database, so two
    // concurrent readers count two. The column is chosen from a closed set.
    const column = kind === 'view' ? 'views' : 'downloads';
    try {
      const result = await this.run((db) =>
        db.query(
          `UPDATE artifacts SET ${column} = ${column} + 1 WHERE id = $1 RETURNING downloads, stars, views, last_accessed`,
          [id]
        )
      );
      const row = result.rows[0] as
        | Pick<ArtifactRow, 'downloads' | 'stars' | 'views' | 'last_accessed'>
        | undefined;
      if (row === undefined) {
        return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
      }
      return Ok({
        downloads: Number(row.downloads),
        stars: Number(row.stars),
        views: Number(row.views),
        ...(row.last_accessed ? { lastAccessed: row.last_accessed } : {}),
      });
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count an access: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async setStar(
    id: string,
    principalId: string,
    starred: boolean
  ): Promise<Result<StarState>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    if (!isUuid(id)) {
      return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
    }
    try {
      // The relation and the denormalised count move in one transaction; the
      // row lock taken first serialises two principals starring at once.
      const total = await this.withTransaction(async (db) => {
        const locked = await db.query(
          'SELECT 1 FROM artifacts WHERE id = $1 FOR UPDATE',
          [id]
        );
        if (locked.rows.length === 0) return null;
        if (starred) {
          await db.query(
            'INSERT INTO artifact_stars (artifact_id, principal) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [id, principalId]
          );
        } else {
          await db.query(
            'DELETE FROM artifact_stars WHERE artifact_id = $1 AND principal = $2',
            [id, principalId]
          );
        }
        const counted = await db.query(
          'UPDATE artifacts SET stars = (SELECT COUNT(*) FROM artifact_stars WHERE artifact_id = $1) WHERE id = $1 RETURNING stars',
          [id]
        );
        return Number((counted.rows[0] as { stars: number }).stars);
      });
      if (total === null) {
        return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
      }
      return Ok({ starred, total });
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to record a star: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async purge(id: string): Promise<Result<boolean>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    // A string that is not a UUID names no row: nothing to purge.
    if (!isUuid(id)) return Ok(false);

    try {
      const result = await this.run((db) =>
        db.query('DELETE FROM artifacts WHERE id = $1', [id])
      );
      return Ok(result.rowCount > 0);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to purge artifact: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Artefacts matching a query, in a reproducible order.
   *
   * Filters follow the contract the memory and JSON-file backends answer:
   * `type` is one type or a union, `tags` and `skills` match when any listed
   * label is carried (an artefact with no skills matches no skills filter),
   * `author`, `organization`, `published` and `deleted` compare exactly.
   * Ties, and every row when no sort is named, break on {@link TIE_BREAK}.
   */
  async find(query: Query): Promise<Result<Artifact[]>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const refusal = queryRefusal(query, { sort: true, pagination: true });
    if (refusal) return Err(refusal);

    try {
      const where = this.whereClause(query.filter);
      const params = [...where.params];
      const order = query.sort
        ? `${SORT_COLUMNS[query.sort.field]} ${query.sort.order === 'desc' ? 'DESC' : 'ASC'}, ${TIE_BREAK}`
        : TIE_BREAK;

      let sql = `${ARTIFACT_SELECT}${where.sql}
        GROUP BY a.id
        ORDER BY ${order}`;
      if (query.pagination) {
        params.push(query.pagination.limit, query.pagination.offset);
        sql += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
      }

      const result = await this.run((db) => db.query(sql, params));
      return Ok(
        (result.rows as ArtifactRow[]).map((row) =>
          this.rowToArtifact(row, row.tags, row.skills, row.keywords)
        )
      );
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to query artifacts: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** The number of artefacts `find` returns for the same filter, unpaginated. */
  async count(query: Query): Promise<Result<number>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const refusal = queryRefusal(query, { sort: false, pagination: false });
    if (refusal) return Err(refusal);

    try {
      const where = this.whereClause(query.filter);
      const result = await this.run((db) =>
        db.query(
          `SELECT COUNT(*) AS n FROM artifacts a${where.sql}`,
          where.params
        )
      );
      // COUNT is a bigint, which `pg` returns as a string.
      const n = Number(
        (result.rows[0] as { n: string | number } | undefined)?.n
      );
      if (!Number.isSafeInteger(n)) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            'Failed to count artifacts: the server returned no usable count'
          )
        );
      }
      return Ok(n);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count artifacts: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** The first row of the same ordering `find` uses, or null. */
  async findOne(query: Query): Promise<Result<Artifact | null>> {
    const result = await this.find({
      ...query,
      pagination: { offset: 0, limit: 1 },
    });
    if (!result.ok) return Err(result.error);
    return Ok(result.value[0] ?? null);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Stores a version of an existing artefact.
   *
   * Refused with `NOT_FOUND` when the artefact does not exist — including a
   * foreign-key failure (`23503`) if it is purged between the check and the
   * insert — and with `DUPLICATE` (`23505`) when that version is stored.
   */
  async createVersion(version: NewVersion): Promise<Result<Version>> {
    const yankProblem = newVersionYankProblem(version);
    if (yankProblem) return Err(failure('VALIDATION_ERROR', yankProblem));
    const filesRefused = filesRefusal(version.files);
    if (filesRefused) return Err(filesRefused);
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const notFound = (cause?: unknown) =>
      Err(
        failure(
          'NOT_FOUND',
          `Artifact with ID "${version.artifactId}" not found`,
          cause
        )
      );
    if (!isUuid(version.artifactId)) return notFound();

    try {
      const exists = await this.run((db) =>
        db.query('SELECT 1 FROM artifacts WHERE id = $1', [version.artifactId])
      );
      if (exists.rows.length === 0) return notFound();

      const result = await this.run((db) =>
        db.query(
          `INSERT INTO versions (artifact_id, version, source, changelog, published, yanked, yank_reason, yanked_at, files)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING ${VERSION_COLUMNS}`,
          [
            version.artifactId,
            version.version,
            version.source,
            version.changelog ?? null,
            version.published,
            version.yanked === true,
            version.yanked === true ? (version.yankReason ?? null) : null,
            version.yanked === true ? version.yankedAt : null,
            artifactFilesColumn(version.files),
          ]
        )
      );

      const row = result.rows[0] as VersionRow | undefined;
      if (!row) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Version "${version.version}" of artifact "${version.artifactId}" was not returned by the insert`
          )
        );
      }
      return Ok(this.rowToVersion(row));
    } catch (error: unknown) {
      const state = sqlState(error);
      if (state === '23505') {
        return Err(
          failure(
            'DUPLICATE',
            `Version "${version.version}" already exists for artifact "${version.artifactId}"`,
            error
          )
        );
      }
      if (state === '23503') return notFound(error);
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create version: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Every version of an artefact, by descending semantic-version precedence.
   *
   * Precedence cannot be expressed in SQL, so rows are read in creation order
   * and sorted with the comparator the other backends use; versions it cannot
   * place keep that order, after every valid one.
   */
  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    if (!isUuid(artifactId)) return Ok([]);

    try {
      const result = await this.run((db) =>
        db.query(
          `SELECT ${VERSION_COLUMNS}
        FROM versions WHERE artifact_id = $1
        ORDER BY created_at ASC, id ASC`,
          [artifactId]
        )
      );
      const versions = (result.rows as VersionRow[]).map((row) =>
        this.rowToVersion(row)
      );
      versions.sort((a, b) => compareVersionsDesc(a.version, b.version));
      return Ok(versions);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list versions: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** One stored version, or null when the artefact has no such version. */
  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    if (!isUuid(artifactId)) return Ok(null);

    try {
      const result = await this.run((db) =>
        db.query(
          `SELECT ${VERSION_COLUMNS}
        FROM versions WHERE artifact_id = $1 AND version = $2`,
          [artifactId, version]
        )
      );
      const row = result.rows[0] as VersionRow | undefined;
      return Ok(row ? this.rowToVersion(row) : null);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read version: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Writes or withdraws the yank of a recorded version in one `UPDATE …
   * RETURNING`; nothing else about the version changes. `NOT_FOUND` when no
   * such version is recorded.
   */
  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const problem = versionYankProblem(yank);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const notFound = () =>
      Err(
        failure(
          'NOT_FOUND',
          `Version "${version}" of artifact "${artifactId}" not found`
        )
      );
    if (!isUuid(artifactId)) return notFound();

    try {
      const result = await this.run((db) =>
        db.query(
          `UPDATE versions SET yanked = $3, yank_reason = $4, yanked_at = $5
        WHERE artifact_id = $1 AND version = $2
        RETURNING ${VERSION_COLUMNS}`,
          [
            artifactId,
            version,
            yank !== null,
            yank?.reason ?? null,
            yank?.at ?? null,
          ]
        )
      );
      const row = result.rows[0] as VersionRow | undefined;
      return row ? Ok(this.rowToVersion(row)) : notFound();
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to yank version: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Stores a new account. Uniqueness — id, and username and email without
   * case — is decided by the table's primary key and its two unique indexes,
   * so two concurrent registrations of one name cannot both land; the
   * violated constraint names the field.
   */
  async createAccount(account: NewAccount): Promise<Result<Account>> {
    const problem = accountProblem(account);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    try {
      const result = await this.run((db) =>
        db.query(
          `INSERT INTO accounts (id, username, email, password_hash, full_name, roles)
        VALUES ($1, $2, $3, $4, $5, $6::text[])
        RETURNING ${ACCOUNT_COLUMNS}`,
          [
            account.id,
            account.username,
            account.email,
            account.passwordHash,
            account.fullName ?? null,
            [...account.roles],
          ]
        )
      );
      const row = result.rows[0] as AccountRow | undefined;
      if (!row) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Account "${account.id}" was not returned by the insert`
          )
        );
      }
      return Ok(this.rowToAccount(row));
    } catch (error: unknown) {
      if (sqlState(error) === '23505') {
        const constraint = constraintOf(error);
        const field =
          constraint !== undefined
            ? ACCOUNT_CONSTRAINTS[constraint]
            : undefined;
        if (field !== undefined) {
          return Err({
            ...failure(
              'DUPLICATE',
              `An account with this ${field} already exists`,
              error
            ),
            details: { field },
          });
        }
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create account: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async readAccount(id: string): Promise<Result<Account | null>> {
    return this.accountWhere('id = $1', id, 'read account');
  }

  /**
   * The account with that username or email. The key is lowercased here, as
   * every backend's `accountKey` does, and compared with `lower(column)` —
   * the expression the unique indexes are built on, so the lookup uses them.
   */
  async findAccount(lookup: AccountLookup): Promise<Result<Account | null>> {
    return 'username' in lookup
      ? this.accountWhere(
          'lower(username) = $1',
          lookup.username.toLowerCase(),
          'find account'
        )
      : this.accountWhere(
          'lower(email) = $1',
          lookup.email.toLowerCase(),
          'find account'
        );
  }

  /** Every account, oldest first; ties break on `id` in code-point order. */
  async listAccounts(): Promise<Result<Account[]>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const result = await this.run((db) =>
        db.query(
          `SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY created_at ASC, id COLLATE "C" ASC`,
          []
        )
      );
      return Ok(
        (result.rows as AccountRow[]).map((row) => this.rowToAccount(row))
      );
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list accounts: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** One account read by a fixed condition over one bound value. */
  private async accountWhere(
    condition: 'id = $1' | 'lower(username) = $1' | 'lower(email) = $1',
    value: string,
    what: string
  ): Promise<Result<Account | null>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const result = await this.run((db) =>
        db.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE ${condition}`, [
          value,
        ])
      );
      const row = result.rows[0] as AccountRow | undefined;
      return Ok(row ? this.rowToAccount(row) : null);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to ${what}: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async updateAccount(
    id: string,
    update: AccountUpdate
  ): Promise<Result<Account>> {
    const problem = accountUpdateProblem(update);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    if (update.passwordHash !== undefined) {
      values.push(update.passwordHash);
      fields.push(`password_hash = $${values.length}`);
    }
    values.push(id);

    try {
      const result = await this.run((db) =>
        db.query(
          `UPDATE accounts SET ${[...fields, 'updated_at = NOW()'].join(', ')}
        WHERE id = $${values.length}
        RETURNING ${ACCOUNT_COLUMNS}`,
          values
        )
      );
      const row = result.rows[0] as AccountRow | undefined;
      if (!row) {
        return Err(failure('NOT_FOUND', `Account "${id}" not found`));
      }
      return Ok(this.rowToAccount(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to update account: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** Erases an account; its sessions go with it (ON DELETE CASCADE). */
  async deleteAccount(id: string): Promise<Result<boolean>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const result = await this.run((db) =>
        db.query('DELETE FROM accounts WHERE id = $1', [id])
      );
      return Ok(result.rowCount > 0);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete account: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Stores a session and prunes the account's sessions in one transaction.
   * The account row is locked first, which serialises two sessions saved for
   * one account at once, so the bound holds. Pruning keeps the `keep` live
   * sessions expiring last, ties broken by digest in code-point order — the
   * order `sessionsToDrop` uses on the in-process backends.
   */
  async saveSession(
    session: Session,
    bounds: SessionBounds
  ): Promise<Result<void>> {
    const problem = sessionProblem(session, bounds);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const accountMissing = () =>
      Err(failure('NOT_FOUND', `Account "${session.accountId}" not found`));

    try {
      const stored = await this.withTransaction(async (db) => {
        const locked = await db.query(
          'SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE',
          [session.accountId]
        );
        if (locked.rows.length === 0) return false;
        await db.query(
          'INSERT INTO sessions (digest, account_id, expires_at) VALUES ($1, $2, $3)',
          [session.digest, session.accountId, session.expiresAt]
        );
        await db.query(
          `DELETE FROM sessions WHERE account_id = $1 AND (expires_at <= $2 OR digest NOT IN (
          SELECT digest FROM sessions WHERE account_id = $1 AND expires_at > $2
          ORDER BY expires_at DESC, digest COLLATE "C" ASC LIMIT $3))`,
          [session.accountId, bounds.now, bounds.keep]
        );
        return true;
      });
      return stored ? Ok(undefined) : accountMissing();
    } catch (error: unknown) {
      const state = sqlState(error);
      if (state === '23505') {
        return Err(
          failure(
            'DUPLICATE',
            'A session with this digest already exists',
            error
          )
        );
      }
      // The account erased between the lock and the insert cannot happen
      // under the lock; mapped anyway rather than reported as a fault.
      if (state === '23503') {
        return Err(
          failure(
            'NOT_FOUND',
            `Account "${session.accountId}" not found`,
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to save session: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Spends a session: one `DELETE … RETURNING`, so of two concurrent calls
   * with one digest only one receives the row. An expired session is removed
   * the same way and answered as null.
   */
  async takeSession(
    digest: string,
    now: Date
  ): Promise<Result<Session | null>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const result = await this.run((db) =>
        db.query(
          'DELETE FROM sessions WHERE digest = $1 RETURNING digest, account_id, expires_at',
          [digest]
        )
      );
      const row = result.rows[0] as SessionRow | undefined;
      if (!row) return Ok(null);
      const expiresAt = new Date(row.expires_at);
      if (expiresAt.getTime() <= now.getTime()) return Ok(null);
      return Ok({ digest: row.digest, accountId: row.account_id, expiresAt });
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to take session: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async deleteSessions(accountId: string): Promise<Result<number>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const result = await this.run((db) =>
        db.query('DELETE FROM sessions WHERE account_id = $1', [accountId])
      );
      return Ok(result.rowCount);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete sessions: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async beginTransaction(): Promise<Result<Transaction>> {
    if (!this.pool) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    // One transaction at a time: every operation runs on the open one's
    // client, so a second would have nothing of its own to run on.
    if (this.active || this.beginning) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          this.active
            ? `Transaction ${this.active.transaction.id} is already open on this backend; commit or roll it back first`
            : 'A transaction is already being opened on this backend'
        )
      );
    }

    this.beginning = true;
    let client: PostgreSQLConnection | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const transaction = new PostgreSQLTransaction((tx, statement) =>
        this.endTransaction(tx, statement)
      );
      this.active = { transaction, client, failed: false, savepoints: 0 };
      return Ok(transaction);
    } catch (error: unknown) {
      // A client whose BEGIN failed is in an unknown state: destroyed, never
      // returned to the pool.
      client?.release(asError(error));
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Failed to begin transaction: ${messageOf(error)}`,
          error
        )
      );
    } finally {
      this.beginning = false;
    }
  }

  /**
   * Ends `transaction` with `statement`, after every operation queued inside
   * it, and returns its client to the pool — destroyed if the statement
   * failed, since the session's state is then unknown.
   */
  private endTransaction(
    transaction: PostgreSQLTransaction,
    statement: 'COMMIT' | 'ROLLBACK'
  ): Promise<Result<void>> {
    return this.serialise(async () => {
      const active = this.active;
      if (!active || active.transaction !== transaction) {
        // Ended meanwhile — by a disconnect, or by a call issued just before.
        return Err(
          failure(
            'TRANSACTION_ERROR',
            `Transaction ${transaction.id} already ${transaction.ended ?? 'ended'}`
          )
        );
      }
      this.active = null;

      const { client } = active;
      let broken: Error | undefined;
      try {
        if (statement === 'COMMIT' && active.failed) {
          await client.query('ROLLBACK');
          transaction.ended = 'rolled back';
          return Err(
            failure(
              'TRANSACTION_ERROR',
              `Transaction ${transaction.id} was not committed: an operation inside it failed, so it was rolled back`
            )
          );
        }

        const result = await client.query(statement);
        if (
          statement === 'COMMIT' &&
          result.command !== undefined &&
          result.command !== 'COMMIT'
        ) {
          // PostgreSQL answers COMMIT in an aborted transaction with a
          // ROLLBACK, not an error: nothing was committed.
          transaction.ended = 'rolled back';
          return Err(
            failure(
              'TRANSACTION_ERROR',
              `Transaction ${transaction.id} was not committed: the server rolled it back (${result.command})`
            )
          );
        }

        transaction.ended =
          statement === 'COMMIT' ? 'committed' : 'rolled back';
        return Ok(undefined);
      } catch (error: unknown) {
        broken = asError(error);
        transaction.ended = 'ended by a failed COMMIT or ROLLBACK';
        return Err(
          failure(
            'TRANSACTION_ERROR',
            `Failed to ${statement === 'COMMIT' ? 'commit' : 'roll back'} transaction ${transaction.id}: ${messageOf(error)}`,
            error
          )
        );
      } finally {
        client.release(broken);
      }
    });
  }

  /** Rolls back and releases the open transaction, if any. */
  private async abortOpenTransaction(): Promise<void> {
    if (!this.active) return;
    await this.serialise(async () => {
      const active = this.active;
      if (!active) return;
      this.active = null;
      active.transaction.ended = 'rolled back when the backend disconnected';

      let broken: Error | undefined;
      try {
        await active.client.query('ROLLBACK');
      } catch (error: unknown) {
        // Destroying the client ends its session, which rolls the
        // transaction back on the server.
        broken = asError(error);
      } finally {
        active.client.release(broken);
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              HELPER METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  private rowToArtifact(
    row: ArtifactRow,
    tags?: string[],
    skills?: string[],
    keywords?: string[]
  ): Artifact {
    const files = storedArtifactFiles(row.files);
    return {
      id: row.id,
      type: row.type as ArtifactType,
      metadata: {
        name: row.name,
        slug: row.slug || undefined,
        description: row.description || undefined,
        version: row.version,
        author: row.author || undefined,
        authorEmail: row.author_email || undefined,
        organization: row.organization || undefined,
        license: row.license || undefined,
        repository: row.repository || undefined,
        homepage: row.homepage || undefined,
        tags: tags?.filter(Boolean) || [],
        skills: skills?.filter(Boolean),
        keywords: keywords?.filter(Boolean),
        custom: row.custom as Record<string, unknown>,
      },
      source: row.source,
      ...(files !== undefined && { files }),
      stats: {
        downloads: Number(row.downloads),
        stars: Number(row.stars),
        views: Number(row.views),
        lastAccessed: row.last_accessed || undefined,
      },
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      published: row.published,
      deleted: row.deleted,
      ...accessOf(row),
    };
  }

  private rowToVersion(row: VersionRow): Version {
    const yanked = row.yanked === true;
    const files = storedArtifactFiles(row.files);
    return {
      artifactId: row.artifact_id,
      version: row.version,
      source: row.source,
      ...(files !== undefined && { files }),
      createdAt: new Date(row.created_at),
      ...(row.changelog != null ? { changelog: row.changelog } : {}),
      published: row.published === true,
      yanked,
      ...(yanked && row.yank_reason != null
        ? { yankReason: row.yank_reason }
        : {}),
      ...(yanked && row.yanked_at != null
        ? { yankedAt: new Date(row.yanked_at) }
        : {}),
    };
  }

  private rowToAccount(row: AccountRow): Account {
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      passwordHash: row.password_hash,
      ...(row.full_name != null ? { fullName: row.full_name } : {}),
      roles: [...(row.roles ?? [])],
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * The WHERE clause for a filter, with its bound parameters.
   *
   * Every value is bound — lists as one array parameter compared with `ANY` —
   * never interpolated. `type` is compared as text so a value outside the
   * `artifact_type` enum matches nothing instead of failing the query.
   */
  private whereClause(filter: QueryFilter | undefined): {
    sql: string;
    params: unknown[];
  } {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    if (filter) {
      if (filter.type) {
        const types = Array.isArray(filter.type) ? filter.type : [filter.type];
        conditions.push(
          types.length === 0
            ? 'FALSE'
            : `a.type::text = ANY(${bind(types)}::text[])`
        );
      }

      if (filter.tags && filter.tags.length > 0) {
        conditions.push(
          `EXISTS (SELECT 1 FROM tags ft WHERE ft.artifact_id = a.id AND ft.tag = ANY(${bind(filter.tags)}::text[]))`
        );
      }

      if (filter.skills && filter.skills.length > 0) {
        conditions.push(
          `EXISTS (SELECT 1 FROM skills fs WHERE fs.artifact_id = a.id AND fs.skill = ANY(${bind(filter.skills)}::text[]))`
        );
      }

      if (filter.author) {
        conditions.push(`a.author = ${bind(filter.author)}`);
      }

      if (filter.organization) {
        conditions.push(`a.organization = ${bind(filter.organization)}`);
      }

      if (filter.published !== undefined) {
        conditions.push(`a.published = ${bind(filter.published)}`);
      }

      if (filter.deleted !== undefined) {
        conditions.push(`a.deleted = ${bind(filter.deleted)}`);
      }

      // `isReadableBy` (../access): published and live, or named on the list.
      if (filter.readableBy !== undefined) {
        const principal = bind(filter.readableBy);
        conditions.push(
          `((a.published = TRUE AND a.deleted = FALSE) OR a.access_owner = ${principal} OR ` +
            `EXISTS (SELECT 1 FROM access_grants fg WHERE fg.artifact_id = a.id AND fg.principal = ${principal}))`
        );
      }

      // The head — `a.version` — is a recorded version that is yanked.
      if (filter.yanked !== undefined) {
        conditions.push(
          `${filter.yanked ? '' : 'NOT '}EXISTS (SELECT 1 FROM versions fv WHERE fv.artifact_id = a.id AND fv.version = a.version AND fv.yanked = TRUE)`
        );
      }
    }

    return {
      sql:
        conditions.length > 0
          ? `\n        WHERE ${conditions.join(' AND ')}`
          : '',
      params,
    };
  }
}
