/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Create Command
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync } from 'fs';
import {
  validatePackage,
  type PCLPackage,
} from '../../../build/package-format';
import { findProjectManifest } from '../../config/project-root';
import { notAnEntryPoint } from '../../entry-points';
import {
  manifestProblems,
  normalizeManifest,
} from '../../../registry/manifest';
import { dirname, resolve } from 'path';
import { checkSource } from '../../../loader/checked-source';
import { createRegistry } from '../../config/registry';
import { formatSuccess, formatError, formatWarning } from '../../utils/output';
import { formatArtifactDetails } from '../../utils/output';
import { ArtifactType, type Artifact } from '../../../registry/interfaces';
import type * as AST from '../../../ast';
import { skillProseNames } from '../../../ast';
import {
  ErrorCode,
  PERSONA_META_PUBLISHED_KEYS,
  REGISTRY_METADATA_KEYS,
} from '../../../types';
import { readPersonaMeta } from '../../../compose/persona-meta';
import { primaryDeclaration } from '../../utils/primary-declaration';
import { readSourceText } from '../../../loader/project-file';
import { textSourcesFor } from '../../../loader/text-source';
import type { TextSourceResolver } from '../../../semantic';
import { tableFilesToPublish } from '../../table-files';

export interface CreateOptions {
  backend?: string;
  publish?: boolean;
  dryRun?: boolean;
  force?: boolean;
}

/**
 * Create an artifact from a PCL file — or record a new version of the
 * artifact already registered under the file's slug.
 *
 * The file is judged as `pcl check` judges it, through the same check the
 * session's `registry add` uses (`checkSource`): this command used to stop at
 * the parser and published files `pcl check` refuses.
 *
 * Progress goes to stderr; the artifact, or the dry run's metadata, to stdout.
 */
export async function createCommand(
  filePath: string,
  options: CreateOptions = {}
): Promise<void> {
  const { backend, publish = false, dryRun = false, force = false } = options;

  try {
    const absolutePath = resolve(filePath);
    if (!existsSync(absolutePath)) {
      console.error(formatError(`File not found: ${filePath}`));
      process.exit(1);
    }

    // Any format PCL reads (`.pcl`, `.yaml`, `.yml`, `.json`, `.md`), through
    // the format-detecting front end `pcl check` uses.
    console.error(`Reading persona file: ${filePath}`);
    const source = readSourceText(absolutePath);

    // Its pinned tables are read from its project, by the loader's reader;
    // a text (`const … from`) is refused as before: the registry carries
    // tables, never prose an installed package would send to a model unread.
    const projectFiles = textSourcesFor(absolutePath).resolver;
    const tablesOnly: TextSourceResolver = {
      resolve(specifier, as = 'text') {
        if (as === 'table') return projectFiles.resolve(specifier, 'table');
        return {
          ok: false,
          code: ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED,
          message: `"${specifier}" is a text of the project, and a published artifact carries no text file`,
          suggestion:
            'Write the text inline in the file you publish: the registry carries pinned tables only (ADR-066 D2, ADR-067 D12)',
        };
      },
    };
    const checked = checkSource(
      source,
      absolutePath,
      dirname(absolutePath),
      tablesOnly
    );
    if (!checked.ok) {
      console.error(
        formatError(
          checked.stage === 'parse'
            ? 'Failed to parse persona file'
            : 'The persona file does not pass pcl check'
        )
      );
      console.error(checked.diagnostics.join('\n'));
      process.exit(1);
    }

    const metadata = extractMetadata(checked.parsed, filePath);

    // A project that says what its package exposes publishes only that
    // (ADR-078 D5); its manifest must be valid to be read at all.
    const manifestPath = findProjectManifest(dirname(absolutePath));
    const project =
      manifestPath === null ? null : readProjectPackage(manifestPath);
    if (project !== null && !project.ok) {
      console.error(formatError(project.message));
      process.exit(1);
    }
    if (project !== null) {
      const refusal = entryPointRefusal(
        project.pkg,
        dirname(manifestPath!),
        absolutePath,
        primaryDeclaration(checked.parsed),
        metadata.name
      );
      if (refusal !== null) {
        console.error(formatError(refusal));
        process.exit(1);
      }
    }

    // What the published version needs (ADR-077 D1): the project's
    // dependencies and peers, frozen with the version when it is published.
    // A file outside any project needs nothing.
    const manifest =
      project === null
        ? undefined
        : normalizeManifest({
            ...(project.pkg.dependencies !== undefined && {
              dependencies: project.pkg.dependencies,
            }),
            ...(project.pkg.peerDependencies !== undefined && {
              peerDependencies: project.pkg.peerDependencies,
            }),
          });
    const manifestRefusal = manifestProblems(manifest ?? {}, metadata.name);
    if (manifestRefusal.length > 0) {
      console.error(
        formatError(
          `The project's dependencies cannot be published:\n  - ${manifestRefusal.join('\n  - ')}`
        )
      );
      process.exit(1);
    }

    // Each table the file pins goes with it (ADR-067 D12), read by the same
    // reader the check used, and checked against its pin. A table that cannot
    // be carried refuses the publication: an artifact installed without it
    // could not load.
    const tables = tableFilesToPublish(checked.parsed, tablesOnly);
    if (!tables.ok) {
      console.error(formatError(tables.message));
      process.exit(1);
    }
    const files = tables.files;

    if (dryRun) {
      console.error(
        formatWarning('Dry run mode - artifact will not be created')
      );
      console.log(JSON.stringify(metadata, null, 2));
      return;
    }

    console.error(
      `Connecting to registry (backend: ${backend || 'default'})...`
    );
    const registry = await createRegistry(backend);

    const fields = {
      name: metadata.name,
      version: metadata.version,
      description: metadata.description,
      tags: metadata.tags || [],
      author: metadata.author,
      authorEmail: metadata.authorEmail,
      organization: metadata.organization,
      license: metadata.license,
      skills: metadata.skills,
      slug: metadata.slug,
    };

    let existing: Artifact | undefined;
    if (metadata.slug) {
      const live = await registry.find({ filter: { deleted: false } });
      if (!live.ok) {
        console.error(formatError('Failed to read the registry'));
        console.error(live.error.message);
        process.exit(1);
      }
      existing = live.value.find((a) => a.metadata.slug === metadata.slug);
    }

    let artifact: Artifact;
    if (existing === undefined) {
      console.error(`Creating ${metadata.type} artifact: ${metadata.name}...`);
      const created = await registry.create({
        type: metadata.type,
        source,
        ...(files.length > 0 && { files }),
        ...(manifest !== undefined && { manifest }),
        metadata: fields,
        stats: { downloads: 0, stars: 0, views: 0 },
        published: publish,
        deleted: false,
      });
      if (!created.ok) {
        console.error(formatError('Failed to create artifact'));
        console.error(created.error.message);
        process.exit(1);
      }
      artifact = created.value;
      console.error(formatSuccess(`Created artifact: ${artifact.id}`));
    } else {
      const refusal = updateRefusal(existing, metadata.version, source, {
        publish,
        force,
      });
      if (refusal !== null) {
        console.error(formatError(refusal));
        process.exit(1);
      }
      const newVersion = existing.metadata.version !== metadata.version;
      console.error(
        newVersion
          ? `Recording ${metadata.name} ${metadata.version} (was ${existing.metadata.version})...`
          : formatWarning(
              `Overwriting the draft ${metadata.name} ${metadata.version}`
            )
      );
      const updated = await registry.update(existing.id, {
        type: metadata.type,
        source,
        // The head's files are the ones this source pins, or none.
        files: files.length > 0 ? files : null,
        // Likewise the head's manifest: the project's, or none.
        manifest: manifest ?? null,
        metadata: fields,
        ...(publish ? { published: true } : {}),
      });
      if (!updated.ok) {
        console.error(formatError('Failed to update artifact'));
        console.error(updated.error.message);
        process.exit(1);
      }
      artifact = updated.value;
    }

    if (publish) {
      // Idempotent for what `create`/`update` already published; the call
      // that records the snapshot when it was not.
      const published = await registry.publish(
        artifact.id,
        artifact.metadata.version
      );
      if (!published.ok) {
        console.error(formatError('Failed to publish artifact'));
        console.error(published.error.message);
        process.exit(1);
      }
      // What is displayed is read back, so "Published" says what is stored.
      const reread = await registry.read(artifact.id);
      if (!reread.ok || reread.value === null) {
        console.error(
          formatError('The artifact was published but could not be read back')
        );
        process.exit(1);
      }
      artifact = reread.value;
      console.error(formatSuccess('Artifact published successfully'));
    }

    console.log(formatArtifactDetails(artifact));
  } catch (error) {
    console.error(
      formatError(
        `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}

/**
 * Why the file at `file` may not be published from the project whose
 * manifest is `manifestPath`, or null (ADR-078 D1, D2, D5).
 */
function entryPointRefusal(
  pkg: PCLPackage,
  root: string,
  file: string,
  declaration: AST.Statement | null,
  fallbackName: string
): string | null {
  const name =
    (declaration as { id?: AST.Identifier } | null)?.id?.name ?? fallbackName;
  return notAnEntryPoint(pkg, root, file, declaration?.kind ?? '', name);
}

/**
 * The project's `pcl.json`, read and valid (ADR-078 D1, D2): what the file
 * publishes from, and what its version will need (ADR-077 D1).
 */
function readProjectPackage(
  manifestPath: string
): { ok: true; pkg: PCLPackage } | { ok: false; message: string } {
  let pkg: PCLPackage;
  try {
    pkg = JSON.parse(readFileSync(manifestPath, 'utf-8')) as PCLPackage;
  } catch (error) {
    return {
      ok: false,
      message: `The project's pcl.json cannot be read, so what it publishes is unknown: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    return {
      ok: false,
      message: `The project's pcl.json is invalid:\n  - ${validation.errors.join('\n  - ')}`,
    };
  }
  return { ok: true, pkg };
}

/**
 * Why `create` will not write over `existing`, or null.
 *
 * - The same version of a published artifact never changes.
 * - A new version of a published artifact is published when it is recorded,
 *   so it is asked for with `--publish`, never done implicitly.
 * - A draft at the same version is overwritten only with `--force`.
 */
function updateRefusal(
  existing: Artifact,
  version: string,
  source: string,
  options: { publish: boolean; force: boolean }
): string | null {
  const sameVersion = existing.metadata.version === version;
  if (existing.published && sameVersion) {
    return existing.source === source
      ? `${existing.metadata.name} ${version} is already published with this source: nothing to record.`
      : `${existing.metadata.name} ${version} is published and cannot change. Give the file a new version.`;
  }
  if (existing.published && !options.publish) {
    return (
      `${existing.metadata.name} is published at ${existing.metadata.version}; ` +
      `recording ${version} publishes it. Rerun with --publish.`
    );
  }
  if (!existing.published && sameVersion && !options.force) {
    return (
      `Artifact already exists: ${existing.metadata.name} (${existing.id}), a draft at ${version}. ` +
      `Use --force to overwrite the draft, or give the file a new version.`
    );
  }
  return null;
}

/**
 * Extract artifact metadata from PCL AST
 */
interface ExtractedMetadata {
  type: ArtifactType;
  name: string;
  version: string;
  description?: string;
  tags: string[];
  author?: string;
  authorEmail?: string;
  organization?: string;
  license?: string;
  skills?: string[];
  slug?: string;
}

/**
 * Property names copied straight from a declaration into the metadata: the
 * registry metadata (one list with the analyzer's workflow vocabulary), plus
 * `name`, the persona's display name (LANGUAGE.md, "Registry metadata").
 * `name` is a persona-only property — the parser never produces it as a
 * `PropertyDeclaration` on a team, workflow or skill body.
 */
const STRING_PROPERTIES: ReadonlySet<string> = new Set(REGISTRY_METADATA_KEYS);
const DISPLAY_NAME = 'name';

/** The published subset of an ARAL `metadata: { … }` object (LANGUAGE.md,
 * "ARAL manifest sections" → `metadata`): the rest of that section is
 * carried, not published. */
const METADATA_BLOCK_KEYS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'description',
  'author',
  'license',
  'slug',
]);

/** An `ObjectKeyValueProperty`'s key, whichever literal form the parser kept. */
function objectKeyName(
  key: AST.Identifier | AST.StringLiteral | AST.NumberLiteral
): string {
  return key.kind === 'Identifier' ? key.name : String(key.value);
}

/**
 * Read a string out of a property initializer. Only literals carry a value
 * that can be published; anything computed is ignored rather than guessed at.
 */
function literalString(
  expression: AST.Expression | null | undefined
): string | undefined {
  if (!expression) {
    return undefined;
  }

  if (expression.kind === 'StringLiteral') {
    return (expression as AST.StringLiteral).value;
  }

  if (expression.kind === 'NumberLiteral') {
    return String((expression as AST.NumberLiteral).value);
  }

  return undefined;
}

/** Collect the string values of a `tags { ... }` block */
function tagValues(block: AST.TagBlock): string[] {
  return block.items.map((item) =>
    item.kind === 'StringTag' ? item.value : item.name.name
  );
}

/**
 * The skills a `skills { ... }` block names, as the runtime applies them. An
 * `@ref` item is applied by nothing, so it is not published as one.
 *
 * A `skills: [ … ]` reference is refused (ADR-081 D10): a registry artefact
 * has no project to resolve it from, so publishing it would ship a skill the
 * installer can never compose — the same rule as `skill X from "…"`.
 */
function skillValues(block: AST.SkillBlock): string[] {
  const reference = block.items.find((item) => item.kind === 'SkillReference');
  if (reference !== undefined && reference.kind === 'SkillReference') {
    throw new Error(
      `${ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED}: skills: [ ${reference.specifier} ] is a reference the project resolves, and a registry artefact has no project: ` +
        'publish the persona with the skill declared inline (skill Name { … } + requires(Name)), or describe it with skills { "…" }'
    );
  }
  return skillProseNames(block);
}

/** The artifact type a declaration kind is published as. */
const ARTIFACT_TYPE_OF: Readonly<Record<string, ArtifactType>> = {
  PersonaDeclaration: ArtifactType.PERSONA,
  TeamDeclaration: ArtifactType.TEAM,
  WorkflowDeclaration: ArtifactType.WORKFLOW,
  SkillDeclaration: ArtifactType.SKILL,
};

/** Applies an ARAL `metadata: { … }` object's published fields (name,
 * version, description, author, license, slug) onto `metadata`. Carried
 * fields (`id`, `status`, `tags`, …) are left for `pcl check` to report. */
function applyMetadataBlock(
  metadata: ExtractedMetadata,
  block: AST.ObjectExpression
): void {
  for (const property of block.properties) {
    if (property.kind !== 'ObjectKeyValueProperty') continue;
    const key = objectKeyName(property.key);
    if (!METADATA_BLOCK_KEYS.has(key)) continue;
    const value = literalString(property.value);
    if (value !== undefined) {
      metadata[
        key as
          | 'name'
          | 'version'
          | 'description'
          | 'author'
          | 'license'
          | 'slug'
      ] = value;
    }
  }
}

/**
 * Extract artifact metadata from a parsed PCL program.
 *
 * The persona (or, absent one, the team, then workflow, then skill)
 * declared in the file determines the artifact type and name — see
 * {@link primaryDeclaration}.
 */
function extractMetadata(
  program: AST.Program,
  filePath: string
): ExtractedMetadata {
  const metadata: ExtractedMetadata = {
    type: ArtifactType.PERSONA,
    name: 'Unnamed Artifact',
    version: '1.0.0',
    tags: [],
  };

  // An `export persona` is the persona the artifact publishes (ADR-035).
  const declaration = primaryDeclaration(program);
  const artifactType = declaration
    ? ARTIFACT_TYPE_OF[declaration.kind]
    : undefined;

  if (declaration && artifactType) {
    const decl = declaration as unknown as {
      id?: AST.Identifier;
      body?: { members?: readonly { kind: string }[] };
    };

    metadata.type = artifactType;
    metadata.name = decl.id?.name ?? metadata.name;

    // The ARAL `metadata: { … }` object is applied first, as a baseline, so
    // a flat top-level property of the same name always wins regardless of
    // which one appears first in the source — the flat spelling is the
    // PCL-native one.
    for (const member of decl.body?.members ?? []) {
      if (
        member.kind === 'PropertyDeclaration' &&
        (member as unknown as AST.PropertyDeclaration).name.name === 'metadata'
      ) {
        const initializer = (member as unknown as AST.PropertyDeclaration)
          .initializer;
        if (initializer?.kind === 'ObjectExpression') {
          applyMetadataBlock(metadata, initializer as AST.ObjectExpression);
        }
      }
    }

    for (const member of decl.body?.members ?? []) {
      if (member.kind === 'PropertyDeclaration') {
        const property = member as unknown as AST.PropertyDeclaration;
        const key = property.name.name;
        if (key === 'metadata') continue;

        const value = literalString(property.initializer);
        if (
          value !== undefined &&
          (key === DISPLAY_NAME || STRING_PROPERTIES.has(key))
        ) {
          metadata[
            key as
              | 'name'
              | 'version'
              | 'description'
              | 'author'
              | 'authorEmail'
              | 'organization'
              | 'license'
              | 'slug'
          ] = value;
        }
        continue;
      }

      if (member.kind === 'TagBlock') {
        metadata.tags = tagValues(member as unknown as AST.TagBlock);
        continue;
      }

      if (member.kind === 'SkillBlock') {
        metadata.skills = skillValues(member as unknown as AST.SkillBlock);
      }
    }

    // A persona's `meta { }` (ADR-085) publishes its provenance keys. No
    // precedence is needed: `pcl check`, which this command passes first,
    // refuses a key written both here and as a property or in metadata: { }.
    if (declaration.kind === 'PersonaDeclaration') {
      const meta = readPersonaMeta(
        (declaration as AST.PersonaDeclaration).body.members
      ).meta;
      for (const key of PERSONA_META_PUBLISHED_KEYS) {
        const value = meta?.[key];
        if (value !== undefined) metadata[key] = value;
      }
    }
  }

  // Fallback: try to infer from file name
  if (metadata.name === 'Unnamed Artifact') {
    const fileName = filePath
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(pcl|ya?ml|json|md|markdown)$/i, '');
    if (fileName) {
      metadata.name = fileName
        .split(/[-_]/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    }
  }

  return metadata;
}
