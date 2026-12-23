/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * MongoDB Backend Implementation (ADR-060)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Registry backend on MongoDB (`mongodb`, an optional peer dependency loaded on
 * first `connect()`).
 *
 * **What it implements.** The whole `IBackend` contract: CRUD with soft delete
 * and purge, every `QueryFilter` field but `custom` (refused, as SQLite does),
 * `readableBy` evaluated by the server before `skip`/`limit`, the six sort
 * fields, versions, and transactions through a `ClientSession` on deployments
 * that support them. A document holds the whole artefact, so provenance
 * (`signature`, `approvals`) and `access` are kept as written.
 *
 * **Files (ADR-067 D12).** An artefact's and a version's `files` are a field
 * of their document, validated on every write and every read, never indexed.
 * A document written before the field existed has none and reads without it:
 * no index changes, so the schema version stays 2.
 *
 * **Manifest (ADR-077).** An artefact's and a version's dependency `manifest`
 * are a field of their document, validated on every write and every read,
 * never indexed — so, as for `files`, no index changes and the schema version
 * does not move. A version recorded under ADR-077 always carries one (`{}`
 * when it declares nothing); a version document without the field was
 * recorded before, and its manifest is unknown.
 *
 * **Its indexes.** `connect()` creates the indexes the shipped specification
 * (`scripts/migrations/mongodb/006_artifact_reports.json`, read from the
 * package at connect time) names — idempotently — and records schema version 6
 * in the `<prefix>schema` collection; a database at version 1 to 5 is upgraded
 * the same way, every artefact's `search` field recomputed once when it was
 * below 5. A database recording any other version is refused: it was written
 * by something this backend does not know.
 *
 * **Abuse reports.** `<prefix>reports` holds one document per report, no link
 * to the artefact's document, so a purge leaves it. The partial unique index
 * `open_unique` refuses a second open report by one reporter on one artefact
 * and version. The 24-hour quota is a document per reporter in
 * `<prefix>report_quota` — the filing instants inside the window — written by
 * compare-and-set on that list, so two concurrent filings cannot both take
 * the last slot, with or without a replica set; a TTL index on `lastAt`
 * removes a reporter's document a day after its last filing (TTL deletion is
 * the server's: not modelled by the test driver, stated).
 *
 * **Full-text search (ADR-074).** An artefact document carries a `search`
 * sub-document — name, description, tags, skills, keywords, source — only
 * while it is published and not deleted. Every write recomputes it in the same
 * update (an aggregation pipeline, every caller value wrapped in `$literal`),
 * so a draft or a deleted artefact is never in the `search_text` index nor in
 * its statistics. A query is read by `searchTerms`; each word is required as a
 * whole word on the requested fields (an anchored `$regex`, which is also what
 * restricts `fields` — the text index covers them all), and `$text` ranks:
 * `textScore`. Two divergences from the other engines, stated: the last word
 * is not a prefix (a `$text` index matches whole words only, and a prefix
 * filter without `$text` would leave nothing to rank — refused rather than
 * faked), and `fuzzy` is refused (`$text` has no typo tolerance).
 * Unverified assumption, not measured on a server: `textScore` weighs term
 * frequency and field weights, with no corpus-wide statistic; the index holds
 * only searchable artefacts either way.
 *
 * **Registry state (ADR-074).** `<prefix>state` holds the state documents the
 * manager writes (`search_index_stale`, `search_index_missing`), `_id` the
 * key, written by compare-and-set on `version`.
 *
 * **Accounts and yanks (ADR-065).** `<prefix>accounts` holds the HTTP
 * accounts, unique on `_id` and on the lowercased `usernameKey` and `emailKey`
 * stored beside the names; `<prefix>sessions` holds refresh-session digests as
 * `_id`, spent by `findOneAndDelete`. A version document carries
 * `yanked`/`yankReason`/`yankedAt`; one without `yanked` is not yanked.
 * `QueryFilter.yanked` reads the yanked versions, then lets the server match
 * or exclude the artefacts whose head is one of them, before `skip`/`limit` —
 * one `(id, version)` clause per yanked version, so the query grows with the
 * number of yanked versions.
 *
 * **Audit trail (ADR-075).** `<prefix>audit` holds one document per entry,
 * `at` a BSON date. Retention is the manager's window, swept on every write
 * and by `purgeAudit` — not a TTL index, which fixes one window at creation.
 * An entry is written outside any open `ClientSession`: a rollback does not
 * undo an attempt.
 *
 * **Credentials.** The connection string and `auth` are passed to the driver
 * and never written into an error. A password belongs in the host's
 * environment or secret store, never in a configuration file.
 *
 * **How it is verified.** Against an in-memory driver that reproduces the
 * query subset emitted here (`tests/registry/backends/mongodb.test.ts`), and
 * against a real server when `PCL_TEST_MONGODB_URI` is set and `mongodb` is
 * installed (`mongodb-server.test.ts`). Neither the package nor a server is
 * available on the development host.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/mongodb
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import {
  auditEntryFrom,
  type AuditEntry,
  type AuditQuery,
  type AuditRetentionSweep,
} from '../audit';
import type {
  AccessKind,
  Account,
  AccountLookup,
  AccountUpdate,
  Artifact,
  ArtifactStats,
  ArtifactUpdate,
  IBackend,
  NewAccount,
  NewArtifact,
  NewVersion,
  Query,
  QueryFilter,
  QuerySort,
  RegistryStateKey,
  SearchCriteria,
  SearchResult,
  Session,
  StoredRegistryState,
  SessionBounds,
  StarState,
  Transaction,
  Version,
  VersionYank,
  Organization,
  OrgClaim,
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
  accountKey,
  accountProblem,
  accountUpdateProblem,
  newVersionYankProblem,
  sessionProblem,
  sessionsToDrop,
  versionYankProblem,
} from '../accounts';
import {
  loadOptionalDependency,
  OptionalDependencyError,
} from '../optional-dependency';
import { REGISTRY_STATE_KEYS } from '../registry-state';
import {
  DEFAULT_SEARCH_FIELDS,
  FIELD_WEIGHTS,
  searchTerms,
  type SearchField,
} from '../search/lexical';
import { compareVersionsDesc } from '../version/order';
import {
  artifactFilesUpdateProblem,
  copyArtifactFiles,
  storedArtifactFiles,
} from '../files';
import {
  manifestStoreProblem,
  normalizeManifest,
  recordedManifest,
  storedManifest,
  storedRecordedManifest,
} from '../manifest';

/** Refuses a manifest no store keeps (ADR-077 D1), before anything is written. */
function manifestRefusal(manifest: unknown): PCLError | null {
  const problem = manifestStoreProblem(manifest);
  return problem === null
    ? null
    : {
        code: 'VALIDATION_ERROR',
        message: `Invalid manifest: ${problem}`,
        details: { field: 'manifest' },
      };
}

/** Refuses files no store keeps (ADR-067 D12), before anything is written. */
function filesRefusal(
  files: Parameters<typeof artifactFilesUpdateProblem>[0]
): PCLError | null {
  const problem = artifactFilesUpdateProblem(files);
  return problem === null
    ? null
    : {
        code: 'VALIDATION_ERROR',
        message: `Invalid files: ${problem}`,
        details: { field: 'files' },
      };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

export interface MongoDBConfig {
  /**
   * Connection string, e.g. `mongodb://db.internal:27017/?replicaSet=rs0`.
   * Credentials belong in `auth`, read from the environment by the host.
   */
  uri: string;
  /** Database holding the registry collections. */
  database: string;
  /** Prefix of the three collection names (default `pcl_`). */
  collectionPrefix?: string;
  /** Credentials, from the host's environment or secret store. */
  auth?: { username: string; password: string };
  /** Server selection timeout in milliseconds (default 5000). */
  serverSelectionTimeoutMs?: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DRIVER SUBSET
// ═══════════════════════════════════════════════════════════════════════════════

/** A MongoDB document, as far as this backend reads one. */
type MongoDocument = Record<string, unknown>;

interface SessionOption {
  session?: MongoSession;
}

interface MongoCursor {
  toArray(): Promise<MongoDocument[]>;
}

/** A sort key: an order, or the text score of a `$text` query. */
type SortKey = 1 | -1 | { $meta: 'textScore' };

interface MongoCollection {
  insertOne(doc: MongoDocument, options?: SessionOption): Promise<unknown>;
  findOne(
    filter: MongoDocument,
    options?: SessionOption
  ): Promise<MongoDocument | null>;
  find(
    filter: MongoDocument,
    options?: SessionOption & {
      sort?: Record<string, SortKey>;
      skip?: number;
      limit?: number;
      projection?: Record<string, { $meta: 'textScore' }>;
    }
  ): MongoCursor;
  countDocuments(
    filter: MongoDocument,
    options?: SessionOption
  ): Promise<number>;
  /** An update document, or an aggregation pipeline (MongoDB 4.2+). */
  updateOne(
    filter: MongoDocument,
    update: MongoDocument | readonly MongoDocument[],
    options?: SessionOption
  ): Promise<{ matchedCount: number }>;
  deleteOne(
    filter: MongoDocument,
    options?: SessionOption
  ): Promise<{ deletedCount: number }>;
  deleteMany(
    filter: MongoDocument,
    options?: SessionOption
  ): Promise<{ deletedCount: number }>;
  /** Used once, to recompute every artefact's `search` on a schema upgrade. */
  updateMany(
    filter: MongoDocument,
    update: readonly MongoDocument[],
    options?: SessionOption
  ): Promise<{ matchedCount: number }>;
  /** Driver 6: the removed document, or null (`includeResultMetadata: false`). */
  findOneAndDelete(
    filter: MongoDocument,
    options: SessionOption & { includeResultMetadata: false }
  ): Promise<MongoDocument | null>;
  createIndex(
    key: Record<string, 1 | -1 | 'text'>,
    options: {
      name: string;
      unique?: boolean;
      partialFilterExpression?: MongoDocument;
      weights?: Record<string, number>;
      default_language?: string;
      language_override?: string;
      expireAfterSeconds?: number;
    }
  ): Promise<string>;
}

interface MongoDb {
  collection(name: string): MongoCollection;
  command(command: MongoDocument): Promise<MongoDocument>;
}

interface MongoSession {
  startTransaction(): void;
  commitTransaction(): Promise<unknown>;
  abortTransaction(): Promise<unknown>;
  endSession(): Promise<void>;
}

interface MongoClientInstance {
  connect(): Promise<unknown>;
  db(name: string): MongoDb;
  startSession(): MongoSession;
  close(): Promise<void>;
}

interface MongoDriver {
  MongoClient: new (
    uri: string,
    options: Record<string, unknown>
  ) => MongoClientInstance;
}

const FEATURE = 'The MongoDB registry backend (MongoDBBackend)';

/** The server error code of a unique-index violation. */
const DUPLICATE_KEY = 11000;

// ═══════════════════════════════════════════════════════════════════════════════
//                              SCHEMA
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Version 2 (ADR-065) adds the `accounts` and `sessions` collections and the
 * yank fields of a version; version 3 (ADR-075) the `audit` collection;
 * version 4 (ADR-079) the `orgs` collection; version 5 (ADR-074) the
 * `search_text` index and the `state` collection; version 6 the `reports` and
 * `report_quota` collections. A database at version 1 to 5 is brought to 6 by
 * `connect()`: the new indexes are created, every artefact's `search` is
 * recomputed once when it was below 5, and the record moved — a version
 * without `yanked` reads as not yanked.
 */
const SCHEMA_VERSION = 6;
/** The versions `connect()` accepts: the current one, and the ones it upgrades. */
const KNOWN_SCHEMA_VERSIONS: readonly number[] = [
  1,
  2,
  3,
  4,
  5,
  SCHEMA_VERSION,
];
const SCHEMA_DOCUMENT_ID = 'registry';
const PACKAGE_NAME = '@pcl/sdk';
const INDEX_FILE = join(
  'scripts',
  'migrations',
  'mongodb',
  '006_artifact_reports.json'
);

/**
 * Compare-and-set attempts on a reporter's quota document beyond the quota
 * itself. Every lost attempt means another filing won its slot, so after
 * `limit` of them the quota reads full and the answer is decided: `limit +
 * QUOTA_MARGIN` attempts always decide, however many filings race.
 */
const QUOTA_MARGIN = 8;

const COLLECTIONS = [
  'artifacts',
  'versions',
  'accounts',
  'sessions',
  'audit',
  'orgs',
  'state',
  'reports',
  'report_quota',
] as const;
type CollectionName = (typeof COLLECTIONS)[number];

interface IndexSpec {
  name: string;
  key: Record<string, 1 | -1 | 'text'>;
  unique?: boolean;
  partialFilterExpression?: MongoDocument;
  weights?: Record<string, number>;
  default_language?: string;
  language_override?: string;
  /** A TTL index: the server removes a document this long after the date. */
  expireAfterSeconds?: number;
}

interface IndexFile {
  version: number;
  collections: Record<CollectionName, { indexes: IndexSpec[] }>;
}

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
        `cannot find the ${PACKAGE_NAME} package root above ${start}, so the MongoDB index specification (${INDEX_FILE}) cannot be read`
      );
    }
    dir = parent;
  }
}

function isIndexSpec(value: unknown): value is IndexSpec {
  if (typeof value !== 'object' || value === null) return false;
  const spec = value as Record<string, unknown>;
  return (
    typeof spec.name === 'string' &&
    typeof spec.key === 'object' &&
    spec.key !== null &&
    Object.values(spec.key).every(
      (order) => order === 1 || order === -1 || order === 'text'
    )
  );
}

async function readIndexFile(): Promise<IndexFile> {
  const path = join(packageRoot(), INDEX_FILE);
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
  const file = parsed as Partial<IndexFile>;
  const valid =
    file.version === SCHEMA_VERSION &&
    typeof file.collections === 'object' &&
    file.collections !== null &&
    COLLECTIONS.every(
      (name) =>
        Array.isArray(file.collections?.[name]?.indexes) &&
        file.collections[name].indexes.every(isIndexSpec)
    );
  if (!valid) {
    throw new Error(
      `the MongoDB index specification ${path} is not version ${SCHEMA_VERSION} or is malformed`
    );
  }
  return parsed as IndexFile;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

const NO_SPAN = {
  start: { line: 0, column: 0, offset: 0 },
  end: { line: 0, column: 0, offset: 0 },
};

/** Credentials written into a connection string, as a driver may echo it. */
const URI_CREDENTIALS = /\/\/[^/@\s]*@/g;

function redact(text: string): string {
  return text.replace(URI_CREDENTIALS, '//***@');
}

/**
 * The cause to carry: the error itself, unless its message echoes a
 * connection string's credentials — then a copy without them.
 */
function safeCause(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(redact(String(error)));
  if (!URI_CREDENTIALS.test(error.message)) {
    URI_CREDENTIALS.lastIndex = 0;
    return error;
  }
  URI_CREDENTIALS.lastIndex = 0;
  const copy = new Error(redact(error.message));
  copy.name = error.name;
  const code = (error as { code?: unknown }).code;
  if (code !== undefined) Object.assign(copy, { code });
  return copy;
}

function explain(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

function failure(
  code: PCLError['code'],
  message: string,
  cause?: unknown
): PCLError {
  return cause === undefined
    ? { code, message, span: NO_SPAN }
    : { code, message, span: NO_SPAN, cause: safeCause(cause) };
}

/** A duplicate on the `_id` index, as the server names it (`index: _id_`). */
function isIdDuplicate(error: unknown): boolean {
  const pattern = (error as { keyPattern?: Record<string, unknown> } | null)
    ?.keyPattern;
  if (pattern && '_id' in pattern) return true;
  return error instanceof Error && /index: _id_(\s|$)/.test(error.message);
}

/** An organisation document read back, refused when it is not one. */
function orgFrom(document: MongoDocument): Organization {
  const members = document.members;
  if (
    typeof document._id !== 'string' ||
    !Array.isArray(members) ||
    !members.every((member) => typeof member === 'string')
  ) {
    throw new Error('a stored organisation is malformed');
  }
  return {
    name: document._id,
    members: [...(members as string[])],
    createdAt: new Date(document.createdAt as Date | string),
    updatedAt: new Date(document.updatedAt as Date | string),
  };
}

/** A report document read back, refused when it is not one. */
function reportOf(doc: MongoDocument): ArtifactReport {
  return reportFrom({
    id: doc._id,
    artifactId: doc.artifactId,
    version: doc.version,
    reporterPrincipalId: doc.reporterPrincipalId,
    reason: doc.reason,
    filedAt: doc.filedAt,
    status: doc.status,
    resolvedBy: doc.resolvedBy,
    resolvedAt: doc.resolvedAt,
    resolution: doc.resolution,
  });
}

/** The filter of a report query; every value an equality, never an operator. */
function reportFilter(
  query: Omit<ReportQuery, 'offset' | 'limit'>
): MongoDocument {
  const filter: MongoDocument = {};
  if (query.artifactId !== undefined) filter.artifactId = query.artifactId;
  if (query.reporterPrincipalId !== undefined) {
    filter.reporterPrincipalId = query.reporterPrincipalId;
  }
  if (query.status !== undefined) filter.status = query.status;
  return filter;
}

/** The filing instants of a quota document, refused when it holds others. */
function quotaSlots(doc: MongoDocument): Date[] {
  const slots = doc.slots;
  if (!Array.isArray(slots) || !slots.every((slot) => slot instanceof Date)) {
    throw new Error('a report quota document holds no list of dates');
  }
  return slots as Date[];
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === DUPLICATE_KEY
  );
}

/**
 * The account field a duplicate-key error names, read from the server's
 * `keyPattern` — never from the message text. Null when the error carries no
 * pattern this backend wrote.
 */
function accountDuplicateField(
  error: unknown
): 'id' | 'username' | 'email' | null {
  const pattern = (error as { keyPattern?: Record<string, unknown> } | null)
    ?.keyPattern;
  if (!pattern) return null;
  if ('_id' in pattern) return 'id';
  if ('usernameKey' in pattern) return 'username';
  if ('emailKey' in pattern) return 'email';
  return null;
}

/** The `$or` clause matching an artefact whose head is one of `pairs`. */
function headClauses(
  pairs: readonly { artifactId: string; version: string }[]
): MongoDocument[] {
  return pairs.map((pair) => ({
    _id: pair.artifactId,
    'metadata.version': pair.version,
  }));
}

/** A copy without `undefined` members, which the driver would store as null. */
function defined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(defined);
  if (value instanceof Date || typeof value !== 'object' || value === null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (member !== undefined) out[key] = defined(member);
  }
  return out;
}

/** A field name written into a `$set` path: no operator, no nesting. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const SORT_PATHS: Readonly<Record<QuerySort['field'], string>> = {
  name: 'metadata.name',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  downloads: 'stats.downloads',
  stars: 'stats.stars',
  views: 'stats.views',
};

/** Top-level artefact fields an update may set; the rest are the store's. */
const UPDATABLE = [
  'type',
  'source',
  'payload',
  'published',
  'deleted',
  'signature',
  'approvals',
  'access',
] as const;

function toDate(value: unknown, field: string): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new Error(`stored ${field} is not a date`);
  }
  return date;
}

/**
 * Refuses what this backend cannot answer faithfully, before any query runs:
 * `custom` filters (no faithful equality over arbitrary values — ignoring them
 * would report every artefact as a match), sort outside the contract, and a
 * page that is not two non-negative integers (`limit: 0` is "no limit" to
 * MongoDB, so a malformed page would become the whole collection).
 */
function queryRefusal(query: Query): PCLError | null {
  const custom = query.filter?.custom;
  if (custom !== undefined && Object.keys(custom).length > 0) {
    return failure(
      'NOT_IMPLEMENTED',
      'The MongoDB registry backend does not filter on custom metadata: ' +
        'ignoring the filter would report every artefact as a match.'
    );
  }
  if (query.sort !== undefined) {
    const { field, order } = query.sort;
    if (!Object.prototype.hasOwnProperty.call(SORT_PATHS, field)) {
      return failure(
        'VALIDATION_ERROR',
        `Cannot sort by "${String(field)}": expected one of ${Object.keys(SORT_PATHS).join(', ')}`
      );
    }
    if (order !== 'asc' && order !== 'desc') {
      return failure(
        'VALIDATION_ERROR',
        `Cannot sort in order "${String(order)}": expected asc or desc`
      );
    }
  }
  if (query.pagination !== undefined) {
    const { offset, limit } = query.pagination;
    if (
      !Number.isInteger(offset) ||
      !Number.isInteger(limit) ||
      offset < 0 ||
      limit < 0
    ) {
      return failure(
        'VALIDATION_ERROR',
        'Pagination needs a non-negative integer offset and limit'
      );
    }
  }
  return null;
}

/** The server-side filter of a `QueryFilter`; clauses combine by AND. */
function filterDocument(filter: QueryFilter | undefined): MongoDocument {
  if (!filter) return {};
  const clauses: MongoDocument[] = [];
  if (filter.type !== undefined) {
    const types = Array.isArray(filter.type) ? filter.type : [filter.type];
    clauses.push({ type: { $in: [...types] } });
  }
  if (filter.tags && filter.tags.length > 0) {
    clauses.push({ 'metadata.tags': { $in: [...filter.tags] } });
  }
  if (filter.skills && filter.skills.length > 0) {
    clauses.push({ 'metadata.skills': { $in: [...filter.skills] } });
  }
  if (filter.author) clauses.push({ 'metadata.author': filter.author });
  if (filter.organization) {
    clauses.push({ 'metadata.organization': filter.organization });
  }
  if (filter.published !== undefined) {
    clauses.push({ published: filter.published });
  }
  if (filter.deleted !== undefined) clauses.push({ deleted: filter.deleted });
  if (filter.readableBy !== undefined) {
    const id = filter.readableBy;
    clauses.push({
      $or: [
        { published: true, deleted: false },
        { 'access.owner': id },
        { 'access.editors': id },
        { 'access.viewers': id },
      ],
    });
  }
  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0];
  return { $and: clauses };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              FULL-TEXT SEARCH
// ═══════════════════════════════════════════════════════════════════════════════

/** The document path of a search field inside `search`. */
function searchPath(field: SearchField): string {
  return `search.${field}`;
}

/**
 * The pipeline stage that recomputes `search` from the document as it now
 * stands: present for a published, live artefact, removed otherwise. Appended
 * to every artefact update, so the index follows the write in the same
 * operation.
 */
const SEARCH_STAGE: MongoDocument = {
  $set: {
    search: {
      $cond: [
        {
          $and: [{ $eq: ['$published', true] }, { $ne: ['$deleted', true] }],
        },
        {
          name: '$metadata.name',
          description: { $ifNull: ['$metadata.description', ''] },
          tags: { $ifNull: ['$metadata.tags', []] },
          skills: { $ifNull: ['$metadata.skills', []] },
          keywords: { $ifNull: ['$metadata.keywords', []] },
          source: '$source',
        },
        '$$REMOVE',
      ],
    },
  },
};

/** What `SEARCH_STAGE` computes, for a document this backend inserts. */
function searchDocument(artifact: Artifact): MongoDocument | undefined {
  if (!(artifact.published && !artifact.deleted)) return undefined;
  return {
    name: artifact.metadata.name,
    description: artifact.metadata.description ?? '',
    tags: [...artifact.metadata.tags],
    skills: [...(artifact.metadata.skills ?? [])],
    keywords: [...(artifact.metadata.keywords ?? [])],
    source: artifact.source,
  };
}

/**
 * One word required whole on one of `fields`: case-insensitive, bounded by a
 * non-letter-or-digit or the ends. The word is `[\p{L}\p{N}]+` by
 * construction (`searchTerms`), escaped anyway.
 */
function wordClause(
  term: string,
  fields: readonly SearchField[]
): MongoDocument {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = `(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`;
  return {
    $or: fields.map((field) => ({
      [searchPath(field)]: { $regex: pattern, $options: 'i' },
    })),
  };
}

/** The query of a search: the words, ranked by `$text`, and the filter. */
function searchQuery(
  terms: readonly string[],
  fields: readonly SearchField[],
  base: MongoDocument
): MongoDocument {
  const clauses: MongoDocument[] = [
    { $text: { $search: terms.map((term) => `"${term}"`).join(' ') } },
    ...terms.map((term) => wordClause(term, fields)),
  ];
  if (Object.keys(base).length > 0) clauses.push(base);
  return { $and: clauses };
}

/** A search option this engine cannot honour, refused before any query. */
function searchRefusal(criteria: SearchCriteria): PCLError | null {
  if (criteria.fuzzy === true) {
    return failure(
      'VALIDATION_ERROR',
      'MongoDB $text has no typo tolerance: a fuzzy search is refused on the MongoDB registry backend'
    );
  }
  const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(FIELD_WEIGHTS, field)) {
      return failure(
        'VALIDATION_ERROR',
        `Cannot search field "${String(field)}"`
      );
    }
  }
  return queryRefusal({
    filter: criteria.filter,
    sort: criteria.sort,
    pagination: criteria.pagination,
  });
}

function isRegistryStateKey(key: unknown): key is RegistryStateKey {
  return (REGISTRY_STATE_KEYS as readonly unknown[]).includes(key);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BACKEND
// ═══════════════════════════════════════════════════════════════════════════════

export class MongoDBBackend implements IBackend {
  private client: MongoClientInstance | null = null;
  private artifacts: MongoCollection | null = null;
  private versions: MongoCollection | null = null;
  private accounts: MongoCollection | null = null;
  private sessions: MongoCollection | null = null;
  private audit: MongoCollection | null = null;
  /** Organisations, the name as `_id` (ADR-079). */
  private orgs: MongoCollection | null = null;
  /** The registry's own state documents, the key as `_id` (ADR-074). */
  private state: MongoCollection | null = null;
  /** Abuse reports, the report id as `_id`. */
  private reports: MongoCollection | null = null;
  /** Per reporter (`_id`), the filing instants inside the quota window. */
  private reportQuota: MongoCollection | null = null;
  private transactionsSupported = false;
  /** The open transaction's session; every operation joins it. */
  private session: MongoSession | null = null;
  private readonly prefix: string;

  constructor(private readonly config: MongoDBConfig) {
    const prefix = config.collectionPrefix ?? 'pcl_';
    if (!/^[A-Za-z0-9_]*$/.test(prefix)) {
      throw new Error(
        'MongoDB collectionPrefix may hold only letters, digits and underscores'
      );
    }
    this.prefix = prefix;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CONNECTION
  // ═══════════════════════════════════════════════════════════════════════════

  async connect(): Promise<Result<void>> {
    if (this.client !== null) return Ok(undefined);

    let driver: MongoDriver;
    try {
      driver = await loadOptionalDependency(
        'mongodb',
        FEATURE,
        // @ts-expect-error - optional peer dependency, resolved at runtime
        () => import('mongodb') as Promise<MongoDriver>
      );
    } catch (error) {
      if (error instanceof OptionalDependencyError) {
        return Err({
          code: error.code,
          message: error.message,
          span: NO_SPAN,
          cause: error,
        });
      }
      return Err(
        failure('CONNECTION_ERROR', 'Failed to load the MongoDB driver', error)
      );
    }

    let client: MongoClientInstance;
    try {
      client = new driver.MongoClient(this.config.uri, {
        ignoreUndefined: true,
        serverSelectionTimeoutMS: this.config.serverSelectionTimeoutMs ?? 5000,
        ...(this.config.auth ? { auth: { ...this.config.auth } } : {}),
      });
      await client.connect();
    } catch (error) {
      return Err(
        failure(
          'CONNECTION_ERROR',
          `Failed to connect to MongoDB: ${explain(error)}`,
          error
        )
      );
    }

    try {
      const db = client.db(this.config.database);
      await this.applySchema(db);
      const hello = await db.command({ hello: 1 });
      this.transactionsSupported =
        typeof hello.setName === 'string' || hello.msg === 'isdbgrid';
      this.artifacts = db.collection(`${this.prefix}artifacts`);
      this.versions = db.collection(`${this.prefix}versions`);
      this.accounts = db.collection(`${this.prefix}accounts`);
      this.sessions = db.collection(`${this.prefix}sessions`);
      this.audit = db.collection(`${this.prefix}audit`);
      this.orgs = db.collection(`${this.prefix}orgs`);
      this.state = db.collection(`${this.prefix}state`);
      this.reports = db.collection(`${this.prefix}reports`);
      this.reportQuota = db.collection(`${this.prefix}report_quota`);
      this.client = client;
      return Ok(undefined);
    } catch (error) {
      try {
        await client.close();
      } catch {
        // Closing is the cleanup of a failure already being reported.
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Refused to use the MongoDB registry database: ${explain(error)}`,
          error
        )
      );
    }
  }

  async disconnect(): Promise<Result<void>> {
    const client = this.client;
    if (client === null) return Ok(undefined);
    this.client = null;
    this.artifacts = null;
    this.versions = null;
    this.accounts = null;
    this.sessions = null;
    this.audit = null;
    this.orgs = null;
    this.state = null;
    this.reports = null;
    this.reportQuota = null;
    const session = this.session;
    this.session = null;
    try {
      if (session !== null) {
        await session.abortTransaction();
        await session.endSession();
      }
      await client.close();
      return Ok(undefined);
    } catch (error) {
      return Err(
        failure(
          'CONNECTION_ERROR',
          `Failed to disconnect from MongoDB: ${explain(error)}`,
          error
        )
      );
    }
  }

  isConnected(): boolean {
    return this.client !== null;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async create(artifact: NewArtifact): Promise<Result<Artifact>> {
    const refused =
      filesRefusal(artifact.files) ?? manifestRefusal(artifact.manifest);
    if (refused) return Err(refused);
    const store = this.store();
    if (!store.ok) return store;

    const now = new Date();
    const { files, manifest: declared, ...fields } = artifact;
    const manifest =
      declared === undefined ? undefined : normalizeManifest(declared);
    const created: Artifact = {
      ...fields,
      ...(files !== undefined && { files: copyArtifactFiles(files) }),
      ...(manifest !== undefined && { manifest }),
      id: artifact.id ?? randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    const search = searchDocument(created);
    try {
      await store.value.artifacts.insertOne(
        {
          ...this.toDocument(created),
          ...(search !== undefined && { search }),
        },
        this.options()
      );
      return Ok(this.toArtifact(this.toDocument(created)));
    } catch (error) {
      if (isDuplicateKey(error)) {
        return Err(
          failure(
            'DUPLICATE',
            isIdDuplicate(error)
              ? `Artifact with ID "${created.id}" already exists`
              : `Artifact with slug "${artifact.metadata.slug}" already exists`,
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create artifact: ${explain(error)}`,
          error
        )
      );
    }
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    const store = this.store();
    if (!store.ok) return store;
    try {
      const doc = await store.value.artifacts.findOne(
        { _id: id },
        this.options()
      );
      return Ok(doc === null ? null : this.toArtifact(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read artifact: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Field-level `$set` / `$unset`, so a concurrent update of another field is
   * not overwritten by a stale copy: `metadata` and `stats` merge member by
   * member, a member given as `undefined` is removed.
   */
  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    const refused =
      filesRefusal(updates.files) ?? manifestRefusal(updates.manifest);
    if (refused) return Err(refused);
    const store = this.store();
    if (!store.ok) return store;

    const set: MongoDocument = { updatedAt: new Date() };
    const unset: MongoDocument = {};
    const assign = (path: string, value: unknown): void => {
      if (value === undefined) unset[path] = '';
      else set[path] = defined(value);
    };

    for (const [group, members] of [
      ['metadata', updates.metadata],
      ['stats', updates.stats],
    ] as const) {
      if (members === undefined) continue;
      for (const [key, value] of Object.entries(members)) {
        if (!FIELD_NAME.test(key)) {
          return Err(
            failure('VALIDATION_ERROR', `Invalid ${group} field name "${key}"`)
          );
        }
        assign(`${group}.${key}`, value);
      }
    }
    for (const field of UPDATABLE) {
      if (Object.prototype.hasOwnProperty.call(updates, field)) {
        assign(field, updates[field]);
      }
    }
    // Absent leaves the files, null removes them (ADR-067 D12).
    if (updates.files !== undefined) {
      assign(
        'files',
        updates.files === null ? undefined : copyArtifactFiles(updates.files)
      );
    }
    // Absent leaves the manifest, null removes it, and one that declares
    // nothing is stored as none (ADR-077 D1).
    if (updates.manifest !== undefined) {
      assign(
        'manifest',
        updates.manifest === null
          ? undefined
          : normalizeManifest(updates.manifest)
      );
    }

    // One pipeline: the caller's values as `$literal` (a value starting with
    // `$` must never be read as a field path or an operator), the removals,
    // then `search` recomputed from the result — the index follows the write
    // in the same operation.
    const pipeline: MongoDocument[] = [
      {
        $set: Object.fromEntries(
          Object.entries(set).map(([path, value]) => [
            path,
            { $literal: value },
          ])
        ),
      },
    ];
    if (Object.keys(unset).length > 0) {
      pipeline.push({ $unset: Object.keys(unset) });
    }
    pipeline.push(SEARCH_STAGE);

    try {
      const result = await store.value.artifacts.updateOne(
        { _id: id },
        pipeline,
        this.options()
      );
      if (result.matchedCount === 0) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      const doc = await store.value.artifacts.findOne(
        { _id: id },
        this.options()
      );
      if (doc === null) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      return Ok(this.toArtifact(doc));
    } catch (error) {
      if (isDuplicateKey(error)) {
        return Err(
          failure(
            'DUPLICATE',
            'Another live artifact already has this slug',
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to update artifact: ${explain(error)}`,
          error
        )
      );
    }
  }

  async delete(id: string): Promise<Result<boolean>> {
    const store = this.store();
    if (!store.ok) return store;
    try {
      const result = await store.value.artifacts.updateOne(
        { _id: id },
        [
          {
            $set: {
              deleted: { $literal: true },
              updatedAt: { $literal: new Date() },
            },
          },
          SEARCH_STAGE,
        ],
        this.options()
      );
      return Ok(result.matchedCount > 0);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete artifact: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Versions first, then the artefact: a failure between the two leaves an
   * artefact a second purge finishes, never versions of an artefact that no
   * longer exists — the data an erasure request is about.
   */
  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    const store = this.store();
    if (!store.ok) return store;
    const field = kind === 'view' ? 'stats.views' : 'stats.downloads';
    try {
      // `$inc` is atomic on the server: two concurrent readers count two.
      const result = await store.value.artifacts.updateOne(
        { _id: id },
        { $inc: { [field]: 1 } },
        this.options()
      );
      if (result.matchedCount === 0) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      const doc = await store.value.artifacts.findOne(
        { _id: id },
        this.options()
      );
      if (doc === null) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      return Ok(this.toArtifact(doc).stats);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count an access: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * One pipeline update on the artefact's own document: the set of principals
   * and `stats.stars` change together, atomically, so two principals starring
   * at once cannot leave the count behind the set.
   */
  async setStar(
    id: string,
    principalId: string,
    starred: boolean
  ): Promise<Result<StarState>> {
    const store = this.store();
    if (!store.ok) return store;
    const current = { $ifNull: ['$starredBy', []] };
    const next = starred
      ? { $setUnion: [current, [{ $literal: principalId }]] }
      : { $setDifference: [current, [{ $literal: principalId }]] };
    try {
      const result = await store.value.artifacts.updateOne(
        { _id: id },
        [
          { $set: { starredBy: next } },
          { $set: { 'stats.stars': { $size: '$starredBy' } } },
        ],
        this.options()
      );
      if (result.matchedCount === 0) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      const doc = await store.value.artifacts.findOne(
        { _id: id },
        this.options()
      );
      if (doc === null) {
        return Err(failure('NOT_FOUND', `Artifact not found: ${id}`));
      }
      return Ok({ starred, total: this.toArtifact(doc).stats.stars });
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to record a star: ${explain(error)}`,
          error
        )
      );
    }
  }

  async purge(id: string): Promise<Result<boolean>> {
    const store = this.store();
    if (!store.ok) return store;
    try {
      await store.value.versions.deleteMany({ artifactId: id }, this.options());
      const result = await store.value.artifacts.deleteOne(
        { _id: id },
        this.options()
      );
      return Ok(result.deletedCount > 0);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to purge artifact: ${explain(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async find(query: Query): Promise<Result<Artifact[]>> {
    const store = this.store();
    if (!store.ok) return store;
    const refusal = queryRefusal(query);
    if (refusal) return Err(refusal);
    if (query.pagination?.limit === 0) return Ok([]);

    const sort: Record<string, 1 | -1> = query.sort
      ? {
          [SORT_PATHS[query.sort.field]]: query.sort.order === 'asc' ? 1 : -1,
          _id: 1,
        }
      : { createdAt: 1, _id: 1 };

    try {
      const docs = await store.value.artifacts
        .find(await this.artifactFilter(query.filter), {
          ...this.options(),
          sort,
          ...(query.pagination
            ? { skip: query.pagination.offset, limit: query.pagination.limit }
            : {}),
        })
        .toArray();
      return Ok(docs.map((doc) => this.toArtifact(doc)));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to find artifacts: ${explain(error)}`,
          error
        )
      );
    }
  }

  async count(query: Query): Promise<Result<number>> {
    const store = this.store();
    if (!store.ok) return store;
    const refusal = queryRefusal({ filter: query.filter });
    if (refusal) return Err(refusal);
    try {
      return Ok(
        await store.value.artifacts.countDocuments(
          await this.artifactFilter(query.filter),
          this.options()
        )
      );
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count artifacts: ${explain(error)}`,
          error
        )
      );
    }
  }

  async findOne(query: Query): Promise<Result<Artifact | null>> {
    const found = await this.find({
      ...query,
      pagination: { offset: 0, limit: 1 },
    });
    if (!found.ok) return found;
    return Ok(found.value[0] ?? null);
  }

  /**
   * `$text` over the `search_text` index, every word required whole on the
   * requested fields, `criteria.filter` evaluated by the server before
   * `skip`/`limit`; ranked by `textScore`, then `_id`.
   */
  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const store = this.store();
    if (!store.ok) return store;
    const terms = searchTerms(criteria.query);
    if (!terms.ok) return terms;
    const refusal = searchRefusal(criteria);
    if (refusal) return Err(refusal);
    if (criteria.pagination?.limit === 0) return Ok([]);

    const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    const sort: Record<string, SortKey> = {
      ...(criteria.sort
        ? {
            [SORT_PATHS[criteria.sort.field]]:
              criteria.sort.order === 'asc' ? 1 : -1,
          }
        : {}),
      score: { $meta: 'textScore' },
      _id: 1,
    };
    try {
      const filter = searchQuery(
        terms.value,
        fields,
        await this.artifactFilter(criteria.filter)
      );
      const docs = await store.value.artifacts
        .find(filter, {
          ...this.options(),
          projection: { score: { $meta: 'textScore' } },
          sort,
          ...(criteria.pagination
            ? {
                skip: criteria.pagination.offset,
                limit: criteria.pagination.limit,
              }
            : {}),
        })
        .toArray();
      return Ok(
        docs.map((doc) => ({
          id: String(doc._id),
          artifact: this.toArtifact(doc),
          score: typeof doc.score === 'number' ? doc.score : 0,
          scoreKind: 'textScore' as const,
        }))
      );
    } catch (error) {
      return Err(
        failure('REGISTRY_ERROR', `Failed to search: ${explain(error)}`, error)
      );
    }
  }

  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    const store = this.store();
    if (!store.ok) return store;
    const terms = searchTerms(criteria.query);
    if (!terms.ok) return terms;
    const refusal = searchRefusal({ ...criteria, pagination: undefined });
    if (refusal) return Err(refusal);
    try {
      return Ok(
        await store.value.artifacts.countDocuments(
          searchQuery(
            terms.value,
            criteria.fields ?? DEFAULT_SEARCH_FIELDS,
            await this.artifactFilter(criteria.filter)
          ),
          this.options()
        )
      );
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count search results: ${explain(error)}`,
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
    if (!isRegistryStateKey(key)) {
      return Err(failure('VALIDATION_ERROR', 'Unknown registry state key'));
    }
    if (this.state === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const doc = await this.state.findOne({ _id: key }, this.options());
      return Ok(doc === null ? null : this.toState(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read the registry state: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Compare-and-set on `version`: an insert when `expectedVersion` is null
   * (the `_id` refuses a second), an update or a deletion matched on the
   * expected version otherwise. Nothing matched is `STATE_CONFLICT`.
   */
  async writeRegistryState(
    key: RegistryStateKey,
    value: string | null,
    expectedVersion: number | null
  ): Promise<Result<StoredRegistryState | null>> {
    if (!isRegistryStateKey(key)) {
      return Err(failure('VALIDATION_ERROR', 'Unknown registry state key'));
    }
    if (value !== null && typeof value !== 'string') {
      return Err(failure('VALIDATION_ERROR', 'A registry state is JSON text'));
    }
    if (
      expectedVersion !== null &&
      (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    ) {
      return Err(
        failure(
          'VALIDATION_ERROR',
          'An expected state version is a positive integer'
        )
      );
    }
    const state = this.state;
    if (state === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const conflict = (): Result<never> =>
      Err(
        failure(
          ErrorCode.STATE_CONFLICT,
          `The registry state "${key}" changed since it was read`
        )
      );
    try {
      if (value === null) {
        if (expectedVersion === null) {
          const existing = await state.findOne({ _id: key }, this.options());
          return existing === null ? Ok(null) : conflict();
        }
        const removed = await state.deleteOne(
          { _id: key, version: expectedVersion },
          this.options()
        );
        return removed.deletedCount === 0 ? conflict() : Ok(null);
      }
      const now = new Date();
      if (expectedVersion === null) {
        try {
          await state.insertOne(
            { _id: key, value, version: 1, updatedAt: now },
            this.options()
          );
        } catch (error) {
          if (isDuplicateKey(error)) return conflict();
          throw error;
        }
        return Ok({ key, value, version: 1, updatedAt: now });
      }
      const updated = await state.updateOne(
        { _id: key, version: expectedVersion },
        { $set: { value, version: expectedVersion + 1, updatedAt: now } },
        this.options()
      );
      if (updated.matchedCount === 0) return conflict();
      return Ok({ key, value, version: expectedVersion + 1, updatedAt: now });
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write the registry state: ${explain(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async createVersion(version: NewVersion): Promise<Result<Version>> {
    const yankProblem = newVersionYankProblem(version);
    if (yankProblem) return Err(failure('VALIDATION_ERROR', yankProblem));
    const filesRefused =
      filesRefusal(version.files) ?? manifestRefusal(version.manifest);
    if (filesRefused) return Err(filesRefused);
    const store = this.store();
    if (!store.ok) return store;
    try {
      const artifact = await store.value.artifacts.findOne(
        { _id: version.artifactId },
        this.options()
      );
      if (artifact === null) {
        return Err(
          failure(
            'NOT_FOUND',
            `Artifact with ID "${version.artifactId}" not found`
          )
        );
      }
      const { manifest: declared, ...fields } = version;
      const created: Version = {
        ...fields,
        // `{}` stays `{}` on a version: absent means recorded before ADR-077.
        ...(declared !== undefined && { manifest: recordedManifest(declared) }),
        yanked: version.yanked === true,
        createdAt: new Date(),
      };
      const doc = defined({ _id: randomUUID(), ...created }) as MongoDocument;
      await store.value.versions.insertOne(doc, this.options());
      return Ok(this.toVersion(doc));
    } catch (error) {
      if (isDuplicateKey(error)) {
        return Err(
          failure(
            'DUPLICATE',
            `Version "${version.version}" already exists for artifact "${version.artifactId}"`,
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to create version: ${explain(error)}`,
          error
        )
      );
    }
  }

  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    const store = this.store();
    if (!store.ok) return store;
    try {
      const docs = await store.value.versions
        .find(
          { artifactId },
          { ...this.options(), sort: { createdAt: 1, _id: 1 } }
        )
        .toArray();
      const versions = docs.map((doc) => this.toVersion(doc));
      versions.sort((a, b) => compareVersionsDesc(a.version, b.version));
      return Ok(versions);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list versions: ${explain(error)}`,
          error
        )
      );
    }
  }

  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    const store = this.store();
    if (!store.ok) return store;
    try {
      const doc = await store.value.versions.findOne(
        { artifactId, version },
        this.options()
      );
      return Ok(doc === null ? null : this.toVersion(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to get version: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * One update of the version document: the yank fields change together and
   * nothing else does. A yank without a reason removes a reason stored before.
   */
  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const problem = versionYankProblem(yank);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.store();
    if (!store.ok) return store;
    const update: MongoDocument =
      yank === null
        ? { $set: { yanked: false }, $unset: { yankReason: '', yankedAt: '' } }
        : yank.reason === undefined
          ? {
              $set: { yanked: true, yankedAt: new Date(yank.at) },
              $unset: { yankReason: '' },
            }
          : {
              $set: {
                yanked: true,
                yankedAt: new Date(yank.at),
                yankReason: yank.reason,
              },
            };
    try {
      const result = await store.value.versions.updateOne(
        { artifactId, version },
        update,
        this.options()
      );
      const notFound = () =>
        Err(
          failure(
            'NOT_FOUND',
            `Version "${version}" of artifact "${artifactId}" not found`
          )
        );
      if (result.matchedCount === 0) return notFound();
      const doc = await store.value.versions.findOne(
        { artifactId, version },
        this.options()
      );
      return doc === null ? notFound() : Ok(this.toVersion(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write the yank of a version: ${explain(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Uniqueness of the id, the username and the email is decided by the
   * server's unique indexes (`_id`, `usernameKey`, `emailKey`), so two
   * concurrent registrations of one name cannot both be stored.
   */
  async createAccount(account: NewAccount): Promise<Result<Account>> {
    const problem = accountProblem(account);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.accountStore();
    if (!store.ok) return store;
    const now = new Date();
    const doc = defined({
      _id: account.id,
      username: account.username,
      usernameKey: accountKey(account.username),
      email: account.email,
      emailKey: accountKey(account.email),
      passwordHash: account.passwordHash,
      fullName: account.fullName,
      roles: [...account.roles],
      createdAt: now,
      updatedAt: now,
    }) as MongoDocument;
    try {
      await store.value.accounts.insertOne(doc, this.options());
      return Ok(this.toAccount(doc));
    } catch (error) {
      if (!isDuplicateKey(error)) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Failed to create account: ${explain(error)}`,
            error
          )
        );
      }
      const field =
        accountDuplicateField(error) ??
        (await this.takenAccountField(store.value.accounts, account));
      return Err({
        ...failure(
          'DUPLICATE',
          field === null
            ? 'An account with this id, username or email already exists'
            : `An account with this ${field} already exists`,
          error
        ),
        ...(field === null ? {} : { details: { field } }),
      });
    }
  }

  async readAccount(id: string): Promise<Result<Account | null>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const doc = await store.value.accounts.findOne(
        { _id: id },
        this.options()
      );
      return Ok(doc === null ? null : this.toAccount(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read account: ${explain(error)}`,
          error
        )
      );
    }
  }

  async findAccount(lookup: AccountLookup): Promise<Result<Account | null>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    const filter =
      'username' in lookup
        ? { usernameKey: accountKey(String(lookup.username)) }
        : { emailKey: accountKey(String(lookup.email)) };
    try {
      const doc = await store.value.accounts.findOne(filter, this.options());
      return Ok(doc === null ? null : this.toAccount(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to find account: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Every account, oldest first; ties break on `_id` (the account id), which
   * the server compares in binary order — code-point order for strings.
   */
  async listAccounts(): Promise<Result<Account[]>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const docs = await store.value.accounts
        .find({}, { ...this.options(), sort: { createdAt: 1, _id: 1 } })
        .toArray();
      return Ok(docs.map((doc) => this.toAccount(doc)));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list accounts: ${explain(error)}`,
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
    const store = this.accountStore();
    if (!store.ok) return store;
    const set: MongoDocument = { updatedAt: new Date() };
    if (update.passwordHash !== undefined) {
      set.passwordHash = update.passwordHash;
    }
    try {
      const result = await store.value.accounts.updateOne(
        { _id: id },
        { $set: set },
        this.options()
      );
      const notFound = () =>
        Err(failure('NOT_FOUND', `Account "${id}" not found`));
      if (result.matchedCount === 0) return notFound();
      const doc = await store.value.accounts.findOne(
        { _id: id },
        this.options()
      );
      return doc === null ? notFound() : Ok(this.toAccount(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to update account: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * The account first, then its sessions: a session saved in between finds
   * no account and is refused, so none survives the erasure.
   */
  async deleteAccount(id: string): Promise<Result<boolean>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const removed = await store.value.accounts.deleteOne(
        { _id: id },
        this.options()
      );
      await store.value.sessions.deleteMany({ accountId: id }, this.options());
      // Its stars go with it (ADR-065): each starred artefact through the
      // same atomic pipeline `setStar` uses, so a count never leaves its set.
      const artifacts = this.store();
      if (!artifacts.ok) return artifacts;
      const starred = await artifacts.value.artifacts
        .find({ starredBy: id }, this.options())
        .toArray();
      for (const doc of starred) {
        await artifacts.value.artifacts.updateOne(
          { _id: doc._id },
          [
            {
              $set: {
                starredBy: {
                  $setDifference: [
                    { $ifNull: ['$starredBy', []] },
                    [{ $literal: id }],
                  ],
                },
              },
            },
            { $set: { 'stats.stars': { $size: '$starredBy' } } },
          ],
          this.options()
        );
      }
      // The reports it filed stay, without who filed them; its quota
      // document goes.
      const reports = this.reportStore();
      if (!reports.ok) return reports;
      await reports.value.reports.updateMany(
        { reporterPrincipalId: id },
        [{ $set: { reporterPrincipalId: { $literal: null } } }],
        this.options()
      );
      await reports.value.quota.deleteOne({ _id: id }, this.options());
      return Ok(removed.deletedCount > 0);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete account: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Insert, then prune the account's sessions: expired ones, and beyond
   * `bounds.keep` live ones those expiring soonest (`sessionsToDrop`). The
   * digest is the document's `_id`, so a taken digest is refused by the
   * server.
   */
  async saveSession(
    session: Session,
    bounds: SessionBounds
  ): Promise<Result<void>> {
    const problem = sessionProblem(session, bounds);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const owner = await store.value.accounts.findOne(
        { _id: session.accountId },
        this.options()
      );
      if (owner === null) {
        return Err(
          failure('NOT_FOUND', `Account "${session.accountId}" not found`)
        );
      }
      await store.value.sessions.insertOne(
        {
          _id: session.digest,
          accountId: session.accountId,
          expiresAt: new Date(session.expiresAt),
        },
        this.options()
      );
      const owned = await store.value.sessions
        .find({ accountId: session.accountId }, this.options())
        .toArray();
      const drop = sessionsToDrop(
        owned.map((doc) => this.toSession(doc)),
        bounds
      );
      if (drop.size > 0) {
        await store.value.sessions.deleteMany(
          { _id: { $in: [...drop] } },
          this.options()
        );
      }
      return Ok(undefined);
    } catch (error) {
      if (isDuplicateKey(error)) {
        return Err(
          failure(
            'DUPLICATE',
            'A session with this digest already exists',
            error
          )
        );
      }
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to save session: ${explain(error)}`,
          error
        )
      );
    }
  }

  /** `findOneAndDelete`: one atomic operation on the server. */
  async takeSession(
    digest: string,
    now: Date
  ): Promise<Result<Session | null>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const doc = await store.value.sessions.findOneAndDelete(
        { _id: digest },
        { ...this.options(), includeResultMetadata: false }
      );
      if (doc === null) return Ok(null);
      const session = this.toSession(doc);
      return Ok(session.expiresAt.getTime() <= now.getTime() ? null : session);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to take session: ${explain(error)}`,
          error
        )
      );
    }
  }

  async deleteSessions(accountId: string): Promise<Result<number>> {
    const store = this.accountStore();
    if (!store.ok) return store;
    try {
      const removed = await store.value.sessions.deleteMany(
        { accountId },
        this.options()
      );
      return Ok(removed.deletedCount);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to delete sessions: ${explain(error)}`,
          error
        )
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ORGANISATIONS (ADR-079)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * One `insertOne` keyed by the name as `_id`: the unique `_id` decides
   * which of two concurrent claims creates the organisation; the loser reads
   * it back.
   */
  async claimOrg(name: string, principalId: string): Promise<Result<OrgClaim>> {
    const problem = orgNameProblem(name) ?? orgMembersProblem([principalId]);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const orgs = this.orgs;
    if (orgs === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const now = new Date();
    try {
      await orgs.insertOne(
        { _id: name, members: [principalId], createdAt: now, updatedAt: now },
        this.options()
      );
      return Ok({
        org: { name, members: [principalId], createdAt: now, updatedAt: now },
        claimed: true,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) {
        return Err(
          failure(
            'REGISTRY_ERROR',
            `Failed to claim an organisation: ${explain(error)}`,
            error
          )
        );
      }
    }
    const existing = await this.readOrg(name);
    if (!existing.ok) return existing;
    if (existing.value === null) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Organisation "${name}" was neither created nor found`
        )
      );
    }
    return Ok({ org: existing.value, claimed: false });
  }

  async readOrg(name: string): Promise<Result<Organization | null>> {
    const orgs = this.orgs;
    if (orgs === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const document = await orgs.findOne({ _id: name }, this.options());
      return Ok(document === null ? null : orgFrom(document));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read an organisation: ${explain(error)}`,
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
    const orgs = this.orgs;
    if (orgs === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const updated = await orgs.updateOne(
        { _id: name },
        { $set: { members: [...members], updatedAt: new Date() } },
        this.options()
      );
      if (updated.matchedCount === 0) {
        return Err(failure('NOT_FOUND', `Organisation "${name}" not found`));
      }
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to set the members of an organisation: ${explain(error)}`,
          error
        )
      );
    }
    const read = await this.readOrg(name);
    if (!read.ok) return read;
    if (read.value === null) {
      return Err(failure('NOT_FOUND', `Organisation "${name}" not found`));
    }
    return Ok(read.value);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ABUSE REPORTS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * An open duplicate is looked for first, so a refused filing spends no
   * quota; then a slot of the reporter's quota is taken by compare-and-set;
   * then the report is inserted. A duplicate that slipped in between is
   * refused by `open_unique`, and the slot is given back.
   */
  async fileReport(
    report: NewReport,
    quota: ReportQuota
  ): Promise<Result<ArtifactReport>> {
    const problem = newReportProblem(report);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.reportStore();
    if (!store.ok) return store;
    const { reports, quota: quotas } = store.value;
    try {
      const open = await reports.findOne(
        {
          reporterPrincipalId: report.reporterPrincipalId,
          artifactId: report.artifactId,
          version: report.version,
          status: 'open',
        },
        this.options()
      );
      if (open !== null) return Err(duplicateReport());

      // Quota documents of reporters with no filing in the window hold
      // nothing the quota reads: removed here as well as by their TTL index.
      await quotas.deleteMany({ lastAt: { $lt: quota.since } }, this.options());
      const slot = await this.takeQuotaSlot(quotas, report, quota);
      if (!slot.ok) return slot;
      if (!slot.value) return Err(reportQuotaExceeded(quota.limit));

      try {
        await reports.insertOne(
          {
            _id: report.id,
            artifactId: report.artifactId,
            version: report.version,
            reporterPrincipalId: report.reporterPrincipalId,
            reason: report.reason,
            filedAt: new Date(report.filedAt),
            status: 'open',
            resolvedBy: null,
            resolvedAt: null,
            resolution: null,
          },
          this.options()
        );
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        const released = await this.releaseQuotaSlot(quotas, report, quota);
        if (isIdDuplicate(error)) {
          return Err(
            failure('DUPLICATE', `Report "${report.id}" already exists`, error)
          );
        }
        return Err(
          released
            ? duplicateReport()
            : {
                ...duplicateReport(),
                details: { quotaSlotReleased: false },
              }
        );
      }
      return Ok(openReport(report));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to file a report: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Takes one slot of the reporter's quota: true when taken, false when the
   * quota is used. Each attempt reads the document and replaces its list only
   * if it is still the list read — another filing in between makes the
   * update match nothing, and the attempt is made again on what is stored.
   */
  private async takeQuotaSlot(
    quotas: MongoCollection,
    report: NewReport,
    quota: ReportQuota
  ): Promise<Result<boolean>> {
    const at = new Date(report.filedAt);
    const attempts = quota.limit + QUOTA_MARGIN;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const doc = await quotas.findOne(
        { _id: report.reporterPrincipalId },
        this.options()
      );
      if (doc === null) {
        try {
          await quotas.insertOne(
            { _id: report.reporterPrincipalId, slots: [at], lastAt: at },
            this.options()
          );
          return Ok(true);
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          continue;
        }
      }
      const stored = quotaSlots(doc);
      const live = stored.filter(
        (slot) => slot.getTime() >= quota.since.getTime()
      );
      if (live.length >= quota.limit) return Ok(false);
      const next = [...live, at];
      const lastAt = new Date(Math.max(...next.map((slot) => slot.getTime())));
      const swapped = await quotas.updateOne(
        { _id: report.reporterPrincipalId, slots: stored },
        { $set: { slots: next, lastAt } },
        this.options()
      );
      if (swapped.matchedCount === 1) return Ok(true);
    }
    return Err(
      failure(
        'REGISTRY_ERROR',
        `Failed to file a report: the reporter's quota changed on each of ${attempts} attempts`
      )
    );
  }

  /** Gives back the slot `takeQuotaSlot` took for `report`; false if it could not. */
  private async releaseQuotaSlot(
    quotas: MongoCollection,
    report: NewReport,
    quota: ReportQuota
  ): Promise<boolean> {
    const at = report.filedAt.getTime();
    for (let attempt = 0; attempt < quota.limit + QUOTA_MARGIN; attempt++) {
      const doc = await quotas.findOne(
        { _id: report.reporterPrincipalId },
        this.options()
      );
      if (doc === null) return true;
      const stored = quotaSlots(doc);
      const index = stored.findIndex((slot) => slot.getTime() === at);
      if (index === -1) return true;
      const next = stored.filter((_, i) => i !== index);
      const swapped = await quotas.updateOne(
        { _id: report.reporterPrincipalId, slots: stored },
        { $set: { slots: next } },
        this.options()
      );
      if (swapped.matchedCount === 1) return true;
    }
    return false;
  }

  async readReport(id: string): Promise<Result<ArtifactReport | null>> {
    const store = this.reportStore();
    if (!store.ok) return store;
    try {
      const doc = await store.value.reports.findOne(
        { _id: id },
        this.options()
      );
      return Ok(doc === null ? null : reportOf(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read a report: ${explain(error)}`,
          error
        )
      );
    }
  }

  async listReports(query: ReportQuery): Promise<Result<ArtifactReport[]>> {
    const problem = reportQueryProblem(query);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.reportStore();
    if (!store.ok) return store;
    try {
      const docs = await store.value.reports
        .find(reportFilter(query), {
          ...this.options(),
          sort: { filedAt: -1, _id: -1 },
          skip: query.offset,
          limit: query.limit,
        })
        .toArray();
      return Ok(docs.map(reportOf));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to list reports: ${explain(error)}`,
          error
        )
      );
    }
  }

  async countReports(
    query: Omit<ReportQuery, 'offset' | 'limit'>
  ): Promise<Result<number>> {
    const store = this.reportStore();
    if (!store.ok) return store;
    try {
      return Ok(
        await store.value.reports.countDocuments(
          reportFilter(query),
          this.options()
        )
      );
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to count reports: ${explain(error)}`,
          error
        )
      );
    }
  }

  /** One conditional update: of two resolutions, one finds the report open. */
  async resolveReport(
    id: string,
    resolution: ReportResolution
  ): Promise<Result<ArtifactReport>> {
    const problem = reportResolutionRecordProblem(resolution);
    if (problem) return Err(failure('VALIDATION_ERROR', problem));
    const store = this.reportStore();
    if (!store.ok) return store;
    try {
      const updated = await store.value.reports.updateOne(
        { _id: id, status: 'open' },
        {
          $set: {
            status: 'resolved',
            resolvedBy: resolution.resolvedBy,
            resolvedAt: new Date(resolution.resolvedAt),
            resolution: resolution.resolution,
          },
        },
        this.options()
      );
      const doc = await store.value.reports.findOne(
        { _id: id },
        this.options()
      );
      if (doc === null) return Err(reportNotFound(id));
      if (updated.matchedCount === 0) return Err(alreadyResolved(id));
      return Ok(reportOf(doc));
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to resolve a report: ${explain(error)}`,
          error
        )
      );
    }
  }

  async forgetReporters(before: Date): Promise<Result<number>> {
    const store = this.reportStore();
    if (!store.ok) return store;
    try {
      const changed = await store.value.reports.updateMany(
        {
          reporterPrincipalId: { $type: 'string' },
          resolvedAt: { $lt: before },
        },
        [{ $set: { reporterPrincipalId: { $literal: null } } }],
        this.options()
      );
      return Ok(changed.matchedCount);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to forget reporters: ${explain(error)}`,
          error
        )
      );
    }
  }

  private reportStore(): Result<{
    reports: MongoCollection;
    quota: MongoCollection;
  }> {
    if (this.reports === null || this.reportQuota === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    return Ok({ reports: this.reports, quota: this.reportQuota });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              AUDIT TRAIL (ADR-075)
  // ═══════════════════════════════════════════════════════════════════════════

  async appendAudit(
    entry: AuditEntry,
    sweep: AuditRetentionSweep
  ): Promise<Result<void>> {
    const audit = this.audit;
    if (audit === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      // No session option: an entry stays when a transaction is aborted.
      await audit.insertOne({
        _id: entry.id,
        at: entry.at,
        principal: entry.principal,
        action: entry.action,
        outcome: entry.outcome,
        artifactId: entry.artifactId,
        details: { ...entry.details },
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
      });
      const expired = await audit
        .find(
          { at: { $lt: sweep.before } },
          { sort: { at: 1 }, limit: sweep.limit }
        )
        .toArray();
      if (expired.length > 0) {
        await audit.deleteMany({
          _id: { $in: expired.map((doc) => doc._id) },
        });
      }
      return Ok(undefined);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to write the audit entry: ${explain(error)}`,
          error
        )
      );
    }
  }

  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    const audit = this.audit;
    if (audit === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    const filter: MongoDocument = {};
    if (query.artifactId !== undefined) filter.artifactId = query.artifactId;
    if (query.principal !== undefined) filter.principal = query.principal;
    if (query.action !== undefined) filter.action = query.action;
    const at: MongoDocument = {};
    if (query.since !== undefined) at.$gte = query.since;
    if (query.until !== undefined) at.$lt = query.until;
    if (Object.keys(at).length > 0) filter.at = at;
    try {
      const docs = await audit
        .find(filter, {
          sort: { at: -1, _id: -1 },
          skip: query.offset,
          limit: query.limit,
        })
        .toArray();
      return Ok(
        docs.map((doc) =>
          auditEntryFrom({
            id: doc._id,
            at: doc.at,
            principal: doc.principal,
            action: doc.action,
            outcome: doc.outcome,
            artifactId: doc.artifactId ?? null,
            details: doc.details,
            ipAddress: doc.ipAddress ?? null,
            userAgent: doc.userAgent ?? null,
          })
        )
      );
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to read the audit trail: ${explain(error)}`,
          error
        )
      );
    }
  }

  async purgeAudit(before: Date): Promise<Result<number>> {
    const audit = this.audit;
    if (audit === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    try {
      const removed = await audit.deleteMany({ at: { $lt: before } });
      return Ok(removed.deletedCount);
    } catch (error) {
      return Err(
        failure(
          'REGISTRY_ERROR',
          `Failed to purge the audit trail: ${explain(error)}`,
          error
        )
      );
    }
  }

  /**
   * Which of an account's unique fields is taken, by asking the server — for
   * a duplicate-key error that carried no `keyPattern`. Null when none is
   * found any more (the holder was erased in between).
   */
  private async takenAccountField(
    accounts: MongoCollection,
    account: NewAccount
  ): Promise<'id' | 'username' | 'email' | null> {
    const probes: readonly ['id' | 'username' | 'email', MongoDocument][] = [
      ['id', { _id: account.id }],
      ['username', { usernameKey: accountKey(account.username) }],
      ['email', { emailKey: accountKey(account.email) }],
    ];
    for (const [field, filter] of probes) {
      if ((await accounts.findOne(filter, this.options())) !== null) {
        return field;
      }
    }
    return null;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              TRANSACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * One open transaction at a time; every operation of this backend joins it
   * until it commits or rolls back. A standalone server has no transactions:
   * refused here, rather than discovered at the first write.
   */
  async beginTransaction(): Promise<Result<Transaction>> {
    if (this.client === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    if (this.session !== null) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          'A transaction is already open on this backend'
        )
      );
    }
    if (!this.transactionsSupported) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          'This MongoDB deployment does not support transactions: they need a replica set or a sharded cluster'
        )
      );
    }

    let session: MongoSession;
    try {
      session = this.client.startSession();
      session.startTransaction();
    } catch (error) {
      return Err(
        failure(
          'TRANSACTION_ERROR',
          `Failed to begin transaction: ${explain(error)}`,
          error
        )
      );
    }
    this.session = session;

    const id = randomUUID();
    let finished: 'committed' | 'rolled back' | null = null;
    const finish = async (
      outcome: 'committed' | 'rolled back',
      call: () => Promise<unknown>
    ): Promise<Result<void>> => {
      if (finished !== null) {
        return Err(
          failure('TRANSACTION_ERROR', `Transaction ${id} already ${finished}`)
        );
      }
      finished = outcome;
      if (this.session === session) this.session = null;
      try {
        await call();
        return Ok(undefined);
      } catch (error) {
        return Err(
          failure(
            'TRANSACTION_ERROR',
            `Failed to ${outcome === 'committed' ? 'commit' : 'roll back'} transaction: ${explain(error)}`,
            error
          )
        );
      } finally {
        await session.endSession().catch(() => undefined);
      }
    };

    return Ok({
      id,
      commit: () => finish('committed', () => session.commitTransaction()),
      rollback: () => finish('rolled back', () => session.abortTransaction()),
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              INTERNALS
  // ═══════════════════════════════════════════════════════════════════════════

  private store(): Result<{
    artifacts: MongoCollection;
    versions: MongoCollection;
  }> {
    if (this.artifacts === null || this.versions === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    return Ok({ artifacts: this.artifacts, versions: this.versions });
  }

  /**
   * The server-side filter of `filter`, `yanked` included: the yanked
   * versions are read first, and the artefacts whose head is one of them are
   * matched — or excluded — by the server, before `skip` and `limit`.
   */
  private async artifactFilter(
    filter: QueryFilter | undefined
  ): Promise<MongoDocument> {
    const base = filterDocument(filter);
    if (filter?.yanked === undefined) return base;
    const store = this.store();
    if (!store.ok) throw new Error(store.error.message);
    const yanked = await store.value.versions
      .find({ yanked: true }, this.options())
      .toArray();
    const heads = headClauses(
      yanked.map((doc) => ({
        artifactId: String(doc.artifactId),
        version: String(doc.version),
      }))
    );
    let clause: MongoDocument | null;
    if (filter.yanked) {
      // No yanked version: nothing can match. `$in: []` matches no document.
      clause = heads.length > 0 ? { $or: heads } : { _id: { $in: [] } };
    } else {
      clause = heads.length > 0 ? { $nor: heads } : null;
    }
    if (clause === null) return base;
    return Object.keys(base).length === 0 ? clause : { $and: [base, clause] };
  }

  private accountStore(): Result<{
    accounts: MongoCollection;
    sessions: MongoCollection;
  }> {
    if (this.accounts === null || this.sessions === null) {
      return Err(failure('CONNECTION_ERROR', 'Backend not connected'));
    }
    return Ok({ accounts: this.accounts, sessions: this.sessions });
  }

  private options(): SessionOption {
    return this.session === null ? {} : { session: this.session };
  }

  /**
   * Creates the specified indexes and records the schema version, or throws
   * on a database recording a version this backend does not know.
   */
  private async applySchema(db: MongoDb): Promise<void> {
    const schema = db.collection(`${this.prefix}schema`);
    const recorded = await schema.findOne({ _id: SCHEMA_DOCUMENT_ID });
    if (
      recorded !== null &&
      !KNOWN_SCHEMA_VERSIONS.includes(recorded.version as number)
    ) {
      throw new Error(
        `it records schema version ${JSON.stringify(recorded.version)}, and this backend knows versions ${KNOWN_SCHEMA_VERSIONS.join(' and ')} only`
      );
    }

    const spec = await readIndexFile();
    for (const name of COLLECTIONS) {
      const collection = db.collection(`${this.prefix}${name}`);
      for (const index of spec.collections[name].indexes) {
        await collection.createIndex(index.key, {
          name: index.name,
          ...(index.unique ? { unique: true } : {}),
          ...(index.partialFilterExpression
            ? { partialFilterExpression: index.partialFilterExpression }
            : {}),
          ...(index.weights ? { weights: index.weights } : {}),
          ...(index.default_language
            ? { default_language: index.default_language }
            : {}),
          ...(index.language_override
            ? { language_override: index.language_override }
            : {}),
          ...(index.expireAfterSeconds !== undefined
            ? { expireAfterSeconds: index.expireAfterSeconds }
            : {}),
        });
      }
    }

    if (recorded === null) {
      try {
        await schema.insertOne({
          _id: SCHEMA_DOCUMENT_ID,
          version: SCHEMA_VERSION,
        });
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    } else if (recorded.version !== SCHEMA_VERSION) {
      if ((recorded.version as number) < 5) {
        // Before 5 no document carried `search`: every artefact gets it, or
        // loses it, once — the same stage every write applies.
        await db
          .collection(`${this.prefix}artifacts`)
          .updateMany({}, [SEARCH_STAGE]);
      }
      // Recorded only once every index of the new version exists. Matched on
      // the old version, so two processes upgrading at once both succeed.
      await schema.updateOne(
        { _id: SCHEMA_DOCUMENT_ID, version: recorded.version },
        { $set: { version: SCHEMA_VERSION } }
      );
    }
  }

  private toDocument(artifact: Artifact): MongoDocument {
    const { id, ...rest } = artifact;
    return defined({ _id: id, ...rest }) as MongoDocument;
  }

  private toArtifact(doc: MongoDocument): Artifact {
    // `starredBy` is the star relation (ADR-056): principal ids, never part
    // of an artefact a reader receives.
    // `search` is the index's copy and `score` a search's rank (ADR-074):
    // neither is part of the artefact.
    const {
      _id,
      starredBy: _starredBy,
      files: storedFiles,
      manifest: storedHeadManifest,
      search: _search,
      score: _score,
      ...rest
    } = doc;
    const stored = rest as unknown as Artifact;
    const stats = stored.stats ?? { downloads: 0, stars: 0, views: 0 };
    // A list this backend would not write is refused, never served; a
    // document without one — written before ADR-067 D12 — has none.
    const files = storedArtifactFiles(storedFiles);
    const manifest = storedManifest(storedHeadManifest);
    return {
      ...stored,
      ...(files !== undefined && { files }),
      ...(manifest !== undefined && { manifest }),
      id: String(_id),
      createdAt: toDate(stored.createdAt, 'createdAt'),
      updatedAt: toDate(stored.updatedAt, 'updatedAt'),
      published: stored.published === true,
      deleted: stored.deleted === true,
      stats: {
        ...stats,
        ...(stats.lastAccessed !== undefined
          ? { lastAccessed: toDate(stats.lastAccessed, 'lastAccessed') }
          : {}),
      },
      ...(stored.approvals !== undefined
        ? {
            approvals: stored.approvals.map((approval) => ({
              ...approval,
              approvedAt: toDate(approval.approvedAt, 'approvedAt'),
            })),
          }
        : {}),
    };
  }

  /** A state document read back, refused when it is not one. */
  private toState(doc: MongoDocument): StoredRegistryState {
    if (
      !isRegistryStateKey(doc._id) ||
      typeof doc.value !== 'string' ||
      !Number.isInteger(doc.version)
    ) {
      throw new Error('a stored registry state is malformed');
    }
    return {
      key: doc._id,
      value: doc.value,
      version: doc.version as number,
      updatedAt: toDate(doc.updatedAt, 'updatedAt'),
    };
  }

  /**
   * A version document as a `Version`. One written before ADR-065 has no
   * `yanked` and reads as not yanked; yank fields are read only on a yanked
   * version, so `yankedAt` is present exactly when `yanked` is true.
   */
  private toVersion(doc: MongoDocument): Version {
    const {
      _id: _ignored,
      yanked,
      yankReason,
      yankedAt,
      files: storedFiles,
      manifest: storedVersionManifest,
      ...rest
    } = doc;
    const stored = rest as unknown as Omit<
      Version,
      'yanked' | 'yankReason' | 'yankedAt' | 'files' | 'manifest'
    >;
    const files = storedArtifactFiles(storedFiles);
    const manifest = storedRecordedManifest(storedVersionManifest);
    const base = {
      ...stored,
      ...(files !== undefined && { files }),
      ...(manifest !== undefined && { manifest }),
      createdAt: toDate(stored.createdAt, 'createdAt'),
      published: stored.published === true,
    };
    if (yanked !== true) return { ...base, yanked: false };
    return {
      ...base,
      yanked: true,
      yankedAt: toDate(yankedAt, 'yankedAt'),
      ...(typeof yankReason === 'string' ? { yankReason } : {}),
    };
  }

  private toAccount(doc: MongoDocument): Account {
    const {
      _id,
      usernameKey: _usernameKey,
      emailKey: _emailKey,
      fullName,
      roles,
      ...rest
    } = doc;
    const stored = rest as unknown as Omit<
      Account,
      'id' | 'fullName' | 'roles'
    >;
    if (!Array.isArray(roles) || roles.some((r) => typeof r !== 'string')) {
      throw new Error('stored account roles are not a list of strings');
    }
    return {
      id: String(_id),
      username: String(stored.username),
      email: String(stored.email),
      passwordHash: String(stored.passwordHash),
      ...(typeof fullName === 'string' ? { fullName } : {}),
      roles: roles as string[],
      createdAt: toDate(stored.createdAt, 'createdAt'),
      updatedAt: toDate(stored.updatedAt, 'updatedAt'),
    };
  }

  private toSession(doc: MongoDocument): Session {
    return {
      digest: String(doc._id),
      accountId: String(doc.accountId),
      expiresAt: toDate(doc.expiresAt, 'expiresAt'),
    };
  }
}
