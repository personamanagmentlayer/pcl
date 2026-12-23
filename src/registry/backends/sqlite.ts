/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * SQLite Backend Implementation (Phase 1.2B)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * File-based SQLite registry backend (`better-sqlite3`, an optional peer
 * dependency), WAL mode by default.
 *
 * **What it implements.** The whole `IBackend` contract: CRUD, queries
 * (filters, sorting, pagination) and versions, plus transactions on its single
 * connection — one open transaction at a time; a second `beginTransaction` is
 * refused. Provenance (signatures, approvals) and `custom` filters are refused
 * rather than dropped.
 *
 * **Full-text search (ADR-074 D3, migration 009).** Two FTS5 tables with their
 * own content, `artifact_search` (unicode61, ranked by bm25()) and
 * `artifact_search_trigram` (for `fuzzy`), hold one row per searchable
 * artefact — published and not deleted — written and removed in the same
 * transaction as the artefact, never by a trigger. A draft has no row, so no
 * bm25() statistic ever counts its words. The query is built by code from the
 * words `searchTerms` reads: each quoted, joined by AND, the last a prefix,
 * restricted to the searched columns by an FTS5 column filter built from the
 * closed list — never from input — and bound as a parameter. `connect()`
 * refuses an SQLite build without FTS5 or its trigram tokenizer.
 *
 * **Registry state (ADR-074).** `registry_state` holds the manager's state
 * documents, written by compare-and-set on a version.
 *
 * **Its schema.** `connect()` applies the shipped migrations
 * (`scripts/migrations/sqlite/001_initial_schema.sql`, `002_object_access.sql`,
 * `003_artifact_stars.sql`, `004_accounts_and_yank.sql`, `005_artifact_files.sql`,
 * `006_audit_trail.sql`, `007_organizations.sql`, `008_package_manifest.sql`,
 * `009_full_text.sql` then `010_artifact_reports.sql`, read from the package
 * at connect time, never copied into this file) from the database's
 * `PRAGMA user_version` up to version 10, in one IMMEDIATE transaction. A
 * database already at version 10 is
 * used as is; one at an earlier version
 * receives the migrations after it only. It refuses to connect — closing the database
 * — rather than run on a schema it did not create: a newer `user_version`, or
 * registry tables present with no version (a database migrated by hand,
 * possibly with the earlier migration whose FTS5 triggers failed every write).
 *
 * **Object access (ADR-059).** An artefact's owner is a column, its editors and
 * viewers rows of `access_grants`; `QueryFilter.readableBy` is a WHERE clause,
 * applied before `LIMIT`. Versions are recorded by `RegistryManager` only:
 * migration 002 drops the trigger that snapshotted the outgoing version on
 * every version change, which no other backend did.
 *
 * **Accounts, sessions and yanks (ADR-065).** Accounts and refresh sessions
 * are tables of the same database; username and email uniqueness, without
 * regard to case, is decided by UNIQUE columns holding the lowercased values,
 * and a session is spent with one `DELETE … RETURNING`. A version's yank is
 * three columns of `versions`; `QueryFilter.yanked` is a WHERE clause on the
 * head version, applied before `LIMIT`.
 *
 * **Files (ADR-067 D12).** An artefact's and a version's files are a JSON
 * column each (005), validated on every write and every read; NULL — every
 * row written before 005 — reads as no files.
 *
 * **Manifest (ADR-077).** An artefact's and a version's dependency manifest
 * are a JSON column each (008), validated on every write and every read; NULL
 * reads as no manifest — for a version recorded before 008, an unknown one.
 *
 * **Audit trail (ADR-075).** `audit_log` (rebuilt by 006): one row per
 * entry, `at` as ISO-8601 UTC text so retention is a range. On this single
 * connection an entry written while a host holds a transaction open shares
 * that transaction's fate — the change it records does too.
 *
 * **How it is verified.** On Node's built-in SQLite engine behind the
 * `better-sqlite3` API, migrated by this `connect()` from the shipped file
 * (`tests/registry/backends/contract.test.ts`, `sqlite-engine.test.ts`).
 * `better-sqlite3` itself is not installed on the development host.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/sqlite
 * @version 2.0.0
 */

import { accessListProblem } from '../access';
import { provenanceRefusal } from '../provenance';
import {
  loadOptionalDependency,
  OptionalDependencyError,
} from '../optional-dependency';
import { compareVersionsDesc } from '../version/order';
import {
  auditEntryFrom,
  type AuditEntry,
  type AuditQuery,
  type AuditRetentionSweep,
} from '../audit';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  accountKey,
  accountProblem,
  accountUpdateProblem,
  newVersionYankProblem,
  sessionProblem,
  versionYankProblem,
} from '../accounts';
import {
  artifactFilesColumn,
  artifactFilesUpdateProblem,
  storedArtifactFilesJson,
} from '../files';
import {
  manifestColumn,
  manifestStoreProblem,
  recordedManifestColumn,
  storedManifestJson,
  storedRecordedManifestJson,
} from '../manifest';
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
  Organization,
  OrgClaim,
  RegistryStateKey,
  SearchCriteria,
  SearchResult,
  StoredRegistryState,
  ArtifactReport,
  NewReport,
  ReportQuery,
  ReportQuota,
  ReportResolution,
} from '../interfaces';
import {
  alreadyResolved,
  duplicateReport,
  newReportProblem,
  openReport,
  reportFrom,
  reportNotFound,
  reportQueryProblem,
  reportQuotaExceeded,
  reportResolutionRecordProblem,
} from '../reports';
import { orgMembersProblem, orgNameProblem } from '../scope';
import {
  DEFAULT_SEARCH_FIELDS,
  FIELD_WEIGHTS,
  isSearchable,
  searchTerms,
  type SearchField,
} from '../search/lexical';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * SQLite connection configuration
 */
export interface SQLiteConfig {
  /** Database file path (use ':memory:' for in-memory database) */
  filename: string;
  /** Enable WAL mode for better concurrency (default: true) */
  wal?: boolean;
  /** Timeout for busy handler in milliseconds (default: 5000) */
  timeout?: number;
  /** Enable verbose logging (default: false) */
  verbose?: boolean;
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
  custom: string; // JSON string
  source: string;
  downloads: number;
  stars: number;
  views: number;
  last_accessed: string | null;
  created_at: string;
  updated_at: string;
  published: number; // Boolean (0 or 1)
  deleted: number; // Boolean (0 or 1)
  tags?: string; // JSON array, insertion order (`artifacts_full`)
  skills?: string; // JSON array, insertion order
  keywords?: string; // JSON array, insertion order
  access_owner: string | null;
  editors?: string; // JSON array, insertion order (`artifacts_full`)
  viewers?: string; // JSON array, insertion order
  files: string | null; // JSON array of { path, text }, or none (005)
  manifest: string | null; // JSON object, or none (008)
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SCHEMA
// ═══════════════════════════════════════════════════════════════════════════════

/** The `user_version` the last shipped migration records. */
const SCHEMA_VERSION = 10;

/** The package whose root holds `scripts/migrations`. */
const PACKAGE_NAME = '@pcl/sdk';

/**
 * The shipped migrations, in order: the one at index `i` takes a database
 * from `user_version` `i` to `i + 1`.
 */
const MIGRATION_FILES = [
  join('scripts', 'migrations', 'sqlite', '001_initial_schema.sql'),
  join('scripts', 'migrations', 'sqlite', '002_object_access.sql'),
  join('scripts', 'migrations', 'sqlite', '003_artifact_stars.sql'),
  join('scripts', 'migrations', 'sqlite', '004_accounts_and_yank.sql'),
  join('scripts', 'migrations', 'sqlite', '005_artifact_files.sql'),
  join('scripts', 'migrations', 'sqlite', '006_audit_trail.sql'),
  join('scripts', 'migrations', 'sqlite', '007_organizations.sql'),
  join('scripts', 'migrations', 'sqlite', '008_package_manifest.sql'),
  join('scripts', 'migrations', 'sqlite', '009_full_text.sql'),
  join('scripts', 'migrations', 'sqlite', '010_artifact_reports.sql'),
] as const;

/** The columns of `artifact_reports`, in the order `ReportRow` reads them. */
const REPORT_COLUMNS =
  'id, artifact_id, version, reporter, reason, filed_at, status, resolved_by, resolved_at, resolution';

/** A row of `artifact_reports`. */
interface ReportRow {
  id: string;
  artifact_id: string;
  version: string | null;
  reporter: string | null;
  reason: string;
  filed_at: string;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution: string | null;
}

function rowToReport(row: ReportRow): ArtifactReport {
  return reportFrom({
    id: row.id,
    artifactId: row.artifact_id,
    version: row.version,
    reporterPrincipalId: row.reporter,
    reason: row.reason,
    filedAt: row.filed_at,
    status: row.status,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    resolution: row.resolution,
  });
}

/** The WHERE clause of a report query, its values bound, never inlined. */
function reportWhere(query: Omit<ReportQuery, 'offset' | 'limit'>): {
  where: string;
  params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.artifactId !== undefined) {
    clauses.push('artifact_id = ?');
    params.push(query.artifactId);
  }
  if (query.reporterPrincipalId !== undefined) {
    clauses.push('reporter = ?');
    params.push(query.reporterPrincipalId);
  }
  if (query.status !== undefined) {
    clauses.push('status = ?');
    params.push(query.status);
  }
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

/**
 * Every object the migration creates. Any of them present in a database with no
 * schema version means someone else created it, and `CREATE … IF NOT EXISTS`
 * would silently keep their definition.
 */
const SCHEMA_OBJECTS = [
  'artifacts',
  'versions',
  'tags',
  'skills',
  'keywords',
  'dependencies',
  'audit_log',
  'artifacts_full',
  'access_grants',
  'artifact_stars',
  'accounts',
  'sessions',
  'organizations',
  'artifact_search',
  'artifact_search_trigram',
  'registry_state',
  'artifact_reports',
];

/**
 * The FTS5 columns after `artifact_id`, in table order: the order bm25()
 * takes its weights in, and the only names a column filter is built from.
 */
const SEARCH_COLUMNS: readonly SearchField[] = [
  'name',
  'description',
  'tags',
  'skills',
  'keywords',
  'source',
];

/** bm25() weights in column order; `artifact_id` is unindexed and weighs 0. */
const BM25_WEIGHTS = [0, ...SEARCH_COLUMNS.map((field) => FIELD_WEIGHTS[field])]
  .map(String)
  .join(', ');

const REGISTRY_STATE_KEYS: readonly RegistryStateKey[] = [
  'search_index_stale',
  'search_index_missing',
];

/** Builds the FTS5 query for the words of a search, or refuses them. */
function ftsExpression(criteria: SearchCriteria): Result<{
  table: 'artifact_search' | 'artifact_search_trigram';
  match: string;
}> {
  const terms = searchTerms(criteria.query);
  if (!terms.ok) return terms;
  const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
  if (fields.length === 0 || !fields.every((f) => SEARCH_COLUMNS.includes(f))) {
    return Err(
      failure(
        'VALIDATION_ERROR',
        `Search fields are among ${SEARCH_COLUMNS.join(', ')}`
      )
    );
  }
  const quoted = (term: string) => `"${term.replace(/"/g, '""')}"`;
  if (criteria.fuzzy) {
    const short = terms.value.find((term) => [...term].length < 3);
    if (short !== undefined) {
      return Err(
        failure(
          'VALIDATION_ERROR',
          'A fuzzy search on SQLite matches words of at least 3 characters'
        )
      );
    }
    return Ok({
      table: 'artifact_search_trigram',
      match: `{${fields.join(' ')}} : (${terms.value.map(quoted).join(' AND ')})`,
    });
  }
  const words = terms.value.map((term, index) =>
    index === terms.value.length - 1 ? `${quoted(term)}*` : quoted(term)
  );
  return Ok({
    table: 'artifact_search',
    match: `{${fields.join(' ')}} : (${words.join(' AND ')})`,
  });
}

/**
 * The package root, found by walking up from this module to the
 * `package.json` named {@link PACKAGE_NAME}.
 *
 * Not a fixed number of `..`: the build splits code into chunks, so this module
 * lands at a depth under `dist/` that the source layout does not predict.
 */
function packageRoot(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  let dir = start;
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      let name: unknown;
      try {
        name = (
          JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }
        ).name;
      } catch {
        name = undefined;
      }
      if (name === PACKAGE_NAME) return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        `cannot find the ${PACKAGE_NAME} package root above ${start}, so the SQLite migrations cannot be read`
      );
    }
    dir = parent;
  }
}

/** One shipped migration, read from the package as published. */
async function readMigration(file: string): Promise<string> {
  const path = join(packageRoot(), file);
  try {
    return await readFile(path, 'utf8');
  } catch (error: unknown) {
    throw new Error(
      `cannot read the SQLite migration ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

/**
 * Reads a label list as the `artifacts_full` view writes it: a JSON array of
 * strings. Anything else is refused — a label list that cannot be read is not
 * an empty one.
 */
function parseLabels(
  value: string | null | undefined,
  column: string
): string[] {
  if (value === null || value === undefined) return [];
  const parsed: unknown = JSON.parse(value);
  if (
    !Array.isArray(parsed) ||
    !parsed.every((label) => typeof label === 'string')
  ) {
    throw new Error(`column "${column}" is not a JSON array of strings`);
  }
  return parsed as string[];
}

/**
 * The access list a row carries, as the spread `rowToArtifact` takes: absent
 * on an unowned artefact. Grants with no owner are refused — this backend
 * never writes them, so their presence means the rows were written by
 * something else, and guessing an owner would grant what nobody granted.
 */
function accessOf(row: ArtifactRow): { access?: ArtifactAccess } {
  const editors = parseLabels(row.editors, 'editors');
  const viewers = parseLabels(row.viewers, 'viewers');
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

/** A row of `organizations` (ADR-079). */
interface OrgRow {
  name: string;
  members: string; // JSON array
  created_at: string;
  updated_at: string;
}

/**
 * Database row representation of a Version
 */
interface VersionRow {
  artifact_id: string;
  version: string;
  source: string;
  changelog: string | null;
  created_at: string;
  published: number; // Boolean (0 or 1)
  yanked: number; // Boolean (0 or 1)
  yank_reason: string | null;
  yanked_at: string | null;
  files: string | null; // JSON array of { path, text }, or none (005)
  manifest: string | null; // JSON object, or none (008)
}

/** Database row representation of an Account (ADR-065). */
interface AccountRow {
  id: string;
  username: string;
  email: string;
  password_hash: string;
  full_name: string | null;
  roles: string; // JSON array
  created_at: string;
  updated_at: string;
}

/** Database row representation of a Session (ADR-065). */
interface SessionRow {
  digest: string;
  account_id: string;
  expires_at: string;
}

/**
 * The account column a UNIQUE violation names, as the field the contract
 * reports, or null when the violation is not an account uniqueness one.
 */
function accountConflictField(
  error: unknown
): 'id' | 'username' | 'email' | null {
  if (!(error instanceof Error)) return null;
  const message = error.message;
  if (message.includes('UNIQUE constraint failed: accounts.id')) return 'id';
  if (message.includes('UNIQUE constraint failed: accounts.username_key')) {
    return 'username';
  }
  if (message.includes('UNIQUE constraint failed: accounts.email_key')) {
    return 'email';
  }
  return null;
}

interface StateRow {
  key: string;
  value: string;
  version: number;
  updated_at: string;
}

function stateFromRow(row: StateRow): StoredRegistryState {
  return {
    key: row.key as RegistryStateKey,
    value: row.value,
    version: Number(row.version),
    updatedAt: new Date(row.updated_at),
  };
}

/**
 * The columns a sort may name, keyed by the contract's field.
 *
 * A closed map rather than interpolation: the field reaches SQL text, so only
 * these six spellings can ever get there, whatever a caller passes at runtime.
 * `name` orders by code point (SQLite's BINARY collation) — the order the
 * JSON-file backend's `<` comparison gives, and one that depends on no host
 * locale.
 */
const SORT_COLUMNS: Readonly<Record<QuerySort['field'], string>> = {
  name: 'a.name',
  createdAt: 'a.created_at',
  updatedAt: 'a.updated_at',
  downloads: 'a.downloads',
  stars: 'a.stars',
  views: 'a.views',
};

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

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Refuses an access list that cannot be enforced, before anything is written. */
function accessRefusal(access: ArtifactAccess | undefined): PCLError | null {
  if (access === undefined) return null;
  const problem = accessListProblem(access);
  return problem === null
    ? null
    : failure('VALIDATION_ERROR', `Invalid access list: ${problem}`);
}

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

/** Refuses a manifest no store keeps (ADR-077 D1), before anything is written. */
function manifestRefusal(manifest: unknown): PCLError | null {
  const problem = manifestStoreProblem(manifest);
  return problem === null
    ? null
    : {
        ...failure('VALIDATION_ERROR', `Invalid manifest: ${problem}`),
        details: { field: 'manifest' },
      };
}

/**
 * Refuses a query this backend cannot answer faithfully, before any SQL runs.
 *
 * - `filter.custom` has no column to compare against; ignoring it would return
 *   every artefact as though all of them matched, so it is refused instead.
 * - A sort field or order outside the contract cannot be ordered by.
 * - Pagination must be non-negative integers: SQLite reads a negative `LIMIT`
 *   as "no limit", which would turn a malformed page into the whole store.
 */
function queryRefusal(
  query: Query,
  checks: { sort: boolean; pagination: boolean }
): PCLError | null {
  const custom = query.filter?.custom;
  if (custom !== undefined && Object.keys(custom).length > 0) {
    return failure(
      'NOT_IMPLEMENTED',
      'The SQLite registry backend does not filter on custom metadata: ' +
        'it has no column to compare against, and ignoring the filter would ' +
        'report every artefact as a match.'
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

/**
 * True when a write was refused by the slug constraint.
 *
 * Matched on the constraint's columns, not on "UNIQUE constraint failed"
 * alone: every label table and `versions` carry a unique key too, and calling
 * one of those a slug conflict would name the wrong cause.
 */
function isIdConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes('UNIQUE constraint failed: artifacts.id')
  );
}

function isSlugConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes('UNIQUE constraint failed: artifacts.slug')
  );
}

/** Drops repeated labels, keeping first occurrences in order. */
function uniqueLabels(labels: readonly string[] | undefined): string[] {
  return labels ? [...new Set(labels)] : [];
}

/**
 * Reads a timestamp as SQLite stores it.
 *
 * `datetime('now')` writes UTC as `YYYY-MM-DD HH:MM:SS`, without a zone, and
 * `new Date()` reads that form as **local** time — so every timestamp came back
 * shifted by the host's offset. A full ISO string (what this backend writes for
 * `last_accessed`) is read as is.
 */
function parseTimestamp(value: string): Date {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
    ? new Date(`${value.replace(' ', 'T')}Z`)
    : new Date(value);
}

/**
 * SQLite database interface (compatible with better-sqlite3)
 */
interface SQLiteDatabase {
  prepare(sql: string): SQLiteStatement;
  exec(sql: string): void;
  close(): void;
  pragma(pragma: string, options?: { simple?: boolean }): unknown;
  transaction<T>(fn: () => T): () => T;
}

/**
 * SQLite statement interface
 */
interface SQLiteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  pluck(toggle?: boolean): this;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SQLITE TRANSACTION
// ═══════════════════════════════════════════════════════════════════════════════

class SQLiteTransaction implements Transaction {
  public readonly id: string;
  private committed = false;
  private rolledBack = false;

  constructor(
    private readonly db: SQLiteDatabase,
    private readonly rollbackFn: () => void
  ) {
    this.id = randomUUID();
  }

  async commit(): Promise<Result<void>> {
    if (this.committed) {
      return Err(
        failure('TRANSACTION_ERROR', `Transaction ${this.id} already committed`)
      );
    }

    if (this.rolledBack) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Transaction ${this.id} already rolled back`
        )
      );
    }

    try {
      this.db.exec('COMMIT');
      this.committed = true;
      return Ok(undefined);
    } catch (error: unknown) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Failed to commit transaction: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async rollback(): Promise<Result<void>> {
    if (this.committed) {
      return Err(
        failure('TRANSACTION_ERROR', `Transaction ${this.id} already committed`)
      );
    }

    if (this.rolledBack) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Transaction ${this.id} already rolled back`
        )
      );
    }

    try {
      this.rollbackFn();
      this.rolledBack = true;
      return Ok(undefined);
    } catch (error: unknown) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Failed to rollback transaction: ${messageOf(error)}`,
          error
        )
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SQLITE BACKEND
// ═══════════════════════════════════════════════════════════════════════════════

type SqliteDriver = new (
  filename: string,
  options?: { verbose?: (message?: unknown) => void; timeout?: number }
) => unknown;

/**
 * Loads the optional `better-sqlite3` driver. It is a peer dependency, so it is
 * absent from a plain install and has no types here; a host that reaches this
 * backend without it is told what to install rather than handed a bare
 * module-resolution error.
 */
function importSqliteDriver(): Promise<{ default: SqliteDriver }> {
  return loadOptionalDependency(
    'better-sqlite3',
    'The SQLite registry backend',
    // @ts-expect-error - optional peer dependency, resolved at runtime
    () => import('better-sqlite3') as Promise<{ default: SqliteDriver }>
  );
}

export class SQLiteBackend implements IBackend {
  private db: SQLiteDatabase | null = null;
  private connected = false;

  // Prepared statements (cached for performance)
  private stmts: {
    insertArtifact?: SQLiteStatement;
    insertTag?: SQLiteStatement;
    insertSkill?: SQLiteStatement;
    insertKeyword?: SQLiteStatement;
    insertGrant?: SQLiteStatement;
    selectArtifactById?: SQLiteStatement;
    selectArtifactExists?: SQLiteStatement;
    softDeleteArtifact?: SQLiteStatement;
    hardDeleteArtifact?: SQLiteStatement;
    insertVersion?: SQLiteStatement;
    selectVersion?: SQLiteStatement;
    selectVersions?: SQLiteStatement;
  } = {};

  constructor(private readonly config: SQLiteConfig) {}

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CONNECTION
  // ═══════════════════════════════════════════════════════════════════════════

  async connect(): Promise<Result<void>> {
    if (this.connected && this.db) {
      return Ok(undefined);
    }

    let db: SQLiteDatabase | null = null;
    try {
      // `better-sqlite3` is an optional peer dependency: this backend is only
      // reachable when the host installed it, so the import stays lazy.
      const driver = await importSqliteDriver();
      const Database = driver.default;

      db = new Database(this.config.filename, {
        verbose: this.config.verbose ? console.log : undefined,
        timeout: this.config.timeout || 5000,
      }) as unknown as SQLiteDatabase;

      // Enable WAL mode for better concurrency
      if (this.config.wal !== false) {
        db.pragma('journal_mode = WAL');
      }

      // Enable foreign keys
      db.pragma('foreign_keys = ON');

      // Set synchronous mode to NORMAL for better performance
      db.pragma('synchronous = NORMAL');

      // Search needs FTS5 and its trigram tokenizer (ADR-074 D3): a build
      // without them is refused here, by name, not at the first search.
      for (const [tokenizer, probe] of [
        ['FTS5', 'CREATE VIRTUAL TABLE temp.pcl_fts_probe USING fts5(x)'],
        [
          'FTS5 trigram tokenizer',
          "CREATE VIRTUAL TABLE temp.pcl_fts_probe USING fts5(x, tokenize = 'trigram')",
        ],
      ] as const) {
        try {
          db.exec(probe);
          db.exec('DROP TABLE temp.pcl_fts_probe');
        } catch (cause: unknown) {
          throw new Error(`this SQLite build has no ${tokenizer}`, { cause });
        }
      }

      // The schema before the statements: they are prepared against it.
      await this.applySchema(db);

      this.db = db;
      this.prepareStatements();

      this.connected = true;
      return Ok(undefined);
    } catch (error: unknown) {
      // A database this backend refused to use is closed, not left open on a
      // backend that reports itself disconnected.
      this.db = null;
      this.stmts = {};
      if (db) {
        try {
          db.close();
        } catch {
          // Closing is the cleanup of a failure already being reported; a
          // second error here would mask the cause.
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
          `Failed to connect to SQLite: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async disconnect(): Promise<Result<void>> {
    if (!this.connected || !this.db) {
      return Ok(undefined);
    }

    try {
      this.db.close();
      this.db = null;
      this.stmts = {};
      this.connected = false;
      return Ok(undefined);
    } catch (error: unknown) {
      return Err(
        failure(
          'CONNECTION_ERROR',
          `Failed to disconnect from SQLite: ${messageOf(error)}`,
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
      provenanceRefusal(artifact, 'SQLite') ??
      accessRefusal(artifact.access) ??
      filesRefusal(artifact.files) ??
      manifestRefusal(artifact.manifest);
    if (refusal) return Err(refusal);

    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const db = this.db;
    const id = artifact.id ?? randomUUID();
    try {
      // One transaction: an artefact whose labels failed to insert must not
      // be left behind half-written. Inside a caller's transaction
      // better-sqlite3 nests this as a savepoint.
      db.transaction(() => {
        this.insertArtifactRows(id, artifact);
        this.syncSearch(id);
      })();

      // Read back the created artifact
      return this.read(id) as Promise<Result<Artifact>>;
    } catch (error: unknown) {
      if (isIdConflict(error)) {
        return Err(
          failure('DUPLICATE', `Artifact with ID "${id}" already exists`, error)
        );
      }
      if (isSlugConflict(error)) {
        return Err(
          failure(
            'DUPLICATE',
            `Artifact with slug "${artifact.metadata.slug}" already exists`,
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

  /** Writes the editors and viewers of an access list; the owner is a column. */
  private insertGrants(id: string, access: ArtifactAccess | undefined): void {
    if (!access) return;
    for (const principal of access.editors) {
      this.stmts.insertGrant!.run(id, principal, 'editor');
    }
    for (const principal of access.viewers) {
      this.stmts.insertGrant!.run(id, principal, 'viewer');
    }
  }

  /** Inserts an artefact row and its labels; the caller owns the transaction. */
  private insertArtifactRows(
    id: string,
    artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
  ): void {
    this.stmts.insertArtifact!.run(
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
      JSON.stringify(artifact.metadata.custom || {}),
      artifact.source,
      artifact.stats.downloads,
      artifact.stats.stars,
      artifact.stats.views,
      artifact.published ? 1 : 0,
      artifact.deleted ? 1 : 0,
      artifact.access?.owner ?? null,
      artifactFilesColumn(artifact.files),
      manifestColumn(artifact.manifest)
    );
    this.insertGrants(id, artifact.access);

    // Repeated labels are collapsed: each label table is keyed by
    // (artifact_id, label), so a repeat would abort the insert with a
    // constraint error unrelated to anything the caller did wrong.
    for (const tag of uniqueLabels(artifact.metadata.tags)) {
      this.stmts.insertTag!.run(id, tag);
    }
    for (const skill of uniqueLabels(artifact.metadata.skills)) {
      this.stmts.insertSkill!.run(id, skill);
    }
    for (const keyword of uniqueLabels(artifact.metadata.keywords)) {
      this.stmts.insertKeyword!.run(id, keyword);
    }
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    try {
      const row = this.stmts.selectArtifactById!.get(id) as
        | ArtifactRow
        | undefined;

      if (!row) {
        return Ok(null);
      }

      return Ok(this.rowToArtifact(row));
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
   * silently dropped: this method used to write four of them and answer
   * success for the rest. Fields the update does not name keep their value.
   * Labels named by the update replace the stored ones wholesale, as the memory
   * backend's object merge does.
   */
  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    // Same reason as `create`: provenance this schema cannot hold is refused,
    // never discarded.
    const refusal =
      provenanceRefusal(updates, 'SQLite') ??
      accessRefusal(updates.access) ??
      filesRefusal(updates.files) ??
      manifestRefusal(updates.manifest);
    if (refusal) return Err(refusal);

    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;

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
        fields.push(`${column} = ?`);
        values.push(value);
      };

      if (updates.type !== undefined) set('type', updates.type);

      const metadata = updates.metadata;
      if (metadata) {
        for (const [key, column] of METADATA_COLUMNS) {
          const value = metadata[key];
          if (value !== undefined) set(column, value);
        }
        if (metadata.custom !== undefined) {
          set('custom', JSON.stringify(metadata.custom));
        }
      }

      if (updates.source !== undefined) set('source', updates.source);
      // Absent leaves the files, null removes them (ADR-067 D12).
      if (updates.files !== undefined) {
        set('files', artifactFilesColumn(updates.files));
      }
      // Absent leaves the manifest, null removes it (ADR-077 D1).
      if (updates.manifest !== undefined) {
        set('manifest', manifestColumn(updates.manifest));
      }
      if (updates.published !== undefined) {
        set('published', updates.published ? 1 : 0);
      }
      if (updates.deleted !== undefined) {
        set('deleted', updates.deleted ? 1 : 0);
      }
      if (updates.access !== undefined) {
        set('access_owner', updates.access.owner);
      }

      const stats = updates.stats;
      if (stats) {
        if (stats.downloads !== undefined) set('downloads', stats.downloads);
        if (stats.stars !== undefined) set('stars', stats.stars);
        if (stats.views !== undefined) set('views', stats.views);
        if (stats.lastAccessed !== undefined) {
          set('last_accessed', stats.lastAccessed.toISOString());
        }
      }

      db.transaction(() => {
        // `updated_at` moves on every update, as it does on the memory
        // backend, including one that only replaces labels.
        db.prepare(
          `UPDATE artifacts SET ${[...fields, "updated_at = datetime('now')"].join(', ')} WHERE id = ?`
        ).run(...values, id);

        if (metadata?.tags !== undefined) {
          db.prepare('DELETE FROM tags WHERE artifact_id = ?').run(id);
          for (const tag of uniqueLabels(metadata.tags)) {
            this.stmts.insertTag!.run(id, tag);
          }
        }
        if (metadata?.skills !== undefined) {
          db.prepare('DELETE FROM skills WHERE artifact_id = ?').run(id);
          for (const skill of uniqueLabels(metadata.skills)) {
            this.stmts.insertSkill!.run(id, skill);
          }
        }
        if (metadata?.keywords !== undefined) {
          db.prepare('DELETE FROM keywords WHERE artifact_id = ?').run(id);
          for (const keyword of uniqueLabels(metadata.keywords)) {
            this.stmts.insertKeyword!.run(id, keyword);
          }
        }
        if (updates.access !== undefined) {
          db.prepare('DELETE FROM access_grants WHERE artifact_id = ?').run(id);
          this.insertGrants(id, updates.access);
        }
        this.syncSearch(id);
      })();

      return this.read(id) as Promise<Result<Artifact>>;
    } catch (error: unknown) {
      if (isSlugConflict(error)) {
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const db = this.db;
    try {
      const changed = db.transaction((): number => {
        const result = this.stmts.softDeleteArtifact!.run(id);
        this.syncSearch(id);
        return result.changes;
      })();
      return Ok(changed > 0);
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    // One statement: the increment happens in the database, so two
    // concurrent readers count two. The column is chosen from a closed set.
    const column = kind === 'view' ? 'views' : 'downloads';
    try {
      const changed = this.db
        .prepare(`UPDATE artifacts SET ${column} = ${column} + 1 WHERE id = ?`)
        .run(id);
      if (changed.changes === 0) {
        return Err(failure('NOT_FOUND', `Artifact with ID "${id}" not found`));
      }
      const row = this.db
        .prepare(
          'SELECT downloads, stars, views, last_accessed FROM artifacts WHERE id = ?'
        )
        .get(id) as Pick<
        ArtifactRow,
        'downloads' | 'stars' | 'views' | 'last_accessed'
      >;
      return Ok({
        downloads: row.downloads,
        stars: row.stars,
        views: row.views,
        ...(row.last_accessed
          ? { lastAccessed: parseTimestamp(row.last_accessed) }
          : {}),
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;
    try {
      // The relation and the denormalised count move in one transaction.
      const total = db.transaction((): number | null => {
        const exists = db
          .prepare('SELECT 1 FROM artifacts WHERE id = ?')
          .get(id);
        if (exists === undefined) return null;
        if (starred) {
          db.prepare(
            'INSERT OR IGNORE INTO artifact_stars (artifact_id, principal) VALUES (?, ?)'
          ).run(id, principalId);
        } else {
          db.prepare(
            'DELETE FROM artifact_stars WHERE artifact_id = ? AND principal = ?'
          ).run(id, principalId);
        }
        const counted = db
          .prepare(
            'SELECT COUNT(*) AS total FROM artifact_stars WHERE artifact_id = ?'
          )
          .get(id) as { total: number };
        db.prepare('UPDATE artifacts SET stars = ? WHERE id = ?').run(
          counted.total,
          id
        );
        return counted.total;
      })();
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const db = this.db;
    try {
      // The search rows go with the artefact: FTS5 tables have no foreign key
      // to cascade from.
      const changed = db.transaction((): number => {
        this.removeSearchRows(id);
        return this.stmts.hardDeleteArtifact!.run(id).changes;
      })();
      return Ok(changed > 0);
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
   *
   * Ties — and every row when no sort is named — break on insertion order
   * (`rowid`), never on chance: two runs of the same query return the same
   * page. `created_at` cannot break them, SQLite stores it to the second.
   */
  async find(query: Query): Promise<Result<Artifact[]>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const refusal = queryRefusal(query, { sort: true, pagination: true });
    if (refusal) return Err(refusal);

    try {
      const where = this.whereClause(query.filter);
      const order = query.sort
        ? `${SORT_COLUMNS[query.sort.field]} ${query.sort.order === 'desc' ? 'DESC' : 'ASC'}, a.rowid ASC`
        : 'a.rowid ASC';

      // The view supplies the aggregated labels `read` returns; the join to
      // the base table supplies the `rowid` the view does not expose.
      let sql =
        'SELECT f.* FROM artifacts_full f JOIN artifacts a ON a.id = f.id' +
        `${where.sql} ORDER BY ${order}`;
      const params = [...where.params];

      if (query.pagination) {
        sql += ' LIMIT ? OFFSET ?';
        params.push(query.pagination.limit, query.pagination.offset);
      }

      const rows = this.db.prepare(sql).all(...params) as ArtifactRow[];
      return Ok(rows.map((row) => this.rowToArtifact(row)));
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    const refusal = queryRefusal(query, { sort: false, pagination: false });
    if (refusal) return Err(refusal);

    try {
      const where = this.whereClause(query.filter);
      const row = this.db
        .prepare(`SELECT COUNT(*) AS n FROM artifacts a${where.sql}`)
        .get(...where.params) as { n: number } | undefined;
      return Ok(Number(row?.n ?? 0));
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

  /**
   * Full-text search (ADR-074 D3): FTS5 over the searchable artefacts, the
   * whole filter in the same query before the page is cut, bm25() as the raw
   * score (negated: higher is better), `criteria.sort` first when given, then
   * score, then id.
   */
  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const refusal = queryRefusal(criteria, { sort: true, pagination: true });
    if (refusal) return Err(refusal);
    const expression = ftsExpression(criteria);
    if (!expression.ok) return expression;
    const { table, match } = expression.value;

    try {
      const where = this.whereClause(criteria.filter);
      const extra =
        where.sql === '' ? '' : ` AND ${where.sql.slice(' WHERE '.length)}`;
      const order = criteria.sort
        ? `${SORT_COLUMNS[criteria.sort.field]} ${criteria.sort.order === 'desc' ? 'DESC' : 'ASC'}, score DESC, a.id ASC`
        : 'score DESC, a.id ASC';
      let sql =
        `SELECT f.*, -bm25(${table}, ${BM25_WEIGHTS}) AS score ` +
        `FROM ${table} JOIN artifacts a ON a.id = ${table}.artifact_id ` +
        `JOIN artifacts_full f ON f.id = a.id ` +
        `WHERE ${table} MATCH ?${extra} ORDER BY ${order}`;
      const params: unknown[] = [match, ...where.params];
      if (criteria.pagination) {
        sql += ' LIMIT ? OFFSET ?';
        params.push(criteria.pagination.limit, criteria.pagination.offset);
      }
      const rows = this.db.prepare(sql).all(...params) as (ArtifactRow & {
        score: number;
      })[];
      return Ok(
        rows.map((row) => ({
          id: row.id,
          artifact: this.rowToArtifact(row),
          score: row.score,
          scoreKind: 'bm25' as const,
        }))
      );
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to search artifacts: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** How many artefacts `search` matches for the same criteria, unpaginated. */
  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const refusal = queryRefusal(criteria, { sort: false, pagination: false });
    if (refusal) return Err(refusal);
    const expression = ftsExpression(criteria);
    if (!expression.ok) return expression;
    const { table, match } = expression.value;

    try {
      const where = this.whereClause(criteria.filter);
      const extra =
        where.sql === '' ? '' : ` AND ${where.sql.slice(' WHERE '.length)}`;
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM ${table} JOIN artifacts a ON a.id = ${table}.artifact_id ` +
            `WHERE ${table} MATCH ?${extra}`
        )
        .get(match, ...where.params) as { n: number } | undefined;
      return Ok(Number(row?.n ?? 0));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count search matches: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              REGISTRY STATE
  // ═══════════════════════════════════════════════════════════════════════════

  async readRegistryState(
    key: RegistryStateKey
  ): Promise<Result<StoredRegistryState | null>> {
    if (!REGISTRY_STATE_KEYS.includes(key)) {
      return Err(failure('VALIDATION_ERROR', `Unknown registry state key`));
    }
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const row = this.db
        .prepare(
          'SELECT key, value, version, updated_at FROM registry_state WHERE key = ?'
        )
        .get(key) as StateRow | undefined;
      return Ok(row === undefined ? null : stateFromRow(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read the registry state: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /**
   * Compare-and-set: written only if the stored version is `expectedVersion`
   * (null: no entry). The read and the write share one transaction, so two
   * writers cannot both win.
   */
  async writeRegistryState(
    key: RegistryStateKey,
    value: string | null,
    expectedVersion: number | null
  ): Promise<Result<StoredRegistryState | null>> {
    if (!REGISTRY_STATE_KEYS.includes(key)) {
      return Err(failure('VALIDATION_ERROR', `Unknown registry state key`));
    }
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;
    try {
      const outcome = db.transaction(
        (): { conflict: true } | { conflict: false; row: StateRow | null } => {
          const current = db
            .prepare('SELECT version FROM registry_state WHERE key = ?')
            .get(key) as { version: number } | undefined;
          const currentVersion = current?.version ?? null;
          if (currentVersion !== expectedVersion) return { conflict: true };
          if (value === null) {
            db.prepare('DELETE FROM registry_state WHERE key = ?').run(key);
            return { conflict: false, row: null };
          }
          const next = (currentVersion ?? 0) + 1;
          const at = new Date().toISOString();
          db.prepare(
            'INSERT INTO registry_state (key, value, version, updated_at) VALUES (?, ?, ?, ?) ' +
              'ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = excluded.version, updated_at = excluded.updated_at'
          ).run(key, value, next, at);
          return {
            conflict: false,
            row: { key, value, version: next, updated_at: at },
          };
        }
      )();
      if (outcome.conflict) {
        return Err(
          failure(
            'STATE_CONFLICT',
            `The registry state "${key}" changed since it was read; nothing was written`
          )
        );
      }
      return Ok(outcome.row === null ? null : stateFromRow(outcome.row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write the registry state: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Stores a version of an existing artefact.
   *
   * Refused with `NOT_FOUND` when the artefact does not exist — the foreign
   * key would refuse it too, and it is mapped to the same answer in case the
   * artefact is purged between the check and the insert — and with `DUPLICATE`
   * when that version is already stored.
   */
  async createVersion(version: NewVersion): Promise<Result<Version>> {
    const yankProblem = newVersionYankProblem(version);
    if (yankProblem) return Err(failure('VALIDATION_ERROR', yankProblem));
    // A version's frozen signature is provenance this schema has no column
    // for: refused, never dropped (ADR-012 D6, ADR-081).
    const filesRefused =
      provenanceRefusal(version, 'SQLite') ??
      filesRefusal(version.files) ??
      manifestRefusal(version.manifest);
    if (filesRefused) return Err(filesRefused);
    if (!this.db) {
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

    try {
      if (!this.stmts.selectArtifactExists!.get(version.artifactId)) {
        return notFound();
      }

      const yanked = version.yanked === true;
      this.stmts.insertVersion!.run(
        randomUUID(),
        version.artifactId,
        version.version,
        version.source,
        version.changelog ?? null,
        version.published ? 1 : 0,
        yanked ? 1 : 0,
        yanked ? (version.yankReason ?? null) : null,
        yanked ? version.yankedAt!.toISOString() : null,
        artifactFilesColumn(version.files),
        recordedManifestColumn(version.manifest)
      );

      const row = this.stmts.selectVersion!.get(
        version.artifactId,
        version.version
      ) as VersionRow | undefined;
      if (!row) {
        // The insert reported success and the row is not there: answering
        // with the caller's input would claim a write nobody can read back.
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Version "${version.version}" of artifact "${version.artifactId}" was not readable after it was written`
          )
        );
      }
      return Ok(this.rowToVersion(row));
    } catch (error: unknown) {
      const message = messageOf(error);
      if (message.includes('UNIQUE constraint failed: versions.artifact_id')) {
        return Err(
          failure(
            'DUPLICATE',
            `Version "${version.version}" already exists for artifact "${version.artifactId}"`,
            error
          )
        );
      }
      if (message.includes('FOREIGN KEY constraint failed')) {
        return notFound(error);
      }
      return Err(
        failure('REGISTRY_ERROR', `Failed to create version: ${message}`, error)
      );
    }
  }

  /**
   * Every version of an artefact, by descending semantic-version precedence.
   *
   * Precedence cannot be expressed in SQL, so rows are read in insertion order
   * and sorted with the comparator the other backends use; versions it cannot
   * place keep that insertion order, after every valid one.
   */
  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    try {
      const rows = this.stmts.selectVersions!.all(artifactId) as VersionRow[];
      const versions = rows.map((row) => this.rowToVersion(row));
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    try {
      const row = this.stmts.selectVersion!.get(artifactId, version) as
        | VersionRow
        | undefined;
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
   * Writes or withdraws the yank of a recorded version (ADR-065), touching
   * none of its other columns, and answers it as stored after.
   */
  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const problem = versionYankProblem(yank);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const changed = this.db
        .prepare(
          'UPDATE versions SET yanked = ?, yank_reason = ?, yanked_at = ? WHERE artifact_id = ? AND version = ?'
        )
        .run(
          yank === null ? 0 : 1,
          yank === null ? null : (yank.reason ?? null),
          yank === null ? null : yank.at.toISOString(),
          artifactId,
          version
        );
      if (changed.changes === 0) {
        return Err(
          failure(
            'NOT_FOUND',
            `Version "${version}" of artifact "${artifactId}" not found`
          )
        );
      }
      const row = this.stmts.selectVersion!.get(artifactId, version) as
        | VersionRow
        | undefined;
      if (!row) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Version "${version}" of artifact "${artifactId}" was not readable after its yank was written`
          )
        );
      }
      return Ok(this.rowToVersion(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write a version yank: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═══════════════════════════════════════════════════════════════════════════

  async createAccount(account: NewAccount): Promise<Result<Account>> {
    const problem = accountProblem(account);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO accounts (id, username, username_key, email, email_key, password_hash, full_name, roles, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          account.id,
          account.username,
          accountKey(account.username),
          account.email,
          accountKey(account.email),
          account.passwordHash,
          account.fullName ?? null,
          JSON.stringify([...account.roles]),
          now,
          now
        );
    } catch (error: unknown) {
      const field = accountConflictField(error);
      if (field !== null) {
        return Err({
          ...failure(
            'DUPLICATE',
            `An account with this ${field} already exists`,
            error
          ),
          details: { field },
        });
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create account: ${messageOf(error)}`,
          error
        )
      );
    }
    const created = await this.readAccount(account.id);
    if (!created.ok) return created;
    if (created.value === null) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          'The account was not readable after it was written'
        )
      );
    }
    return Ok(created.value);
  }

  async readAccount(id: string): Promise<Result<Account | null>> {
    return this.selectAccount('id = ?', id);
  }

  async findAccount(lookup: AccountLookup): Promise<Result<Account | null>> {
    return 'username' in lookup
      ? this.selectAccount('username_key = ?', accountKey(lookup.username))
      : this.selectAccount('email_key = ?', accountKey(lookup.email));
  }

  /**
   * Every account, oldest first. `created_at` is written as a full ISO string
   * (fixed width, UTC), so its text order is its time order; ties break on
   * `id` in BINARY collation, code-point order.
   */
  async listAccounts(): Promise<Result<Account[]>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const rows = this.db
        .prepare('SELECT * FROM accounts ORDER BY created_at ASC, id ASC')
        .all() as AccountRow[];
      return Ok(rows.map((row) => this.rowToAccount(row)));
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

  /** One account by a closed set of conditions; the value is bound. */
  private async selectAccount(
    condition: 'id = ?' | 'username_key = ?' | 'email_key = ?',
    value: string
  ): Promise<Result<Account | null>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const row = this.db
        .prepare(`SELECT * FROM accounts WHERE ${condition}`)
        .get(value) as AccountRow | undefined;
      return Ok(row ? this.rowToAccount(row) : null);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read account: ${messageOf(error)}`,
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
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const fields: string[] = [];
    const values: unknown[] = [];
    if (update.passwordHash !== undefined) {
      fields.push('password_hash = ?');
      values.push(update.passwordHash);
    }
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    try {
      const changed = this.db
        .prepare(`UPDATE accounts SET ${fields.join(', ')} WHERE id = ?`)
        .run(...values, id);
      if (changed.changes === 0) {
        return Err(failure('NOT_FOUND', `Account "${id}" not found`));
      }
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to update account: ${messageOf(error)}`,
          error
        )
      );
    }
    const updated = await this.readAccount(id);
    if (!updated.ok) return updated;
    if (updated.value === null) {
      return Err(failure('NOT_FOUND', `Account "${id}" not found`));
    }
    return Ok(updated.value);
  }

  async deleteAccount(id: string): Promise<Result<boolean>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;
    try {
      // Sessions go with their account: explicitly as well as by the
      // cascade, so a connection without foreign keys removes them too.
      const removed = db.transaction((): number => {
        db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
        // Its stars go with it, each count recomputed in the same
        // transaction (ADR-065).
        const starred = db
          .prepare('SELECT artifact_id FROM artifact_stars WHERE principal = ?')
          .all(id) as { artifact_id: string }[];
        db.prepare('DELETE FROM artifact_stars WHERE principal = ?').run(id);
        for (const { artifact_id } of starred) {
          db.prepare(
            'UPDATE artifacts SET stars = (SELECT COUNT(*) FROM artifact_stars WHERE artifact_id = ?) WHERE id = ?'
          ).run(artifact_id, artifact_id);
        }
        // The reports it filed stay, without who filed them.
        db.prepare(
          'UPDATE artifact_reports SET reporter = NULL WHERE reporter = ?'
        ).run(id);
        return db.prepare('DELETE FROM accounts WHERE id = ?').run(id).changes;
      })();
      return Ok(removed > 0);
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

  async saveSession(
    session: Session,
    bounds: SessionBounds
  ): Promise<Result<void>> {
    const problem = sessionProblem(session, bounds);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;
    try {
      const outcome = db.transaction((): 'saved' | 'no-account' | 'taken' => {
        const account = db
          .prepare('SELECT 1 FROM accounts WHERE id = ?')
          .get(session.accountId);
        if (account === undefined) return 'no-account';
        const taken = db
          .prepare('SELECT 1 FROM sessions WHERE digest = ?')
          .get(session.digest);
        if (taken !== undefined) return 'taken';
        db.prepare(
          'INSERT INTO sessions (digest, account_id, expires_at) VALUES (?, ?, ?)'
        ).run(
          session.digest,
          session.accountId,
          session.expiresAt.toISOString()
        );
        // Expired first, then the live ones beyond `keep`, soonest expiring
        // first, ties broken by digest — the order `sessionsToDrop` uses.
        // ISO strings of one form compare in time order.
        db.prepare(
          'DELETE FROM sessions WHERE account_id = ? AND expires_at <= ?'
        ).run(session.accountId, bounds.now.toISOString());
        db.prepare(
          `DELETE FROM sessions WHERE account_id = ? AND digest NOT IN (
             SELECT digest FROM sessions WHERE account_id = ?
             ORDER BY expires_at DESC, digest ASC LIMIT ?
           )`
        ).run(session.accountId, session.accountId, bounds.keep);
        return 'saved';
      })();
      if (outcome === 'no-account') {
        return Err(
          failure('NOT_FOUND', `Account "${session.accountId}" not found`)
        );
      }
      if (outcome === 'taken') {
        return Err(
          failure('DUPLICATE', 'A session with this digest already exists')
        );
      }
      return Ok(undefined);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to save a session: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async takeSession(
    digest: string,
    now: Date
  ): Promise<Result<Session | null>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      // One statement: two callers presenting one digest cannot both get it.
      const row = this.db
        .prepare(
          'DELETE FROM sessions WHERE digest = ? RETURNING digest, account_id, expires_at'
        )
        .get(digest) as SessionRow | undefined;
      if (!row) return Ok(null);
      const expiresAt = parseTimestamp(row.expires_at);
      if (expiresAt.getTime() <= now.getTime()) return Ok(null);
      return Ok({ digest: row.digest, accountId: row.account_id, expiresAt });
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to take a session: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async deleteSessions(accountId: string): Promise<Result<number>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const removed = this.db
        .prepare('DELETE FROM sessions WHERE account_id = ?')
        .run(accountId);
      return Ok(removed.changes);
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
  //                              ORGANISATIONS (ADR-079)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * One `INSERT … ON CONFLICT(name) DO NOTHING`: the primary key decides
   * which of two concurrent claims creates the organisation.
   */
  async claimOrg(name: string, principalId: string): Promise<Result<OrgClaim>> {
    const problem = orgNameProblem(name) ?? orgMembersProblem([principalId]);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const now = new Date().toISOString();
      const inserted = this.db
        .prepare(
          'INSERT INTO organizations (name, members, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING'
        )
        .run(name, JSON.stringify([principalId]), now, now);
      const row = this.orgRow(name);
      if (!row) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Organisation "${name}" was not readable after it was claimed`
          )
        );
      }
      return Ok({ org: this.rowToOrg(row), claimed: inserted.changes === 1 });
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to claim an organisation: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async readOrg(name: string): Promise<Result<Organization | null>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const row = this.orgRow(name);
      return Ok(row ? this.rowToOrg(row) : null);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read an organisation: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async setOrgMembers(
    name: string,
    members: readonly string[]
  ): Promise<Result<Organization>> {
    const problem = orgMembersProblem(members);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const changed = this.db
        .prepare(
          'UPDATE organizations SET members = ?, updated_at = ? WHERE name = ?'
        )
        .run(JSON.stringify([...members]), new Date().toISOString(), name);
      if (changed.changes === 0) {
        return Err(failure('NOT_FOUND', `Organisation "${name}" not found`));
      }
      const row = this.orgRow(name);
      if (!row) {
        return Err(failure('NOT_FOUND', `Organisation "${name}" not found`));
      }
      return Ok(this.rowToOrg(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to set the members of an organisation: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  private orgRow(name: string): OrgRow | undefined {
    return this.db!.prepare(
      'SELECT name, members, created_at, updated_at FROM organizations WHERE name = ?'
    ).get(name) as OrgRow | undefined;
  }

  private rowToOrg(row: OrgRow): Organization {
    return {
      name: row.name,
      members: parseLabels(row.members, 'members'),
      createdAt: parseTimestamp(row.created_at),
      updatedAt: parseTimestamp(row.updated_at),
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ABUSE REPORTS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * The quota count and the insert in one transaction; the partial unique
   * index `idx_artifact_reports_open` decides the duplicate, even against a
   * filing from another connection.
   */
  async fileReport(
    report: NewReport,
    quota: ReportQuota
  ): Promise<Result<ArtifactReport>> {
    const problem = newReportProblem(report);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const db = this.db;
    try {
      const outcome = db.transaction((): 'filed' | 'quota' | 'taken' => {
        const counted = db
          .prepare(
            'SELECT COUNT(*) AS filed FROM artifact_reports WHERE reporter = ? AND filed_at >= ?'
          )
          .get(report.reporterPrincipalId, quota.since.toISOString()) as {
          filed: number;
        };
        if (Number(counted.filed) >= quota.limit) return 'quota';
        const inserted = db
          .prepare(
            `INSERT INTO artifact_reports (id, artifact_id, version, reporter, reason, filed_at, status)
             VALUES (?, ?, ?, ?, ?, ?, 'open')
             ON CONFLICT DO NOTHING`
          )
          .run(
            report.id,
            report.artifactId,
            report.version,
            report.reporterPrincipalId,
            report.reason,
            report.filedAt.toISOString()
          );
        return inserted.changes === 1 ? 'filed' : 'taken';
      })();
      if (outcome === 'quota') return Err(reportQuotaExceeded(quota.limit));
      if (outcome === 'taken') {
        return Err(
          this.reportRow(report.id) === undefined
            ? duplicateReport()
            : failure('DUPLICATE', `Report "${report.id}" already exists`)
        );
      }
      return Ok(openReport(report));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to file a report: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async readReport(id: string): Promise<Result<ArtifactReport | null>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const row = this.reportRow(id);
      return Ok(row === undefined ? null : rowToReport(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read a report: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async listReports(query: ReportQuery): Promise<Result<ArtifactReport[]>> {
    const problem = reportQueryProblem(query);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const { where, params } = reportWhere(query);
    try {
      const rows = this.db
        .prepare(
          `SELECT ${REPORT_COLUMNS} FROM artifact_reports ${where}
           ORDER BY filed_at DESC, id DESC LIMIT ? OFFSET ?`
        )
        .all(...params, query.limit, query.offset) as ReportRow[];
      return Ok(rows.map(rowToReport));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list reports: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async countReports(
    query: Omit<ReportQuery, 'offset' | 'limit'>
  ): Promise<Result<number>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const { where, params } = reportWhere(query);
    try {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS total FROM artifact_reports ${where}`)
        .get(...params) as { total: number };
      return Ok(Number(row.total));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count reports: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  /** One conditional UPDATE: of two resolutions, one finds the report open. */
  async resolveReport(
    id: string,
    resolution: ReportResolution
  ): Promise<Result<ArtifactReport>> {
    const problem = reportResolutionRecordProblem(resolution);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const changed = this.db
        .prepare(
          `UPDATE artifact_reports
              SET status = 'resolved', resolved_by = ?, resolved_at = ?, resolution = ?
            WHERE id = ? AND status = 'open'`
        )
        .run(
          resolution.resolvedBy,
          resolution.resolvedAt.toISOString(),
          resolution.resolution,
          id
        );
      const row = this.reportRow(id);
      if (row === undefined) return Err(reportNotFound(id));
      if (changed.changes === 0) return Err(alreadyResolved(id));
      return Ok(rowToReport(row));
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to resolve a report: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async forgetReporters(before: Date): Promise<Result<number>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const changed = this.db
        .prepare(
          'UPDATE artifact_reports SET reporter = NULL WHERE reporter IS NOT NULL AND resolved_at < ?'
        )
        .run(before.toISOString());
      return Ok(changed.changes);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to forget reporters: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  private reportRow(id: string): ReportRow | undefined {
    return this.db!.prepare(
      `SELECT ${REPORT_COLUMNS} FROM artifact_reports WHERE id = ?`
    ).get(id) as ReportRow | undefined;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              AUDIT TRAIL (ADR-075)
  // ═══════════════════════════════════════════════════════════════════════════

  async appendAudit(
    entry: AuditEntry,
    sweep: AuditRetentionSweep
  ): Promise<Result<void>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      this.db
        .prepare(
          `INSERT INTO audit_log
             (id, at, principal, action, outcome, artifact_id, details, ip_address, user_agent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          entry.id,
          entry.at.toISOString(),
          entry.principal,
          entry.action,
          entry.outcome,
          entry.artifactId,
          JSON.stringify(entry.details),
          entry.ipAddress,
          entry.userAgent
        );
      this.db
        .prepare(
          `DELETE FROM audit_log WHERE id IN
             (SELECT id FROM audit_log WHERE at < ? ORDER BY at LIMIT ?)`
        )
        .run(sweep.before.toISOString(), sweep.limit);
      return Ok(undefined);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write the audit entry: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.artifactId !== undefined) {
      where.push('artifact_id = ?');
      params.push(query.artifactId);
    }
    if (query.principal !== undefined) {
      where.push('principal = ?');
      params.push(query.principal);
    }
    if (query.action !== undefined) {
      where.push('action = ?');
      params.push(query.action);
    }
    if (query.since !== undefined) {
      where.push('at >= ?');
      params.push(query.since.toISOString());
    }
    if (query.until !== undefined) {
      where.push('at < ?');
      params.push(query.until.toISOString());
    }
    try {
      const rows = this.db
        .prepare(
          `SELECT id, at, principal, action, outcome, artifact_id, details, ip_address, user_agent
             FROM audit_log
             ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY at DESC, id DESC
             LIMIT ? OFFSET ?`
        )
        .all(...params, query.limit, query.offset) as Array<
        Record<string, unknown>
      >;
      return Ok(
        rows.map((row) =>
          auditEntryFrom({
            id: row.id,
            at: row.at,
            principal: row.principal,
            action: row.action,
            outcome: row.outcome,
            artifactId: row.artifact_id ?? null,
            details: JSON.parse(String(row.details)),
            ipAddress: row.ip_address ?? null,
            userAgent: row.user_agent ?? null,
          })
        )
      );
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read the audit trail: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  async purgeAudit(before: Date): Promise<Result<number>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const removed = this.db
        .prepare('DELETE FROM audit_log WHERE at < ?')
        .run(before.toISOString());
      return Ok(removed.changes);
    } catch (error: unknown) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to purge the audit trail: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async beginTransaction(): Promise<Result<Transaction>> {
    if (!this.db) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }

    try {
      const db = this.db;
      db.exec('BEGIN IMMEDIATE');
      // A plain ROLLBACK, not one wrapped in `db.transaction()`: inside an
      // open transaction better-sqlite3 runs a wrapped function under a
      // SAVEPOINT and RELEASEs it afterwards, and a ROLLBACK in between
      // removes that savepoint — so the rollback happened and was then
      // reported as a failure.
      const rollbackFn = () => {
        db.exec('ROLLBACK');
      };
      const transaction = new SQLiteTransaction(db, rollbackFn);
      return Ok(transaction);
    } catch (error: unknown) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Failed to begin transaction: ${messageOf(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              HELPER METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Brings `db` to {@link SCHEMA_VERSION}, or throws.
   *
   * - At that version: nothing to do, and no file is read.
   * - At version 0 with none of the registry's objects, or at a known earlier
   *   version: every shipped migration from that version on runs, in one
   *   IMMEDIATE transaction, which also serialises two processes opening the
   *   same file — the second re-reads the version under the lock and finds the
   *   first one's work.
   * - Anything else — a newer or unknown version, or registry objects with no
   *   version — is a schema this backend did not create, and it refuses to run
   *   on it.
   */
  private async applySchema(db: SQLiteDatabase): Promise<void> {
    if (this.schemaVersion(db) === SCHEMA_VERSION) return;
    this.refuseForeignSchema(db);

    // Read before the lock is taken: no file I/O while holding a write lock.
    const migrations = await Promise.all(
      MIGRATION_FILES.map((file) => readMigration(file))
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      let version = this.schemaVersion(db);
      if (version !== SCHEMA_VERSION) {
        this.refuseForeignSchema(db);
        while (version < SCHEMA_VERSION) {
          db.exec(migrations[version]!);
          const recorded = this.schemaVersion(db);
          if (recorded !== version + 1) {
            throw new Error(
              `the SQLite migration ${MIGRATION_FILES[version]} recorded schema version ${recorded}, expected ${version + 1}`
            );
          }
          version = recorded;
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The engine had already rolled back (some errors end the
        // transaction themselves); the cause is the error rethrown below,
        // and `connect()` closes the database either way.
      }
      throw error;
    }
  }

  /** The database's `PRAGMA user_version`, checked to be one. */
  private schemaVersion(db: SQLiteDatabase): number {
    const version = db.pragma('user_version', { simple: true });
    if (typeof version !== 'number' || !Number.isSafeInteger(version)) {
      throw new Error(
        `cannot read the database schema version (PRAGMA user_version returned ${String(version)})`
      );
    }
    return version;
  }

  /**
   * Throws unless `db` is a state a shipped migration may be applied to: an
   * earlier version this backend created, or version 0 with none of the
   * registry's objects.
   */
  private refuseForeignSchema(db: SQLiteDatabase): void {
    const version = this.schemaVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `the database is at schema version ${version}, newer than the ${SCHEMA_VERSION} this backend knows; refusing to use it`
      );
    }
    if (version < 0) {
      throw new Error(
        `the database is at unknown schema version ${version}; refusing to use it`
      );
    }
    if (version > 0) return;
    const present = SCHEMA_OBJECTS.filter((name) =>
      db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name)
    );
    if (present.length > 0) {
      throw new Error(
        `the database holds registry objects (${present.join(', ')}) but no schema version: ` +
          'it was not created by these migrations — possibly by the earliest version of 001, whose FTS5 ' +
          'triggers fail every write — so it is not migrated over. Migrate it explicitly, or use a new file.'
      );
    }
  }

  /** Removes an artefact's rows from both search tables. */
  private removeSearchRows(id: string): void {
    this.db!.prepare('DELETE FROM artifact_search WHERE artifact_id = ?').run(
      id
    );
    this.db!.prepare(
      'DELETE FROM artifact_search_trigram WHERE artifact_id = ?'
    ).run(id);
  }

  /**
   * Brings an artefact's search rows in line with its stored state: present
   * with its current text when it is searchable, absent otherwise. Called by
   * every write of an artefact, inside that write's transaction.
   */
  private syncSearch(id: string): void {
    const db = this.db!;
    this.removeSearchRows(id);
    const row = db
      .prepare(
        `SELECT a.name, COALESCE(a.description, '') AS description, a.source,
                a.published, a.deleted,
                COALESCE((SELECT group_concat(tag, ' ') FROM (SELECT tag FROM tags WHERE artifact_id = a.id ORDER BY rowid)), '') AS tags,
                COALESCE((SELECT group_concat(skill, ' ') FROM (SELECT skill FROM skills WHERE artifact_id = a.id ORDER BY rowid)), '') AS skills,
                COALESCE((SELECT group_concat(keyword, ' ') FROM (SELECT keyword FROM keywords WHERE artifact_id = a.id ORDER BY rowid)), '') AS keywords
         FROM artifacts a WHERE a.id = ?`
      )
      .get(id) as
      | {
          name: string;
          description: string;
          source: string;
          published: number;
          deleted: number;
          tags: string;
          skills: string;
          keywords: string;
        }
      | undefined;
    if (
      row === undefined ||
      !isSearchable({
        published: row.published === 1,
        deleted: row.deleted === 1,
      })
    ) {
      return;
    }
    for (const table of ['artifact_search', 'artifact_search_trigram']) {
      db.prepare(
        `INSERT INTO ${table} (artifact_id, name, description, tags, skills, keywords, source) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        row.name,
        row.description,
        row.tags,
        row.skills,
        row.keywords,
        row.source
      );
    }
  }

  private prepareStatements(): void {
    if (!this.db) return;

    this.stmts.insertArtifact = this.db.prepare(`
      INSERT INTO artifacts (
        id, type, name, slug, description, version, author, author_email,
        organization, license, repository, homepage, custom, source,
        downloads, stars, views, published, deleted, access_owner, files,
        manifest
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmts.insertGrant = this.db.prepare(`
      INSERT INTO access_grants (artifact_id, principal, role) VALUES (?, ?, ?)
    `);

    this.stmts.insertTag = this.db.prepare(`
      INSERT INTO tags (artifact_id, tag) VALUES (?, ?)
    `);

    this.stmts.insertSkill = this.db.prepare(`
      INSERT INTO skills (artifact_id, skill) VALUES (?, ?)
    `);

    this.stmts.insertKeyword = this.db.prepare(`
      INSERT INTO keywords (artifact_id, keyword) VALUES (?, ?)
    `);

    this.stmts.selectArtifactById = this.db.prepare(`
      SELECT * FROM artifacts_full WHERE id = ?
    `);

    this.stmts.selectArtifactExists = this.db.prepare(`
      SELECT 1 FROM artifacts WHERE id = ?
    `);

    this.stmts.insertVersion = this.db.prepare(`
      INSERT INTO versions (id, artifact_id, version, source, changelog, published, yanked, yank_reason, yanked_at, files, manifest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmts.selectVersion = this.db.prepare(`
      SELECT artifact_id, version, source, changelog, created_at, published,
             yanked, yank_reason, yanked_at, files, manifest
      FROM versions WHERE artifact_id = ? AND version = ?
    `);

    this.stmts.selectVersions = this.db.prepare(`
      SELECT artifact_id, version, source, changelog, created_at, published,
             yanked, yank_reason, yanked_at, files, manifest
      FROM versions WHERE artifact_id = ? ORDER BY rowid ASC
    `);

    this.stmts.softDeleteArtifact = this.db.prepare(`
      UPDATE artifacts SET deleted = 1, updated_at = datetime('now') WHERE id = ? AND deleted = 0
    `);

    this.stmts.hardDeleteArtifact = this.db.prepare(`
      DELETE FROM artifacts WHERE id = ?
    `);
  }

  private rowToArtifact(row: ArtifactRow): Artifact {
    const tags = parseLabels(row.tags, 'tags');
    const skills = parseLabels(row.skills, 'skills');
    const keywords = parseLabels(row.keywords, 'keywords');
    const files = storedArtifactFilesJson(row.files);
    const manifest = storedManifestJson(row.manifest);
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
        tags,
        // No skills or keywords reads as absent, not as an empty list — the
        // shape the other backends give an artefact created without them.
        skills: skills.length > 0 ? skills : undefined,
        keywords: keywords.length > 0 ? keywords : undefined,
        custom: JSON.parse(row.custom) as Record<string, unknown>,
      },
      source: row.source,
      ...(files !== undefined && { files }),
      ...(manifest !== undefined && { manifest }),
      stats: {
        downloads: row.downloads,
        stars: row.stars,
        views: row.views,
        lastAccessed: row.last_accessed
          ? parseTimestamp(row.last_accessed)
          : undefined,
      },
      createdAt: parseTimestamp(row.created_at),
      updatedAt: parseTimestamp(row.updated_at),
      published: row.published === 1,
      deleted: row.deleted === 1,
      ...accessOf(row),
    };
  }

  private rowToVersion(row: VersionRow): Version {
    const files = storedArtifactFilesJson(row.files);
    const manifest = storedRecordedManifestJson(row.manifest);
    return {
      artifactId: row.artifact_id,
      version: row.version,
      source: row.source,
      ...(files !== undefined && { files }),
      ...(manifest !== undefined && { manifest }),
      createdAt: parseTimestamp(row.created_at),
      ...(row.changelog != null ? { changelog: row.changelog } : {}),
      published: row.published === 1,
      yanked: row.yanked === 1,
      ...(row.yanked === 1 && row.yank_reason != null
        ? { yankReason: row.yank_reason }
        : {}),
      ...(row.yanked === 1 && row.yanked_at != null
        ? { yankedAt: parseTimestamp(row.yanked_at) }
        : {}),
    };
  }

  private rowToAccount(row: AccountRow): Account {
    const roles = parseLabels(row.roles, 'roles');
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      passwordHash: row.password_hash,
      ...(row.full_name != null ? { fullName: row.full_name } : {}),
      roles,
      createdAt: parseTimestamp(row.created_at),
      updatedAt: parseTimestamp(row.updated_at),
    };
  }

  /**
   * The WHERE clause for a filter, with its bound parameters.
   *
   * Every value is bound, never interpolated; the only text built here is the
   * number of placeholders, derived from the list lengths.
   */
  private whereClause(filter: QueryFilter | undefined): {
    sql: string;
    params: unknown[];
  } {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const placeholders = (values: readonly unknown[]) =>
      values.map(() => '?').join(', ');

    if (filter) {
      if (filter.type) {
        const types = Array.isArray(filter.type) ? filter.type : [filter.type];
        if (types.length === 0) {
          // An empty union matches nothing, as it does on the other backends.
          conditions.push('0');
        } else {
          conditions.push(`a.type IN (${placeholders(types)})`);
          params.push(...types);
        }
      }

      if (filter.tags && filter.tags.length > 0) {
        conditions.push(
          `EXISTS (SELECT 1 FROM tags t WHERE t.artifact_id = a.id AND t.tag IN (${placeholders(filter.tags)}))`
        );
        params.push(...filter.tags);
      }

      if (filter.skills && filter.skills.length > 0) {
        conditions.push(
          `EXISTS (SELECT 1 FROM skills s WHERE s.artifact_id = a.id AND s.skill IN (${placeholders(filter.skills)}))`
        );
        params.push(...filter.skills);
      }

      if (filter.author) {
        conditions.push('a.author = ?');
        params.push(filter.author);
      }

      if (filter.organization) {
        conditions.push('a.organization = ?');
        params.push(filter.organization);
      }

      if (filter.published !== undefined) {
        conditions.push('a.published = ?');
        params.push(filter.published ? 1 : 0);
      }

      if (filter.deleted !== undefined) {
        conditions.push('a.deleted = ?');
        params.push(filter.deleted ? 1 : 0);
      }

      // `isReadableBy` (../access): published and live, or named on the list.
      if (filter.readableBy !== undefined) {
        conditions.push(
          '((a.published = 1 AND a.deleted = 0) OR a.access_owner = ? OR ' +
            'EXISTS (SELECT 1 FROM access_grants g WHERE g.artifact_id = a.id AND g.principal = ?))'
        );
        params.push(filter.readableBy, filter.readableBy);
      }

      // The head version recorded and yanked (ADR-065).
      if (filter.yanked !== undefined) {
        conditions.push(
          `${filter.yanked ? '' : 'NOT '}EXISTS (SELECT 1 FROM versions v WHERE v.artifact_id = a.id AND v.version = a.version AND v.yanked = 1)`
        );
      }
    }

    return {
      sql: conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '',
      params,
    };
  }
}
