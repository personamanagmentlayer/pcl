/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The configured registry as a version source
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl install` resolved every dependency to the string `'1.0.0'` and wrote a
 * two-line `package.json` into `pcl_modules/<name>/`, then printed
 * `✓ name@1.0.0` in green. Nothing was looked up and nothing was downloaded.
 *
 * There is no remote registry client in this repository, but there **is** a
 * registry: the backend the CLI is configured against, which `pcl registry`
 * reads and writes. This adapts it to the resolver's `VersionSource` port, so
 * install resolves against what is actually published and refuses when a
 * dependency is not there.
 *
 * @packageDocumentation
 * @module @pcl/cli/registry-version-source
 */

import type { VersionSource } from '../build/dependency-resolver.js';
import type { Artifact, IRegistry } from '../registry/interfaces.js';

/** Every artifact published under `name`, whatever its type. */
async function artifactsNamed(
  registry: IRegistry,
  name: string
): Promise<readonly Artifact[]> {
  const found = await registry.find({
    pagination: { offset: 0, limit: 500 },
  });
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

/**
 * A `VersionSource` backed by `registry`.
 *
 * `manifestOf` is deliberately absent: a PCL artifact carries source and
 * metadata, not a dependency manifest, so transitive resolution has nothing to
 * read. Omitting the method makes the resolver say so when verbose rather than
 * report an empty dependency set as a checked result.
 */
export function registryVersionSource(registry: IRegistry): VersionSource {
  return {
    async versions(name: string): Promise<readonly string[]> {
      const artifacts = await artifactsNamed(registry, name);
      return artifacts.map((artifact) => artifact.metadata.version);
    },
  };
}

/**
 * The artifact published as `name@version`, or null.
 *
 * Used by install to write the real source rather than a stub.
 */
export async function publishedArtifact(
  registry: IRegistry,
  name: string,
  version: string
): Promise<Artifact | null> {
  const artifacts = await artifactsNamed(registry, name);
  return (
    artifacts.find((artifact) => artifact.metadata.version === version) ?? null
  );
}
