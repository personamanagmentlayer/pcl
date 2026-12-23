/**
 * Skill Stats CLI Command
 *
 * What the registry records about a published skill: its versions — yanked
 * ones marked — and the counters every backend keeps: downloads (a
 * `pcl skill install` from the registry, a download over HTTP), views and
 * stars. Nothing else is printed: the registry keeps no ratings, reviews,
 * active users or quality tiers, so none is shown.
 */

import {
  ArtifactType,
  type Artifact,
  type Version,
} from '../../../registry/interfaces.js';
import type { RegistryManager } from '../../../registry/manager.js';
import { openRegistryOrExit } from '../../config/registry.js';
import {
  formatError,
  formatOutput,
  type CliOutputFormat,
} from '../../utils/output.js';

export interface SkillStatsOptions {
  backend?: string;
  format?: CliOutputFormat;
}

/**
 * The skill artefacts `name` designates: the one scoped name
 * (`@org/package/skill`, a skill's slug), or — for a bare name — every
 * published scope's skill of that name, since two organisations may each
 * publish one.
 */
async function skillArtifacts(
  registry: RegistryManager,
  name: string
): Promise<Artifact[]> {
  if (name.startsWith('@')) {
    const read = await registry.readBySlug(name);
    if (!read.ok) failWith(name, read.error.message);
    return read.value !== null && read.value.type === ArtifactType.SKILL
      ? [read.value]
      : [];
  }
  // An exact name over every skill the caller may read, drafts included —
  // not a ranked search, which matches words and covers published ones only.
  const matches: Artifact[] = [];
  for (let offset = 0; ; offset += LOOKUP_LIMIT) {
    const page = await registry.find({
      filter: { type: ArtifactType.SKILL, deleted: false },
      pagination: { limit: LOOKUP_LIMIT, offset },
    });
    if (!page.ok) failWith(name, page.error.message);
    for (const artifact of page.value) {
      if (
        artifact.metadata.name === name ||
        artifact.metadata.name.endsWith(`/${name}`)
      ) {
        matches.push(artifact);
      }
    }
    if (page.value.length < LOOKUP_LIMIT) break;
  }
  return matches.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function failWith(name: string, reason: string): never {
  console.error(formatError(`Cannot read stats for ${name}`));
  console.error(reason);
  process.exit(1);
}

/** Artefacts read per page while looking a name up. */
const LOOKUP_LIMIT = 200;

interface SkillStats {
  id: string;
  name: string;
  version: string;
  author: string | null;
  published: boolean;
  downloads: number;
  views: number;
  stars: number;
  lastAccessed: string | null;
  createdAt: string;
  updatedAt: string;
  versions: {
    version: string;
    createdAt: string;
    published: boolean;
    yanked: boolean;
  }[];
}

function statsOf(artifact: Artifact, versions: readonly Version[]): SkillStats {
  return {
    id: artifact.id,
    name: artifact.metadata.name,
    version: artifact.metadata.version,
    author: artifact.metadata.author ?? null,
    published: artifact.published,
    downloads: artifact.stats.downloads,
    views: artifact.stats.views,
    stars: artifact.stats.stars,
    lastAccessed: artifact.stats.lastAccessed
      ? new Date(artifact.stats.lastAccessed).toISOString()
      : null,
    createdAt: new Date(artifact.createdAt).toISOString(),
    updatedAt: new Date(artifact.updatedAt).toISOString(),
    versions: versions.map((version) => ({
      version: version.version,
      createdAt: new Date(version.createdAt).toISOString(),
      published: version.published,
      yanked: version.yanked,
    })),
  };
}

function printStats(stats: SkillStats): void {
  console.log(`\n${stats.name}  (${stats.id})`);
  console.log(`  Head version:   ${stats.version}`);
  if (stats.author) console.log(`  Author:         ${stats.author}`);
  console.log(`  Published:      ${stats.published ? 'yes' : 'no'}`);
  console.log(`  Downloads:      ${stats.downloads}`);
  console.log(`  Views:          ${stats.views}`);
  console.log(`  Stars:          ${stats.stars}`);
  console.log(`  Last accessed:  ${stats.lastAccessed ?? 'never'}`);
  console.log(`  Created:        ${stats.createdAt}`);
  console.log(`  Updated:        ${stats.updatedAt}`);
  const yanked = stats.versions.filter((version) => version.yanked).length;
  console.log(
    `  Versions:       ${stats.versions.length}${yanked > 0 ? ` (${yanked} yanked)` : ''}`
  );
  for (const version of stats.versions) {
    const marks = [
      version.published ? 'published' : 'unpublished',
      ...(version.yanked ? ['yanked'] : []),
    ];
    console.log(
      `    ${version.version}  ${version.createdAt}  ${marks.join(', ')}`
    );
  }
}

/**
 * The registry's figures for every skill artefact named `name`.
 *
 * Examples:
 *   pcl skill stats my-skill
 *   pcl skill stats my-skill --format json
 */
export async function skillStatsCommand(
  name: string,
  options: SkillStatsOptions = {}
): Promise<void> {
  const registry = await openRegistryOrExit(
    options.backend,
    'read skill stats'
  );

  const artifacts = await skillArtifacts(registry, name);
  if (artifacts.length === 0) {
    console.error(formatError(`No skill named "${name}" in the registry`));
    console.error(
      `Publish it with: pcl skill publish <file> --package @org/package, or look with: pcl skill search ${name}`
    );
    process.exit(1);
  }

  const stats: SkillStats[] = [];
  for (const artifact of artifacts) {
    const versions = await registry.listVersions(artifact.id);
    if (!versions.ok) {
      console.error(formatError(`Cannot list the versions of ${artifact.id}`));
      console.error(versions.error.message);
      process.exit(1);
    }
    stats.push(statsOf(artifact, versions.value));
  }

  if (options.format === 'json' || options.format === 'yaml') {
    console.log(formatOutput(stats, options.format));
    return;
  }
  for (const entry of stats) printStats(entry);
}
