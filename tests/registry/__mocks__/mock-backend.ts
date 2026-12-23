/**
 * Mock Backend for Registry Tests
 *
 * Simple in-memory backend implementation for testing registry operations
 */

import { Ok, Err, type Result } from '../../../src/types';
import type {
  AccessKind,
  Artifact,
  ArtifactStats,
  IBackend,
  NewVersion,
  Query,
  RegistryStateKey,
  SearchCriteria,
  StarState,
  StoredRegistryState,
  Version,
  VersionYank,
} from '../../../src/registry/interfaces';
import { compareAndSet } from '../../../src/registry/registry-state';
import {
  compareAuditEntries,
  matchesAuditQuery,
  type AuditEntry,
  type AuditQuery,
} from '../../../src/registry/audit';

export class MockBackend implements IBackend {
  private artifacts: Map<string, Artifact> = new Map();
  private versions: Map<string, Version[]> = new Map();
  private stars: Map<string, Set<string>> = new Map();
  private connected: boolean = false;
  private shouldFail: boolean = false;

  async connect(): Promise<Result<void>> {
    this.connected = true;
    return Ok(undefined);
  }

  async disconnect(): Promise<Result<void>> {
    this.connected = false;
    return Ok(undefined);
  }

  isConnected(): boolean {
    return this.connected;
  }

  setShouldFail(fail: boolean): void {
    this.shouldFail = fail;
  }

  /**
   * The interface requires it, so the mock provides it: a mock that skipped a
   * method of `IBackend` trained callers against a backend that cannot exist.
   * Transactions are not what this mock is for, so it refuses rather than
   * pretending to open one.
   */
  async beginTransaction(): Promise<Result<never>> {
    return Err({
      code: 'NOT_IMPLEMENTED',
      message: 'MockBackend does not implement transactions',
      span: {
        start: { line: 0, column: 0, offset: 0 },
        end: { line: 0, column: 0, offset: 0 },
      },
    });
  }

  async create(
    artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<Result<Artifact>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const id = `artifact-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const created: Artifact = {
      ...artifact,
      id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.artifacts.set(id, created);
    return Ok(created);
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const artifact = this.artifacts.get(id);
    return Ok(artifact || null);
  }

  async update(
    id: string,
    updates: Partial<Artifact>
  ): Promise<Result<Artifact>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const existing = this.artifacts.get(id);
    if (!existing) {
      return Err({
        code: 'NOT_FOUND',
        message: `Artifact ${id} not found`,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const updated: Artifact = {
      ...existing,
      ...updates,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: new Date(),
    };

    this.artifacts.set(id, updated);
    return Ok(updated);
  }

  async delete(id: string): Promise<Result<boolean>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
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

    artifact.deleted = true;
    this.artifacts.set(id, artifact);
    return Ok(true);
  }

  async purge(id: string): Promise<Result<boolean>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const existed = this.artifacts.has(id);
    this.artifacts.delete(id);
    this.stars.delete(id);
    return Ok(existed);
  }

  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    const artifact = this.artifacts.get(id);
    if (this.shouldFail || !artifact) return this.refusal(id);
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
    const artifact = this.artifacts.get(id);
    if (this.shouldFail || !artifact) return this.refusal(id);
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

  private refusal(id: string): Result<never> {
    return Err(
      this.shouldFail
        ? { code: 'CONNECTION_ERROR', message: 'Mock backend failure' }
        : { code: 'NOT_FOUND', message: `Artifact ${id} not found` }
    );
  }

  async find(query: Query): Promise<Result<Artifact[]>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    let results = Array.from(this.artifacts.values());

    // Apply filters
    if (query.filter) {
      const { filter } = query;

      if (filter.type) {
        const types = Array.isArray(filter.type) ? filter.type : [filter.type];
        results = results.filter((a) => types.includes(a.type));
      }

      if (filter.tags) {
        results = results.filter((a) =>
          filter.tags!.some((tag) => a.metadata.tags.includes(tag))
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

      if (filter.yanked !== undefined) {
        results = results.filter(
          (a) =>
            (this.versions.get(a.id) ?? []).some(
              (v) => v.version === a.metadata.version && v.yanked
            ) === filter.yanked
        );
      }
    }

    // Apply sorting
    if (query.sort) {
      const { field, order } = query.sort;
      results.sort((a, b) => {
        let aVal: any;
        let bVal: any;

        if (field === 'name') {
          aVal = a.metadata.name;
          bVal = b.metadata.name;
        } else if (field === 'createdAt' || field === 'updatedAt') {
          aVal = a[field].getTime();
          bVal = b[field].getTime();
        } else {
          aVal = a.stats[field as keyof typeof a.stats];
          bVal = b.stats[field as keyof typeof b.stats];
        }

        if (order === 'asc') {
          return aVal > bVal ? 1 : aVal < bVal ? -1 : 0;
        } else {
          return aVal < bVal ? 1 : aVal > bVal ? -1 : 0;
        }
      });
    }

    // Apply pagination
    if (query.pagination) {
      const { offset, limit } = query.pagination;
      results = results.slice(offset, offset + limit);
    }

    return Ok(results);
  }

  async count(query: Query): Promise<Result<number>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const findResult = await this.find(query);
    if (!findResult.ok) {
      return findResult as Result<number>;
    }

    return Ok(findResult.value.length);
  }

  async findOne(query: Query): Promise<Result<Artifact | null>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const findResult = await this.find(query);
    if (!findResult.ok) {
      return Err(findResult.error);
    }

    return Ok(findResult.value[0] || null);
  }

  async createVersion(version: NewVersion): Promise<Result<Version>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const created: Version = {
      ...version,
      yanked: version.yanked === true,
      createdAt: new Date(),
    };

    const versions = this.versions.get(version.artifactId) || [];
    versions.push(created);
    this.versions.set(version.artifactId, versions);

    return Ok(created);
  }

  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const versions = this.versions.get(artifactId) || [];
    return Ok(versions);
  }

  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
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

  async setVersionYank(
    artifactId: string,
    version: string,
    yank: VersionYank | null
  ): Promise<Result<Version>> {
    const versions = this.versions.get(artifactId) ?? [];
    const index = versions.findIndex((v) => v.version === version);
    if (this.shouldFail || index === -1) return this.refusal(artifactId);
    const { yankReason: _reason, yankedAt: _at, ...rest } = versions[index];
    const written: Version =
      yank === null
        ? { ...rest, yanked: false }
        : {
            ...rest,
            yanked: true,
            yankedAt: yank.at,
            ...(yank.reason !== undefined && { yankReason: yank.reason }),
          };
    versions[index] = written;
    return Ok(written);
  }

  /**
   * Accounts are not what this mock is for (ADR-065): it refuses them, as it
   * refuses transactions, rather than training callers against a store that
   * accepts everything.
   */
  private noAccounts(): Promise<Result<never>> {
    return Promise.resolve(
      Err({
        code: 'NOT_IMPLEMENTED',
        message: 'MockBackend does not store accounts',
      })
    );
  }

  createAccount = () => this.noAccounts();
  readAccount = () => this.noAccounts();
  findAccount = () => this.noAccounts();
  listAccounts = () => this.noAccounts();
  updateAccount = () => this.noAccounts();
  deleteAccount = () => this.noAccounts();
  saveSession = () => this.noAccounts();
  takeSession = () => this.noAccounts();
  deleteSessions = () => this.noAccounts();
  // Organisations (ADR-079): refused like accounts, never faked.
  claimOrg = () => this.noAccounts();
  readOrg = () => this.noAccounts();
  setOrgMembers = () => this.noAccounts();
  // Abuse reports: refused like accounts, never faked.
  fileReport = () => this.noAccounts();
  readReport = () => this.noAccounts();
  listReports = () => this.noAccounts();
  countReports = () => this.noAccounts();
  resolveReport = () => this.noAccounts();
  forgetReporters = () => this.noAccounts();

  /** The audit trail (ADR-075): kept, so a manager over this mock can write. */
  readonly auditEntries: AuditEntry[] = [];

  async appendAudit(entry: AuditEntry): Promise<Result<void>> {
    this.auditEntries.push(entry);
    return Ok(undefined);
  }

  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    return Ok(
      this.auditEntries
        .filter((entry) => matchesAuditQuery(entry, query))
        .sort(compareAuditEntries)
        .slice(query.offset, query.offset + query.limit)
    );
  }

  async purgeAudit(before: Date): Promise<Result<number>> {
    const kept = this.auditEntries.filter((entry) => entry.at >= before);
    const removed = this.auditEntries.length - kept.length;
    this.auditEntries.splice(0, this.auditEntries.length, ...kept);
    return Ok(removed);
  }

  async search(criteria: any): Promise<any> {
    if (this.shouldFail) {
      return Err({
        code: 'CONNECTION_ERROR',
        message: 'Mock backend failure',
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
        },
      });
    }

    const query = criteria.query?.toLowerCase() || '';
    const results: any[] = [];

    for (const artifact of this.artifacts.values()) {
      if (!this.matchesFilter(artifact, criteria.filter)) {
        continue;
      }

      if (query !== '' && !this.matchesQuery(artifact, query)) {
        continue;
      }

      results.push({
        artifact,
        score: this.calculateScore(artifact, query),
        highlights: {},
      });
    }

    // Sort by score
    results.sort((a, b) => b.score - a.score);

    // Apply pagination
    if (criteria.pagination) {
      const { offset, limit } = criteria.pagination;
      return Ok(results.slice(offset, offset + limit));
    }

    return Ok(results);
  }

  private matchesFilter(artifact: Artifact, filter: any): boolean {
    if (!filter) return true;

    if (filter.type) {
      const types = Array.isArray(filter.type) ? filter.type : [filter.type];
      if (!types.includes(artifact.type)) {
        return false;
      }
    }

    if (
      filter.published !== undefined &&
      artifact.published !== filter.published
    ) {
      return false;
    }

    return true;
  }

  private matchesQuery(artifact: Artifact, query: string): boolean {
    const matchesName = artifact.metadata.name.toLowerCase().includes(query);
    const matchesDescription =
      artifact.metadata.description?.toLowerCase().includes(query) || false;
    const matchesTags =
      artifact.metadata.tags?.some((tag: string) =>
        tag.toLowerCase().includes(query)
      ) || false;

    return matchesName || matchesDescription || matchesTags;
  }

  private calculateScore(artifact: Artifact, query: string): number {
    if (query === '') return 1.0;

    const matchesName = artifact.metadata.name.toLowerCase().includes(query);
    if (matchesName) return 1.0;

    const matchesTags = artifact.metadata.tags?.some((tag: string) =>
      tag.toLowerCase().includes(query)
    );
    if (matchesTags) return 0.8;

    return 0.6;
  }

  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    const { pagination: _page, ...unpaged } = criteria;
    const found = await this.search(unpaged);
    if (!found.ok) return found;
    return Ok(found.value.length);
  }

  private readonly state: Map<RegistryStateKey, StoredRegistryState> =
    new Map();

  async readRegistryState(
    key: RegistryStateKey
  ): Promise<Result<StoredRegistryState | null>> {
    if (this.shouldFail) return this.refusal(key);
    return Ok(this.state.get(key) ?? null);
  }

  async writeRegistryState(
    key: RegistryStateKey,
    value: string | null,
    expectedVersion: number | null
  ): Promise<Result<StoredRegistryState | null>> {
    if (this.shouldFail) return this.refusal(key);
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

  // Helper methods for testing
  clear(): void {
    this.artifacts.clear();
    this.versions.clear();
    this.state.clear();
  }

  getAll(): Artifact[] {
    return Array.from(this.artifacts.values());
  }

  size(): number {
    return this.artifacts.size;
  }
}
