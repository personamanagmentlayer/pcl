/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The configured registry as a version source
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Adapts the registry the CLI is configured against to the resolver's
 * `VersionSource` port, so `pcl install` resolves against what is actually
 * published and refuses when a dependency is not there.
 *
 * A version is installable when it is **published**: recorded as an immutable
 * snapshot by `RegistryManager.publish`, whose source is what gets installed —
 * not the artefact's current head, which may have moved on. A deleted
 * artefact offers nothing. A draft (an unpublished head) is offered only when
 * the install policy says so (ADR-062), and is marked as one.
 *
 * A yanked version (ADR-065) is never resolved: no range lands on it. It is
 * offered only to install what a lock file already pins.
 *
 * @packageDocumentation
 * @module @pcl/cli/registry-version-source
 */

import type { VersionSource } from '../build/dependency-resolver.js';
import type { Artifact, IRegistry } from '../registry/interfaces.js';

export interface SourceOptions {
  /** Offer unpublished heads too (dev, or `--allow-unpublished`). */
  readonly includeUnpublished?: boolean;
  /**
   * Offer yanked versions too: only to install a version a lock file pins
   * (ADR-065), never to resolve a range.
   */
  readonly includeYanked?: boolean;
}

/** One installable version of `name`. `artifact.published` is false for a draft. */
interface Candidate {
  readonly version: string;
  readonly artifact: Artifact;
}

/** A version withdrawn from new installs, and why (ADR-065). */
export interface YankedVersion {
  readonly version: string;
  readonly reason?: string;
}

/** Every live artefact registered under `name` (its name or slug). */
async function artifactsNamed(
  registry: IRegistry,
  name: string
): Promise<readonly Artifact[]> {
  const found = await registry.find({ filter: { deleted: false } });
  if (!found.ok) {
    throw new Error(
      `Could not read the registry while resolving "${name}": ${found.error.message}`
    );
  }
  const target = name.toLowerCase();
  return found.value.filter(
    (artifact) =>
      artifact.metadata.name.toLowerCase() === target ||
      artifact.metadata.slug?.toLowerCase() === target
  );
}

async function candidates(
  registry: IRegistry,
  name: string,
  options: SourceOptions
): Promise<{
  installable: Candidate[];
  drafts: Candidate[];
  yanked: YankedVersion[];
}> {
  const installable: Candidate[] = [];
  const drafts: Candidate[] = [];
  const yanked: YankedVersion[] = [];

  for (const artifact of await artifactsNamed(registry, name)) {
    const recorded = await registry.listVersions(artifact.id);
    if (!recorded.ok) {
      throw new Error(
        `Could not read the versions of "${name}": ${recorded.error.message}`
      );
    }
    const published = recorded.value.filter((version) => version.published);
    for (const version of published) {
      if (version.yanked) {
        yanked.push({
          version: version.version,
          ...(version.yankReason !== undefined && {
            reason: version.yankReason,
          }),
        });
        if (!options.includeYanked) continue;
      }
      // The version's own files, never the head's: a file belongs to the
      // version that carries it (ADR-067 D12).
      const { files: _headFiles, ...head } = artifact;
      installable.push({
        version: version.version,
        artifact: {
          ...head,
          source: version.source,
          ...(version.files !== undefined && { files: version.files }),
          metadata: { ...artifact.metadata, version: version.version },
          published: true,
        },
      });
    }

    // Every published snapshot counts here, yanked ones too: a yanked head
    // must not come back as a head published before versions were recorded.
    const head = artifact.metadata.version;
    if (published.some((version) => version.version === head)) continue;
    // A head flagged published with no snapshot was published before
    // versions were recorded; it is installable as it stands.
    if (artifact.published) {
      installable.push({ version: head, artifact });
    } else {
      drafts.push({ version: head, artifact });
    }
  }

  return options.includeUnpublished
    ? { installable: [...installable, ...drafts], drafts, yanked }
    : { installable, drafts, yanked };
}

/**
 * A `VersionSource` backed by `registry`.
 *
 * `manifestOf` is deliberately absent: a PCL artifact carries source and
 * metadata, not a dependency manifest, so transitive resolution has nothing to
 * read.
 */
export function registryVersionSource(
  registry: IRegistry,
  options: SourceOptions = {}
): VersionSource {
  return {
    async versions(name: string): Promise<readonly string[]> {
      const { installable } = await candidates(registry, name, options);
      return [...new Set(installable.map((candidate) => candidate.version))];
    },
  };
}

/**
 * The versions of `name` that exist only as drafts — what a refused install
 * names, so its author is told to publish rather than that nothing exists.
 */
export async function draftVersions(
  registry: IRegistry,
  name: string
): Promise<readonly string[]> {
  const { drafts } = await candidates(registry, name, {});
  return drafts.map((candidate) => candidate.version);
}

/**
 * The yanked versions of `name`, with their reasons — what a refused install
 * names, so its author is told why rather than that nothing matched.
 */
export async function yankedVersions(
  registry: IRegistry,
  name: string
): Promise<readonly YankedVersion[]> {
  const { yanked } = await candidates(registry, name, {});
  return yanked;
}

/**
 * The artefact to install as `name@version`, with that version's recorded
 * source, or null. Its `published` flag is false when it is a draft.
 */
export async function publishedArtifact(
  registry: IRegistry,
  name: string,
  version: string,
  options: SourceOptions = {}
): Promise<Artifact | null> {
  const { installable } = await candidates(registry, name, options);
  return (
    installable.find((candidate) => candidate.version === version)?.artifact ??
    null
  );
}
