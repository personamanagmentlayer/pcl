/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * JSON File Backend Implementation
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * File-based backend that persists the registry to one JSON file, for local
 * use without a database.
 *
 * **Concurrent writers (ADR-057).** Every write takes an exclusive lock on the
 * file (`<file>.lock`, see `file-lock.ts`), re-reads the file under it, applies
 * the change and replaces the file atomically (temporary file, fsync, rename).
 * Two instances — two processes — writing the same file therefore both land;
 * before, each wrote back its own stale copy and the other's write was lost.
 * Reads take no lock: the rename means a reader sees one whole file, and a
 * reader re-reads the file when another writer has replaced it.
 *
 * With `autoSave: false` the lock is held from `connect()` to `disconnect()`:
 * changes stay in memory until `flush()`, so nobody else may write meanwhile.
 * A transaction holds the lock from `beginTransaction()` to its end.
 *
 * **Encryption (ADR-058).** See `json-encryption.ts`.
 *
 * @packageDocumentation
 * @module @pcl/registry/backends/json-file
 * @version 2.0.0
 */

import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { writeDurably } from '../../utils/durable-write';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import { isReadableBy } from '../access';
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
import type {
  StoredRegistryState,
  RegistryStateKey,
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
  SearchCriteria,
  SearchResult,
  Session,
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
  compareReports,
  matchesReportQuery,
  newReportProblem,
  openReport,
  reportFilingRefusal,
  reportFrom,
  reportNotFound,
  reportQueryProblem,
  reportResolutionRecordProblem,
  resolvedReport,
} from '../reports';
import { orgMembersProblem, orgNameProblem } from '../scope';
import { compareVersionsDesc } from '../version/order';
import {
  auditEntryFrom,
  compareAuditEntries,
  matchesAuditQuery,
  storedAuditEntry,
  type AuditEntry,
  type AuditQuery,
  type AuditRetentionSweep,
  type StoredAuditEntry,
} from '../audit';
import { compareAndSet, REGISTRY_STATE_KEYS } from '../registry-state';
import { countLexically, rankLexically } from '../search/lexical';
import { FileLock } from './file-lock';
import { RegistryCipher } from './json-encryption';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface JSONFileConfig {
  /** Path to JSON file */
  filePath: string;
  /** Pretty-print JSON (easier to read, larger file size) */
  pretty?: boolean;
  /**
   * Save on every change (true), or only on `flush()` and `disconnect()`
   * (false) — in which case this instance holds the file lock for its whole
   * connection.
   */
  autoSave?: boolean;
  /** Enable compression (requires gzip) */
  compress?: boolean;
  /** Enable encryption (requires encryption key) */
  encrypt?: boolean;
  /** Encryption key (required if encrypt is true) */
  encryptionKey?: string;
  /** How long a write waits for another writer's lock, in ms (default 10 000). */
  lockTimeoutMs?: number;
  /** A lock its holder stopped refreshing for this long is broken, in ms (default 30 000). */
  lockStaleMs?: number;
}

interface RegistryData {
  artifacts: Record<string, Artifact>;
  versions: Record<string, Version[]>;
  /** Artefact id to the principal ids starring it (ADR-056). */
  stars: Record<string, string[]>;
  /** Accounts by id (ADR-065). Absent from a file written before it. */
  accounts: Record<string, Account>;
  /** Refresh sessions by digest (ADR-065). */
  sessions: Record<string, Session>;
  /** Organisations by name (ADR-079). Absent from a file written before it. */
  orgs: Record<string, Organization>;
  /**
   * Abuse reports by id. Absent from a file written before them. No link to
   * `artifacts`: a purge leaves them.
   */
  reports: Record<string, ArtifactReport>;
  /**
   * The audit trail (ADR-075), oldest first, as JSON holds it. Absent from a
   * file written before it. Read back, and checked, by `queryAudit`.
   */
  audit: StoredAuditEntry[];
  /** The registry's own state (ADR-074), by key. Absent from older files. */
  state: Partial<Record<RegistryStateKey, StoredRegistryState>>;
  lastModified: string;
}

function emptyData(): RegistryData {
  return {
    artifacts: {},
    versions: {},
    stars: {},
    accounts: {},
    sessions: {},
    orgs: {},
    reports: {},
    audit: [],
    state: {},
    lastModified: new Date().toISOString(),
  };
}

/** The refusal of files no store keeps (ADR-067 D12), or null. */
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

/** The refusal of a manifest no store keeps (ADR-077 D1), or null. */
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function causeOf(error: unknown): Error | undefined {
  return error instanceof Error ? error : undefined;
}

/** Windows refuses a rename or a read while another handle is open. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));

function retrying<T>(operation: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (attempt >= 20 || typeof code !== 'string' || !TRANSIENT.has(code)) {
        throw error;
      }
      // A bounded synchronous back-off: the write it protects is synchronous.
      Atomics.wait(SLEEPER, 0, 0, 5 * (attempt + 1));
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              IMPLEMENTATION
// ═══════════════════════════════════════════════════════════════════════════════

export class JSONFileBackend implements IBackend {
  private config: JSONFileConfig;
  private data: RegistryData;
  private connected: boolean = false;
  private readonly lock: FileLock;
  private readonly cipher: RegistryCipher | null;
  /** The stat signature of the file as last read or written by this instance. */
  private signature: string | null = null;
  /** Serialises this instance's writes. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The lock is held for the connection (autoSave off). */
  private sessionLocked = false;
  /** Releases the lock and restores the snapshot of an open transaction. */
  private openTransaction: { abort: () => void } | null = null;

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * The error every operation returns before `connect()` has run, or `null`.
   *
   * Not a formality. `connect()` is what loads the file into `this.data`; the
   * constructor leaves it empty. So a `create()` on an unconnected backend
   * inserted into an empty store and — with `autoSave` on, the default — wrote
   * that store over the existing file, destroying every artefact in it and
   * reporting success.
   */
  private notConnected(): { code: 'CONNECTION_ERROR'; message: string } | null {
    if (this.connected) return null;
    return {
      code: 'CONNECTION_ERROR',
      message:
        'Backend not connected: call connect() before using the JSON file ' +
        'backend, or its stored data will not be loaded.',
    };
  }

  constructor(config: JSONFileConfig) {
    this.config = {
      pretty: true,
      autoSave: true,
      compress: false,
      encrypt: false,
      ...config,
    };

    if (this.config.encrypt && !this.config.encryptionKey) {
      throw new Error('Encryption key is required when encryption is enabled');
    }

    this.cipher = this.config.encrypt
      ? new RegistryCipher(this.config.encryptionKey!)
      : null;
    this.lock = new FileLock(`${this.config.filePath}.lock`, {
      timeoutMs: this.config.lockTimeoutMs ?? 10_000,
      staleMs: this.config.lockStaleMs ?? 30_000,
    });
    this.data = emptyData();
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              FILE ACCESS
  // ═════════════════════════════════════════════════════════════════════════════

  private statSignature(): string | null {
    try {
      const stat = statSync(this.config.filePath);
      return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      return null;
    }
  }

  /** Reads the file into `this.data`. True when it was in the legacy cipher format. */
  private load(): boolean {
    let buffer: Buffer = retrying(() => readFileSync(this.config.filePath));
    const legacy =
      this.cipher !== null && RegistryCipher.formatOf(buffer) === 1;
    if (this.cipher !== null) buffer = this.cipher.decrypt(buffer);
    if (this.config.compress) buffer = gunzipSync(buffer);
    this.data = this.deserialize(JSON.parse(buffer.toString('utf-8')));
    this.signature = this.statSignature();
    return legacy;
  }

  /** Replaces the file atomically with `this.data`. */
  private save(): void {
    this.data.lastModified = new Date().toISOString();
    const json = this.config.pretty
      ? JSON.stringify(this.data, null, 2)
      : JSON.stringify(this.data);

    let bytes: Buffer = Buffer.from(json, 'utf-8');
    if (this.config.compress) bytes = gzipSync(bytes);
    if (this.cipher !== null) bytes = this.cipher.encrypt(bytes);

    const temporary = `${this.config.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    writeDurably(temporary, bytes, {
      opening: 'create-exclusive',
      durable: true,
    });
    try {
      retrying(() => renameSync(temporary, this.config.filePath));
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        // Nothing more to undo: the target file was not replaced.
      }
      throw error;
    }
    this.signature = this.statSignature();
  }

  /** Re-reads the file when another writer replaced it since this instance last saw it. */
  private refresh(): Result<void> {
    const closed = this.notConnected();
    if (closed) return Err(closed);
    if (this.sessionLocked || this.lock.held) return Ok(undefined);
    if (this.statSignature() === this.signature) return Ok(undefined);
    try {
      this.load();
      return Ok(undefined);
    } catch (error) {
      return Err({
        code: ErrorCode.IO_ERROR,
        message: `Cannot read the registry file: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    }
  }

  /**
   * Runs one change under the file lock, on the file's current content, and
   * saves it. The change runs only once the lock is held and the file re-read,
   * so it decides on what is stored, not on this instance's earlier copy.
   */
  private mutate<T>(change: () => Result<T>): Promise<Result<T>> {
    const closed = this.notConnected();
    if (closed) return Promise.resolve(Err(closed));

    const run = this.queue.then(async (): Promise<Result<T>> => {
      const locked = await this.lock.acquire();
      if (!locked.ok) return locked;
      try {
        if (!this.connected) return Err(this.notConnected()!);
        const reloaded = this.reloadUnderLock();
        if (!reloaded.ok) return reloaded;
        const result = change();
        if (result.ok && this.config.autoSave) {
          const saved = this.persist();
          if (!saved.ok) return saved;
        }
        return result;
      } finally {
        this.lock.release();
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Under the lock: the file is authoritative unless this instance holds unsaved changes. */
  private reloadUnderLock(): Result<void> {
    if (this.sessionLocked || this.openTransaction !== null) {
      return Ok(undefined);
    }
    try {
      this.load();
      return Ok(undefined);
    } catch (error) {
      return Err({
        code: ErrorCode.IO_ERROR,
        message: `Cannot read the registry file before writing: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    }
  }

  /** Saves, and on failure drops the unsaved change by re-reading the file. */
  private persist(): Result<void> {
    try {
      this.save();
      return Ok(undefined);
    } catch (error) {
      if (!this.sessionLocked && this.openTransaction === null) {
        try {
          this.load();
        } catch {
          // The read-back failed too; the next operation re-reads under the lock.
          this.signature = null;
        }
      }
      return Err({
        code: ErrorCode.IO_ERROR,
        message: `Failed to save the registry file: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CONNECTION
  // ═════════════════════════════════════════════════════════════════════════════

  async connect(): Promise<Result<void>> {
    if (this.connected) return Ok(undefined);

    try {
      const dir = dirname(this.config.filePath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    } catch (error) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: `Failed to connect to JSON file: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    }

    // A reader needs no lock: the file is only ever replaced whole. The lock
    // is taken to create the file, to rewrite a legacy-encrypted one, and for
    // the whole connection when this instance will hold unsaved changes.
    const session = this.config.autoSave === false;
    if (!session && existsSync(this.config.filePath)) {
      try {
        if (!this.load()) {
          this.connected = true;
          return Ok(undefined);
        }
      } catch (error) {
        this.data = emptyData();
        this.signature = null;
        return Err({
          code: 'CONNECTION_ERROR',
          message: `Failed to connect to JSON file: ${messageOf(error)}`,
          cause: causeOf(error),
        });
      }
    }

    const locked = await this.lock.acquire();
    if (!locked.ok) return locked;
    let keepLock = false;
    try {
      if (existsSync(this.config.filePath)) {
        const legacy = this.load();
        // A file in the constant-salt format (ADR-058) is rewritten in the
        // current one as soon as it is opened with the right key.
        if (legacy) this.save();
      } else {
        this.data = emptyData();
        this.save();
      }
      this.connected = true;
      this.sessionLocked = session;
      keepLock = session;
      return Ok(undefined);
    } catch (error) {
      this.data = emptyData();
      this.signature = null;
      return Err({
        code: 'CONNECTION_ERROR',
        message: `Failed to connect to JSON file: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    } finally {
      if (!keepLock) this.lock.release();
    }
  }

  /**
   * Saves what this instance holds unsaved (autoSave off), rolls back an open
   * transaction, and releases the lock.
   */
  async disconnect(): Promise<Result<void>> {
    if (!this.connected) return Ok(undefined);
    await this.queue;

    this.openTransaction?.abort();
    let result: Result<void> = Ok(undefined);
    if (this.sessionLocked) {
      result = this.persist();
      this.sessionLocked = false;
      this.lock.release();
    }
    this.connected = false;
    return result;
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  async create(artifact: NewArtifact): Promise<Result<Artifact>> {
    const refused =
      filesRefusal(artifact.files) ?? manifestRefusal(artifact.manifest);
    if (refused) return Err(refused);
    return this.mutate(() => {
      const id = artifact.id ?? randomUUID();
      if (this.data.artifacts[id]) {
        return Err({
          code: 'DUPLICATE',
          message: `Artifact with ID "${id}" already exists`,
        });
      }
      if (artifact.metadata.slug) {
        const existing = Object.values(this.data.artifacts).find(
          (a) => a.metadata.slug === artifact.metadata.slug && !a.deleted
        );
        if (existing) {
          return Err({
            code: 'DUPLICATE',
            message: `Artifact with slug "${artifact.metadata.slug}" already exists`,
          });
        }
      }

      const now = new Date();
      // `stats` arrives from the caller and is kept: overwriting it with zeros
      // discarded the counters of every artefact restored from an export.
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
      this.data.artifacts[newArtifact.id] = newArtifact;
      return Ok(newArtifact);
    });
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.data.artifacts[id] ?? null);
  }

  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    const refused =
      filesRefusal(updates.files) ?? manifestRefusal(updates.manifest);
    if (refused) return Err(refused);
    return this.mutate(() => {
      const artifact = this.data.artifacts[id];
      if (!artifact) {
        return Err({ code: 'NOT_FOUND', message: `Artifact not found: ${id}` });
      }

      // `files`: absent keeps them, null removes them (ADR-067 D12).
      const { files: newFiles, manifest: newManifest, ...changes } = updates;
      const { files: oldFiles, manifest: oldManifest, ...kept } = artifact;
      const files =
        newFiles === undefined
          ? oldFiles
          : newFiles === null
            ? undefined
            : copyArtifactFiles(newFiles);
      // `manifest`: absent keeps it, null removes it (ADR-077 D1).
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
        id,
        createdAt: artifact.createdAt,
        updatedAt: new Date(),
        // `metadata` and `stats` merge field by field: a plain spread replaced
        // them wholesale and dropped every field the update did not restate.
        metadata: { ...artifact.metadata, ...updates.metadata },
        stats: { ...artifact.stats, ...updates.stats },
      };

      // A restore or a slug change must not give two live artefacts one slug.
      const slug = updated.metadata.slug;
      if (slug && !updated.deleted) {
        const taken = Object.values(this.data.artifacts).some(
          (other) =>
            other.id !== id && !other.deleted && other.metadata.slug === slug
        );
        if (taken) {
          return Err({
            code: 'DUPLICATE',
            message: `Artifact with slug "${slug}" already exists`,
          });
        }
      }

      this.data.artifacts[id] = updated;
      return Ok(updated);
    });
  }

  async delete(id: string): Promise<Result<boolean>> {
    return this.mutate(() => {
      const artifact = this.data.artifacts[id];
      // `false`, not an error: deleting something absent is a no-op, as in
      // the memory and SQL backends.
      if (!artifact) return Ok(false);
      this.data.artifacts[id] = {
        ...artifact,
        deleted: true,
        updatedAt: new Date(),
      };
      return Ok(true);
    });
  }

  async purge(id: string): Promise<Result<boolean>> {
    return this.mutate(() => {
      if (!this.data.artifacts[id]) return Ok(false);
      delete this.data.artifacts[id];
      delete this.data.versions[id];
      delete this.data.stars[id];
      return Ok(true);
    });
  }

  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    return this.mutate(() => {
      const artifact = this.data.artifacts[id];
      if (!artifact) {
        return Err({ code: 'NOT_FOUND', message: `Artifact not found: ${id}` });
      }
      const stats: ArtifactStats = {
        ...artifact.stats,
        ...(kind === 'view'
          ? { views: artifact.stats.views + 1 }
          : { downloads: artifact.stats.downloads + 1 }),
      };
      this.data.artifacts[id] = { ...artifact, stats };
      return Ok(stats);
    });
  }

  async setStar(
    id: string,
    principalId: string,
    starred: boolean
  ): Promise<Result<StarState>> {
    return this.mutate(() => {
      const artifact = this.data.artifacts[id];
      if (!artifact) {
        return Err({ code: 'NOT_FOUND', message: `Artifact not found: ${id}` });
      }
      const starring = new Set(this.data.stars[id] ?? []);
      if (starred) starring.add(principalId);
      else starring.delete(principalId);
      this.data.stars[id] = [...starring].sort();
      this.data.artifacts[id] = {
        ...artifact,
        stats: { ...artifact.stats, stars: starring.size },
      };
      return Ok({ starred, total: starring.size });
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  async find(query: Query): Promise<Result<Artifact[]>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.select(query));
  }

  private select(query: Query): Artifact[] {
    let results = Object.values(this.data.artifacts);
    const filter = query.filter;

    if (filter) {
      if (filter.type) {
        // `QueryFilter.type` is `ArtifactType | ArtifactType[]`.
        const types = Array.isArray(filter.type) ? filter.type : [filter.type];
        results = results.filter((a) => types.includes(a.type));
      }
      if (filter.tags && filter.tags.length > 0) {
        const tags = filter.tags;
        results = results.filter((a) =>
          tags.some((tag) => a.metadata.tags.includes(tag))
        );
      }
      if (filter.skills && filter.skills.length > 0) {
        const skills = filter.skills;
        results = results.filter((a) =>
          skills.some((skill) => (a.metadata.skills ?? []).includes(skill))
        );
      }
      if (filter.organization) {
        results = results.filter(
          (a) => a.metadata.organization === filter.organization
        );
      }
      if (filter.author) {
        results = results.filter((a) => a.metadata.author === filter.author);
      }
      if (filter.published !== undefined) {
        results = results.filter((a) => a.published === filter.published);
      }
      if (filter.deleted !== undefined) {
        results = results.filter((a) => a.deleted === filter.deleted);
      }
      if (filter.readableBy !== undefined) {
        const principal = filter.readableBy;
        results = results.filter((a) => isReadableBy(a, principal));
      }
      if (filter.yanked !== undefined) {
        const yanked = filter.yanked;
        results = results.filter((a) => this.headYanked(a) === yanked);
      }
    }

    if (query.sort) {
      const { field, order } = query.sort;
      const valueOf = (a: Artifact): string | number | Date => {
        switch (field) {
          case 'name':
            return a.metadata.name;
          case 'createdAt':
            return a.createdAt;
          case 'updatedAt':
            return a.updatedAt;
          case 'downloads':
            return a.stats.downloads;
          case 'stars':
            return a.stats.stars;
          case 'views':
            return a.stats.views;
        }
      };
      results.sort((a, b) => {
        const aVal = valueOf(a);
        const bVal = valueOf(b);
        if (aVal < bVal) return order === 'asc' ? -1 : 1;
        if (aVal > bVal) return order === 'asc' ? 1 : -1;
        return 0;
      });
    }

    if (query.pagination) {
      const { offset, limit } = query.pagination;
      results = results.slice(offset, offset + limit);
    }

    return results;
  }

  async findOne(query: Query): Promise<Result<Artifact | null>> {
    const result = await this.find({
      ...query,
      pagination: { offset: 0, limit: 1 },
    });
    if (!result.ok) return Err(result.error);
    return Ok(result.value[0] ?? null);
  }

  async count(query: Query): Promise<Result<number>> {
    const result = await this.find({ ...query, pagination: undefined });
    if (!result.ok) return Err(result.error);
    return Ok(result.value.length);
  }

  async exists(id: string): Promise<Result<boolean>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(!!this.data.artifacts[id]);
  }

  /** BM25 over the filtered artefacts (ADR-074 D6): statistics never see the rest. */
  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return rankLexically(this.select({ filter: criteria.filter }), criteria);
  }

  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return countLexically(this.select({ filter: criteria.filter }), criteria);
  }

  async readRegistryState(
    key: RegistryStateKey
  ): Promise<Result<StoredRegistryState | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.data.state[key] ?? null);
  }

  /** Compare-and-set under the file lock, on the file as stored now. */
  async writeRegistryState(
    key: RegistryStateKey,
    value: string | null,
    expectedVersion: number | null
  ): Promise<Result<StoredRegistryState | null>> {
    return this.mutate(() => {
      const next = compareAndSet(
        this.data.state[key] ?? null,
        key,
        value,
        expectedVersion,
        new Date()
      );
      if (!next.ok) return next;
      if (next.value === null) delete this.data.state[key];
      else this.data.state[key] = next.value;
      return next;
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  async createVersion(version: NewVersion): Promise<Result<Version>> {
    const yankProblem = newVersionYankProblem(version);
    if (yankProblem) {
      return Err({ code: 'VALIDATION_ERROR', message: yankProblem });
    }
    const refused =
      filesRefusal(version.files) ?? manifestRefusal(version.manifest);
    if (refused) return Err(refused);
    return this.mutate(() => {
      if (!this.data.artifacts[version.artifactId]) {
        return Err({
          code: 'NOT_FOUND',
          message: `Artifact with ID "${version.artifactId}" not found`,
        });
      }
      const existing = this.data.versions[version.artifactId] ?? [];
      if (existing.some((v) => v.version === version.version)) {
        return Err({
          code: 'DUPLICATE',
          message: `Version "${version.version}" already exists for artifact "${version.artifactId}"`,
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
        ...(version.yankedAt !== undefined && {
          yankedAt: new Date(version.yankedAt),
        }),
        createdAt: new Date(),
      };
      this.data.versions[version.artifactId] = [...existing, newVersion];
      return Ok(newVersion);
    });
  }

  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const problem = versionYankProblem(yank);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate(() => {
      const list = this.data.versions[artifactId] ?? [];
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
      this.data.versions[artifactId] = next;
      return Ok(written);
    });
  }

  /** Whether the head version of `artifact` is recorded and yanked. */
  private headYanked(artifact: Artifact): boolean {
    return (this.data.versions[artifact.id] ?? []).some(
      (v) => v.version === artifact.metadata.version && v.yanked
    );
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ACCOUNTS (ADR-065)
  // ═════════════════════════════════════════════════════════════════════════════
  //
  // Every write decides under the file lock, on the file as re-read: two
  // instances (two processes) registering one name cannot both succeed, and
  // two spending one session cannot both receive it.

  private hasAccount(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.accounts, id);
  }

  /**
   * Defined, not assigned: the id is host-chosen, and assigning `__proto__`
   * on a plain object would replace its prototype instead of storing a key.
   */
  private putAccount(account: Account): void {
    Object.defineProperty(this.data.accounts, account.id, {
      value: account,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  async createAccount(account: NewAccount): Promise<Result<Account>> {
    const problem = accountProblem(account);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate(() => {
      const taken = (field: 'id' | 'username' | 'email'): Result<never> =>
        Err({
          code: 'DUPLICATE',
          message: `An account with this ${field} already exists`,
          details: { field },
        });
      if (this.hasAccount(account.id)) return taken('id');
      for (const stored of Object.values(this.data.accounts)) {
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
      this.putAccount(created);
      return Ok(created);
    });
  }

  async readAccount(id: string): Promise<Result<Account | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.hasAccount(id) ? this.data.accounts[id] : null);
  }

  async findAccount(lookup: AccountLookup): Promise<Result<Account | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    const [field, value] =
      'username' in lookup
        ? (['username', lookup.username] as const)
        : (['email', lookup.email] as const);
    const key = accountKey(value);
    return Ok(
      Object.values(this.data.accounts).find(
        (account) => accountKey(account[field]) === key
      ) ?? null
    );
  }

  async listAccounts(): Promise<Result<Account[]>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(
      Object.values(this.data.accounts).sort(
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
    return this.mutate(() => {
      if (!this.hasAccount(id)) {
        return Err({ code: 'NOT_FOUND', message: `Account "${id}" not found` });
      }
      const stored = this.data.accounts[id];
      const updated: Account = {
        ...stored,
        ...(update.passwordHash !== undefined && {
          passwordHash: update.passwordHash,
        }),
        updatedAt: new Date(),
      };
      this.putAccount(updated);
      return Ok(updated);
    });
  }

  async deleteAccount(id: string): Promise<Result<boolean>> {
    return this.mutate(() => {
      const existed = this.hasAccount(id);
      delete this.data.accounts[id];
      this.dropSessionsOf(id);
      // Its stars go with it, and each count follows (ADR-065).
      for (const [artifactId, starring] of Object.entries(this.data.stars)) {
        if (!starring.includes(id)) continue;
        const remaining = starring.filter((principal) => principal !== id);
        this.data.stars[artifactId] = remaining;
        const artifact = this.data.artifacts[artifactId];
        if (artifact) {
          this.data.artifacts[artifactId] = {
            ...artifact,
            stats: { ...artifact.stats, stars: remaining.length },
          };
        }
      }
      // The reports it filed stay, without who filed them.
      for (const report of Object.values(this.data.reports)) {
        if (report.reporterPrincipalId === id) {
          this.putReport({ ...report, reporterPrincipalId: null });
        }
      }
      return Ok(existed);
    });
  }

  async saveSession(
    session: Session,
    bounds: SessionBounds
  ): Promise<Result<void>> {
    const problem = sessionProblem(session, bounds);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate(() => {
      if (!this.hasAccount(session.accountId)) {
        return Err({
          code: 'NOT_FOUND',
          message: `Account "${session.accountId}" not found`,
        });
      }
      if (
        Object.prototype.hasOwnProperty.call(this.data.sessions, session.digest)
      ) {
        return Err({
          code: 'DUPLICATE',
          message: 'A session with this digest already exists',
        });
      }
      this.data.sessions[session.digest] = {
        digest: session.digest,
        accountId: session.accountId,
        expiresAt: new Date(session.expiresAt),
      };
      const owned = Object.values(this.data.sessions).filter(
        (stored) => stored.accountId === session.accountId
      );
      for (const digest of sessionsToDrop(owned, bounds)) {
        delete this.data.sessions[digest];
      }
      return Ok(undefined);
    });
  }

  async takeSession(
    digest: string,
    now: Date
  ): Promise<Result<Session | null>> {
    return this.mutate(() => {
      if (!Object.prototype.hasOwnProperty.call(this.data.sessions, digest)) {
        return Ok(null);
      }
      const session = this.data.sessions[digest];
      delete this.data.sessions[digest];
      return Ok(session.expiresAt.getTime() <= now.getTime() ? null : session);
    });
  }

  async deleteSessions(accountId: string): Promise<Result<number>> {
    return this.mutate(() => Ok(this.dropSessionsOf(accountId)));
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              AUDIT TRAIL (ADR-075)
  // ═════════════════════════════════════════════════════════════════════════════

  async appendAudit(
    entry: AuditEntry,
    sweep: AuditRetentionSweep
  ): Promise<Result<void>> {
    return this.mutate(() => {
      this.data.audit.push(storedAuditEntry(entry));
      const cutoff = sweep.before.toISOString();
      let swept = 0;
      this.data.audit = this.data.audit.filter((kept) => {
        if (swept < sweep.limit && kept.at < cutoff) {
          swept += 1;
          return false;
        }
        return true;
      });
      return Ok(undefined);
    });
  }

  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    let entries: AuditEntry[];
    try {
      entries = this.data.audit.map(auditEntryFrom);
    } catch (error) {
      return Err({
        code: ErrorCode.IO_ERROR,
        message: `Cannot read the audit trail: ${messageOf(error)}`,
        cause: causeOf(error),
      });
    }
    return Ok(
      entries
        .filter((entry) => matchesAuditQuery(entry, query))
        .sort(compareAuditEntries)
        .slice(query.offset, query.offset + query.limit)
    );
  }

  async purgeAudit(before: Date): Promise<Result<number>> {
    const cutoff = before.toISOString();
    return this.mutate(() => {
      const kept = this.data.audit.filter((entry) => entry.at >= cutoff);
      const removed = this.data.audit.length - kept.length;
      this.data.audit = kept;
      return Ok(removed);
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ABUSE REPORTS
  // ═════════════════════════════════════════════════════════════════════════════
  //
  // Filed and resolved under the file lock, on the file as re-read: the
  // duplicate and quota checks see every other instance's filings.

  private hasReport(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.reports, id);
  }

  /** Defined, not assigned: a report id is never a prototype key. */
  private putReport(report: ArtifactReport): void {
    Object.defineProperty(this.data.reports, report.id, {
      value: report,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  async fileReport(
    report: NewReport,
    quota: ReportQuota
  ): Promise<Result<ArtifactReport>> {
    const problem = newReportProblem(report);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate<ArtifactReport>(() => {
      if (this.hasReport(report.id)) {
        return Err({
          code: 'DUPLICATE',
          message: `Report "${report.id}" already exists`,
        });
      }
      const refused = reportFilingRefusal(
        Object.values(this.data.reports),
        report,
        quota
      );
      if (refused) return Err(refused);
      const stored = openReport(report);
      this.putReport(stored);
      return Ok(stored);
    });
  }

  async readReport(id: string): Promise<Result<ArtifactReport | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.hasReport(id) ? this.data.reports[id]! : null);
  }

  async listReports(query: ReportQuery): Promise<Result<ArtifactReport[]>> {
    const problem = reportQueryProblem(query);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(
      Object.values(this.data.reports)
        .filter((report) => matchesReportQuery(report, query))
        .sort(compareReports)
        .slice(query.offset, query.offset + query.limit)
    );
  }

  async countReports(
    query: Omit<ReportQuery, 'offset' | 'limit'>
  ): Promise<Result<number>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(
      Object.values(this.data.reports).filter((report) =>
        matchesReportQuery(report, query)
      ).length
    );
  }

  async resolveReport(
    id: string,
    resolution: ReportResolution
  ): Promise<Result<ArtifactReport>> {
    const problem = reportResolutionRecordProblem(resolution);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate<ArtifactReport>(() => {
      if (!this.hasReport(id)) return Err(reportNotFound(id));
      const stored = this.data.reports[id]!;
      if (stored.status !== 'open') return Err(alreadyResolved(id));
      const resolved = resolvedReport(stored, resolution);
      this.putReport(resolved);
      return Ok(resolved);
    });
  }

  async forgetReporters(before: Date): Promise<Result<number>> {
    const due = (report: ArtifactReport): boolean =>
      report.reporterPrincipalId !== null &&
      report.resolvedAt !== null &&
      report.resolvedAt.getTime() < before.getTime();
    // Called before every report operation: the file is rewritten only when
    // a reporter is actually due, decided again under the lock.
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    if (!Object.values(this.data.reports).some(due)) return Ok(0);
    return this.mutate(() => {
      let changed = 0;
      for (const report of Object.values(this.data.reports)) {
        if (due(report)) {
          this.putReport({ ...report, reporterPrincipalId: null });
          changed += 1;
        }
      }
      return Ok(changed);
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              ORGANISATIONS (ADR-079)
  // ═════════════════════════════════════════════════════════════════════════════
  //
  // Claimed under the file lock, on the file as re-read: of two instances (two
  // processes) claiming one name, exactly one creates it.

  private hasOrg(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.orgs, name);
  }

  /** Defined, not assigned, as accounts are: a key is never a prototype. */
  private putOrg(org: Organization): void {
    Object.defineProperty(this.data.orgs, org.name, {
      value: org,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  async claimOrg(name: string, principalId: string): Promise<Result<OrgClaim>> {
    const problem = orgNameProblem(name) ?? orgMembersProblem([principalId]);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate<OrgClaim>(() => {
      if (this.hasOrg(name)) {
        return Ok({ org: this.data.orgs[name]!, claimed: false });
      }
      const now = new Date();
      const org: Organization = {
        name,
        members: [principalId],
        createdAt: now,
        updatedAt: now,
      };
      this.putOrg(org);
      return Ok({ org, claimed: true });
    });
  }

  async readOrg(name: string): Promise<Result<Organization | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    return Ok(this.hasOrg(name) ? this.data.orgs[name]! : null);
  }

  async setOrgMembers(
    name: string,
    members: readonly string[]
  ): Promise<Result<Organization>> {
    const problem = orgMembersProblem(members);
    if (problem) return Err({ code: 'VALIDATION_ERROR', message: problem });
    return this.mutate(() => {
      if (!this.hasOrg(name)) {
        return Err({
          code: 'NOT_FOUND',
          message: `Organisation "${name}" not found`,
        });
      }
      const updated: Organization = {
        ...this.data.orgs[name]!,
        members: [...members],
        updatedAt: new Date(),
      };
      this.putOrg(updated);
      return Ok(updated);
    });
  }

  private dropSessionsOf(accountId: string): number {
    let removed = 0;
    for (const [digest, session] of Object.entries(this.data.sessions)) {
      if (session.accountId === accountId) {
        delete this.data.sessions[digest];
        removed += 1;
      }
    }
    return removed;
  }

  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    const versions = this.data.versions[artifactId] ?? [];
    return Ok(
      [...versions].sort((a, b) => compareVersionsDesc(a.version, b.version))
    );
  }

  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    const fresh = this.refresh();
    if (!fresh.ok) return fresh;
    const versions = this.data.versions[artifactId] ?? [];
    return Ok(versions.find((v) => v.version === version) ?? null);
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * Holds the file lock until the transaction ends: no other writer can
   * interleave between its operations, and a rollback restores a snapshot
   * nobody else has written past. One transaction at a time per instance.
   */
  async beginTransaction(): Promise<Result<Transaction>> {
    const closed = this.notConnected();
    if (closed) return Err(closed);

    const begun = this.queue.then(async (): Promise<Result<Transaction>> => {
      if (this.openTransaction !== null) {
        return Err({
          code: 'TRANSACTION_ERROR',
          message: 'A transaction is already open on this backend',
        });
      }
      const locked = await this.lock.acquire();
      if (!locked.ok) return locked;
      const reloaded = this.reloadUnderLock();
      if (!reloaded.ok) {
        this.lock.release();
        return reloaded;
      }

      // Serialised through JSON, so the snapshot's dates are revived.
      const snapshot = this.deserialize(JSON.parse(JSON.stringify(this.data)));
      const transactionId = randomUUID();
      let state: 'open' | 'committed' | 'rolled back' = 'open';

      const end = (): void => {
        this.openTransaction = null;
        this.lock.release();
      };
      const finished = (): Result<void> | null =>
        state === 'open'
          ? null
          : Err({
              code: 'TRANSACTION_ERROR',
              message: `Transaction ${transactionId} already ${state}`,
            });
      const restore = (): Result<void> => {
        // An audit entry records an attempt: a rollback does not undo it.
        this.data = { ...snapshot, audit: this.data.audit };
        return this.config.autoSave ? this.persist() : Ok(undefined);
      };

      this.openTransaction = {
        abort: () => {
          if (state !== 'open') return;
          state = 'rolled back';
          restore();
          end();
        },
      };

      return Ok({
        id: transactionId,
        commit: async () => {
          const already = finished();
          if (already) return already;
          state = 'committed';
          const saved = this.config.autoSave ? this.persist() : Ok(undefined);
          end();
          return saved;
        },
        rollback: async () => {
          const already = finished();
          if (already) return already;
          state = 'rolled back';
          const restored = restore();
          end();
          return restored;
        },
      });
    });
    this.queue = begun.catch(() => undefined);
    return begun;
  }

  // ═════════════════════════════════════════════════════════════════════════════
  //                              HELPER METHODS
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * Deserialize data from JSON, converting date strings to Date objects
   */
  private deserialize(rawData: any): RegistryData {
    const data: RegistryData = {
      artifacts: {},
      versions: {},
      stars: {},
      accounts: {},
      sessions: {},
      orgs: {},
      reports: {},
      audit: [],
      state: {},
      lastModified: rawData.lastModified || new Date().toISOString(),
    };

    // A file written before abuse reports has none. A record this backend
    // would not write is refused, never served as a report.
    if (rawData.reports !== undefined) {
      if (
        typeof rawData.reports !== 'object' ||
        rawData.reports === null ||
        Array.isArray(rawData.reports)
      ) {
        throw new Error('the reports of the registry file are not a map');
      }
      for (const [id, raw] of Object.entries(rawData.reports)) {
        const report = reportFrom(raw as Parameters<typeof reportFrom>[0]);
        if (report.id !== id) {
          throw new Error(
            `report "${id}" of the registry file names another id`
          );
        }
        Object.defineProperty(data.reports, id, {
          value: report,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }

    // A file written before ADR-079 has no organisations.
    for (const [name, raw] of Object.entries(rawData.orgs || {})) {
      const o = raw as any;
      if (!Array.isArray(o?.members)) {
        throw new Error(
          `organisation "${name}" of the registry file has no member list`
        );
      }
      Object.defineProperty(data.orgs, name, {
        value: {
          name: o.name,
          members: o.members.filter(
            (m: unknown): m is string => typeof m === 'string'
          ),
          createdAt: new Date(o.createdAt),
          updatedAt: new Date(o.updatedAt),
        },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    if (rawData.audit !== undefined) {
      if (!Array.isArray(rawData.audit)) {
        throw new Error('the audit trail of the registry file is not a list');
      }
      data.audit = rawData.audit as StoredAuditEntry[];
    }

    // A file written before ADR-065 has neither key: no accounts, no sessions.
    for (const [id, raw] of Object.entries(rawData.accounts || {})) {
      const a = raw as any;
      Object.defineProperty(data.accounts, id, {
        value: {
          ...a,
          roles: Array.isArray(a.roles) ? [...a.roles] : [],
          createdAt: new Date(a.createdAt),
          updatedAt: new Date(a.updatedAt),
        },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    for (const [digest, raw] of Object.entries(rawData.sessions || {})) {
      const s = raw as any;
      data.sessions[digest] = {
        digest: s.digest,
        accountId: s.accountId,
        expiresAt: new Date(s.expiresAt),
      };
    }

    // Read as stored, checked by the manager (`parseIndexState`); a key this
    // version does not know is dropped, never kept as something it is not.
    for (const key of REGISTRY_STATE_KEYS) {
      const entry = rawData.state?.[key];
      if (
        entry &&
        typeof entry.value === 'string' &&
        Number.isInteger(entry.version)
      ) {
        data.state[key] = {
          key,
          value: entry.value,
          version: entry.version,
          updatedAt: new Date(entry.updatedAt),
        };
      }
    }

    for (const [artifactId, principals] of Object.entries(
      rawData.stars || {}
    )) {
      if (Array.isArray(principals)) {
        data.stars[artifactId] = principals.filter(
          (p): p is string => typeof p === 'string'
        );
      }
    }

    for (const [id, artifact] of Object.entries(rawData.artifacts || {})) {
      const { files, manifest: rawManifest, ...a } = artifact as any;
      // Checked on the way in as on the way out: a list this backend would
      // not write is refused, never served (ADR-067 D12). Absent stays absent.
      const stored = storedArtifactFiles(files);
      const manifest = storedManifest(rawManifest);
      data.artifacts[id] = {
        ...a,
        ...(stored !== undefined && { files: stored }),
        ...(manifest !== undefined && { manifest }),
        createdAt: new Date(a.createdAt),
        updatedAt: new Date(a.updatedAt),
        published: a.published ?? false,
        deleted: a.deleted ?? false,
        stats: {
          ...a.stats,
          lastAccessed: a.stats?.lastAccessed
            ? new Date(a.stats.lastAccessed)
            : undefined,
        },
      };
    }

    for (const [artifactId, versions] of Object.entries(
      rawData.versions || {}
    )) {
      // A version written before ADR-065 carries no `yanked`: not yanked.
      data.versions[artifactId] = (versions as any[]).map(
        ({ files, manifest, ...v }: any) => ({
          ...v,
          ...(files !== undefined && files !== null
            ? { files: storedArtifactFiles(files) }
            : {}),
          ...(manifest !== undefined && manifest !== null
            ? { manifest: storedRecordedManifest(manifest) }
            : {}),
          yanked: v.yanked === true,
          ...(v.yankedAt !== undefined && { yankedAt: new Date(v.yankedAt) }),
          createdAt: new Date(v.createdAt),
        })
      );
    }

    return data;
  }

  /**
   * Saves what this instance holds. Needed with `autoSave: false`, where
   * nothing is written until it is called; under that mode this instance holds
   * the file lock, so the save cannot overwrite anyone's write.
   */
  async flush(): Promise<Result<void>> {
    const closed = this.notConnected();
    if (closed) return Err(closed);
    if (this.sessionLocked) return this.persist();
    return this.mutate(() => Ok(undefined));
  }

  /**
   * Get file size in bytes
   */
  getFileSize(): number {
    if (!existsSync(this.config.filePath)) {
      return 0;
    }
    return statSync(this.config.filePath).size;
  }

  /**
   * Get number of artifacts
   */
  getArtifactCount(): number {
    return Object.keys(this.data.artifacts).length;
  }
}
