/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Enhanced Registry System - Core Interfaces (Phase 1.2A)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Multi-backend registry with advanced search, versioning, security, and caching.
 *
 * @packageDocumentation
 * @module @pcl/registry/interfaces
 * @version 2.0.0
 */

import type { DetachedSignature } from '../security/signature';
import type { Result } from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              ARTIFACT TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Artifact type enum
 */
export enum ArtifactType {
  PERSONA = 'persona',
  TEAM = 'team',
  WORKFLOW = 'workflow',
  SKILL = 'skill',
}

/**
 * Artifact metadata
 */
export interface ArtifactMetadata {
  /** Human-readable name */
  name: string;
  /** URL-friendly slug (auto-generated if not provided) */
  slug?: string;
  /** Short description */
  description?: string;
  /** Semantic version (e.g., "1.2.3") */
  version: string;
  /** Author information */
  author?: string;
  /** Author email */
  authorEmail?: string;
  /** Organization name */
  organization?: string;
  /** License (e.g., "MIT", "Apache-2.0") */
  license?: string;
  /** Repository URL */
  repository?: string;
  /** Homepage URL */
  homepage?: string;
  /** Tags for categorization */
  tags: string[];
  /** Skills (for personas) */
  skills?: string[];
  /** Keywords for search */
  keywords?: string[];
  /** Custom metadata */
  custom?: Record<string, unknown>;
}

/**
 * Artifact statistics
 */
/**
 * A partial artifact update.
 *
 * `metadata` and `stats` merge field by field, which is what every backend
 * does and what `UpdateArtifactSchema` accepts; `Partial<Artifact>` said they
 * had to arrive complete, so changing one field was not expressible in the
 * type even though it is the operation the code performs.
 */
export type ArtifactUpdate = Omit<
  Partial<Artifact>,
  'metadata' | 'stats' | 'files'
> & {
  readonly metadata?: Partial<ArtifactMetadata>;
  readonly stats?: Partial<ArtifactStats>;
  /**
   * The files to store instead of the current ones; `null` removes them,
   * absent leaves them (ADR-067 D12).
   */
  readonly files?: readonly ArtifactFile[] | null;
};

/**
 * A file an artefact carries beside its source (ADR-067 D12): a pinned table
 * its source names, at its path relative to the `.pcl`, normalized (`/`
 * separators, no `./`, no `..`). The text is the one the project reader
 * returned — BOM removed, CRLF as LF — so its SHA-256 is the pin. Bounded and
 * validated by `src/registry/files.ts`.
 */
export interface ArtifactFile {
  readonly path: string;
  readonly text: string;
}

/** A counter a reader moves (ADR-056). */
export type AccessKind = 'view' | 'download';

/** Whether the acting principal stars an artefact, and its total of stars. */
export interface StarState {
  readonly starred: boolean;
  readonly total: number;
}

/**
 * An artefact as a backend stores it new. `id` is set only by an import that
 * preserves identities (`transfer.ts`); `RegistryManager` never passes one.
 */
export type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'> & {
  readonly id?: string;
};

export interface ArtifactStats {
  /** Download count */
  downloads: number;
  /** Star count */
  stars: number;
  /** View count */
  views: number;
  /** Last accessed timestamp */
  lastAccessed?: Date;
}

/**
 * Base artifact interface
 */
export interface Artifact {
  /** Unique identifier (UUID v4) */
  id: string;
  /** Artifact type */
  type: ArtifactType;
  /** Metadata */
  metadata: ArtifactMetadata;
  /** PCL source code */
  source: string;
  /**
   * The pinned tables the source names, carried with it (ADR-067 D12): never
   * an empty list — an artefact with none has no `files`, as one written
   * before the field existed reads. Their integrity is the pins in `source`.
   */
  files?: readonly ArtifactFile[];
  /** Payload data (for serialized artifacts) */
  payload?: any;
  /** Statistics */
  stats: ArtifactStats;
  /** Created timestamp */
  createdAt: Date;
  /** Updated timestamp */
  updatedAt: Date;
  /** Published flag */
  published: boolean;
  /** Deleted flag (soft delete) */
  deleted: boolean;
  /**
   * Provenance: the detached signature the artefact was published with
   * (ADR-012 D6).
   *
   * A consumer can verify what it pulled without a side channel, which is why
   * `registry remote` was sequenced behind signing: a remote registry serving
   * unsigned artefacts is an OWASP A03 hole.
   */
  signature?: DetachedSignature;
  /**
   * Approvals recorded against this artefact (ADR-012 D7).
   *
   * Separate from the signature on purpose. A signature says **who produced**
   * an artefact; an approval says **who signed off on it**. Keeping them apart
   * means revoking an approval does not require re-signing, and a key holder
   * does not become an approver by accident.
   */
  approvals?: readonly ArtifactApproval[];
  /**
   * Who may do what to this artefact (ADR-059). Absent on an artefact written
   * before object authorization existed: such an artefact is **unowned**, and
   * only an administrator may change it.
   */
  access?: ArtifactAccess;
}

/**
 * The object-level access list of one artefact (ADR-059).
 *
 * Three roles, each a list of principal ids:
 *
 * - `owner` reads, updates, publishes, deletes, restores, purges and changes
 *   this list;
 * - `editors` read, update and publish;
 * - `viewers` read.
 *
 * Anyone may read an artefact that is published and not deleted.
 */
export interface ArtifactAccess {
  readonly owner: string;
  readonly editors: readonly string[];
  readonly viewers: readonly string[];
}

/**
 * Who is acting on the registry (ADR-059). Built by the host from what it
 * authenticated — never from request input. `admin` is held by an operator
 * that owns the storage itself.
 */
export interface Principal {
  readonly id: string;
  readonly admin?: boolean;
}

/** An operation on one artefact, as the access check names it (ADR-059). */
export type RegistryAction =
  | 'read'
  | 'update'
  | 'publish'
  | 'delete'
  | 'restore'
  | 'purge'
  | 'share'
  | 'yank';

/** One recorded sign-off on a specific manifest (ADR-012 D7). */
export interface ArtifactApproval {
  /** Who approved. An opaque label the host maps to a person or a system. */
  readonly approver: string;
  readonly approvedAt: Date;
  /**
   * The manifest digest approved.
   *
   * An approval is for a **specific** artefact, never for a name: without the
   * digest, "Auditor is approved" would survive every later edit, which is the
   * replay hole a signature alone does not close.
   */
  readonly manifestDigest: string;
  /** Free-text reason, kept for the audit trail. */
  readonly note?: string;
}

/**
 * Artifact with dependencies
 */
export interface ArtifactWithDependencies extends Artifact {
  /** Dependency IDs */
  dependencies: string[];
}

/**
 * One recorded version of an artefact: an immutable snapshot of its source.
 *
 * `RegistryManager` records one each time a version is published, before the
 * artefact's head is flipped, and refuses to publish a version number again
 * with different source — the bytes a lock file pinned stay the bytes the
 * registry serves.
 */
export interface Version {
  /** Artifact ID */
  artifactId: string;
  /** Semantic version */
  version: string;
  /** PCL source code */
  source: string;
  /**
   * The files recorded with this version's source (ADR-067 D12), as
   * immutable as the source; absent when it carries none.
   */
  files?: readonly ArtifactFile[];
  /** Created timestamp */
  createdAt: Date;
  /** Changelog */
  changelog?: string;
  /** Published flag */
  published: boolean;
  /**
   * Withdrawn from new installs (ADR-065), never erased: its source stays
   * readable at its exact number, a lock file pinning it still installs it,
   * and it leaves default listings. `yankedAt` is present exactly when
   * `yanked` is true; `yankReason` may accompany it.
   */
  yanked: boolean;
  yankReason?: string;
  yankedAt?: Date;
}

/**
 * A version as a backend stores it new. Not yanked unless `yanked` says so —
 * only an import carries a yank across (ADR-065).
 */
export type NewVersion = Omit<Version, 'createdAt' | 'yanked'> & {
  readonly yanked?: boolean;
};

/** The yank written on a version (ADR-065); `null` withdraws it. */
export interface VersionYank {
  readonly at: Date;
  readonly reason?: string;
}

/**
 * An account of the HTTP server, stored in the registry beside the artefacts
 * it owns (ADR-065): its `id` is the principal id on the artefacts' access
 * lists, so it survives a restart with them.
 */
export interface Account {
  /** The principal id; chosen by the host, never reused. */
  readonly id: string;
  readonly username: string;
  readonly email: string;
  /** A password hash (bcrypt); never the password. */
  readonly passwordHash: string;
  readonly fullName?: string;
  /** Host roles (`user`, `operator`, …); not artefact roles. */
  readonly roles: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** An account as a backend stores it new. */
export type NewAccount = Omit<Account, 'createdAt' | 'updatedAt'>;

/** An account as an administrator lists it: never its password hash. */
export type AccountSummary = Omit<Account, 'passwordHash'>;

/** What deleting an account did to the artefacts naming it (ADR-065). */
export interface AccountDeletion {
  /** Artefacts whose ownership moved to the `reassignTo` account. */
  readonly reassigned: number;
  /** Artefacts that named the account as editor or viewer, and no longer do. */
  readonly ungranted: number;
  /**
   * Artefacts the account created between the scan and its deletion, left
   * owned by its id because no `reassignTo` was given. Zero unless a server
   * served the account during the deletion.
   */
  readonly orphaned: number;
}

/**
 * How an account is looked up besides its id. Both compare without regard to
 * case (`toLowerCase`), as uniqueness does.
 */
export type AccountLookup =
  | { readonly username: string }
  | { readonly email: string };

/**
 * What may change on an account: its password hash. Roles are written at
 * creation; privileged roles are never stored — the host derives them from
 * its environment at each start (ADR-065).
 */
export interface AccountUpdate {
  readonly passwordHash?: string;
}

/**
 * A refresh session: the digest of a refresh token, never the token
 * (ADR-065). Spent once — `takeSession` removes it as it returns it.
 */
export interface Session {
  /** `sha256:` and 64 lowercase hex digits. */
  readonly digest: string;
  readonly accountId: string;
  readonly expiresAt: Date;
}

/** The bounds `saveSession` applies to the account's sessions. */
export interface SessionBounds {
  /** Sessions expired at this instant are removed. */
  readonly now: Date;
  /**
   * The most live sessions the account keeps, the new one included; the
   * ones expiring soonest beyond it are removed.
   */
  readonly keep: number;
}

/**
 * The account store an HTTP server authenticates against (ADR-065): the
 * account part of `IBackend`, what `RegistryManager.accounts()` hands a host.
 */
export type AccountStore = Pick<
  IBackend,
  | 'createAccount'
  | 'readAccount'
  | 'findAccount'
  | 'updateAccount'
  | 'deleteAccount'
  | 'saveSession'
  | 'takeSession'
  | 'deleteSessions'
>;

// ═══════════════════════════════════════════════════════════════════════════════
//                              QUERY TYPES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Query filter
 */
export interface QueryFilter {
  /** Filter by type */
  type?: ArtifactType | ArtifactType[];
  /** Filter by tags (OR logic) */
  tags?: string[];
  /** Filter by skills (OR logic) */
  skills?: string[];
  /** Filter by author */
  author?: string;
  /** Filter by organization */
  organization?: string;
  /** Filter by published status */
  published?: boolean;
  /** Filter by deleted status */
  deleted?: boolean;
  /**
   * Only what this principal id may read (ADR-059): published and not
   * deleted, or naming the id as owner, editor or viewer. Combined with the
   * other filters by AND. Every backend applies it before pagination.
   */
  readableBy?: string;
  /**
   * Whether the artefact's head version — `metadata.version` — is a recorded
   * version that is yanked (ADR-065). `false` leaves out an artefact whose
   * head is yanked, as default listings do; a head with no recorded version
   * is not yanked. Every backend applies it before pagination.
   */
  yanked?: boolean;
  /** Custom field filters */
  custom?: Record<string, unknown>;
}

/**
 * Query sort options
 */
export interface QuerySort {
  /** Sort field */
  field: 'name' | 'createdAt' | 'updatedAt' | 'downloads' | 'stars' | 'views';
  /** Sort order */
  order: 'asc' | 'desc';
}

/**
 * Query pagination
 */
export interface QueryPagination {
  /** Offset (number of items to skip) */
  offset: number;
  /** Limit (max number of items to return) */
  limit: number;
}

/**
 * Complete query object
 */
export interface Query {
  /** Filter criteria */
  filter?: QueryFilter;
  /** Sort options */
  sort?: QuerySort;
  /** Pagination */
  pagination?: QueryPagination;
}

/**
 * Search criteria
 */
export interface SearchCriteria {
  /** Full-text search query */
  query: string;
  /** Fields to search (default: all) */
  fields?: ('name' | 'description' | 'tags' | 'skills' | 'source')[];
  /** Filter criteria */
  filter?: QueryFilter;
  /** Sort options */
  sort?: QuerySort;
  /** Pagination */
  pagination?: QueryPagination;
  /** Fuzzy matching (typo tolerance) */
  fuzzy?: boolean;
  /** Highlighting */
  highlight?: boolean;
}

/**
 * Search result with highlights
 */
export interface SearchResult {
  /** Result ID */
  id?: string;
  /** Matched artifact */
  artifact?: Artifact;
  /** Relevance score (0-1) */
  score: number;
  /** Highlighted snippets */
  highlights?: Record<string, string[]>;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BACKEND INTERFACE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Transaction context
 */
export interface Transaction {
  /** Transaction ID */
  id: string;
  /** Commit the transaction */
  commit(): Promise<Result<void>>;
  /** Rollback the transaction */
  rollback(): Promise<Result<void>>;
}

/**
 * Backend interface for registry storage
 */
export interface IBackend {
  /**
   * Connect to the backend
   */
  connect(): Promise<Result<void>>;

  /**
   * Disconnect from the backend
   */
  disconnect(): Promise<Result<void>>;

  /**
   * Check if backend is connected
   */
  isConnected(): boolean;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Create a new artifact. The backend chooses its id unless the input names
   * one — only a registry import does, to keep identities a lock file
   * recorded — and an id already stored is refused with `DUPLICATE`, never
   * replaced.
   */
  create(artifact: NewArtifact): Promise<Result<Artifact>>;

  /**
   * Read an artifact by ID
   */
  read(id: string): Promise<Result<Artifact | null>>;

  /**
   * Update an artifact
   */
  update(id: string, artifact: ArtifactUpdate): Promise<Result<Artifact>>;

  /**
   * Delete an artifact (soft delete)
   */
  delete(id: string): Promise<Result<boolean>>;

  /**
   * Purge an artifact (hard delete): its row, its versions and its stars.
   */
  purge(id: string): Promise<Result<boolean>>;

  /**
   * Adds one to the artefact's view or download counter, atomically — two
   * concurrent calls count two — and answers the counters as stored after.
   * `updatedAt` does not move: counting a read is not changing the artefact.
   * `NOT_FOUND` when no row has that id.
   */
  recordAccess(id: string, kind: AccessKind): Promise<Result<ArtifactStats>>;

  /**
   * Records whether `principalId` stars the artefact — idempotent: starring
   * twice is one star — and keeps `stats.stars` equal to the number of
   * principals starring it. `NOT_FOUND` when no row has that id.
   */
  setStar(
    id: string,
    principalId: string,
    starred: boolean
  ): Promise<Result<StarState>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Find artifacts matching a query
   */
  find(query: Query): Promise<Result<Artifact[]>>;

  /**
   * Count artifacts matching a query
   */
  count(query: Query): Promise<Result<number>>;

  /**
   * Find one artifact matching a query
   */
  findOne(query: Query): Promise<Result<Artifact | null>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Create a new version
   */
  createVersion(version: NewVersion): Promise<Result<Version>>;

  /**
   * Writes the yank of a recorded version, or withdraws it with `null`
   * (ADR-065), and answers the version as stored after. Nothing else about
   * the version changes. `NOT_FOUND` when that version is not recorded.
   */
  setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>>;

  /**
   * Get all versions for an artifact
   */
  listVersions(artifactId: string): Promise<Result<Version[]>>;

  /**
   * Get a specific version
   */
  getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Begin a transaction
   */
  beginTransaction(): Promise<Result<Transaction>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Stores a new account. `DUPLICATE` when its id, its username or its email
   * — the last two without regard to case — is already stored, decided by
   * the store itself (a unique index, or the write lock), so two concurrent
   * registrations of one name cannot both succeed; `details.field` names
   * which: `'id'`, `'username'` or `'email'`.
   */
  createAccount(account: NewAccount): Promise<Result<Account>>;

  /** The account with that id, or null. */
  readAccount(id: string): Promise<Result<Account | null>>;

  /** The account with that username or email, compared without case, or null. */
  findAccount(lookup: AccountLookup): Promise<Result<Account | null>>;

  /**
   * Every account, oldest first (ties by id), for an administrator
   * (`RegistryManager.listAccounts`). Not part of `AccountStore`: no HTTP
   * route lists accounts.
   */
  listAccounts(): Promise<Result<Account[]>>;

  /** Changes a password hash or the roles; `NOT_FOUND` for no such account. */
  updateAccount(id: string, update: AccountUpdate): Promise<Result<Account>>;

  /**
   * Erases an account and every one of its sessions. `Ok(false)` when there
   * was none. The artefacts it owns are left as they are.
   */
  deleteAccount(id: string): Promise<Result<boolean>>;

  /**
   * Stores a session, then removes the account's sessions expired at
   * `bounds.now` and, beyond `bounds.keep` live ones, those expiring
   * soonest. `NOT_FOUND` when the account does not exist; `DUPLICATE` when
   * the digest is already stored.
   */
  saveSession(session: Session, bounds: SessionBounds): Promise<Result<void>>;

  /**
   * Removes the session with that digest and answers it — atomically, so
   * two concurrent calls with one digest cannot both receive it. A session
   * expired at `now` is removed and answered as null, as an absent one is.
   */
  takeSession(digest: string, now: Date): Promise<Result<Session | null>>;

  /** Removes every session of the account; answers how many. */
  deleteSessions(accountId: string): Promise<Result<number>>;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CACHE INTERFACE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The cache `RegistryManager` reads through, and the one contract every
 * registry cache implements — `MemoryCache`, `RedisCache`, `MultiLayerCache`
 * and any cache a host writes (ADR-047).
 *
 * The contract is what a failure means:
 *
 * - `get` answering `Ok(null)` is a miss; `Err` is the cache failing. An
 *   implementation never turns a failure — an unreachable server, a corrupt
 *   entry, a missing driver — into a miss, a `false` or a default.
 * - After `delete` or `invalidate` answers `Ok`, `get` on an affected key
 *   answers `Ok(null)` until the next `set`. An `Err` means entries may
 *   survive; the manager then stops trusting the cache (see `RegistryManager`).
 * - `ttl` is in seconds: omitted takes the implementation's default, `0` means
 *   no expiry, anything negative or non-finite is refused with
 *   `VALIDATION_ERROR`.
 * - `pattern` is a glob over keys: `*` any run of characters, `?` one.
 * - Every `Err` is counted in `stats().errors`.
 *
 * Implementations answer with a `Result` and do not reject; the manager still
 * treats a rejection as an `Err`, because a host cache is code it did not write.
 */
export interface ICache {
  get<T>(key: string): Promise<Result<T | null>>;

  set<T>(key: string, value: T, ttl?: number): Promise<Result<void>>;

  delete(key: string): Promise<Result<void>>;

  /** Drops every entry whose key matches `pattern`; answers how many. */
  invalidate(pattern: string): Promise<Result<number>>;

  clear(): Promise<Result<void>>;

  stats(): Promise<Result<CacheStats>>;
}

/**
 * Cache statistics
 */
export interface CacheStats {
  /** Hit count */
  hits: number;
  /** Miss count */
  misses: number;
  /** Set count */
  sets: number;
  /** Delete count */
  deletes: number;
  /** Error count */
  errors: number;
  /** Average latency (ms) */
  avgLatency: number;
  /** Evictions (LRU) */
  evictions?: number;
  /** Hit rate (hits / total) percentage */
  hitRate?: number;
  /** Total entries */
  size?: number;
  /** Max size */
  maxSize?: number;
  /** Total memory usage (bytes) */
  memoryUsage?: number;
  /** Layer-specific stats */
  layers?: CacheStats[];
  /** L1 hit count */
  l1Hits?: number;
  /** L2 hit count */
  l2Hits?: number;
  /** L3 hit count */
  l3Hits?: number;
  /** L1 hit rate */
  l1HitRate?: number;
  /** L2 hit rate */
  l2HitRate?: number;
  /** L3 hit rate */
  l3HitRate?: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SEARCH ENGINE INTERFACE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The search engine `RegistryManager` keeps in step with every committed write
 * and answers `search()` from (`ElasticsearchBackend`, ADR-061).
 *
 * The index is a copy, never the authority: the manager re-checks every hit
 * against the backend (deleted, readable by the principal) before returning it.
 */
export interface ISearchEngine {
  /**
   * Index an artifact
   */
  index(artifact: Artifact): Promise<Result<void>>;

  /**
   * Index multiple artifacts
   */
  indexBulk(artifacts: Artifact[]): Promise<Result<number>>;

  /**
   * Remove an artifact from index
   */
  remove(id: string): Promise<Result<void>>;

  /**
   * Search artifacts
   */
  search(criteria: SearchCriteria): Promise<Result<SearchResult[]>>;

  /**
   * Update an artifact in index
   */
  update(artifact: Artifact): Promise<Result<void>>;

  /**
   * Clear all indexed artifacts
   */
  clear(): Promise<Result<void>>;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY INTERFACE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Registry interface
 */
export interface IRegistry {
  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Create a new artifact
   */
  create(
    artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<Result<Artifact>>;

  /**
   * Read an artifact by ID
   */
  read(id: string): Promise<Result<Artifact | null>>;

  /**
   * Read an artifact by slug
   */
  readBySlug(slug: string): Promise<Result<Artifact | null>>;

  /**
   * Update an artifact
   */
  update(id: string, artifact: ArtifactUpdate): Promise<Result<Artifact>>;

  /**
   * Delete an artifact (soft delete — sets `deleted: true`, the row remains
   * readable by a direct `read(id)` and recoverable).
   */
  delete(id: string): Promise<Result<boolean>>;

  /**
   * Purge an artifact: physically removes its row from the backend. There is
   * no row left to recover afterwards — this is what GDPR/RGPD erasure
   * requires, and `delete` alone does not provide it.
   */
  purge(id: string): Promise<Result<boolean>>;

  /**
   * Undoes a soft delete. Refused when another live artefact has taken the
   * slug since: two live artefacts never share one.
   */
  restore(id: string): Promise<Result<Artifact>>;

  /**
   * Replaces the access list of an artefact (ADR-059). Only its owner or an
   * administrator may; the owner may hand ownership over, never drop it.
   */
  setAccess(id: string, access: ArtifactAccess): Promise<Result<Artifact>>;

  /**
   * Counts one view or download of an artefact the principal may read
   * (ADR-056). Requires `read` only: a reader moves a counter, never the
   * artefact.
   */
  recordAccess(id: string, kind: AccessKind): Promise<Result<ArtifactStats>>;

  /** Stars an artefact the principal may read, once per principal. */
  star(id: string): Promise<Result<StarState>>;

  /** Withdraws the principal's star; a no-op when it had none. */
  unstar(id: string): Promise<Result<StarState>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Find artifacts matching a query
   */
  find(query: Query): Promise<Result<Artifact[]>>;

  /**
   * Count artifacts matching a query
   */
  count(query: Query): Promise<Result<number>>;

  /**
   * Search artifacts (full-text search)
   */
  search(criteria: SearchCriteria): Promise<Result<SearchResult[]>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * List all versions of an artifact
   */
  listVersions(artifactId: string): Promise<Result<Version[]>>;

  /**
   * Get a specific version
   */
  getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>>;

  /**
   * Publish a version
   */
  publish(artifactId: string, version: string): Promise<Result<boolean>>;

  /**
   * Withdraws a published version from new installs, keeping it readable
   * (ADR-065). Owner and editors only. Yanking a yanked version replaces its
   * reason and keeps when it was first yanked.
   */
  yank(
    artifactId: string,
    version: string,
    reason?: string
  ): Promise<Result<Version>>;

  /** Withdraws a yank; a no-op on a version that is not yanked. */
  unyank(artifactId: string, version: string): Promise<Result<Version>>;

  // ═══════════════════════════════════════════════════════════════════════════
  //                              UTILITY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get registry statistics
   */
  stats(): Promise<Result<RegistryStats>>;

  /**
   * Clear cache
   */
  clearCache(): Promise<Result<void>>;
}

/**
 * Registry statistics
 */
export interface RegistryStats {
  /** Total artifacts */
  total: number;
  /** Artifacts by type */
  byType: Record<ArtifactType, number>;
  /** Total downloads */
  totalDownloads: number;
  /** Total stars */
  totalStars: number;
  /** Cache statistics */
  cache?: CacheStats;
}
