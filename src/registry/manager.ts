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

import { createHash } from 'node:crypto';
import type { PCLError, Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import { accessListProblem, allows, roleOf } from './access';
import { yankReasonProblem } from './accounts';
import { cacheFailure } from './cache/contract';
import { artifactFilesUpdateProblem, sameArtifactFiles } from './files';
import type {
  AccessKind,
  AccountDeletion,
  AccountStore,
  AccountSummary,
  Artifact,
  ArtifactAccess,
  ArtifactStats,
  ArtifactUpdate,
  IBackend,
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
}

type SearchField = NonNullable<SearchCriteria['fields']>[number];

/** What a search without `fields` matches: everything but the source. */
const DEFAULT_SEARCH_FIELDS: readonly SearchField[] = [
  'name',
  'description',
  'tags',
  'skills',
];

/** The text of one searchable field of an artefact. */
function searchableText(artifact: Artifact, field: SearchField): string[] {
  switch (field) {
    case 'name':
      return [artifact.metadata.name];
    case 'description':
      return artifact.metadata.description
        ? [artifact.metadata.description]
        : [];
    case 'tags':
      return artifact.metadata.tags;
    case 'skills':
      return artifact.metadata.skills ?? [];
    case 'source':
      return [artifact.source];
  }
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
      'autoGenerateSlugs' | 'validateArtifacts' | 'cacheTTL'
    >
  >;
  private shared: SharedState = { cacheTrusted: true };

  constructor(config: RegistryManagerConfig) {
    if (
      typeof config.principal?.id !== 'string' ||
      config.principal.id.trim() === ''
    ) {
      throw new Error(
        'RegistryManager needs the principal it acts for: config.principal.id (ADR-059)'
      );
    }
    this.backend = config.backend;
    this.cache = config.cache;
    this.searchEngine = config.searchEngine;
    this.principal = config.principal;
    this.settings = {
      autoGenerateSlugs: config.autoGenerateSlugs ?? true,
      validateArtifacts: config.validateArtifacts ?? true,
      cacheTTL: config.cacheTTL ?? 3600,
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

    const access: ArtifactAccess = artifact.access ?? {
      owner: this.principal.id,
      editors: [],
      viewers: [],
    };
    const problem = accessListProblem(access);
    if (problem) return Err(validationError(problem));
    if (!this.principal.admin && access.owner !== this.principal.id) {
      return Err({
        code: ErrorCode.FORBIDDEN,
        message: `Principal "${this.principal.id}" may create an artifact it owns, not one owned by "${access.owner}"`,
      });
    }

    let toCreate = { ...artifact, access };
    if (this.settings.autoGenerateSlugs && !artifact.metadata.slug) {
      toCreate = {
        ...toCreate,
        metadata: {
          ...artifact.metadata,
          slug: this.generateSlug(artifact.metadata.name),
        },
      };
    }

    // Created unpublished, then published once its version is recorded: a
    // failure in between leaves a draft, never a published head without its
    // snapshot.
    const createResult = await this.backend.create({
      ...toCreate,
      published: false,
    });
    if (!createResult.ok) return createResult;
    let created = createResult.value;

    if (artifact.published) {
      const recorded = await this.recordSnapshot(
        created.id,
        created.metadata.version,
        created.source,
        created.files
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

    const current = await this.authorized(id, 'update');
    if (!current.ok) return current;
    const before = current.value;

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
    const sourceChanged =
      source !== before.source || !sameArtifactFiles(files, before.files);

    // A new version of a published artefact is published with it; anything
    // else keeps the flag the caller asked for, or the one stored.
    const published =
      updates.published ??
      (before.published && versionChanged ? true : before.published);

    if (published !== before.published && !this.may('publish', before)) {
      return Err(this.forbidden('publish', before));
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
          !sameArtifactFiles(taken.value.files, files))
      ) {
        return Err({
          code: ErrorCode.DUPLICATE,
          message: `Version "${version}" of artifact "${id}" was already published with other source; version numbers are not reused.`,
        });
      }
    }
    if (published && (!before.published || versionChanged || sourceChanged)) {
      const recorded = await this.recordSnapshot(id, version, source, files);
      if (!recorded.ok) return recorded;
    }

    const updateResult = await this.backend.update(id, {
      ...updates,
      published,
    });
    if (!updateResult.ok) return updateResult;
    return this.afterWrite('update', updateResult.value);
  }

  async delete(id: string): Promise<Result<boolean>> {
    const current = await this.authorized(id, 'delete');
    // Deleting what is absent — or invisible to this principal — is a no-op.
    if (!current.ok) return absentIsFalse(current.error);

    const deleteResult = await this.backend.delete(id);
    if (!deleteResult.ok || !deleteResult.value) return deleteResult;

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
    return deleteResult;
  }

  /**
   * Physically removes the artifact's row, and its versions, from the
   * backend: what GDPR/RGPD erasure requires and `delete` does not provide.
   */
  async purge(id: string): Promise<Result<boolean>> {
    const current = await this.authorized(id, 'purge');
    if (!current.ok) return absentIsFalse(current.error);

    const purgeResult = await this.backend.purge(id);
    if (!purgeResult.ok || !purgeResult.value) return purgeResult;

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
    return purgeResult;
  }

  async restore(id: string): Promise<Result<Artifact>> {
    const current = await this.authorized(id, 'restore');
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

    const restored = await this.backend.update(id, { deleted: false });
    if (!restored.ok) return restored;
    return this.afterWrite('update', restored.value);
  }

  async setAccess(
    id: string,
    access: ArtifactAccess
  ): Promise<Result<Artifact>> {
    const problem = accessListProblem(access);
    if (problem) return Err(validationError(problem));

    const current = await this.authorized(id, 'share');
    if (!current.ok) return current;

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
    const current = await this.readableLive(id);
    if (!current.ok) return current;
    const set = await this.backend.setStar(id, this.principal.id, starred);
    if (!set.ok) return set;
    const dropped = await this.dropCounters(id);
    return dropped.ok ? set : dropped;
  }

  /**
   * The artefact if this principal may read it and it is not deleted:
   * counting or starring a deleted artefact is counting nothing.
   */
  private async readableLive(id: string): Promise<Result<Artifact>> {
    const current = await this.authorized(id, 'read');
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

  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const scoped = this.scoped(criteria.filter);
    if (!scoped.ok) return scoped;
    const effective: SearchCriteria = { ...criteria, filter: scoped.value };

    if (this.searchEngine) {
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
      return this.verifiedHits(found.value, effective.filter);
    }

    // Fallback to basic text matching in backend. The page is cut after
    // matching, not before: paginating the unfiltered artefacts returned a
    // short or empty page while matches sat on the next one.
    const findResult = await this.backend.find({
      filter: effective.filter,
      sort: effective.sort,
    });
    if (!findResult.ok) return Err(findResult.error);

    const query = criteria.query.toLowerCase();
    const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    const filtered = findResult.value.filter((artifact) =>
      fields.some((field) =>
        searchableText(artifact, field).some((text) =>
          text.toLowerCase().includes(query)
        )
      )
    );
    const page = criteria.pagination
      ? filtered.slice(
          criteria.pagination.offset,
          criteria.pagination.offset + criteria.pagination.limit
        )
      : filtered;

    return Ok(
      page.map((artifact) => ({
        id: artifact.id,
        artifact,
        score: 1.0,
        highlights: undefined,
      }))
    );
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
    const current = await this.authorized(artifactId, 'publish');
    if (!current.ok) return Err(current.error);
    const artifact = current.value;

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

    const recorded = await this.recordSnapshot(
      artifactId,
      stored,
      artifact.source,
      artifact.files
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
    const recorded = await this.yankable(artifactId, version);
    if (!recorded.ok) return recorded;
    if (!recorded.value.published) {
      return Err(
        validationError(
          `Version "${version}" of artifact "${artifactId}" is not published: there is nothing to withdraw from installs.`
        )
      );
    }
    const yanked = await this.backend.setVersionYank(artifactId, version, {
      // Yanking again replaces the reason; when it was withdrawn stays.
      at: recorded.value.yankedAt ?? new Date(),
      ...(reason !== undefined && { reason }),
    });
    return this.afterYank(artifactId, yanked);
  }

  /** Withdraws a yank (ADR-065); a no-op on a version that is not yanked. */
  async unyank(artifactId: string, version: string): Promise<Result<Version>> {
    const recorded = await this.yankable(artifactId, version);
    if (!recorded.ok || !recorded.value.yanked) return recorded;
    const restored = await this.backend.setVersionYank(
      artifactId,
      version,
      null
    );
    return this.afterYank(artifactId, restored);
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
      createAccount: (account) => backend.createAccount(account),
      readAccount: (id) => backend.readAccount(id),
      findAccount: (lookup) => backend.findAccount(lookup),
      updateAccount: (id, update) => backend.updateAccount(id, update),
      deleteAccount: (id) => backend.deleteAccount(id),
      saveSession: (session, bounds) => backend.saveSession(session, bounds),
      takeSession: (digest, now) => backend.takeSession(digest, now),
      deleteSessions: (accountId) => backend.deleteSessions(accountId),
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
      return Err({
        code: ErrorCode.NOT_FOUND,
        message: `Account "${id}" not found, and no artifact names it`,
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

    if (exists) {
      const deleted = await this.backend.deleteAccount(id);
      if (!deleted.ok) return partial(deleted.error);
    }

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
    version: string
  ): Promise<Result<Version>> {
    const current = await this.authorized(artifactId, 'yank');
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
    action: RegistryAction
  ): Promise<Result<Artifact>> {
    // From the backend, never the cache: a decision is taken on the access
    // list as stored now, not on a copy another process may have changed.
    const stored = await this.backend.read(id);
    if (!stored.ok) return stored;
    const artifact = stored.value;
    if (artifact === null || !this.may('read', artifact)) {
      return Err(notFound(id));
    }
    if (!this.may(action, artifact))
      return Err(this.forbidden(action, artifact));
    return Ok(artifact);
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
    hits: readonly SearchResult[],
    filter: QueryFilter | undefined
  ): Promise<Result<SearchResult[]>> {
    const verified: SearchResult[] = [];
    for (const hit of hits) {
      const id = hit.id ?? hit.artifact?.id;
      if (id === undefined) continue;
      const stored = await this.backend.read(id);
      if (!stored.ok) return stored;
      const artifact = stored.value;
      if (artifact === null || !this.may('read', artifact)) continue;
      if (artifact.deleted && filter?.deleted !== true) continue;
      verified.push({ ...hit, id, artifact });
    }
    return Ok(verified);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //                              VERSIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Records `version` with `source` and `files`, or confirms it is already
   * recorded with exactly those. A recorded version is immutable, its files
   * as much as its source (ADR-067 D12).
   */
  private async recordSnapshot(
    artifactId: string,
    version: string,
    source: string,
    files: Artifact['files']
  ): Promise<Result<void>> {
    const existing = await this.backend.getVersion(artifactId, version);
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      if (
        existing.value.source === source &&
        sameArtifactFiles(existing.value.files, files)
      ) {
        return Ok(undefined);
      }
      return Err(
        validationError(
          `Version "${version}" of artifact "${artifactId}" is already published with other source or files; ` +
            `a published version cannot change — give the new source a new version number.`
        )
      );
    }
    const created = await this.backend.createVersion({
      artifactId,
      version,
      source,
      ...(files !== undefined && { files }),
      published: true,
    });
    return created.ok ? Ok(undefined) : created;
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
   * returned rather than ignored: an index that missed a delete keeps
   * answering with the deleted artefact.
   */
  private async indexed(
    write: 'create' | 'update' | 'delete',
    artifactId: string,
    call: (engine: ISearchEngine) => Promise<Result<void>>
  ): Promise<Result<void>> {
    if (!this.searchEngine) return Ok(undefined);
    let result: Result<void>;
    try {
      result = await call(this.searchEngine);
    } catch (error) {
      result = Err({
        code: ErrorCode.REGISTRY_ERROR,
        message: error instanceof Error ? error.message : String(error),
        cause: error instanceof Error ? error : undefined,
      });
    }
    if (result.ok) return result;
    return Err({
      code: ErrorCode.REGISTRY_ERROR,
      message:
        `The ${write} of artifact "${artifactId}" was committed, but the ` +
        `search index could not follow it: search may answer with the ` +
        `previous state until the host re-indexes the artefact.`,
      cause: result.error,
      details: { committed: true, artifactId },
    });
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

    if (metadata.slug !== undefined) {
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
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
      if (!emailRegex.test(metadata.authorEmail)) {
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
