/**
 * Artifact service — the HTTP surface of the registry the CLI uses (ADR-056).
 *
 * It keeps no artifact state. Every operation runs on a view of the server's
 * `RegistryManager` acting for the caller (`withPrincipal`), so the registry
 * itself enforces the access list (ADR-059) exactly as it does for the CLI.
 * The service reads the same rule (`allows`, `isReadableBy`) only to word its
 * answers; it never grants what the registry would refuse.
 *
 * Status codes, object by object (ADR-056 D5):
 *
 * - an object the caller may not **read** — missing, deleted, or unpublished
 *   with no role for the caller — is 404 `ARTIFACT_NOT_FOUND`, whatever the
 *   operation: a 403 would confirm that an unpublished artifact with that id
 *   exists (CWE-204);
 * - an object the caller may read but not act on — a published artifact of
 *   someone else, or one where the caller is only a viewer — is 403
 *   `FORBIDDEN`: its existence is already visible to that caller, so the 403
 *   discloses nothing a GET would not.
 */

import { randomUUID } from 'node:crypto';
import { allows, isReadableBy, roleOf } from '../../registry/access.js';
import type {
  Artifact,
  ArtifactMetadata as RegistryArtifactMetadata,
  ArtifactType as RegistryArtifactType,
  Principal,
  QueryFilter,
  QuerySort,
  RegistryAction,
} from '../../registry/interfaces.js';
import type { RegistryManager } from '../../registry/manager.js';
import type { PCLError, Result } from '../../types/index.js';
import { APIException } from '../middleware/error-handler.js';
import type {
  ArtifactMetadata,
  ArtifactResponse,
  CreateArtifactInput,
  ListArtifactsQuery,
  ListArtifactsResponse,
  UpdateArtifactInput,
} from '../schemas/artifact.schema.js';

/**
 * How many artifacts a list filtered by tag or text may scan.
 *
 * Tag matching is case-insensitive and text matching is a substring, which no
 * backend query expresses; those two filters therefore run here, over the
 * artifacts the other filters selected. A selection larger than this is
 * refused (400 `QUERY_TOO_BROAD`) rather than silently truncated.
 */
export const LIST_SCAN_LIMIT = 5000;

/** Who is asking: a user id, or nobody. */
type Viewer = string | undefined;

/** What the version and search surfaces need to know about one artifact. */
export interface ArtifactAccessView {
  readonly artifact: Artifact;
  /** Whether the viewer may perform `action` on it. */
  may(action: RegistryAction): boolean;
  /** Whether the viewer holds any role (owner, editor, viewer) on it. */
  readonly hasRole: boolean;
}

export interface ArtifactService {
  createArtifact(
    input: CreateArtifactInput,
    userId: string,
    username: string
  ): Promise<ArtifactResponse>;
  getArtifactById(id: string, viewerId?: string): Promise<ArtifactResponse>;
  updateArtifact(
    id: string,
    input: UpdateArtifactInput,
    userId: string
  ): Promise<ArtifactResponse>;
  deleteArtifact(id: string, userId: string): Promise<void>;
  listArtifacts(
    query: ListArtifactsQuery,
    viewerId?: string
  ): Promise<ListArtifactsResponse>;
  starArtifact(
    id: string,
    userId: string
  ): Promise<{ starred: boolean; totalStars: number }>;
  unstarArtifact(
    id: string,
    userId: string
  ): Promise<{ starred: boolean; totalStars: number }>;
  trackDownload(id: string, viewerId?: string): Promise<void>;
  /**
   * The artifact and what the viewer may do to it, without side effect, or
   * null when the viewer may not read it.
   */
  readableArtifact(
    id: string,
    viewerId: Viewer
  ): Promise<ArtifactAccessView | null>;
  /** The registry acting for this viewer (anonymous when undefined). */
  registryFor(viewerId: Viewer): RegistryManager;
}

export const artifactNotFound = (): APIException =>
  new APIException(404, 'ARTIFACT_NOT_FOUND', 'Artifact not found');

/**
 * A registry failure as an HTTP error, with a fixed sentence: the registry's
 * own message can name a backend, a path, a query or a principal id, which a
 * remote caller has no use for. The code and message are logged server-side.
 *
 * `FORBIDDEN` reaches here only when the registry refused what the service's
 * own reading of the rule let through — the two disagree, and the registry
 * wins.
 */
export function registryFailure(
  error: PCLError,
  onDuplicate: () => APIException = () =>
    new APIException(
      409,
      'CONFLICT',
      'The registry already holds a different artifact or version under this name'
    )
): APIException {
  switch (error.code) {
    case 'DUPLICATE':
      return onDuplicate();
    case 'VALIDATION_ERROR':
      // The registry's validation messages name only the caller's own input.
      return new APIException(400, 'VALIDATION_ERROR', error.message);
    case 'NOT_FOUND':
      return artifactNotFound();
    case 'FORBIDDEN':
      return new APIException(
        403,
        'FORBIDDEN',
        'You do not have permission to do this to this artifact'
      );
    case 'SEARCH_INDEX_NOT_BUILT':
      // An operator's task (`pcl registry reindex`), not the caller's: the
      // remedy is logged here, the caller is told the service is unavailable.
      // The registry's own sentence says which of the two causes it is; it
      // names no artefact, so it may be logged. A signal, no alert: nothing
      // in this repository consumes it.
      console.error(
        `[registry] SEARCH_INDEX_NOT_BUILT: the search index was never built, or fell out of step after a write it could not apply; run pcl registry reindex. Registry: ${error.message.slice(0, 500)}`
      );
      return new APIException(
        503,
        'SEARCH_INDEX_NOT_BUILT',
        'Search is not available yet: its index has not been built'
      );
    default:
      console.error(
        `[registry] ${String(error.code)}: ${error.message.slice(0, 500)}`
      );
      return new APIException(
        500,
        'REGISTRY_ERROR',
        'The registry could not complete the operation'
      );
  }
}

/** The value of a registry `Result`, or the HTTP error it maps to. */
export function settled<T>(
  result: Result<T>,
  onDuplicate?: () => APIException
): T {
  if (!result.ok) throw registryFailure(result.error, onDuplicate);
  return result.value;
}

const slugTaken = (): APIException =>
  new APIException(
    409,
    'SLUG_TAKEN',
    'An artifact with this slug already exists'
  );

const versionTaken = (): APIException =>
  new APIException(
    409,
    'VERSION_EXISTS',
    'This version was already published with other source; version numbers are not reused'
  );

/**
 * Generate slug from name
 */
function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s-]/g, '')
    .replaceAll(/\s+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^-|-$/g, '')
    .substring(0, 100)
    .replace(/-$/, '');
}

/**
 * The response shape of a registry artifact. `withFiles: false` for a list:
 * a page would otherwise carry up to 1 MiB of tables per artifact; a client
 * reads one artifact to receive its files.
 */
export function toArtifactResponse(
  artifact: Artifact,
  withFiles = true
): ArtifactResponse {
  const m = artifact.metadata;
  const metadata: ArtifactMetadata = {
    name: m.name,
    description: m.description ?? '',
    version: m.version,
    tags: [...m.tags],
    ...(m.slug !== undefined && { slug: m.slug }),
    ...(m.license !== undefined && { license: m.license }),
    ...(m.repository !== undefined && { repository: m.repository }),
    ...(m.homepage !== undefined && { homepage: m.homepage }),
    ...(m.keywords !== undefined && { keywords: [...m.keywords] }),
  };
  return {
    id: artifact.id,
    type: artifact.type,
    metadata,
    source: artifact.source,
    // A file is read with the artifact that carries it, under its access
    // list (ADR-059, ADR-067 D12): no route serves one on its own.
    ...(withFiles &&
      artifact.files !== undefined && {
        files: artifact.files.map((file) => ({
          path: file.path,
          text: file.text,
        })),
      }),
    stats: {
      downloads: artifact.stats.downloads,
      stars: artifact.stats.stars,
      views: artifact.stats.views,
    },
    published: artifact.published,
    // The owner on the access list is the identity; `metadata.author` is a
    // display label any CLI publisher writes, never read for authorization.
    authorId: artifact.access?.owner ?? '',
    authorUsername: m.author ?? '',
    createdAt: new Date(artifact.createdAt).toISOString(),
    updatedAt: new Date(artifact.updatedAt).toISOString(),
  };
}

/** The HTTP metadata patch as a registry patch, absent keys left absent. */
function metadataPatch(
  patch: Partial<ArtifactMetadata>
): Partial<RegistryArtifactMetadata> {
  const out: Partial<RegistryArtifactMetadata> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}

const SORTS: Record<ListArtifactsQuery['sort'], QuerySort> = {
  'createdAt:asc': { field: 'createdAt', order: 'asc' },
  'createdAt:desc': { field: 'createdAt', order: 'desc' },
  'downloads:asc': { field: 'downloads', order: 'asc' },
  'downloads:desc': { field: 'downloads', order: 'desc' },
  'stars:asc': { field: 'stars', order: 'asc' },
  'stars:desc': { field: 'stars', order: 'desc' },
};

/**
 * The artifact service of one server, over `registry`. Only views of it
 * (`withPrincipal`) are ever operated on: the principal `registry` itself was
 * built with never acts here.
 */
export function createArtifactService(
  registry: RegistryManager
): ArtifactService {
  /**
   * The principal of an anonymous caller: an id minted for this service and
   * never stored, so it can be no artifact's owner, editor or viewer — it
   * reads exactly the published set, and nothing a real principal named
   * "anonymous" could have been granted.
   */
  const anonymous: Principal = { id: `anonymous:${randomUUID()}` };

  const principalOf = (viewer: Viewer): Principal =>
    viewer === undefined ? anonymous : { id: viewer };

  const registryFor = (viewer: Viewer): RegistryManager =>
    registry.withPrincipal(principalOf(viewer));

  /** The artifact if `viewer` may read it, never once deleted; else null. */
  async function readable(
    id: string,
    viewer: Viewer
  ): Promise<Artifact | null> {
    const artifact = settled(await registryFor(viewer).read(id));
    if (artifact === null || artifact.deleted) return null;
    return artifact;
  }

  async function findReadable(id: string, viewer: Viewer): Promise<Artifact> {
    const artifact = await readable(id, viewer);
    if (artifact === null) throw artifactNotFound();
    return artifact;
  }

  /**
   * 404 or a worded 403 before the registry is asked to act; the registry
   * still decides, with the same rule.
   */
  async function requireGrant(
    id: string,
    userId: string,
    actions: readonly RegistryAction[],
    refusal: string
  ): Promise<Artifact> {
    const artifact = await findReadable(id, userId);
    if (!actions.every((action) => allows({ id: userId }, action, artifact))) {
      throw new APIException(403, 'FORBIDDEN', refusal);
    }
    return artifact;
  }

  return {
    registryFor,

    async createArtifact(input, userId, username) {
      const slug = input.metadata.slug || generateSlug(input.metadata.name);
      const created = settled(
        await registryFor(userId).create({
          type: input.type as RegistryArtifactType,
          metadata: {
            ...metadataPatch(input.metadata),
            name: input.metadata.name,
            version: input.metadata.version,
            tags: input.metadata.tags,
            slug,
            author: username,
          },
          source: input.source,
          ...(input.files !== undefined && { files: input.files }),
          stats: { downloads: 0, stars: 0, views: 0 },
          published: input.published,
          deleted: false,
          access: { owner: userId, editors: [], viewers: [] },
        }),
        slugTaken
      );
      return toArtifactResponse(created);
    },

    async getArtifactById(id, viewerId) {
      const artifact = await findReadable(id, viewerId);
      const stats = settled(
        await registryFor(viewerId).recordAccess(artifact.id, 'view')
      );
      return toArtifactResponse({ ...artifact, stats });
    },

    async updateArtifact(id, input, userId) {
      await requireGrant(
        id,
        userId,
        input.published !== undefined ? ['update', 'publish'] : ['update'],
        'You do not have permission to update this artifact'
      );
      const updated = settled(
        await registryFor(userId).update(id, {
          ...(input.metadata !== undefined && {
            metadata: metadataPatch(input.metadata),
          }),
          ...(input.source !== undefined && { source: input.source }),
          ...(input.files !== undefined && { files: input.files }),
          ...(input.published !== undefined && { published: input.published }),
        }),
        input.metadata?.version !== undefined ? versionTaken : slugTaken
      );
      return toArtifactResponse(updated);
    },

    async deleteArtifact(id, userId) {
      await requireGrant(
        id,
        userId,
        ['purge'],
        'You do not have permission to delete this artifact'
      );
      // A hard delete, as this route always did: the artifact, its source and
      // its versions are erased (RGPD art. 17), not merely hidden.
      if (!settled(await registryFor(userId).purge(id))) {
        throw artifactNotFound();
      }
    },

    async listArtifacts(query, viewerId) {
      // The registry narrows every query to what the acting principal may
      // read (`readableBy`, ADR-059): for the anonymous principal, the
      // published set.
      const filter: QueryFilter = {
        deleted: false,
        ...(query.type !== undefined && {
          type: query.type as RegistryArtifactType,
        }),
        ...(query.author !== undefined && { author: query.author }),
        ...(query.published !== undefined && { published: query.published }),
        // A yanked head leaves the listing unless asked for (ADR-065),
        // decided by the backend before pagination.
        ...(query.includeYanked !== true && { yanked: false }),
      };
      const view = registryFor(viewerId);
      const sort = SORTS[query.sort];
      const { limit, offset } = query;
      const inMemory = query.tags !== undefined || query.search !== undefined;

      let page: Artifact[];
      let total: number;
      if (!inMemory) {
        page = settled(
          await view.find({ filter, sort, pagination: { offset, limit } })
        );
        total = settled(await view.count({ filter }));
      } else {
        const scanned = settled(
          await view.find({
            filter,
            sort,
            pagination: { offset: 0, limit: LIST_SCAN_LIMIT + 1 },
          })
        );
        if (scanned.length > LIST_SCAN_LIMIT) {
          throw new APIException(
            400,
            'QUERY_TOO_BROAD',
            `Filtering by tags or text is limited to ${LIST_SCAN_LIMIT} artifacts; narrow the query with type, author or published`
          );
        }
        const matched = scanned.filter((a) => matches(a, query));
        total = matched.length;
        page = matched.slice(offset, offset + limit);
      }

      // Fail closed: a backend that ignored `readableBy` would otherwise hand
      // a stranger an unpublished artifact here.
      const principal = principalOf(viewerId).id;
      if (
        page.some(
          (artifact) => artifact.deleted || !isReadableBy(artifact, principal)
        )
      ) {
        console.error(
          '[registry] the backend returned an artifact its filter excludes; refusing the list'
        );
        throw new APIException(
          500,
          'REGISTRY_ERROR',
          'The registry could not complete the operation'
        );
      }

      return {
        artifacts: page.map((artifact) => toArtifactResponse(artifact, false)),
        pagination: {
          total,
          offset,
          limit,
          hasMore: offset + page.length < total,
        },
      };
    },

    async starArtifact(id, userId) {
      await findReadable(id, userId);
      const star = settled(await registryFor(userId).star(id));
      return { starred: star.starred, totalStars: star.total };
    },

    async unstarArtifact(id, userId) {
      await findReadable(id, userId);
      const star = settled(await registryFor(userId).unstar(id));
      return { starred: star.starred, totalStars: star.total };
    },

    async trackDownload(id, viewerId) {
      await findReadable(id, viewerId);
      settled(await registryFor(viewerId).recordAccess(id, 'download'));
    },

    async readableArtifact(id, viewerId) {
      const artifact = await readable(id, viewerId);
      if (artifact === null) return null;
      return {
        artifact,
        hasRole:
          viewerId !== undefined && roleOf(artifact.access, viewerId) !== null,
        may: (action) =>
          viewerId !== undefined && allows({ id: viewerId }, action, artifact),
      };
    },
  };
}

/** The tag (any, case-insensitive) and text filters of a list query. */
function matches(artifact: Artifact, query: ListArtifactsQuery): boolean {
  const m = artifact.metadata;
  if (query.tags !== undefined) {
    const wanted = query.tags
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);
    const has = m.tags.map((t) => t.toLowerCase());
    if (!wanted.some((tag) => has.includes(tag))) return false;
  }
  if (query.search !== undefined) {
    const needle = query.search.toLowerCase();
    const haystack = [m.name, m.description ?? '', ...m.tags];
    if (!haystack.some((text) => text.toLowerCase().includes(needle))) {
      return false;
    }
  }
  return true;
}
