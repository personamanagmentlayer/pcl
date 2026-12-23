/**
 * Version service — the versions of a registry artifact, over HTTP (ADR-056).
 *
 * A version is the registry's: an immutable snapshot of an artifact's source,
 * recorded when the artifact is published at that version (ADR-059). It is
 * addressed by its artifact and its semantic version, which is also its id in
 * the URL. Nothing is kept here, and nothing here can change or remove a
 * recorded version: a consumer pinning `1.0.0` always receives the same
 * source (OWASP A03, integrity).
 *
 * - Reading is the registry's rule: a published version is public while its
 *   artifact is not deleted; an unpublished record is shown to whoever may
 *   read the artifact. A version the caller may not see answers 404, as a
 *   missing one does.
 * - Adding a version publishes the artifact at that version, through the
 *   registry's `update`: the `update` and `publish` grants (owner, editor).
 * - Yanking withdraws a published version from new installs without
 *   erasing it (ADR-065): the registry's `yank` grant (owner, editor). A
 *   yanked version leaves lists and `latest` unless asked for, and stays
 *   readable at its number.
 */

import type { Version as RegistryVersion } from '../../registry/interfaces.js';
import type { Result } from '../../types/index.js';
import { APIException } from '../middleware/error-handler.js';
import type {
  CreateVersionInput,
  ListVersionsResponse,
  VersionComparison,
  VersionResponse,
  YankVersionInput,
} from '../schemas/version.schema.js';
import {
  artifactNotFound,
  settled,
  type ArtifactService,
} from './artifact.service.js';

export interface VersionService {
  createVersion(
    artifactId: string,
    input: CreateVersionInput,
    userId: string
  ): Promise<VersionResponse>;
  getArtifactVersion(
    artifactId: string,
    version: string,
    viewerId?: string
  ): Promise<VersionResponse>;
  listArtifactVersions(
    artifactId: string,
    viewerId?: string,
    includeYanked?: boolean
  ): Promise<ListVersionsResponse>;
  getLatestVersion(
    artifactId: string,
    publishedOnly?: boolean,
    viewerId?: string
  ): Promise<VersionResponse>;
  yankVersion(
    artifactId: string,
    version: string,
    input: YankVersionInput,
    userId: string
  ): Promise<VersionResponse>;
  unyankVersion(
    artifactId: string,
    version: string,
    userId: string
  ): Promise<VersionResponse>;
}

function parseSemver(version: string): [number, number, number] {
  const [major, minor, patch] = version
    .split('.')
    .map((part) => Number.parseInt(part, 10));
  return [major, minor, patch];
}

function compareVersions(v1: string, v2: string): number {
  const a = parseSemver(v1);
  const b = parseSemver(v2);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Compare version with another and get detailed comparison
 */
export function compareVersionDetails(
  newVersion: string,
  oldVersion: string
): VersionComparison {
  const [newMajor, newMinor, newPatch] = parseSemver(newVersion);
  const [oldMajor, oldMinor, oldPatch] = parseSemver(oldVersion);
  const major = newMajor - oldMajor;
  const minor = newMinor - oldMinor;
  const patch = newPatch - oldPatch;
  return {
    isNewer: compareVersions(newVersion, oldVersion) > 0,
    isMajor: major > 0,
    isMinor: major === 0 && minor > 0,
    isPatch: major === 0 && minor === 0 && patch > 0,
    diff: { major, minor, patch },
  };
}

/**
 * A version as answered. `withFiles: false` for a list: a page of versions
 * would otherwise carry up to 1 MiB of tables per version; a client reads
 * one version to receive its files.
 */
function toVersionResponse(
  version: RegistryVersion,
  withFiles = true
): VersionResponse {
  return {
    id: version.version,
    artifactId: version.artifactId,
    version: version.version,
    source: version.source,
    // A version's files are read with it, by whoever may read the version
    // (ADR-059, ADR-067 D12); no route serves a file alone.
    ...(withFiles &&
      version.files !== undefined && {
        files: version.files.map((file) => ({
          path: file.path,
          text: file.text,
        })),
      }),
    ...(version.changelog !== undefined && { changelog: version.changelog }),
    published: version.published,
    yanked: version.yanked,
    ...(version.yankedAt !== undefined && {
      yankedAt: new Date(version.yankedAt).toISOString(),
    }),
    ...(version.yankReason !== undefined && {
      yankReason: version.yankReason,
    }),
    createdAt: new Date(version.createdAt).toISOString(),
  };
}

const versionNotFound = (message = 'Version not found'): APIException =>
  new APIException(404, 'VERSION_NOT_FOUND', message);

const newestFirst = (a: RegistryVersion, b: RegistryVersion): number =>
  compareVersions(b.version, a.version);

export function createVersionService(
  artifacts: ArtifactService
): VersionService {
  /**
   * The versions the caller may see. An empty list for an artifact the
   * caller may not read is a 404, the same answer as for a missing artifact;
   * a list with entries is the registry's to give (published snapshots stay
   * public while the artifact is not deleted).
   */
  async function visibleVersions(
    artifactId: string,
    viewerId: string | undefined
  ): Promise<RegistryVersion[]> {
    const versions = settled(
      await artifacts.registryFor(viewerId).listVersions(artifactId)
    );
    if (
      versions.length === 0 &&
      (await artifacts.readableArtifact(artifactId, viewerId)) === null
    ) {
      throw artifactNotFound();
    }
    return [...versions].sort(newestFirst);
  }

  /** 404 or a worded 403 before the registry is asked to yank. */
  async function requireYank(artifactId: string, userId: string) {
    const access = await artifacts.readableArtifact(artifactId, userId);
    if (access === null) throw artifactNotFound();
    if (!access.may('yank')) {
      throw new APIException(
        403,
        'FORBIDDEN',
        'You do not have permission to yank versions of this artifact'
      );
    }
  }

  /**
   * A yank's `Result`: the artifact was readable a moment ago, so a
   * `NOT_FOUND` from the registry names the version, never the artifact.
   */
  function versionSettled(result: Result<RegistryVersion>): RegistryVersion {
    if (!result.ok && result.error.code === 'NOT_FOUND') {
      throw versionNotFound();
    }
    return settled(result);
  }

  return {
    async createVersion(artifactId, input, userId) {
      const access = await artifacts.readableArtifact(artifactId, userId);
      if (access === null) throw artifactNotFound();
      if (!access.may('update') || !access.may('publish')) {
        throw new APIException(
          403,
          'FORBIDDEN',
          'You do not have permission to publish versions of this artifact'
        );
      }

      const registry = artifacts.registryFor(userId);
      const existing = settled(await registry.listVersions(artifactId));
      if (existing.some((v) => v.version === input.version)) {
        throw new APIException(
          409,
          'VERSION_EXISTS',
          `Version ${input.version} already exists for this artifact`
        );
      }
      const latest = [...existing].sort(newestFirst)[0];
      if (
        latest !== undefined &&
        !compareVersionDetails(input.version, latest.version).isNewer
      ) {
        throw new APIException(
          400,
          'INVALID_VERSION',
          `Version ${input.version} must be newer than the latest version ${latest.version}`
        );
      }

      // Publishing the artifact at the new version is what records the
      // snapshot; the registry refuses a reused number with other source.
      settled(
        await registry.update(artifactId, {
          metadata: { version: input.version },
          source: input.source,
          // The new version carries exactly the files sent with it: none
          // when none are sent, never the previous version's.
          files: input.files ?? null,
          published: true,
        }),
        () =>
          new APIException(
            409,
            'VERSION_EXISTS',
            `Version ${input.version} already exists for this artifact`
          )
      );
      const recorded = settled(
        await registry.getVersion(artifactId, input.version)
      );
      if (recorded === null) {
        console.error(
          '[registry] a published version was not recorded; refusing to report it'
        );
        throw new APIException(
          500,
          'REGISTRY_ERROR',
          'The registry could not complete the operation'
        );
      }
      return toVersionResponse(recorded);
    },

    async getArtifactVersion(artifactId, versionString, viewerId) {
      if (versionString === 'latest') {
        const latest = (await visibleVersions(artifactId, viewerId)).find(
          (v) => v.published && !v.yanked
        );
        if (latest === undefined) {
          throw versionNotFound('No published versions found');
        }
        return toVersionResponse(latest);
      }
      const version = settled(
        await artifacts
          .registryFor(viewerId)
          .getVersion(artifactId, versionString)
      );
      if (version === null) {
        if ((await artifacts.readableArtifact(artifactId, viewerId)) === null) {
          const any = settled(
            await artifacts.registryFor(viewerId).listVersions(artifactId)
          );
          if (any.length === 0) throw artifactNotFound();
        }
        throw versionNotFound();
      }
      return toVersionResponse(version);
    },

    async listArtifactVersions(artifactId, viewerId, includeYanked = false) {
      const versions = (await visibleVersions(artifactId, viewerId)).filter(
        (v) => includeYanked || !v.yanked
      );
      return {
        versions: versions.map((version) => toVersionResponse(version, false)),
        total: versions.length,
      };
    },

    /**
     * `publishedOnly: false` widens the answer to the unpublished records the
     * registry shows this caller (only an import writes one); for anyone
     * else the registry shows none, so the answer is the latest published.
     */
    async getLatestVersion(artifactId, publishedOnly = true, viewerId) {
      const latest = (await visibleVersions(artifactId, viewerId)).find(
        (v) => !v.yanked && (!publishedOnly || v.published)
      );
      if (latest === undefined) {
        throw versionNotFound(
          publishedOnly ? 'No published versions found' : 'No versions found'
        );
      }
      return toVersionResponse(latest);
    },

    async yankVersion(artifactId, version, input, userId) {
      await requireYank(artifactId, userId);
      return toVersionResponse(
        versionSettled(
          await artifacts
            .registryFor(userId)
            .yank(artifactId, version, input.reason)
        )
      );
    },

    async unyankVersion(artifactId, version, userId) {
      await requireYank(artifactId, userId);
      return toVersionResponse(
        versionSettled(
          await artifacts.registryFor(userId).unyank(artifactId, version)
        )
      );
    },
  };
}
