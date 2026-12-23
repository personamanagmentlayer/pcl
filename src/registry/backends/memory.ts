/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Memory Backend Implementation (Phase 1.2A)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * In-memory registry backend for testing and development.
 * Fast, simple, but data is not persisted.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/memory
 * @version 2.0.0
 */

import { randomUUID } from 'node:crypto';
import type { Result } from '../../types';
import { Ok, Err } from '../../types';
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
import { isReadableBy } from '../access';
import { compareAndSet } from '../registry-state';
import { countLexically, rankLexically } from '../search/lexical';
import {
  accountKey,
  accountProblem,
  accountUpdateProblem,
  newVersionYankProblem,
  sessionProblem,
  sessionsToDrop,
  versionYankProblem,
} from '../accounts';
import { compareVersionsDesc } from '../version/order';
import { orgMembersProblem, orgNameProblem } from '../scope';
import {
  compareAuditEntries,
  matchesAuditQuery,
  type AuditEntry,
  type AuditQuery,
  type AuditRetentionSweep,
} from '../audit';
import { artifactFilesUpdateProblem, copyArtifactFiles } from '../files';
import {
  alreadyResolved,
  compareReports,
  matchesReportQuery,
  newReportProblem,
  openReport,
  reportFilingRefusal,
  reportNotFound,
  reportQueryProblem,
  reportResolutionRecordProblem,
  resolvedReport,
} from '../reports';
import {
  manifestProblems,
  normalizeManifest,
  recordedManifest,
} from '../manifest';

/** The refusal of a manifest no store keeps (ADR-077 D1), or null. */
function manifestRefusal(manifest: unknown): Result<never> | null {
  if (manifest === undefined || manifest === null) return null;
  const problems = manifestProblems(manifest);
  return problems.length === 0
    ? null
    : Err({
        code: 'VALIDATION_ERROR',
        message: `Invalid manifest: ${problems.join('; ')}`,
        details: { field: 'manifest' },
      });
}

/** The refusal of files no store keeps (ADR-067 D12), or null. */
function filesRefusal(
  files: Parameters<typeof artifactFilesUpdateProblem>[0]
): Result<never> | null {
  const problem = artifactFilesUpdateProblem(files);
  return problem === null
    ? null
    : Err({
        code: 'VALIDATION_ERROR',
        message: `Invalid files: ${problem}`,
        details: { field: 'files' },
      });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MEMORY TRANSACTION
// ═══════════════════════════════════════════════════════════════════════════════

class MemoryTransaction implements Transaction {
  public readonly id: string;
  private committed = false;
  private rolledBack = false;

  /**
   * Restores the state captured when the transaction began.
   *
   * A closure rather than a snapshot held here: the first version of this class
   * kept only a `Map<string, Artifact>`, so a rollback put the artefacts back
   * and left every version row created inside the transaction in place — a
   * partial rollback reported as a complete one. The backend owns both stores,
   * so the backend is what captures and restores them.
   */
  private readonly restore: () => void;

  constructor(restore: () => void) {
    this.id = randomUUID();
    this.restore = restore;
  }

  async commit(): Promise<Result<void>> {
    if (this.committed) {
      return Err({
        code: 'TRANSACTION_ERROR',
        message: `Transaction ${this.id} already committed`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    if (this.rolledBack) {
      return Err({
        code: 'TRANSACTION_ERROR',
        message: `Transaction ${this.id} already rolled back`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    this.committed = true;
    return Ok(undefined);
  }

  async rollback(): Promise<Result<void>> {
    if (this.committed) {
      return Err({
        code: 'TRANSACTION_ERROR',
        message: `Transaction ${this.id} already committed`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    if (this.rolledBack) {
      return Err({
        code: 'TRANSACTION_ERROR',
        message: `Transaction ${this.id} already rolled back`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    this.restore();
    this.rolledBack = true;
    return Ok(undefined);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MEMORY BACKEND
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * In-memory registry backend
 */
export class MemoryBackend implements IBackend {
  /** Artifacts storage (HashMap) */
  public artifacts: Map<string, Artifact>;

  /** Versions storage */
  private readonly versions: Map<string, Version[]>;

  /** Who stars what: artefact id to the principal ids starring it. */
  private readonly stars: Map<string, Set<string>>;

  /** The registry's own state (ADR-074), by key. */
  private readonly state = new Map<RegistryStateKey, StoredRegistryState>();

  /** Accounts by id (ADR-065). */
  private readonly accounts: Map<string, Account>;

  /** Refresh sessions by digest (ADR-065). */
  private readonly sessions: Map<string, Session>;

  /** Organisations by name (ADR-079). */
  private readonly orgs: Map<string, Organization>;

  /** Abuse reports by id; no link to the artefact rows, which a purge removes. */
  private readonly reports = new Map<string, ArtifactReport>();

  /**
   * The audit trail (ADR-075), as long as the process lives. Outside every
   * transaction snapshot: an entry records an attempt, which a rollback does
   * not undo.
   */
  private audit: AuditEntry[] = [];

  /** Connection state */
  private connected: boolean;

  constructor() {
    this.artifacts = new Map();
    this.versions = new Map();
    this.stars = new Map();
    this.accounts = new Map();
    this.sessions = new Map();
    this.orgs = new Map();
    this.connected = false;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CONNECTION
  // ═══════════════════════════════════════════════════════════════════════════

  async connect(): Promise<Result<void>> {
    if (this.connected) {
      return Ok(undefined);
    }

    this.connected = true;
    return Ok(undefined);
  }

  async disconnect(): Promise<Result<void>> {
    if (!this.connected) {
      return Ok(undefined);
    }

    this.connected = false;
    return Ok(undefined);
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async create(artifact: NewArtifact): Promise<Result<Artifact>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    // Check for duplicate by slug
    if (artifact.metadata.slug) {
      const existing = Array.from(this.artifacts.values()).find(
        (a) => a.metadata.slug === artifact.metadata.slug && !a.deleted
      );
      if (existing) {
        return Err({
          code: 'DUPLICATE',
          message: `Artifact with slug "${artifact.metadata.slug}" already exists`,
          span: {
            start: { line: 0, column: 0, offset: 0 },
            end: { line: 0, column: 0, offset: 0 },
          },
        });
      }
    }

    const filesRefused = filesRefusal(artifact.files);
    if (filesRefused) return filesRefused;
    const manifestRefused = manifestRefusal(artifact.manifest);
    if (manifestRefused) return manifestRefused;

    const id = artifact.id ?? randomUUID();
    if (this.artifacts.has(id)) {
      return Err({
        code: 'DUPLICATE',
        message: `Artifact with ID "${id}" already exists`,
      });
    }
    const now = new Date();

    const { files, manifest: declared, ...rest } = artifact;
    const manifest =
      declared === undefined ? undefined : normalizeManifest(declared);
    const newArtifact: Artifact = {
      ...rest,
      ...(files !== undefined && { files: copyArtifactFiles(files) }),
      ...(manifest !== undefined && { manifest }),
      id,
      createdAt: now,
      updatedAt: now,
    };

    this.artifacts.set(id, newArtifact);
    return Ok(newArtifact);
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const artifact = this.artifacts.get(id);
    return Ok(artifact || null);
  }

  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const filesRefused = filesRefusal(updates.files);
    if (filesRefused) return filesRefused;
    const manifestRefused = manifestRefusal(updates.manifest);
    if (manifestRefused) return manifestRefused;

    const existing = this.artifacts.get(id);
    if (!existing) {
      return Err({
        code: 'NOT_FOUND',
        message: `Artifact with ID "${id}" not found`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    // Check for duplicate slug if updating
    if (
      updates.metadata?.slug &&
      updates.metadata.slug !== existing.metadata.slug
    ) {
      const duplicate = Array.from(this.artifacts.values()).find(
        (a) =>
          a.metadata.slug === updates.metadata!.slug &&
          a.id !== id &&
          !a.deleted
      );
      if (duplicate) {
        return Err({
          code: 'DUPLICATE',
          message: `Artifact with slug "${updates.metadata.slug}" already exists`,
          span: {
            start: { line: 0, column: 0, offset: 0 },
            end: { line: 0, column: 0, offset: 0 },
          },
        });
      }
    }

    const { files: newFiles, manifest: newManifest, ...changes } = updates;
    const { files: oldFiles, manifest: oldManifest, ...kept } = existing;
    const files =
      newFiles === undefined
        ? oldFiles
        : newFiles === null
          ? undefined
          : copyArtifactFiles(newFiles);
    const manifest =
      newManifest === undefined
        ? oldManifest
        : newManifest === null
          ? undefined
          : normalizeManifest(newManifest);
    const updated: Artifact = {
      ...kept,
      ...changes,
      ...(files !== undefined && { files }),
      ...(manifest !== undefined && { manifest }),
      id, // Preserve ID
      createdAt: existing.createdAt, // Preserve creation date
      updatedAt: new Date(),
      // Deep merge metadata
      metadata: {
        ...existing.metadata,
        ...updates.metadata,
      },
      // Deep merge stats
      stats: {
        ...existing.stats,
        ...updates.stats,
      },
    };

    this.artifacts.set(id, updated);
    return Ok(updated);
  }

  async delete(id: string): Promise<Result<boolean>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const artifact = this.artifacts.get(id);
    if (!artifact) {
      return Ok(false);
    }

    // Soft delete
    const deleted: Artifact = {
      ...artifact,
      deleted: true,
      updatedAt: new Date(),
    };

    this.artifacts.set(id, deleted);
    return Ok(true);
  }

  async purge(id: string): Promise<Result<boolean>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const existed = this.artifacts.has(id);
    this.artifacts.delete(id);
    this.versions.delete(id);
    this.stars.delete(id);
    return Ok(existed);
  }

  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const artifact = this.artifacts.get(id);
    if (!artifact) return this.missing(id);
    const stats: ArtifactStats = {
      ...artifact.stats,
      ...(kind === 'view'
        ? { views: artifact.stats.views + 1 }
        : { downloads: artifact.stats.downloads + 1 }),
    };
    this.artifacts.set(id, { ...artifact, stats });
    return Ok(stats);
  }

  async setStar(
    id: string,
    principalId: string,
    starred: boolean
  ): Promise<Result<StarState>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const artifact = this.artifacts.get(id);
    if (!artifact) return this.missing(id);
    const starring = new Set(this.stars.get(id) ?? []);
    if (starred) starring.add(principalId);
    else starring.delete(principalId);
    this.stars.set(id, starring);
    this.artifacts.set(id, {
      ...artifact,
      stats: { ...artifact.stats, stars: starring.size },
    });
    return Ok({ starred, total: starring.size });
  }

  private notConnected(): Result<never> | null {
    return this.connected
      ? null
      : Err({ code: 'CONNECTION_ERROR', message: 'Backend not connected' });
  }

  private missing(id: string): Result<never> {
    return Err({
      code: 'NOT_FOUND',
      message: `Artifact with ID "${id}" not found`,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async find(query: Query): Promise<Result<Artifact[]>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    let results = Array.from(this.artifacts.values());

    // Apply filters
    if (query.filter) {
      results = this.applyFilters(results, query.filter);
    }

    // Apply sorting
    if (query.sort) {
      results = this.applySorting(results, query.sort);
    }

    // Apply pagination
    if (query.pagination) {
      const { offset, limit } = query.pagination;
      results = results.slice(offset, offset + limit);
    }

    return Ok(results);
  }

  async count(query: Query): Promise<Result<number>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    let results = Array.from(this.artifacts.values());

    // Apply filters
    if (query.filter) {
      results = this.applyFilters(results, query.filter);
    }

    return Ok(results.length);
  }

  /** BM25 over the filtered artefacts (ADR-074 D6): statistics never see the rest. */
  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
      });
    }
    const candidates = this.applyFilters(
      Array.from(this.artifacts.values()),
      criteria.filter
    );
    return rankLexically(candidates, criteria);
  }

  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
      });
    }
    const candidates = this.applyFilters(
      Array.from(this.artifacts.values()),
      criteria.filter
    );
    return countLexically(candidates, criteria);
  }

  async readRegistryState(
    key: RegistryStateKey
  ): Promise<Result<StoredRegistryState | null>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
      });
    }
    return Ok(this.state.get(key) ?? null);
  }

  async writeRegistryState(
    key: RegistryStateKey,
    value: string | null,
    expectedVersion: number | null
  ): Promise<Result<StoredRegistryState | null>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
      });
    }
    const next = compareAndSet(
      this.state.get(key) ?? null,
      key,
      value,
      expectedVersion,
      new Date()
    );
    if (!next.ok) return next;
    if (next.value === null) this.state.delete(key);
    else this.state.set(key, next.value);
    return next;
  }

  async findOne(query: Query): Promise<Result<Artifact | null>> {
    const result = await this.find({
      ...query,
      pagination: { offset: 0, limit: 1 },
    });
    if (!result.ok) {
      return Err(result.error);
    }

    return Ok(result.value[0] || null);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async createVersion(version: NewVersion): Promise<Result<Version>> {
    const yankProblem = newVersionYankProblem(version);
    if (yankProblem) {
      return Err({ code: 'VALIDATION_ERROR', message: yankProblem });
    }
    const filesRefused = filesRefusal(version.files);
    if (filesRefused) return filesRefused;
    const manifestRefused = manifestRefusal(version.manifest);
    if (manifestRefused) return manifestRefused;
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    // Check if artifact exists
    const artifact = this.artifacts.get(version.artifactId);
    if (!artifact) {
      return Err({
        code: 'NOT_FOUND',
        message: `Artifact with ID "${version.artifactId}" not found`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    // Check for duplicate version
    const existingVersions = this.versions.get(version.artifactId) || [];
    const duplicate = existingVersions.find(
      (v) => v.version === version.version
    );
    if (duplicate) {
      return Err({
        code: 'DUPLICATE',
        message: `Version "${version.version}" already exists for artifact "${version.artifactId}"`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const { files, manifest: declared, ...fields } = version;
    const manifest =
      declared === undefined ? undefined : recordedManifest(declared);
    const newVersion: Version = {
      ...fields,
      ...(files !== undefined && { files: copyArtifactFiles(files) }),
      ...(manifest !== undefined && { manifest }),
      yanked: version.yanked === true,
      createdAt: new Date(),
    };

    existingVersions.push(newVersion);
    this.versions.set(version.artifactId, existingVersions);

    return Ok(newVersion);
  }

  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const problem = versionYankProblem(yank);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    const list = this.versions.get(artifactId) ?? [];
    const index = list.findIndex((v) => v.version === version);
    if (index === -1) {
      return Err({
        code: 'NOT_FOUND',
        message: `Version "${version}" of artifact "${artifactId}" not found`,
      });
    }
    const { yankReason: _reason, yankedAt: _at, ...rest } = list[index];
    const written: Version =
      yank === null
        ? { ...rest, yanked: false }
        : {
            ...rest,
            yanked: true,
            yankedAt: new Date(yank.at),
            ...(yank.reason !== undefined && { yankReason: yank.reason }),
          };
    const next = [...list];
    next[index] = written;
    this.versions.set(artifactId, next);
    return Ok(written);
  }

  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const versions = this.versions.get(artifactId) || [];
    const sorted = [...versions].sort((a, b) =>
      compareVersionsDesc(a.version, b.version)
    );
    return Ok(sorted);
  }

  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const versions = this.versions.get(artifactId) || [];
    const found = versions.find((v) => v.version === version);
    return Ok(found || null);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async beginTransaction(): Promise<Result<Transaction>> {
    if (!this.connected) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Backend not connected',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    // Both stores are captured: a rollback that restored only the artefacts
    // left versions written inside the transaction behind.
    const artifactSnapshot = new Map(this.artifacts);
    const versionSnapshot = new Map(
      [...this.versions].map(([id, list]) => [id, [...list]] as const)
    );
    const starSnapshot = new Map(
      [...this.stars].map(([id, set]) => [id, new Set(set)] as const)
    );
    const accountSnapshot = new Map(this.accounts);
    const sessionSnapshot = new Map(this.sessions);
    const orgSnapshot = new Map(this.orgs);
    const reportSnapshot = new Map(this.reports);

    const transaction = new MemoryTransaction(() => {
      this.artifacts = new Map(artifactSnapshot);
      this.versions.clear();
      for (const [id, list] of versionSnapshot) {
        this.versions.set(id, [...list]);
      }
      this.stars.clear();
      for (const [id, set] of starSnapshot) {
        this.stars.set(id, new Set(set));
      }
      this.accounts.clear();
      for (const [id, account] of accountSnapshot)
        this.accounts.set(id, account);
      this.sessions.clear();
      for (const [digest, session] of sessionSnapshot) {
        this.sessions.set(digest, session);
      }
      this.orgs.clear();
      for (const [name, org] of orgSnapshot) this.orgs.set(name, org);
      this.reports.clear();
      for (const [id, report] of reportSnapshot) this.reports.set(id, report);
    });
    return Ok(transaction);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═══════════════════════════════════════════════════════════════════════════

  async createAccount(account: NewAccount): Promise<Result<Account>> {
    const problem = accountProblem(account);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;

    const taken = (field: 'id' | 'username' | 'email'): Result<never> =>
      Err({
        code: 'DUPLICATE',
        message: `An account with this ${field} already exists`,
        details: { field },
      });
    if (this.accounts.has(account.id)) return taken('id');
    for (const stored of this.accounts.values()) {
      if (accountKey(stored.username) === accountKey(account.username)) {
        return taken('username');
      }
      if (accountKey(stored.email) === accountKey(account.email)) {
        return taken('email');
      }
    }

    const now = new Date();
    const created: Account = {
      ...account,
      roles: [...account.roles],
      createdAt: now,
      updatedAt: now,
    };
    this.accounts.set(created.id, created);
    return Ok(created);
  }

  async readAccount(id: string): Promise<Result<Account | null>> {
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(this.accounts.get(id) ?? null);
  }

  async findAccount(lookup: AccountLookup): Promise<Result<Account | null>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const [field, value] =
      'username' in lookup
        ? (['username', lookup.username] as const)
        : (['email', lookup.email] as const);
    const key = accountKey(value);
    for (const account of this.accounts.values()) {
      if (accountKey(account[field]) === key) return Ok(account);
    }
    return Ok(null);
  }

  async listAccounts(): Promise<Result<Account[]>> {
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(
      [...this.accounts.values()].sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      )
    );
  }

  async updateAccount(
    id: string,
    update: AccountUpdate
  ): Promise<Result<Account>> {
    const problem = accountUpdateProblem(update);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    const stored = this.accounts.get(id);
    if (!stored) {
      return Err({ code: 'NOT_FOUND', message: `Account "${id}" not found` });
    }
    const updated: Account = {
      ...stored,
      ...(update.passwordHash !== undefined && {
        passwordHash: update.passwordHash,
      }),
      updatedAt: new Date(),
    };
    this.accounts.set(id, updated);
    return Ok(updated);
  }

  async deleteAccount(id: string): Promise<Result<boolean>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const existed = this.accounts.delete(id);
    await this.deleteSessions(id);
    // Its stars go with it, and each count follows (ADR-065).
    for (const [artifactId, starring] of this.stars) {
      if (!starring.delete(id)) continue;
      const artifact = this.artifacts.get(artifactId);
      if (artifact) {
        this.artifacts.set(artifactId, {
          ...artifact,
          stats: { ...artifact.stats, stars: starring.size },
        });
      }
    }
    // The reports it filed stay, without who filed them.
    for (const [reportId, report] of this.reports) {
      if (report.reporterPrincipalId === id) {
        this.reports.set(reportId, { ...report, reporterPrincipalId: null });
      }
    }
    return Ok(existed);
  }

  async saveSession(
    session: Session,
    bounds: SessionBounds
  ): Promise<Result<void>> {
    const problem = sessionProblem(session, bounds);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    if (!this.accounts.has(session.accountId)) {
      return Err({
        code: 'NOT_FOUND',
        message: `Account "${session.accountId}" not found`,
      });
    }
    if (this.sessions.has(session.digest)) {
      return Err({
        code: 'DUPLICATE',
        message: 'A session with this digest already exists',
      });
    }
    this.sessions.set(session.digest, {
      digest: session.digest,
      accountId: session.accountId,
      expiresAt: new Date(session.expiresAt),
    });
    const owned = [...this.sessions.values()].filter(
      (stored) => stored.accountId === session.accountId
    );
    for (const digest of sessionsToDrop(owned, bounds)) {
      this.sessions.delete(digest);
    }
    return Ok(undefined);
  }

  async takeSession(
    digest: string,
    now: Date
  ): Promise<Result<Session | null>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const session = this.sessions.get(digest);
    if (!session) return Ok(null);
    this.sessions.delete(digest);
    return Ok(session.expiresAt.getTime() <= now.getTime() ? null : session);
  }

  async deleteSessions(accountId: string): Promise<Result<number>> {
    const closed = this.notConnected();
    if (closed) return closed;
    let removed = 0;
    for (const [digest, session] of this.sessions) {
      if (session.accountId === accountId) {
        this.sessions.delete(digest);
        removed += 1;
      }
    }
    return Ok(removed);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ORGANISATIONS (ADR-079)
  // ═══════════════════════════════════════════════════════════════════════════

  async claimOrg(name: string, principalId: string): Promise<Result<OrgClaim>> {
    const problem = orgNameProblem(name) ?? orgMembersProblem([principalId]);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    const existing = this.orgs.get(name);
    if (existing) return Ok({ org: existing, claimed: false });
    const now = new Date();
    const org: Organization = {
      name,
      members: [principalId],
      createdAt: now,
      updatedAt: now,
    };
    this.orgs.set(name, org);
    return Ok({ org, claimed: true });
  }

  async readOrg(name: string): Promise<Result<Organization | null>> {
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(this.orgs.get(name) ?? null);
  }

  async setOrgMembers(
    name: string,
    members: readonly string[]
  ): Promise<Result<Organization>> {
    const problem = orgMembersProblem(members);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    const existing = this.orgs.get(name);
    if (!existing) {
      return Err({
        code: 'NOT_FOUND',
        message: `Organisation "${name}" not found`,
      });
    }
    const updated: Organization = {
      ...existing,
      members: [...members],
      updatedAt: new Date(),
    };
    this.orgs.set(name, updated);
    return Ok(updated);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ABUSE REPORTS
  // ═══════════════════════════════════════════════════════════════════════════

  async fileReport(
    report: NewReport,
    quota: ReportQuota
  ): Promise<Result<ArtifactReport>> {
    const problem = newReportProblem(report);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    if (this.reports.has(report.id)) {
      return Err({
        code: 'DUPLICATE',
        message: `Report "${report.id}" already exists`,
      });
    }
    const refused = reportFilingRefusal(this.reports.values(), report, quota);
    if (refused) return Err(refused);
    const stored = openReport(report);
    this.reports.set(stored.id, stored);
    return Ok(stored);
  }

  async readReport(id: string): Promise<Result<ArtifactReport | null>> {
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(this.reports.get(id) ?? null);
  }

  async listReports(query: ReportQuery): Promise<Result<ArtifactReport[]>> {
    const problem = reportQueryProblem(query);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(
      [...this.reports.values()]
        .filter((report) => matchesReportQuery(report, query))
        .sort(compareReports)
        .slice(query.offset, query.offset + query.limit)
    );
  }

  async countReports(
    query: Omit<ReportQuery, 'offset' | 'limit'>
  ): Promise<Result<number>> {
    const closed = this.notConnected();
    if (closed) return closed;
    let count = 0;
    for (const report of this.reports.values()) {
      if (matchesReportQuery(report, query)) count += 1;
    }
    return Ok(count);
  }

  async resolveReport(
    id: string,
    resolution: ReportResolution
  ): Promise<Result<ArtifactReport>> {
    const problem = reportResolutionRecordProblem(resolution);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const closed = this.notConnected();
    if (closed) return closed;
    const stored = this.reports.get(id);
    if (!stored) return Err(reportNotFound(id));
    if (stored.status !== 'open') return Err(alreadyResolved(id));
    const resolved = resolvedReport(stored, resolution);
    this.reports.set(id, resolved);
    return Ok(resolved);
  }

  async forgetReporters(before: Date): Promise<Result<number>> {
    const closed = this.notConnected();
    if (closed) return closed;
    let changed = 0;
    for (const [id, report] of this.reports) {
      if (
        report.reporterPrincipalId !== null &&
        report.resolvedAt !== null &&
        report.resolvedAt.getTime() < before.getTime()
      ) {
        this.reports.set(id, { ...report, reporterPrincipalId: null });
        changed += 1;
      }
    }
    return Ok(changed);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              AUDIT TRAIL (ADR-075)
  // ═══════════════════════════════════════════════════════════════════════════

  async appendAudit(
    entry: AuditEntry,
    sweep: AuditRetentionSweep
  ): Promise<Result<void>> {
    const closed = this.notConnected();
    if (closed) return closed;
    this.audit.push({ ...entry, details: { ...entry.details } });
    let swept = 0;
    this.audit = this.audit.filter((kept) => {
      if (swept < sweep.limit && kept.at < sweep.before) {
        swept += 1;
        return false;
      }
      return true;
    });
    return Ok(undefined);
  }

  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    const closed = this.notConnected();
    if (closed) return closed;
    return Ok(
      this.audit
        .filter((entry) => matchesAuditQuery(entry, query))
        .sort(compareAuditEntries)
        .slice(query.offset, query.offset + query.limit)
        .map((entry) => ({ ...entry, details: { ...entry.details } }))
    );
  }

  async purgeAudit(before: Date): Promise<Result<number>> {
    const closed = this.notConnected();
    if (closed) return closed;
    const kept = this.audit.filter((entry) => entry.at >= before);
    const removed = this.audit.length - kept.length;
    this.audit = kept;
    return Ok(removed);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              HELPER METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  private applyFilters(
    artifacts: Artifact[],
    filter: Query['filter']
  ): Artifact[] {
    if (!filter) return artifacts;

    return artifacts.filter((artifact) => {
      // Type filter
      if (filter.type) {
        const types = Array.isArray(filter.type) ? filter.type : [filter.type];
        if (!types.includes(artifact.type)) {
          return false;
        }
      }

      // Tags filter (OR logic)
      if (filter.tags && filter.tags.length > 0) {
        const hasMatchingTag = filter.tags.some((tag) =>
          artifact.metadata.tags.includes(tag)
        );
        if (!hasMatchingTag) {
          return false;
        }
      }

      // Skills filter (OR logic). An artefact declaring no skills matches no
      // skill: skipping the test for it returned it on every skills query.
      if (filter.skills && filter.skills.length > 0) {
        const skills = artifact.metadata.skills ?? [];
        const hasMatchingSkill = filter.skills.some((skill) =>
          skills.includes(skill)
        );
        if (!hasMatchingSkill) {
          return false;
        }
      }

      // Author filter
      if (filter.author && artifact.metadata.author !== filter.author) {
        return false;
      }

      // Organization filter
      if (
        filter.organization &&
        artifact.metadata.organization !== filter.organization
      ) {
        return false;
      }

      // Published filter
      if (
        filter.published !== undefined &&
        artifact.published !== filter.published
      ) {
        return false;
      }

      // Deleted filter
      if (filter.deleted !== undefined && artifact.deleted !== filter.deleted) {
        return false;
      }

      if (
        filter.readableBy !== undefined &&
        !isReadableBy(artifact, filter.readableBy)
      ) {
        return false;
      }

      if (
        filter.yanked !== undefined &&
        this.headYanked(artifact) !== filter.yanked
      ) {
        return false;
      }

      return true;
    });
  }

  /** Whether the head version of `artifact` is recorded and yanked. */
  private headYanked(artifact: Artifact): boolean {
    return (this.versions.get(artifact.id) ?? []).some(
      (v) => v.version === artifact.metadata.version && v.yanked
    );
  }

  private applySorting(artifacts: Artifact[], sort: Query['sort']): Artifact[] {
    if (!sort) return artifacts;

    const { field, order } = sort;

    return [...artifacts].sort((a, b) => {
      let comparison = 0;

      switch (field) {
        case 'name':
          // Code-unit order, as SQLite's binary and PostgreSQL's `COLLATE
          // "C"`: `localeCompare` made the order depend on the host's locale.
          comparison =
            a.metadata.name < b.metadata.name
              ? -1
              : a.metadata.name > b.metadata.name
                ? 1
                : 0;
          break;
        case 'createdAt':
          comparison = a.createdAt.getTime() - b.createdAt.getTime();
          break;
        case 'updatedAt':
          comparison = a.updatedAt.getTime() - b.updatedAt.getTime();
          break;
        case 'downloads':
          comparison = a.stats.downloads - b.stats.downloads;
          break;
        case 'stars':
          comparison = a.stats.stars - b.stats.stars;
          break;
        case 'views':
          comparison = a.stats.views - b.stats.views;
          break;
      }

      return order === 'desc' ? -comparison : comparison;
    });
  }

  /**
   * Clear all data (for testing)
   */
  async clear(): Promise<Result<void>> {
    this.artifacts.clear();
    this.versions.clear();
    this.stars.clear();
    this.state.clear();
    this.accounts.clear();
    this.sessions.clear();
    this.orgs.clear();
    this.reports.clear();
    return Ok(undefined);
  }
}
