/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Registry Manager Implementation (Phase 1.2 Final)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * High-level registry API: validation, object authorization, version
 * snapshots, caching and search-index mediation.
 *
 * @packageDocumentation
 * @module @pcl/registry/manager
 * @version 2.0.0
 */

import { createHash, randomUUID } from 'node:crypto';
import type { PCLError, Result } from '../types';
import { AUTHOR_EMAIL_PATTERN, Err, ErrorCode, Ok } from '../types';
import { accessListProblem, allows, roleOf } from './access';
import {
  AUDIT_SWEEP_LIMIT,
  auditCutoff,
  auditQueryProblem,
  auditRetentionProblem,
  currentAuditOrigin,
  DEFAULT_AUDIT_RETENTION_DAYS,
  nextAuditId,
  type AuditAction,
  type AuditDetail,
  type AuditEntry,
  type AuditOutcome,
  type AuditQuery,
} from './audit';
import { yankReasonProblem } from './accounts';
import {
  DEFAULT_REPORT_PAGE,
  redactedReport,
  reporterRetentionCutoff,
  reportQueryProblem,
  reportReasonProblem,
  reportResolutionProblem,
  REPORTS_PER_DAY,
  reportWindowStart,
} from './reports';
import {
  isScoped,
  orgMembersProblem,
  orgNameProblem,
  parseScopedName,
  scopedNameProblem,
  type ScopedName,
} from './scope';
import { cacheFailure } from './cache/contract';
import {
  parseIndexState,
  serializeIndexState,
  withArtifact,
  type StaleReason,
} from './registry-state';
import {
  highlightsFor,
  isSearchable,
  searchCorpusFilter,
  searchTerms,
} from './search/lexical';
import { artifactFilesUpdateProblem, sameArtifactFiles } from './files';
import {
  manifestProblems,
  normalizeManifest,
  recordedManifest,
  sameManifest,
} from './manifest';
import { satisfies } from '../build/semver-range';
import type {
  AccessKind,
  AccountDeletion,
  AccountStore,
  AccountSummary,
  Organization,
  Artifact,
  ArtifactAccess,
  ArtifactReport,
  ReportQuery,
  ReportStatus,
  ArtifactStats,
  ArtifactUpdate,
  IBackend,
  PackageManifest,
  ICache,
  IRegistry,
  ISearchEngine,
  Principal,
  Query,
  QueryFilter,
  RegistryAction,
  RegistryStats,
  SearchCriteria,
  SearchResult,
  StarState,
  Version,
} from './interfaces';
import { ArtifactType } from './interfaces';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Registry manager configuration
 */
export interface RegistryManagerConfig {
  /** Backend for persistence */
  backend: IBackend;
  /**
   * Who acts (ADR-059). Every operation on an artefact is checked against
   * this principal's role on it. Built by the host from what it
   * authenticated; `withPrincipal` gives a per-request view.
   */
  principal: Principal;
  /** Optional cache for performance */
  cache?: ICache;
  /** Optional search engine for full-text search */
  searchEngine?: ISearchEngine;
  /** Auto-generate slugs if not provided (default: true) */
  autoGenerateSlugs?: boolean;
  /** Validate artifacts before create/update (default: true) */
  validateArtifacts?: boolean;
  /** Cache TTL in seconds (default: 3600) */
  cacheTTL?: number;
  /**
   * Days an audit entry is kept (ADR-075): 1 to 3650, default 90. Older
   * entries are removed on every write and by `purgeAudit`.
   */
  auditRetentionDays?: number;
}

/**
 * Scores as ADR-074 D7 states them: each engine's raw score divided by the
 * best of the page, so in ]0, 1] and comparable within one answer only.
 */
function relativeScores(results: readonly SearchResult[]): SearchResult[] {
  const best = results.reduce((max, r) => Math.max(max, r.score), 0);
  if (!(best > 0)) return [...results];
  return results.map((result) => ({ ...result, score: result.score / best }));
}

/** The refusal a search meets while the engine's index is out of step. */
function searchIndexOutOfStep(cause?: PCLError): PCLError {
  return {
    code: ErrorCode.SEARCH_INDEX_NOT_BUILT,
    // Neither ids nor a reason: the caller may be anonymous, and the state
    // names unpublished artefacts (security review, ADR-074).
    message:
      'The search index is out of step with the registry; an administrator must rebuild it.',
    ...(cause ? { cause } : {}),
  };
}

/** Every cached artefact page: a write may change any of them. */
const LIST_KEYS = 'artifacts:list:*';
/**
 * Every slug key. Dropped whole on update and delete because the previous
 * slug is not known once the backend has written: dropping only the new one
 * left a renamed artefact readable under its old slug, and a deleted one
 * readable under its slug, until the entry expired.
 */
const SLUG_KEYS = 'artifact:slug:*';

/** `value` with object keys in a fixed order, so equal queries print equally. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Date) return value.toISOString();
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])])
    );
  }
  return value;
}

function validationError(message: string): PCLError {
  return { code: ErrorCode.VALIDATION_ERROR, message };
}

/** The refusal of files no store keeps (ADR-067 D12), or null. */
function filesRefusal(
  files: Parameters<typeof artifactFilesUpdateProblem>[0]
): Result<never> | null {
  const problem = artifactFilesUpdateProblem(files);
  return problem === null
    ? null
    : Err({
        ...validationError(`Invalid files: ${problem}`),
        details: { field: 'files' },
      });
}

/**
 * The refusal of a manifest no store keeps (ADR-077 D1), or null. `self` is
 * the artefact's name and slug: a dependency on either is a cycle of one.
 */
function manifestRefusal(
  manifest: unknown,
  self: readonly (string | undefined)[]
): Result<never> | null {
  if (manifest === undefined || manifest === null) return null;
  const names = self.filter((name): name is string => name !== undefined);
  const problems = [
    ...new Set(
      names.length === 0
        ? manifestProblems(manifest)
        : names.flatMap((name) => manifestProblems(manifest, name))
    ),
  ];
  return problems.length === 0
    ? null
    : Err({
        ...validationError(`Invalid manifest: ${problems.join('; ')}`),
        details: { field: 'manifest' },
      });
}

function notFound(id: string): PCLError {
  return {
    code: ErrorCode.NOT_FOUND,
    message: `Artifact with ID "${id}" not found`,
  };
}

/** `Ok(false)` for an absent artefact, as the backends answer; the error otherwise. */
function absentIsFalse(error: PCLError): Result<boolean> {
  return error.code === ErrorCode.NOT_FOUND ? Ok(false) : Err(error);
}

/**
 * `access` with `removed` gone from every role and `owner` as its owner —
 * dropped from the editors and viewers too, since one id holds one role.
 */
function withoutPrincipal(
  access: ArtifactAccess,
  removed: string,
  owner: string
): ArtifactAccess {
  const keep = (id: string) => id !== removed && id !== owner;
  return {
    owner,
    editors: access.editors.filter(keep),
    viewers: access.viewers.filter(keep),
  };
}

/** Shared by a manager and every `withPrincipal` view of it. */
interface SharedState {
  /** False from a failed invalidation until a successful `clearCache()`. */
  cacheTrusted: boolean;
  /**
   * False when a committed write left the search index out of step and the
   * backend could not record it either: this process refuses to search, the
   * only protection left when nothing persistent could say so.
   */
  searchIndexTrusted: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY MANAGER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * What the manager does with a cache (ADR-047):
 *
 * - a failed read is a miss — the backend is authoritative, so going to it
 *   can cost latency, never correctness;
 * - a failed populate is ignored — the entry is merely absent; the cache
 *   counts it in its own `errors`;
 * - a failed invalidation after a committed write is an `Err` (`CACHE_ERROR`,
 *   `details.committed: true`), and the manager stops reading the cache until
 *   `clearCache()` succeeds: the copy that could not be dropped is never
 *   served by this manager.
 *
 * What it does with authorization (ADR-059): an artefact the principal may
 * not read is absent — `read` answers `null`, a write `NOT_FOUND` — so its
 * existence is not disclosed; one it may read but not change is `FORBIDDEN`.
 * Queries are narrowed to what the principal may read before pagination.
 *
 * What it does with versions: a version is recorded, as an immutable
 * snapshot, when it is published — by `publish`, by `create` or `update` with
 * `published: true`, and by an update that changes the version of a published
 * artefact, which publishes the new version. Source of a published version
 * never changes under the same number, nor do the files recorded with it
 * (ADR-067 D12).
 */
export class RegistryManager implements IRegistry {
  private readonly backend: IBackend;
  private readonly cache?: ICache;
  private readonly searchEngine?: ISearchEngine;
  private readonly principal: Principal;
  private readonly settings: Required<
    Pick<
      RegistryManagerConfig,
      | 'autoGenerateSlugs'
      | 'validateArtifacts'
      | 'cacheTTL'
      | 'auditRetentionDays'
    >
  >;
  private shared: SharedState = {
    cacheTrusted: true,
    searchIndexTrusted: true,
  };

  constructor(config: RegistryManagerConfig) {
    if (
      typeof config.principal?.id !== 'string' ||
      config.principal.id.trim() === ''
    ) {
      throw new Error(
        'RegistryManager needs the principal it acts for: config.principal.id (ADR-059)'
      );
    }
    const retention = config.auditRetentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS;
    const retentionProblem = auditRetentionProblem(retention);
    if (retentionProblem !== null) throw new Error(retentionProblem);
    this.backend = config.backend;
    this.cache = config.cache;
    this.searchEngine = config.searchEngine;
    this.principal = config.principal;
    this.settings = {
      autoGenerateSlugs: config.autoGenerateSlugs ?? true,
      validateArtifacts: config.validateArtifacts ?? true,
      cacheTTL: config.cacheTTL ?? 3600,
      auditRetentionDays: retention,
    };
  }

  /**
   * The same registry — backend, cache, search index, cache trust — acting
   * for another principal. What a server builds per request.
   */
  withPrincipal(principal: Principal): RegistryManager {
    const view = new RegistryManager({
      backend: this.backend,
      cache: this.cache,
      searchEngine: this.searchEngine,
      principal,
      ...this.settings,
    });
    view.shared = this.shared;
    return view;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CRUD OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async create(
    artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<Result<Artifact>> {
    // The backend chooses identities; only a storage-level import keeps one.
    if ('id' in artifact) {
      return Err(
        validationError(
          'An artifact id is chosen by the registry, not by the caller'
        )
      );
    }
    if (this.settings.validateArtifacts) {
      const validationResult = this.validateArtifact(artifact);
      if (!validationResult.ok) return validationResult;
    }
    // Always, whatever `validateArtifacts` says: the bounds of the files are
    // what keeps a store and an installer from holding more than they read.
    const filesRefused = filesRefusal(artifact.files);
    if (filesRefused) return filesRefused;
    const manifestRefused = manifestRefusal(artifact.manifest, [
      artifact.metadata.name,
      artifact.metadata.slug,
    ]);
    if (manifestRefused) return manifestRefused;
    // One that declares nothing is stored as none (ADR-077 D1).
    const { manifest: declared, ...withoutManifest } = artifact;
    const manifest =
      declared === undefined ? undefined : normalizeManifest(declared);
    artifact = {
      ...withoutManifest,
      ...(manifest !== undefined && { manifest }),
    };

    const access: ArtifactAccess = artifact.access ?? {
      owner: this.principal.id,
      editors: [],
      viewers: [],
    };
    const problem = accessListProblem(access);
    if (problem) return Err(validationError(problem));
    if (!this.principal.admin && access.owner !== this.principal.id) {
      return this.deny(
        'artifact.create',
        null,
        {
          code: ErrorCode.FORBIDDEN,
          message: `Principal "${this.principal.id}" may create an artifact it owns, not one owned by "${access.owner}"`,
        },
        { owner: access.owner }
      );
    }

    // Whatever `validateArtifacts` says: a scoped name is what keeps a name
    // under `@org/` to the members of `@org` (ADR-079).
    const scope = this.scopeOf(artifact.metadata);
    if (!scope.ok) return scope;

    let toCreate = { ...artifact, access };
    if (scope.value !== null) {
      // Its slug is its name: the slug is the key every backend keeps unique
      // among live artefacts, so two artefacts never share a scoped name.
      toCreate = {
        ...toCreate,
        metadata: { ...artifact.metadata, slug: artifact.metadata.name },
      };
    } else if (this.settings.autoGenerateSlugs && !artifact.metadata.slug) {
      toCreate = {
        ...toCreate,
        metadata: {
          ...artifact.metadata,
          slug: this.generateSlug(artifact.metadata.name),
        },
      };
    }

    if (scope.value !== null) {
      const admitted = await this.orgGate(scope.value, 'artifact.create');
      if (!admitted.ok) return admitted;
    }

    return this.audited(
      'artifact.create',
      null,
      {
        type: toCreate.type,
        slug: toCreate.metadata.slug ?? null,
        version: toCreate.metadata.version,
        published: toCreate.published === true,
        owner: access.owner,
      },
      () => this.createAudited(toCreate, artifact.published === true),
      (created) => created.id
    );
  }

  private async createAudited(
    toCreate: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>,
    publish: boolean
  ): Promise<Result<Artifact>> {
    // Created unpublished, then published once its version is recorded: a
    // failure in between leaves a draft, never a published head without its
    // snapshot.
    const createResult = await this.backend.create({
      ...toCreate,
      published: false,
    });
    if (!createResult.ok) return createResult;
    let created = createResult.value;

    if (publish) {
      const recorded = await this.recordSnapshot(
        created.id,
        created.metadata.version,
        created.source,
        created.files,
        created.manifest,
        created.signature
      );
      if (!recorded.ok) return recorded;
      const flipped = await this.backend.update(created.id, {
        published: true,
      });
      if (!flipped.ok) return flipped;
      created = flipped.value;
    }

    const dropped = await this.dropCached(
      'create',
      created.id,
      [],
      [LIST_KEYS]
    );
    if (dropped.ok) {
      await this.populate(`artifact:${created.id}`, created);
      if (created.metadata.slug) {
        await this.populate(`artifact:slug:${created.metadata.slug}`, created);
      }
    }

    const indexed = await this.indexed('create', created.id, (engine) =>
      engine.index(created)
    );

    if (!dropped.ok) return dropped;
    if (!indexed.ok) return indexed;
    return Ok(created);
  }

  async read(id: string): Promise<Result<Artifact | null>> {
    const stored = await this.stored(id);
    if (!stored.ok || stored.value === null) return stored;
    return Ok(this.may('read', stored.value) ? stored.value : null);
  }

  async readBySlug(slug: string): Promise<Result<Artifact | null>> {
    const slugCacheKey = `artifact:slug:${slug}`;
    let artifact = await this.cachedRead<Artifact>(slugCacheKey);

    if (!artifact) {
      const allResult = await this.backend.find({
        filter: { deleted: false },
      });
      if (!allResult.ok) return Err(allResult.error);
      artifact = allResult.value.find((a) => a.metadata.slug === slug) ?? null;
      if (!artifact) return Ok(null);
      await this.populate(slugCacheKey, artifact);
    }

    return Ok(this.may('read', artifact) ? artifact : null);
  }

  async update(id: string, updates: ArtifactUpdate): Promise<Result<Artifact>> {
    const renamed = updates.metadata?.name;
    const reslugged = updates.metadata?.slug;
    if (
      (renamed !== undefined && isScoped(renamed)) ||
      (reslugged !== undefined && isScoped(reslugged))
    ) {
      return Err(
        validationError(
          'A scoped name (and its slug) is given when the artifact is created and never changes: create the artifact under the new name (ADR-079)'
        )
      );
    }
    if (updates.access !== undefined) {
      return Err(
        validationError(
          'An access list is changed with setAccess(), not update()'
        )
      );
    }
    if (updates.deleted !== undefined) {
      return Err(
        validationError(
          'An artifact is deleted with delete() and restored with restore(), not update()'
        )
      );
    }
    if (this.settings.validateArtifacts && updates.metadata) {
      const validationResult = this.validateMetadata(updates.metadata);
      if (!validationResult.ok) return validationResult;
    }
    const filesRefused = filesRefusal(updates.files);
    if (filesRefused) return filesRefused;

    const current = await this.authorized(id, 'update', 'artifact.update');
    if (!current.ok) return current;
    const before = current.value;
    const manifestRefused = manifestRefusal(updates.manifest, [
      updates.metadata?.name ?? before.metadata.name,
      updates.metadata?.slug ?? before.metadata.slug,
    ]);
    if (manifestRefused) return manifestRefused;
    // Absent keeps it, null removes it, and one that declares nothing is
    // stored as none (ADR-077 D1).
    const manifest: PackageManifest | undefined =
      updates.manifest === undefined
        ? before.manifest
        : updates.manifest === null
          ? undefined
          : normalizeManifest(updates.manifest);
    if (updates.manifest !== undefined) {
      updates = { ...updates, manifest: manifest ?? null };
    }
    if (
      isScoped(before.metadata.name) &&
      ((renamed !== undefined && renamed !== before.metadata.name) ||
        (reslugged !== undefined && reslugged !== before.metadata.slug))
    ) {
      return Err(
        validationError(
          `Artifact "${id}" has the scoped name "${before.metadata.name}", which never changes (ADR-079)`
        )
      );
    }

    const version = updates.metadata?.version ?? before.metadata.version;
    const source = updates.source ?? before.source;
    // The files the head carries after this update: absent keeps them, null
    // removes them (ADR-067 D12). They belong to the version as the source
    // does, so a change of either is a change of the version.
    const files =
      updates.files === undefined
        ? before.files
        : updates.files === null
          ? undefined
          : updates.files;
    const versionChanged = version !== before.metadata.version;
    // The manifest belongs to the version as the source does (ADR-077 C1).
    const sourceChanged =
      source !== before.source ||
      !sameArtifactFiles(files, before.files) ||
      !sameManifest(manifest, before.manifest);

    // A new version of a published artefact is published with it; anything
    // else keeps the flag the caller asked for, or the one stored.
    const published =
      updates.published ??
      (before.published && versionChanged ? true : before.published);

    if (published !== before.published && !this.may('publish', before)) {
      return this.deny(
        'artifact.update',
        id,
        this.forbidden('publish', before),
        {
          action: 'publish',
        }
      );
    }
    if (before.published && published && !versionChanged && sourceChanged) {
      return Err(
        validationError(
          `Version "${version}" of artifact "${id}" is published and cannot change: ` +
            `give the new source a new version number.`
        )
      );
    }
    if (versionChanged) {
      const taken = await this.backend.getVersion(id, version);
      if (!taken.ok) return taken;
      if (
        taken.value !== null &&
        (taken.value.source !== source ||
          !sameArtifactFiles(taken.value.files, files) ||
          !sameManifest(taken.value.manifest, manifest))
      ) {
        return Err({
          code: ErrorCode.DUPLICATE,
          message: `Version "${version}" of artifact "${id}" was already published with other source; version numbers are not reused.`,
        });
      }
    }
    // A new version, new source or a publication under `@org/` is a publish
    // in that organisation: its members only, whatever the artefact's access
    // list or the principal's administration says (ADR-079).
    if (versionChanged || sourceChanged || published !== before.published) {
      const member = await this.publishesInScope(before, 'artifact.update');
      if (!member.ok) return member;
    }
    return this.audited(
      'artifact.update',
      id,
      {
        // Which parts changed, never their content.
        fields: Object.keys(updates)
          .filter((key) => updates[key as keyof ArtifactUpdate] !== undefined)
          .sort(),
        version,
        published,
      },
      async () => {
        if (
          published &&
          (!before.published || versionChanged || sourceChanged)
        ) {
          const recorded = await this.recordSnapshot(
            id,
            version,
            source,
            files,
            manifest,
            updates.signature !== undefined
              ? updates.signature
              : before.signature
          );
          if (!recorded.ok) return recorded;
        }
        const updateResult = await this.backend.update(id, {
          ...updates,
          published,
        });
        if (!updateResult.ok) return updateResult;
        return this.afterWrite('update', updateResult.value);
      }
    );
  }

  async delete(id: string): Promise<Result<boolean>> {
    const current = await this.authorized(id, 'delete', 'artifact.delete');
    // Deleting what is absent — or invisible to this principal — is a no-op.
    if (!current.ok) return absentIsFalse(current.error);

    return this.audited('artifact.delete', id, {}, async () => {
      const deleteResult = await this.backend.delete(id);
      if (!deleteResult.ok || !deleteResult.value) return deleteResult;
      return this.afterRemoval(id, deleteResult);
    });
  }

  /** Drops the cached copies and the index entry of a removed artefact. */
  private async afterRemoval(
    id: string,
    removed: Result<boolean>
  ): Promise<Result<boolean>> {
    const dropped = await this.dropCached(
      'delete',
      id,
      [`artifact:${id}`],
      [SLUG_KEYS, LIST_KEYS]
    );
    const unindexed = await this.indexed('delete', id, (engine) =>
      engine.remove(id)
    );

    if (!dropped.ok) return dropped;
    if (!unindexed.ok) return unindexed;
    return removed;
  }

  /**
   * Physically removes the artifact's row, and its versions, from the
   * backend: what GDPR/RGPD erasure requires and `delete` does not provide.
   * Its audit entries stay, for the retention window: they hold its id and
   * no content (ADR-075).
   */
  async purge(id: string): Promise<Result<boolean>> {
    const current = await this.authorized(id, 'purge', 'artifact.purge');
    if (!current.ok) return absentIsFalse(current.error);

    return this.audited('artifact.purge', id, {}, async () => {
      const purgeResult = await this.backend.purge(id);
      if (!purgeResult.ok || !purgeResult.value) return purgeResult;
      return this.afterRemoval(id, purgeResult);
    });
  }

  async restore(id: string): Promise<Result<Artifact>> {
    const current = await this.authorized(id, 'restore', 'artifact.restore');
    if (!current.ok) return current;
    if (!current.value.deleted) return Ok(current.value);

    const slug = current.value.metadata.slug;
    if (slug) {
      const live = await this.backend.find({ filter: { deleted: false } });
      if (!live.ok) return live;
      const holder = live.value.find(
        (other) => other.id !== id && other.metadata.slug === slug
      );
      if (holder) {
        return Err({
          code: ErrorCode.DUPLICATE,
          message: `Cannot restore artifact "${id}": its slug "${slug}" now belongs to artifact "${holder.id}"`,
        });
      }
    }

    return this.audited('artifact.restore', id, {}, async () => {
      const restored = await this.backend.update(id, { deleted: false });
      if (!restored.ok) return restored;
      return this.afterWrite('update', restored.value);
    });
  }

  async setAccess(
    id: string,
    access: ArtifactAccess
  ): Promise<Result<Artifact>> {
    const problem = accessListProblem(access);
    if (problem) return Err(validationError(problem));

    const current = await this.authorized(id, 'share', 'artifact.share');
    if (!current.ok) return current;

    return this.audited(
      'artifact.share',
      id,
      {
        owner: access.owner,
        editors: [...access.editors],
        viewers: [...access.viewers],
      },
      async () => {
        const shared = await this.backend.update(id, {
          access: {
            owner: access.owner,
            editors: [...access.editors],
            viewers: [...access.viewers],
          },
        });
        if (!shared.ok) return shared;
        return this.afterWrite('update', shared.value);
      }
    );
  }

  async recordAccess(
    id: string,
    kind: AccessKind
  ): Promise<Result<ArtifactStats>> {
    const current = await this.readableLive(id);
    if (!current.ok) return current;
    const counted = await this.backend.recordAccess(id, kind);
    if (!counted.ok) return counted;
    const dropped = await this.dropCounters(id);
    return dropped.ok ? counted : dropped;
  }

  async star(id: string): Promise<Result<StarState>> {
    return this.setStar(id, true);
  }

  async unstar(id: string): Promise<Result<StarState>> {
    return this.setStar(id, false);
  }

  private async setStar(
    id: string,
    starred: boolean
  ): Promise<Result<StarState>> {
    const action = starred ? 'artifact.star' : 'artifact.unstar';
    const current = await this.readableLive(id, action);
    if (!current.ok) return current;
    return this.audited(action, id, {}, async () => {
      const set = await this.backend.setStar(id, this.principal.id, starred);
      if (!set.ok) return set;
      const dropped = await this.dropCounters(id);
      return dropped.ok ? set : dropped;
    });
  }

  /**
   * The artefact if this principal may read it and it is not deleted:
   * counting or starring a deleted artefact is counting nothing.
   */
  private async readableLive(
    id: string,
    audit?: AuditAction
  ): Promise<Result<Artifact>> {
    const current = await this.authorized(id, 'read', audit);
    if (!current.ok) return current;
    if (current.value.deleted) return Err(notFound(id));
    return current;
  }

  /**
   * Drops the cached copies whose counters just changed. Cached list pages
   * are left to expire: dropping every page on every view would empty the
   * cache under read load, and a counter is never read for a decision.
   */
  private dropCounters(id: string): Promise<Result<void>> {
    return this.dropCached('update', id, [`artifact:${id}`], [SLUG_KEYS]);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async find(query: Query): Promise<Result<Artifact[]>> {
    const scoped = this.scoped(query.filter);
    if (!scoped.ok) return scoped;
    const effective: Query = { ...query, filter: scoped.value };

    const cacheKey =
      effective.pagination !== undefined
        ? this.getQueryCacheKey(effective)
        : undefined;

    if (cacheKey) {
      const cached = await this.cachedRead<Artifact[]>(cacheKey);
      if (cached) return Ok(cached);
    }

    const findResult = await this.backend.find(effective);
    if (findResult.ok && cacheKey) {
      await this.populate(cacheKey, findResult.value);
    }
    return findResult;
  }

  async count(query: Query): Promise<Result<number>> {
    const scoped = this.scoped(query.filter);
    if (!scoped.ok) return scoped;
    return this.backend.count({ ...query, filter: scoped.value });
  }

  /**
   * Full-text search (ADR-074): the configured search engine, otherwise the
   * backend's own index — never a third path. Searches published, live
   * artefacts only (`searchCorpusFilter`), narrowed to what this principal
   * may read; highlights are computed here, from the stored artefact.
   */
  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const prepared = this.searchCriteria(criteria);
    if (!prepared.ok) return prepared;
    const effective = prepared.value;

    if (this.searchEngine) {
      const usable = await this.searchIndexUsable();
      if (!usable.ok) return usable;
      let found: Result<SearchResult[]>;
      try {
        found = await this.searchEngine.search(effective);
      } catch (error) {
        found = Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `The search engine failed: ${error instanceof Error ? error.message : String(error)}`,
          cause: error instanceof Error ? error : undefined,
        });
      }
      if (!found.ok) return found;
      const verified = await this.verifiedHits(found.value);
      if (!verified.ok) return verified;
      return Ok(relativeScores(this.highlighted(verified.value, effective)));
    }

    let native: Result<SearchResult[]>;
    try {
      native = await this.backend.search(effective);
    } catch (error) {
      native = Err({
        code: ErrorCode.REGISTRY_ERROR,
        message: `The backend search failed: ${error instanceof Error ? error.message : String(error)}`,
        cause: error instanceof Error ? error : undefined,
      });
    }
    if (!native.ok) return native;
    return Ok(relativeScores(this.highlighted(native.value, effective)));
  }

  /**
   * How many artefacts `search` matches, whatever the page: the same
   * criteria, corpus, access narrowing and refusals, counted by the same
   * engine.
   */
  async searchCount(criteria: SearchCriteria): Promise<Result<number>> {
    const prepared = this.searchCriteria(criteria);
    if (!prepared.ok) return prepared;
    const effective: SearchCriteria = {
      ...prepared.value,
      pagination: undefined,
    };
    try {
      if (this.searchEngine) {
        const usable = await this.searchIndexUsable();
        if (!usable.ok) return usable;
        return await this.searchEngine.count(effective);
      }
      return await this.backend.searchCount(effective);
    } catch (error) {
      return Err({
        code: ErrorCode.REGISTRY_ERROR,
        message: `The search count failed: ${error instanceof Error ? error.message : String(error)}`,
        cause: error instanceof Error ? error : undefined,
      });
    }
  }

  /** The criteria every engine receives: words checked, corpus and access forced. */
  private searchCriteria(criteria: SearchCriteria): Result<SearchCriteria> {
    const terms = searchTerms(criteria.query);
    if (!terms.ok) return terms;
    const corpus = searchCorpusFilter(criteria.filter);
    if (!corpus.ok) return corpus;
    const scoped = this.scoped(corpus.value);
    if (!scoped.ok) return scoped;
    return Ok({ ...criteria, filter: scoped.value });
  }

  /**
   * Whether the engine's index may be searched: not while the backend — the
   * state every process reads — records it out of step, nor when that state
   * cannot be read, nor in a process that could not record it.
   */
  private async searchIndexUsable(): Promise<Result<void>> {
    if (!this.shared.searchIndexTrusted) return Err(searchIndexOutOfStep());
    let stored: Awaited<ReturnType<IBackend['readRegistryState']>>;
    try {
      stored = await this.backend.readRegistryState('search_index_stale');
    } catch (error) {
      return Err(
        searchIndexOutOfStep({
          code: ErrorCode.REGISTRY_ERROR,
          message: error instanceof Error ? error.message : String(error),
        })
      );
    }
    if (!stored.ok) return Err(searchIndexOutOfStep(stored.error));
    if (stored.value === null) return Ok(undefined);
    const parsed = parseIndexState('search_index_stale', stored.value.value);
    return Err(searchIndexOutOfStep(parsed.ok ? undefined : parsed.error));
  }

  /** Highlights from the stored artefact, never an engine's copy. */
  private highlighted(
    results: readonly SearchResult[],
    criteria: SearchCriteria
  ): SearchResult[] {
    return results.map((result) => {
      const { highlights: _engine, ...rest } = result;
      if (!criteria.highlight || !result.artifact) return rest;
      const marked = highlightsFor(result.artifact, criteria);
      return marked.ok ? { ...rest, highlights: marked.value } : rest;
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * The recorded versions of an artefact. A published version is public
   * while the artefact is not deleted, even when its head is a draft; an
   * unpublished record — only an import writes one — is shown to whoever may
   * read the head.
   */
  async listVersions(artifactId: string): Promise<Result<Version[]>> {
    const visible = await this.versionsVisibility(artifactId);
    if (!visible.ok) return visible;
    if (visible.value === 'none') return Ok([]);
    const listed = await this.backend.listVersions(artifactId);
    if (!listed.ok || visible.value === 'all') return listed;
    return Ok(listed.value.filter((version) => version.published));
  }

  async getVersion(
    artifactId: string,
    version: string
  ): Promise<Result<Version | null>> {
    const visible = await this.versionsVisibility(artifactId);
    if (!visible.ok) return visible;
    if (visible.value === 'none') return Ok(null);
    const found = await this.backend.getVersion(artifactId, version);
    if (!found.ok || visible.value === 'all' || found.value === null) {
      return found;
    }
    return Ok(found.value.published ? found.value : null);
  }

  /**
   * Publishes an artefact, at the version the caller names, after recording
   * that version's snapshot.
   *
   * `version` is the caller's assertion about what it believes it is
   * publishing; a mismatch with the stored version is a refusal. Publishing
   * again is idempotent while the source is the one recorded.
   */
  async publish(artifactId: string, version: string): Promise<Result<boolean>> {
    const current = await this.authorized(
      artifactId,
      'publish',
      'artifact.publish'
    );
    if (!current.ok) return Err(current.error);
    const artifact = current.value;
    const member = await this.publishesInScope(artifact, 'artifact.publish');
    if (!member.ok) return Err(member.error);

    const stored = artifact.metadata.version;
    if (version !== stored) {
      return Err(
        validationError(
          `Cannot publish version "${version}" of artifact "${artifactId}": ` +
            `it is stored at version "${stored}". Update the artifact's version ` +
            `first, or publish "${stored}".`
        )
      );
    }

    return this.audited(
      'artifact.publish',
      artifactId,
      { version: stored },
      async (): Promise<Result<boolean>> => {
        const recorded = await this.recordSnapshot(
          artifactId,
          stored,
          artifact.source,
          artifact.files,
          artifact.manifest,
          artifact.signature
        );
        if (!recorded.ok) return Err(recorded.error);

        if (!artifact.published) {
          const flipped = await this.backend.update(artifactId, {
            published: true,
          });
          if (!flipped.ok) return Err(flipped.error);
          const after = await this.afterWrite('update', flipped.value);
          if (!after.ok) return Err(after.error);
        }
        return Ok(true);
      }
    );
  }

  /**
   * Withdraws a published version from new installs (ADR-065): its source
   * stays readable at its number and a lock file pinning it still installs
   * it. The owner and editors may — the grant that published it — on an
   * artefact that is not deleted.
   */
  async yank(
    artifactId: string,
    version: string,
    reason?: string
  ): Promise<Result<Version>> {
    if (reason !== undefined) {
      const problem = yankReasonProblem(reason);
      if (problem) return Err(validationError(problem));
    }
    const recorded = await this.yankable(artifactId, version, 'version.yank');
    if (!recorded.ok) return recorded;
    if (!recorded.value.published) {
      return Err(
        validationError(
          `Version "${version}" of artifact "${artifactId}" is not published: there is nothing to withdraw from installs.`
        )
      );
    }
    return this.audited(
      'version.yank',
      artifactId,
      { version, ...(reason !== undefined && { reason }) },
      async () => {
        const yanked = await this.backend.setVersionYank(artifactId, version, {
          // Yanking again replaces the reason; when it was withdrawn stays.
          at: recorded.value.yankedAt ?? new Date(),
          ...(reason !== undefined && { reason }),
        });
        return this.afterYank(artifactId, yanked);
      }
    );
  }

  /** Withdraws a yank (ADR-065); a no-op on a version that is not yanked. */
  async unyank(artifactId: string, version: string): Promise<Result<Version>> {
    const recorded = await this.yankable(artifactId, version, 'version.unyank');
    if (!recorded.ok || !recorded.value.yanked) return recorded;
    return this.audited('version.unyank', artifactId, { version }, async () => {
      const restored = await this.backend.setVersionYank(
        artifactId,
        version,
        null
      );
      return this.afterYank(artifactId, restored);
    });
  }

  /**
   * The account store of this registry's backend (ADR-065), for the host
   * that authenticates its callers against it. Accounts are a host
   * capability, not an artefact: no principal check applies, and nothing on
   * the artefact API reaches them.
   */
  accounts(): AccountStore {
    const backend = this.backend;
    return {
      ...this.auditedAccounts(),
      readAccount: (id) => backend.readAccount(id),
      findAccount: (lookup) => backend.findAccount(lookup),
      saveSession: (session, bounds) => backend.saveSession(session, bounds),
      takeSession: (digest, now) => backend.takeSession(digest, now),
    };
  }

  /**
   * Every account, without its password hash (ADR-065). Administrators only:
   * the operator who holds the store (the CLI, ADR-059 D7).
   */
  async listAccounts(): Promise<Result<AccountSummary[]>> {
    const refused = this.adminOnly('list accounts');
    if (refused) return refused;
    const listed = await this.backend.listAccounts();
    if (!listed.ok) return listed;
    return Ok(
      listed.value.map(({ passwordHash: _hash, ...summary }) => summary)
    );
  }

  /**
   * Erases an account for an administrator (ADR-065), after moving what
   * names it: the artefacts it owns go to `reassignTo`, an existing account;
   * its editor and viewer grants are removed. An account that owns
   * artefacts is refused without `reassignTo`, and nothing changes.
   *
   * Not atomic across artefacts: a failure part-way answers an `Err` with
   * `details.committed: true` and the counts so far, leaves the account in
   * place, and running it again finishes the work.
   *
   * An id with no account any more — erased by its holder (`DELETE
   * /api/v1/auth/me`) or by an earlier deletion — is swept: what still names
   * it is reassigned or cleared. `NOT_FOUND` when nothing names it.
   */
  async deleteAccount(
    id: string,
    options: { readonly reassignTo?: string } = {}
  ): Promise<Result<AccountDeletion>> {
    const refused = this.adminOnly('delete accounts');
    if (refused) return refused;
    const target = options.reassignTo;

    const account = await this.backend.readAccount(id);
    if (!account.ok) return account;
    const exists = account.value !== null;
    if (target !== undefined) {
      if (target === id) {
        return Err(
          validationError('An account cannot be reassigned to itself')
        );
      }
      const receiver = await this.backend.readAccount(target);
      if (!receiver.ok) return receiver;
      if (receiver.value === null) {
        return Err({
          code: ErrorCode.NOT_FOUND,
          message: `Account "${target}" to reassign to not found`,
        });
      }
    }

    const naming = await this.artefactsNaming(id);
    if (!naming.ok) return naming;
    if (
      !exists &&
      naming.value.owned.length === 0 &&
      naming.value.granted.length === 0
    ) {
      // Stars it left (an erasure before they went with the account) are
      // still removed; nothing else names it.
      const cleared = await this.auditedAccounts().deleteAccount(id);
      if (!cleared.ok) return cleared;
      return Err({
        code: ErrorCode.NOT_FOUND,
        message: `Account "${id}" not found, and no artifact names it (any star it left is removed)`,
      });
    }
    if (naming.value.owned.length > 0 && target === undefined) {
      return Err(
        validationError(
          `Account "${id}" owns ${naming.value.owned.length} artifact(s); ` +
            `name the account that receives them (reassignTo), or nothing is deleted.`
        )
      );
    }

    let reassigned = 0;
    let ungranted = 0;
    const partial = (error: PCLError): Result<never> =>
      Err({
        code: error.code,
        message:
          `Deleting account "${id}" stopped after ${reassigned} reassigned and ` +
          `${ungranted} ungranted artifact(s); the account is not deleted. ` +
          `Run it again to finish. Cause: ${error.message}`,
        cause: error,
        details: { committed: true, reassigned, ungranted },
      });

    for (const artifact of naming.value.owned) {
      const moved = await this.setAccess(
        artifact.id,
        withoutPrincipal(artifact.access!, id, target!)
      );
      if (!moved.ok) return partial(moved.error);
      reassigned += 1;
    }
    for (const artifact of naming.value.granted) {
      const access = artifact.access!;
      const cleared = await this.setAccess(
        artifact.id,
        withoutPrincipal(access, id, access.owner)
      );
      if (!cleared.ok) return partial(cleared.error);
      ungranted += 1;
    }

    // Also for an id whose account is already gone: the backend removes
    // the stars it gave, which an erasure before ADR-065's fix left behind.
    const deleted = await this.auditedAccounts().deleteAccount(id);
    if (!deleted.ok) return partial(deleted.error);

    // What the account created while it was being scanned: after the
    // deletion no token names it, so nothing can be added past this pass.
    const late = await this.artefactsNaming(id);
    if (!late.ok) return late;
    let orphaned = 0;
    for (const artifact of late.value.owned) {
      if (target === undefined) {
        orphaned += 1;
        continue;
      }
      const moved = await this.setAccess(
        artifact.id,
        withoutPrincipal(artifact.access!, id, target)
      );
      if (!moved.ok) return partial(moved.error);
      reassigned += 1;
    }
    for (const artifact of late.value.granted) {
      const access = artifact.access!;
      const cleared = await this.setAccess(
        artifact.id,
        withoutPrincipal(access, id, access.owner)
      );
      if (!cleared.ok) return partial(cleared.error);
      ungranted += 1;
    }
    return Ok({ reassigned, ungranted, orphaned });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ABUSE REPORTS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Files an abuse report on an artefact this principal may read and holds
   * no write grant on (`src/registry/reports.ts`, Q1): its owner and editors
   * yank or update it instead, and an administrator — the CLI, which holds the
   * store — resolves reports and does not file them (Q6). An artefact the
   * principal may not read, or a deleted one, is `NOT_FOUND`, as a missing
   * one is. Duplicates and the daily quota are refused by the store (Q3).
   * The report changes nothing about the artefact (Q5); the audit trail
   * records its id, never its reason (Q4).
   */
  async report(
    artifactId: string,
    input: { readonly reason: string; readonly version?: string }
  ): Promise<Result<ArtifactReport>> {
    const problem = reportReasonProblem(input.reason);
    if (problem) return Err(validationError(problem));
    if (
      input.version !== undefined &&
      (typeof input.version !== 'string' || input.version.trim() === '')
    ) {
      return Err(validationError('A reported version cannot be empty'));
    }
    if (this.principal.admin === true) {
      return this.deny('report.file', artifactId, {
        code: ErrorCode.FORBIDDEN,
        message:
          'An administrator does not file reports: it resolves them, and withdraws a version with a yank',
      });
    }
    const current = await this.readableLive(artifactId, 'report.file');
    if (!current.ok) return current;
    const role = roleOf(current.value.access, this.principal.id);
    if (role === 'owner' || role === 'editor') {
      return this.deny('report.file', artifactId, {
        code: ErrorCode.FORBIDDEN,
        message: `Principal "${this.principal.id}" holds a write grant on artifact "${artifactId}": yank or update it instead of reporting it`,
      });
    }
    if (input.version !== undefined) {
      const version = await this.getVersion(artifactId, input.version);
      if (!version.ok) return version;
      if (version.value === null) {
        return Err({
          code: ErrorCode.NOT_FOUND,
          message: `Version "${input.version}" of artifact "${artifactId}" is not recorded`,
        });
      }
    }
    const now = new Date();
    const swept = await this.sweepReporters(now);
    if (!swept.ok) return swept;
    const id = randomUUID();
    return this.audited(
      'report.file',
      artifactId,
      { report: id, version: input.version ?? null },
      () =>
        this.backend.fileReport(
          {
            id,
            artifactId,
            version: input.version ?? null,
            reporterPrincipalId: this.principal.id,
            reason: input.reason,
            filedAt: now,
          },
          { since: reportWindowStart(now), limit: REPORTS_PER_DAY }
        )
    );
  }

  /**
   * One page of the reports this principal may see, newest first (Q2):
   *
   * - an administrator sees every report, as stored;
   * - with `artifactId`, the owner and editors of that artefact see the
   *   reports on it with neither reporter nor resolver;
   * - otherwise a principal sees the reports it filed, without the resolver.
   *
   * Nobody else sees anything: a page of none, never a refusal that would
   * tell an id apart.
   */
  async listReports(
    query: {
      readonly artifactId?: string;
      readonly status?: ReportStatus;
      readonly offset?: number;
      readonly limit?: number;
    } = {}
  ): Promise<Result<ArtifactReport[]>> {
    const page: ReportQuery = {
      offset: query.offset ?? 0,
      limit: query.limit ?? DEFAULT_REPORT_PAGE,
      ...(query.artifactId !== undefined && { artifactId: query.artifactId }),
      ...(query.status !== undefined && { status: query.status }),
    };
    const problem = reportQueryProblem(page);
    if (problem) return Err(validationError(problem));
    const swept = await this.sweepReporters(new Date());
    if (!swept.ok) return swept;
    if (this.principal.admin === true) return this.backend.listReports(page);

    const me = this.principal.id;
    const own = (report: ArtifactReport): ArtifactReport => ({
      ...report,
      resolvedBy: null,
    });
    if (page.artifactId !== undefined) {
      // From the backend, never the cache: the grant decided on is the one
      // stored now.
      const stored = await this.backend.read(page.artifactId);
      if (!stored.ok) return stored;
      const role =
        stored.value === null ? null : roleOf(stored.value.access, me);
      if (role === 'owner' || role === 'editor') {
        const listed = await this.backend.listReports(page);
        if (!listed.ok) return listed;
        return Ok(
          listed.value.map((report) =>
            report.reporterPrincipalId === me
              ? own(report)
              : redactedReport(report)
          )
        );
      }
    }
    const listed = await this.backend.listReports({
      ...page,
      reporterPrincipalId: me,
    });
    if (!listed.ok) return listed;
    return Ok(listed.value.map(own));
  }

  /**
   * Closes an open report with a note. Administrators only (Q2): no HTTP
   * route reaches it. The artefact is not touched (Q5): withdraw a version
   * with `yank`, an artefact with `delete`.
   */
  async resolveReport(
    id: string,
    note: string
  ): Promise<Result<ArtifactReport>> {
    const refused = this.adminOnly('resolve reports');
    if (refused) return refused;
    const problem = reportResolutionProblem(note);
    if (problem) return Err(validationError(problem));
    const stored = await this.backend.readReport(id);
    if (!stored.ok) return stored;
    if (stored.value === null) {
      return Err({
        code: ErrorCode.NOT_FOUND,
        message: `Report "${id}" not found`,
      });
    }
    return this.audited(
      'report.resolve',
      stored.value.artifactId,
      { report: id },
      () =>
        this.backend.resolveReport(id, {
          resolvedBy: this.principal.id,
          resolvedAt: new Date(),
          resolution: note,
        })
    );
  }

  /**
   * How many reports are open: the signal an operator watches (Q5).
   * Administrators only.
   */
  async countOpenReports(): Promise<Result<number>> {
    const refused = this.adminOnly('count reports');
    if (refused) return refused;
    return this.backend.countReports({ status: 'open' });
  }

  /**
   * Sets to null now the reporter of every report resolved more than
   * `REPORTER_RETENTION_DAYS` ago (Q4) — what every report operation also
   * does first. Administrators only, and recorded.
   */
  async forgetReporters(): Promise<Result<number>> {
    const refused = this.adminOnly('forget reporters');
    if (refused) return refused;
    const before = reporterRetentionCutoff(new Date());
    return this.audited(
      'report.forget',
      null,
      { before: before.toISOString() },
      () => this.backend.forgetReporters(before)
    );
  }

  /** The retention of reporters, applied before a report is read or filed. */
  private async sweepReporters(now: Date): Promise<Result<number>> {
    return this.backend.forgetReporters(reporterRetentionCutoff(now));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              ORGANISATIONS (ADR-079)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * An organisation, for an administrator or one of its members. Anyone else
   * is refused the same way whether it exists or not: membership is not
   * disclosed, nor whether a name is claimed.
   */
  async readOrg(name: string): Promise<Result<Organization | null>> {
    const problem = orgNameProblem(name);
    if (problem) return Err(validationError(problem));
    const read = await this.backend.readOrg(name);
    if (!read.ok || this.principal.admin === true) return read;
    if (read.value !== null && read.value.members.includes(this.principal.id)) {
      return read;
    }
    return Err(this.notAMember(name));
  }

  /**
   * Replaces the members of an organisation (ADR-079). A member may; an
   * administrator may, and may give members to an organisation nobody has
   * claimed yet — how one whose names were created before ADR-079 gets an
   * owner. The list is never empty.
   */
  async setOrgMembers(
    name: string,
    members: readonly string[]
  ): Promise<Result<Organization>> {
    const problem = orgNameProblem(name) ?? orgMembersProblem(members);
    if (problem) return Err(validationError(problem));
    const existing = await this.backend.readOrg(name);
    if (!existing.ok) return existing;
    const member =
      existing.value !== null &&
      existing.value.members.includes(this.principal.id);
    if (this.principal.admin !== true && !member) {
      return this.deny('org.members', null, this.notAMember(name), {
        org: name,
      });
    }
    return this.audited(
      'org.members',
      null,
      { org: name, members: [...members] },
      async () => {
        if (existing.value === null) {
          const claimed = await this.backend.claimOrg(name, members[0]!);
          if (!claimed.ok) return claimed;
        }
        return this.backend.setOrgMembers(name, members);
      }
    );
  }

  /**
   * Whether the organisation of an artefact is claimed (ADR-079 D10): what
   * an installer asks before trusting a scoped name, since only a name under
   * a claimed organisation was created by one of its members. Needs nothing
   * but the right to read the artefact — installing is a public read, and
   * membership gates publishing only. An artefact this principal may not
   * read is `NOT_FOUND`, as `read` answers; the organisation's members are
   * never disclosed (`readOrg` is the membership-gated view).
   */
  async scopeStanding(
    artifactId: string
  ): Promise<Result<'unscoped' | 'claimed' | 'unclaimed'>> {
    const readable = await this.read(artifactId);
    if (!readable.ok) return readable;
    if (readable.value === null) return Err(notFound(artifactId));
    const scope = parseScopedName(readable.value.metadata.name);
    if (scope === null) return Ok('unscoped');
    const org = await this.backend.readOrg(scope.org);
    if (!org.ok) return org;
    return Ok(org.value === null ? 'unclaimed' : 'claimed');
  }

  /**
   * The scoped name an artefact is created with, null when it has none, or
   * the refusal: a malformed scoped name, a slug other than the scoped name,
   * or a slug that poses as one on an artefact that is not scoped.
   */
  private scopeOf(metadata: {
    readonly name: string;
    readonly slug?: string;
  }): Result<ScopedName | null> {
    if (isScoped(metadata.name)) {
      const problem = scopedNameProblem(metadata.name);
      if (problem) return Err(validationError(problem));
      if (metadata.slug !== undefined && metadata.slug !== metadata.name) {
        return Err(
          validationError(
            `A scoped artifact is addressed by its name: its slug is "${metadata.name}" or nothing, not "${metadata.slug}"`
          )
        );
      }
      return Ok(parseScopedName(metadata.name));
    }
    if (metadata.slug !== undefined && isScoped(metadata.slug)) {
      return Err(
        validationError(
          `A slug starting with "@" is a scoped name, kept for artifacts named "${metadata.slug}"`
        )
      );
    }
    return Ok(null);
  }

  /**
   * Admits the acting principal to create a name under `@org/`: a member of
   * the organisation, or — when nobody holds it — its first claimant, unless
   * names under it already belong to someone else. No principal is exempt,
   * administrators included: they give membership with `setOrgMembers`.
   */
  private async orgGate(
    scope: ScopedName,
    action: AuditAction
  ): Promise<Result<void>> {
    const org = scope.org;
    const existing = await this.backend.readOrg(org);
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      return this.admitMember(existing.value, action);
    }

    // Names created under `@org/` before anybody held it (an import, or a
    // store older than ADR-079): a claimant who does not own them all would
    // take over a namespace others already publish in.
    const all = await this.backend.find({});
    if (!all.ok) return all;
    const foreign = all.value.find(
      (artifact) =>
        parseScopedName(artifact.metadata.name)?.org === org &&
        artifact.access?.owner !== this.principal.id
    );
    if (foreign !== undefined) {
      return this.deny(
        action,
        null,
        {
          code: ErrorCode.FORBIDDEN,
          message:
            `Organisation @${org} is not claimed, but artifacts under it belong to others: ` +
            `it cannot be claimed by publishing. An administrator gives it members (pcl registry org set).`,
        },
        { org }
      );
    }

    const claim = await this.audited('org.claim', null, { org }, () =>
      this.backend.claimOrg(org, this.principal.id)
    );
    if (!claim.ok) return claim;
    // Lost to a concurrent claim: what decides is the winner's membership.
    return claim.value.claimed
      ? Ok(undefined)
      : this.admitMember(claim.value.org, action);
  }

  /**
   * For an artefact under `@org/`, that the acting principal is a member of
   * `@org`. Nothing is claimed here: an organisation nobody holds — names
   * written before ADR-079, or imported — admits no publisher until an
   * administrator gives it members.
   */
  private async publishesInScope(
    artifact: Artifact,
    action: AuditAction
  ): Promise<Result<void>> {
    const scope = parseScopedName(artifact.metadata.name);
    if (scope === null) return Ok(undefined);
    const org = await this.backend.readOrg(scope.org);
    if (!org.ok) return org;
    if (org.value === null) {
      return this.deny(
        action,
        artifact.id,
        {
          code: ErrorCode.FORBIDDEN,
          message:
            `Organisation @${scope.org} has no members, so nothing is published under it. ` +
            `An administrator gives it members (pcl registry org set).`,
        },
        { org: scope.org }
      );
    }
    return this.admitMember(org.value, action, artifact.id);
  }

  private async admitMember(
    org: Organization,
    action: AuditAction,
    artifactId: string | null = null
  ): Promise<Result<void>> {
    if (org.members.includes(this.principal.id)) return Ok(undefined);
    return this.deny(action, artifactId, this.notAMember(org.name), {
      org: org.name,
    });
  }

  private notAMember(org: string): PCLError {
    return {
      code: ErrorCode.FORBIDDEN,
      message:
        `Principal "${this.principal.id}" is not a member of organisation @${org}: ` +
        `only its members create names under @${org}/ and manage it.`,
    };
  }

  private adminOnly(what: string): Result<never> | null {
    if (this.principal.admin === true) return null;
    return Err({
      code: ErrorCode.FORBIDDEN,
      message: `Principal "${this.principal.id}" may not ${what}: administrators only`,
    });
  }

  /** The artefacts — deleted ones included — that `id` owns, or holds a grant on. */
  private async artefactsNaming(
    id: string
  ): Promise<Result<{ owned: Artifact[]; granted: Artifact[] }>> {
    const all = await this.backend.find({});
    if (!all.ok) return all;
    const owned: Artifact[] = [];
    const granted: Artifact[] = [];
    for (const artifact of all.value) {
      const access = artifact.access;
      if (!access) continue;
      if (access.owner === id) owned.push(artifact);
      else if (access.editors.includes(id) || access.viewers.includes(id)) {
        granted.push(artifact);
      }
    }
    return Ok({ owned, granted });
  }

  /** The recorded version, if this principal may yank versions of the artefact. */
  private async yankable(
    artifactId: string,
    version: string,
    audit: AuditAction
  ): Promise<Result<Version>> {
    const current = await this.authorized(artifactId, 'yank', audit);
    if (!current.ok) return current;
    if (current.value.deleted) {
      return Err(
        validationError(
          `Artifact "${artifactId}" is deleted: restore it before changing its versions.`
        )
      );
    }
    const recorded = await this.backend.getVersion(artifactId, version);
    if (!recorded.ok) return recorded;
    if (recorded.value === null) {
      return Err({
        code: ErrorCode.NOT_FOUND,
        message: `Version "${version}" of artifact "${artifactId}" is not recorded`,
      });
    }
    return Ok(recorded.value);
  }

  /**
   * Cached list pages filtered on `yanked` may now be wrong; the artefact's
   * own entries are not, nothing about it changed.
   */
  private async afterYank(
    artifactId: string,
    written: Result<Version>
  ): Promise<Result<Version>> {
    if (!written.ok) return written;
    const dropped = await this.dropCached(
      'update',
      artifactId,
      [],
      [LIST_KEYS]
    );
    return dropped.ok ? written : dropped;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              UTILITY OPERATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  async stats(): Promise<Result<RegistryStats>> {
    const totalResult = await this.count({});
    if (!totalResult.ok) return Err(totalResult.error);

    const byType: Record<ArtifactType, number> = {
      persona: 0,
      team: 0,
      workflow: 0,
      skill: 0,
    };
    for (const type of Object.values(ArtifactType)) {
      const countResult = await this.count({ filter: { type } });
      if (!countResult.ok) return Err(countResult.error);
      byType[type] = countResult.value;
    }

    const allResult = await this.find({});
    if (!allResult.ok) return Err(allResult.error);

    const totalDownloads = allResult.value.reduce(
      (sum, a) => sum + a.stats.downloads,
      0
    );
    const totalStars = allResult.value.reduce(
      (sum, a) => sum + a.stats.stars,
      0
    );

    // Statistics are a report, not a read path: a cache that cannot give its
    // own leaves `cache` absent rather than failing the registry's.
    let cacheStats = undefined;
    if (this.cache) {
      const cacheStatsResult = await this.askCache('stats', (cache) =>
        cache.stats()
      );
      if (cacheStatsResult.ok) cacheStats = cacheStatsResult.value;
    }

    return Ok({
      total: totalResult.value,
      byType,
      totalDownloads,
      totalStars,
      cache: cacheStats,
    });
  }

  /**
   * Empties the cache. Its success is what lets the manager read the cache
   * again after a failed invalidation; a failure leaves it distrusted.
   */
  async clearCache(): Promise<Result<void>> {
    if (!this.cache) return Ok(undefined);
    const cleared = await this.askCache('clear', (cache) => cache.clear());
    if (cleared.ok) this.shared.cacheTrusted = true;
    return cleared;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              AUDIT TRAIL (ADR-075)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * One page of the audit trail, newest first. Administrators only: the
   * trail names every principal and every client address (ADR-059 D7).
   */
  async queryAudit(query: AuditQuery): Promise<Result<AuditEntry[]>> {
    const refused = this.adminOnly('read the audit trail');
    if (refused) return refused;
    const problem = auditQueryProblem(query);
    if (problem !== null) return Err(validationError(problem));
    return this.backend.queryAudit(query);
  }

  /**
   * Removes every entry older than the retention window now. Administrators
   * only, and itself recorded.
   */
  async purgeAudit(): Promise<Result<number>> {
    const refused = this.adminOnly('purge the audit trail');
    if (refused) return refused;
    const before = auditCutoff(this.settings.auditRetentionDays, new Date());
    return this.audited(
      'audit.purge',
      null,
      { before: before.toISOString() },
      () => this.backend.purgeAudit(before)
    );
  }

  /** The retention window this manager applies, in days. */
  get auditRetentionDays(): number {
    return this.settings.auditRetentionDays;
  }

  /** Stores one entry; an `Err` means it is not stored. */
  private async record(
    action: AuditAction,
    outcome: AuditOutcome,
    artifactId: string | null,
    details: Readonly<Record<string, AuditDetail>>
  ): Promise<Result<void>> {
    const at = new Date();
    const origin = currentAuditOrigin();
    const entry: AuditEntry = {
      id: nextAuditId(at.getTime()),
      at,
      principal: this.principal.id,
      action,
      outcome,
      artifactId,
      details,
      ipAddress: origin.ipAddress,
      userAgent: origin.userAgent,
    };
    let written: Result<void>;
    try {
      written = await this.backend.appendAudit(entry, {
        before: auditCutoff(this.settings.auditRetentionDays, at),
        limit: AUDIT_SWEEP_LIMIT,
      });
    } catch (error) {
      written = Err({
        code: ErrorCode.REGISTRY_ERROR,
        message: error instanceof Error ? error.message : String(error),
        cause: error instanceof Error ? error : undefined,
      });
    }
    if (written.ok) return written;
    return Err({
      code: ErrorCode.REGISTRY_ERROR,
      message: `The audit trail could not record ${action} (${outcome}), so it is refused: ${written.error.message}`,
      cause: written.error,
      details: { audit: true },
    });
  }

  /**
   * Runs `effect` between its `authorized` entry and its `completed` or
   * `failed` one. No entry, no effect. An effect that answers an `Err` with
   * `details.committed` did change the store, and is recorded `completed`.
   * A completed change whose closing entry cannot be written answers that
   * failure with `details.committed: true`.
   */
  private async audited<T>(
    action: AuditAction,
    artifactId: string | null,
    details: Readonly<Record<string, AuditDetail>>,
    effect: () => Promise<Result<T>>,
    idOf?: (value: T) => string | null
  ): Promise<Result<T>> {
    const opened = await this.record(action, 'authorized', artifactId, details);
    if (!opened.ok) return opened;

    let outcome: Result<T>;
    try {
      outcome = await effect();
    } catch (error) {
      await this.record(action, 'failed', artifactId, {
        ...details,
        error: 'EXCEPTION',
      });
      throw error;
    }

    if (!outcome.ok && outcome.error.details?.committed !== true) {
      // The attempt is already on record; the effect's own error is the answer.
      await this.record(action, 'failed', artifactId, {
        ...details,
        error: outcome.error.code,
      });
      return outcome;
    }

    const closed = await this.record(
      action,
      'completed',
      outcome.ok && idOf ? idOf(outcome.value) : artifactId,
      outcome.ok ? details : { ...details, error: outcome.error.code }
    );
    if (!closed.ok) {
      return Err({
        ...closed.error,
        details: { ...closed.error.details, committed: true },
      });
    }
    return outcome;
  }

  /** Records a refusal, and answers it — or the audit failure. */
  private async deny<T>(
    action: AuditAction,
    artifactId: string | null,
    refusal: PCLError,
    details: Readonly<Record<string, AuditDetail>> = {}
  ): Promise<Result<T>> {
    const recorded = await this.record(action, 'denied', artifactId, {
      ...details,
      error: refusal.code,
    });
    return recorded.ok ? Err(refusal) : recorded;
  }

  /** The account operations of `accounts()`, each recorded. */
  private auditedAccounts(): Pick<
    AccountStore,
    'createAccount' | 'updateAccount' | 'deleteAccount' | 'deleteSessions'
  > {
    const backend = this.backend;
    return {
      createAccount: (account) =>
        this.audited('account.create', null, { account: account.id }, () =>
          backend.createAccount(account)
        ),
      updateAccount: (id, update) =>
        this.audited(
          'account.update',
          null,
          {
            account: id,
            // Which fields, never their values: a hash is a secret.
            fields: update.passwordHash !== undefined ? ['password'] : [],
          },
          () => backend.updateAccount(id, update)
        ),
      deleteAccount: (id) =>
        this.audited('account.delete', null, { account: id }, () =>
          backend.deleteAccount(id)
        ),
      deleteSessions: (accountId) =>
        this.audited('session.revoke', null, { account: accountId }, () =>
          backend.deleteSessions(accountId)
        ),
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              AUTHORIZATION
  // ═══════════════════════════════════════════════════════════════════════════

  private may(action: RegistryAction, artifact: Artifact): boolean {
    return allows(this.principal, action, artifact);
  }

  private forbidden(action: RegistryAction, artifact: Artifact): PCLError {
    return {
      code: ErrorCode.FORBIDDEN,
      message: `Principal "${this.principal.id}" may not ${action} artifact "${artifact.id}"`,
    };
  }

  /**
   * The stored artefact if this principal may perform `action` on it. One it
   * may not even read is reported absent, so a probe learns nothing.
   */
  private async authorized(
    id: string,
    action: RegistryAction,
    audit?: AuditAction
  ): Promise<Result<Artifact>> {
    // From the backend, never the cache: a decision is taken on the access
    // list as stored now, not on a copy another process may have changed.
    const stored = await this.backend.read(id);
    if (!stored.ok) return stored;
    const artifact = stored.value;
    if (artifact === null) return Err(notFound(id));
    const readable = this.may('read', artifact);
    if (readable && this.may(action, artifact)) return Ok(artifact);
    // Absent to a principal that may not read it; recorded either way, for
    // the administrators who read the trail (ADR-075).
    const refusal = readable ? this.forbidden(action, artifact) : notFound(id);
    return audit === undefined
      ? Err(refusal)
      : this.deny(audit, id, refusal, { action });
  }

  /** The filter narrowed to what this principal may read. */
  private scoped(
    filter: QueryFilter | undefined
  ): Result<QueryFilter | undefined> {
    if (this.principal.admin) return Ok(filter);
    if (
      filter?.readableBy !== undefined &&
      filter.readableBy !== this.principal.id
    ) {
      return Err({
        code: ErrorCode.FORBIDDEN,
        message: `Principal "${this.principal.id}" may not query what another principal can read`,
      });
    }
    return Ok({ ...filter, readableBy: this.principal.id });
  }

  private async versionsVisibility(
    artifactId: string
  ): Promise<Result<'all' | 'published' | 'none'>> {
    const stored = await this.stored(artifactId);
    if (!stored.ok) return stored;
    const artifact = stored.value;
    if (artifact === null) return Ok('none');
    // Unpublished records belong to the artefact's members: the public read
    // of a published head does not extend to them.
    if (this.principal.admin || roleOf(artifact.access, this.principal.id)) {
      return Ok('all');
    }
    return Ok(artifact.deleted ? 'none' : 'published');
  }

  /**
   * Re-reads every search hit from the backend: the index is a copy, and a
   * hit it kept after a missed delete or an access change must not surface.
   */
  private async verifiedHits(
    hits: readonly SearchResult[]
  ): Promise<Result<SearchResult[]>> {
    const verified: SearchResult[] = [];
    for (const hit of hits) {
      const id = hit.id ?? hit.artifact?.id;
      if (id === undefined) continue;
      const stored = await this.backend.read(id);
      if (!stored.ok) return stored;
      const artifact = stored.value;
      if (artifact === null || !this.may('read', artifact)) continue;
      // The corpus is published and live: an index copy saying otherwise
      // is out of date, never an answer.
      if (!isSearchable(artifact)) continue;
      verified.push({ ...hit, id, artifact });
    }
    return Ok(verified);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Records `version` with `source`, `files` and `manifest`, or confirms it
   * is already recorded with exactly those. A recorded version is immutable,
   * its files (ADR-067 D12) and its manifest (ADR-077 C1) as much as its
   * source. A new version is recorded only when everything its manifest
   * names is published (ADR-077 D3, C3). The artefact's signature is frozen
   * with the version (ADR-081): a consumer verifies the version it fetched,
   * never only the head. A version already recorded keeps the signature it
   * was recorded with.
   */
  private async recordSnapshot(
    artifactId: string,
    version: string,
    source: string,
    files: Artifact['files'],
    manifest: Artifact['manifest'],
    signature: Artifact['signature']
  ): Promise<Result<void>> {
    const existing = await this.backend.getVersion(artifactId, version);
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      if (
        existing.value.source === source &&
        sameArtifactFiles(existing.value.files, files) &&
        sameManifest(existing.value.manifest, manifest)
      ) {
        return Ok(undefined);
      }
      return Err(
        validationError(
          `Version "${version}" of artifact "${artifactId}" is already published with other source, files or manifest; ` +
            `a published version cannot change — give the new source a new version number.`
        )
      );
    }
    const unpublished = await this.unpublishedRequirements(manifest);
    if (!unpublished.ok) return unpublished;
    const created = await this.backend.createVersion({
      artifactId,
      version,
      source,
      ...(files !== undefined && { files }),
      // Always present on a version recorded under ADR-077, `{}` when it
      // declares nothing: absent then means only "recorded before", unknown.
      manifest: recordedManifest(manifest),
      ...(signature !== undefined && { signature }),
      published: true,
    });
    return created.ok ? Ok(undefined) : created;
  }

  /**
   * Refuses a manifest naming a requirement no published, non-yanked version
   * of a live artefact satisfies (ADR-077 D3): a published version never
   * depends on a draft, directly or — since each published version passed
   * this check and never changes — transitively (C3). The versions that do
   * exist are named only for an artefact this principal may read.
   */
  private async unpublishedRequirements(
    manifest: Artifact['manifest']
  ): Promise<Result<void>> {
    const required = [
      ...Object.entries(manifest?.dependencies ?? {}).map(
        ([name, range]) => ({ kind: 'dependency', name, range }) as const
      ),
      ...Object.entries(manifest?.peerDependencies ?? {}).map(
        ([name, range]) => ({ kind: 'peer dependency', name, range }) as const
      ),
    ];
    if (required.length === 0) return Ok(undefined);

    const live = await this.backend.find({ filter: { deleted: false } });
    if (!live.ok) return live;
    const problems: string[] = [];
    for (const { kind, name, range } of required) {
      const target = name.toLowerCase();
      const named = live.value.filter(
        (artifact) =>
          artifact.metadata.name.toLowerCase() === target ||
          artifact.metadata.slug?.toLowerCase() === target
      );
      const published: string[] = [];
      let readable = false;
      for (const artifact of named) {
        readable ||= this.may('read', artifact);
        const versions = await this.backend.listVersions(artifact.id);
        if (!versions.ok) return versions;
        for (const recorded of versions.value) {
          if (recorded.published && !recorded.yanked) {
            published.push(recorded.version);
          }
        }
      }
      if (published.some((version) => satisfies(version, range))) continue;
      const known = [...new Set(published)].sort();
      problems.push(
        `the ${kind} "${name}" ${range} is satisfied by no published version` +
          (!readable
            ? ' (no published artifact of that name)'
            : known.length > 0
              ? ` (published: ${known.join(', ')})`
              : ' (none is published, or every one is yanked)')
      );
    }
    return problems.length === 0
      ? Ok(undefined)
      : Err({
          ...validationError(
            `Cannot publish: ${problems.join('; ')}. Publish each requirement first: a published version never depends on a draft (ADR-077).`
          ),
          details: { field: 'manifest' },
        });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              CACHE AND INDEX MEDIATION
  // ═══════════════════════════════════════════════════════════════════════════

  /** The stored artefact, read through the cache, whoever may see it. */
  private async stored(id: string): Promise<Result<Artifact | null>> {
    const cacheKey = `artifact:${id}`;
    const cached = await this.cachedRead<Artifact>(cacheKey);
    if (cached) return Ok(cached);

    const readResult = await this.backend.read(id);
    if (!readResult.ok || !readResult.value) return readResult;
    await this.populate(cacheKey, readResult.value);
    return readResult;
  }

  /** Drops what an update made stale and follows it in the index. */
  private async afterWrite(
    write: 'update',
    updated: Artifact
  ): Promise<Result<Artifact>> {
    const dropped = await this.dropCached(
      write,
      updated.id,
      [`artifact:${updated.id}`],
      [SLUG_KEYS, LIST_KEYS]
    );
    const indexed = await this.indexed(write, updated.id, (engine) =>
      engine.update(updated)
    );
    if (!dropped.ok) return dropped;
    if (!indexed.ok) return indexed;
    return Ok(updated);
  }

  /**
   * One call to the configured cache. A rejection is read as an `Err`: the
   * contract says a cache answers with a `Result`, but a host cache is code
   * this manager did not write, and a rejection must not escape a method
   * whose own contract is a `Result`.
   */
  private async askCache<T>(
    operation: string,
    call: (cache: ICache) => Promise<Result<T>>
  ): Promise<Result<T>> {
    if (!this.cache) return Err(cacheFailure(operation, 'no cache'));
    try {
      return await call(this.cache);
    } catch (error) {
      return Err(cacheFailure(operation, error));
    }
  }

  /** The cached value, or `null` for a miss, a failed read or a distrusted cache. */
  private async cachedRead<T>(key: string): Promise<T | null> {
    if (!this.cache || !this.shared.cacheTrusted) return null;
    const cached = await this.askCache(`get of "${key}"`, (cache) =>
      cache.get<T>(key)
    );
    return cached.ok ? cached.value : null;
  }

  /** Best effort: a failed populate leaves the entry absent, never wrong. */
  private async populate(key: string, value: unknown): Promise<void> {
    if (!this.cache || !this.shared.cacheTrusted) return;
    await this.askCache(`set of "${key}"`, (cache) =>
      cache.set(key, value, this.settings.cacheTTL)
    );
  }

  /**
   * Drops what a committed write made stale. Attempted even while the cache is
   * distrusted — another process may share it — and every drop is attempted
   * even after one fails.
   */
  private async dropCached(
    write: 'create' | 'update' | 'delete',
    artifactId: string,
    keys: readonly string[],
    patterns: readonly string[]
  ): Promise<Result<void>> {
    if (!this.cache) return Ok(undefined);

    const results: Result<unknown>[] = await Promise.all([
      ...keys.map((key) =>
        this.askCache(`delete of "${key}"`, (cache) => cache.delete(key))
      ),
      ...patterns.map((pattern) =>
        this.askCache(`invalidation of "${pattern}"`, (cache) =>
          cache.invalidate(pattern)
        )
      ),
    ]);
    const failed = results.find((result) => !result.ok);
    if (!failed || failed.ok) return Ok(undefined);

    this.shared.cacheTrusted = false;
    return Err({
      code: ErrorCode.CACHE_ERROR,
      message:
        `The ${write} of artifact "${artifactId}" was committed, but the cache ` +
        `could not drop the copies it made stale. This registry no longer ` +
        `reads the cache until clearCache() succeeds; another process sharing ` +
        `the cache may serve the previous copy until then or until it expires.`,
      cause: failed.error,
      details: { committed: true, artifactId },
    });
  }

  /**
   * Keeps the search index in step with a committed write. A failure is
   * returned, `details.committed: true`, and recorded where every process
   * reads it (security review of ADR-074):
   *
   * - an index write that failed is followed by a removal: if that succeeds
   *   the artefact is only missing from the index — recorded as
   *   `search_index_missing`, search stays up, the next reindex repairs it —
   *   so a crafted artefact the engine rejects cannot take search down;
   * - a removal that failed may leave text that must not be searchable:
   *   recorded as `search_index_stale`, and every search refuses until
   *   `pcl registry reindex`.
   */
  private async indexed(
    write: 'create' | 'update' | 'delete',
    artifactId: string,
    call: (engine: ISearchEngine) => Promise<Result<void>>
  ): Promise<Result<void>> {
    const engine = this.searchEngine;
    if (!engine) return Ok(undefined);
    const attempt = async (
      run: (engine: ISearchEngine) => Promise<Result<void>>
    ): Promise<Result<void>> => {
      try {
        return await run(engine);
      } catch (error) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: error instanceof Error ? error.message : String(error),
          cause: error instanceof Error ? error : undefined,
        });
      }
    };

    const result = await attempt(call);
    if (result.ok) return result;

    let state: 'search_index_missing' | 'search_index_stale';
    let reason: StaleReason | undefined;
    if (write === 'delete') {
      state = 'search_index_stale';
      reason = 'remove_failed';
    } else {
      const removed = await attempt((e) => e.remove(artifactId));
      state = removed.ok ? 'search_index_missing' : 'search_index_stale';
      reason = removed.ok ? undefined : 'index_and_remove_failed';
    }
    const recorded = await this.recordIndexState(state, artifactId, reason);

    return Err({
      code: ErrorCode.REGISTRY_ERROR,
      message:
        `The ${write} of artifact "${artifactId}" was committed, but the ` +
        `search index could not follow it. ` +
        (state === 'search_index_missing'
          ? 'It is missing from search until pcl registry reindex.'
          : 'Search is refused until pcl registry reindex.') +
        (recorded.ok
          ? ''
          : ' The registry could not record this either: only this process ' +
            'refuses to search; other processes are not protected.'),
      cause: result.error,
      details: { committed: true, artifactId, searchIndex: state },
    });
  }

  /**
   * Adds `artifactId` to a search-index state in the backend, by
   * compare-and-set (bounded retries), mirrors a stale state on the engine,
   * and leaves an audit entry `search.index.desync` — a signal an
   * administrator reads, not an alert: nothing consumes it to page anyone.
   * When the backend cannot record it, this process stops trusting the
   * index.
   */
  private async recordIndexState(
    key: 'search_index_missing' | 'search_index_stale',
    artifactId: string,
    reason: StaleReason | undefined
  ): Promise<Result<void>> {
    let recorded: Result<void> = Err({
      code: ErrorCode.STATE_CONFLICT,
      message: `The registry state "${key}" kept changing while being written`,
    });
    for (let attempt = 0; attempt < 5; attempt++) {
      let current: Awaited<ReturnType<IBackend['readRegistryState']>>;
      try {
        current = await this.backend.readRegistryState(key);
      } catch (error) {
        current = Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      if (!current.ok) {
        recorded = current;
        break;
      }
      const parsed = current.value
        ? parseIndexState(key, current.value.value)
        : null;
      const next = withArtifact(
        parsed?.ok ? parsed.value : null,
        artifactId,
        new Date(),
        reason
      );
      let written: Awaited<ReturnType<IBackend['writeRegistryState']>>;
      try {
        written = await this.backend.writeRegistryState(
          key,
          serializeIndexState(next),
          current.value?.version ?? null
        );
      } catch (error) {
        written = Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      if (written.ok) {
        recorded = Ok(undefined);
        break;
      }
      recorded = written;
      if (written.error.code !== ErrorCode.STATE_CONFLICT) break;
    }

    if (key === 'search_index_stale') {
      if (!recorded.ok) this.shared.searchIndexTrusted = false;
      try {
        await this.searchEngine?.markStale();
      } catch {
        // A mirror only: the backend state, or this process's flag, decides.
      }
    }
    await this.record('search.index.desync', 'failed', artifactId, {
      state: key,
      recorded: recorded.ok,
    });
    return recorded;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              HELPER METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Generate URL-friendly slug from name
   */
  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/^-+/, '')
      .replace(/-+$/, '');
  }

  /**
   * Validate artifact before creation
   */
  private validateArtifact(
    artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>
  ): Result<void> {
    const metadataResult = this.validateMetadata(artifact.metadata);
    if (!metadataResult.ok) return metadataResult;

    if (!artifact.source || artifact.source.trim().length === 0) {
      return Err(validationError('Source code cannot be empty'));
    }

    return Ok(undefined);
  }

  /**
   * Validate artifact metadata
   */
  private validateMetadata(
    metadata: Partial<Artifact['metadata']>
  ): Result<void> {
    if (metadata.name !== undefined) {
      if (!metadata.name || metadata.name.trim().length === 0) {
        return Err(validationError('Artifact name cannot be empty'));
      }
      if (metadata.name.length > 255) {
        return Err(
          validationError('Artifact name cannot exceed 255 characters')
        );
      }
    }

    if (metadata.version !== undefined) {
      const semverRegex = /^\d+\.\d+\.\d+(-[\w.]+)?(\+[\w.]+)?$/;
      if (!semverRegex.test(metadata.version)) {
        return Err(
          validationError(
            `Invalid version format: "${metadata.version}". Expected semantic version (e.g., "1.2.3")`
          )
        );
      }
    }

    // A slug starting with `@` is a scoped name, checked by `scopeOf`.
    if (metadata.slug !== undefined && !isScoped(metadata.slug)) {
      const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
      if (!slugRegex.test(metadata.slug)) {
        return Err(
          validationError(
            `Invalid slug format: "${metadata.slug}". Use lowercase letters, numbers, and hyphens only`
          )
        );
      }
    }

    if (metadata.authorEmail !== undefined) {
      if (!AUTHOR_EMAIL_PATTERN.test(metadata.authorEmail)) {
        return Err(
          validationError(`Invalid email format: "${metadata.authorEmail}"`)
        );
      }
    }

    if (metadata.tags !== undefined) {
      if (metadata.tags.length > 20) {
        return Err(validationError('Cannot have more than 20 tags'));
      }
      if (new Set(metadata.tags).size !== metadata.tags.length) {
        return Err(validationError('Tags must be unique'));
      }
    }

    return Ok(undefined);
  }

  /**
   * The cache key of a page: every field of the query, principal scope
   * included, hashed. It used to keep only type, tags and author, so
   * `find({published: false})` was answered from the cached page of
   * `find({published: true})` — and a deleted artefact from a live one.
   */
  private getQueryCacheKey(query: Query): string {
    const digest = createHash('sha256')
      .update(JSON.stringify(canonical(query)))
      .digest('hex');
    return `artifacts:list:${digest}`;
  }
}
