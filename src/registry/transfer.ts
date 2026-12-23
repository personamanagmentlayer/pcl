/**
 * Export and import of a whole registry, over any `IBackend`.
 *
 * They used to be methods of `JSONFileBackend` alone, so `pcl registry
 * export` refused every SQLite, PostgreSQL or MongoDB registry. Here they read
 * and write through the backend contract, so every backend has them.
 *
 * A storage-level operation: it reads every artefact whoever owns it, so it is
 * reachable from the CLI that holds the storage, never through `IRegistry`.
 *
 * Identities are kept: an imported artefact keeps the id it was exported
 * with, so the `resolved: registry:<id>` a `pcl-lock.json` recorded still
 * names it. An id the target already holds is a duplicate — overwritten with
 * `merge`, skipped with `skipDuplicates`, reported otherwise — and a slug a
 * live artefact of another id holds is never resolved by minting a new id.
 *
 * @module @pcl/registry/transfer
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import { accessListProblem } from './access';
import type { Artifact, ArtifactUpdate, IBackend, Version } from './interfaces';
import { ArtifactType } from './interfaces';

export interface RegistryExportOptions {
  readonly includeVersions?: boolean;
  readonly includeDeleted?: boolean;
  readonly pretty?: boolean;
}

export interface RegistryImportOptions {
  /** Overwrite a live artefact holding the same slug, and add its missing versions. */
  readonly merge?: boolean;
  /** Skip an artefact whose slug is taken, instead of reporting it. */
  readonly skipDuplicates?: boolean;
}

export interface RegistryImportReport {
  readonly imported: number;
  readonly skipped: number;
  readonly errors: readonly string[];
}

/** The document an export writes and an import reads. */
interface RegistryExport {
  readonly format?: string;
  readonly exportedAt?: string;
  readonly artifacts: Record<string, unknown>;
  readonly versions?: Record<string, unknown>;
  readonly metadata?: { totalArtifacts: number; totalVersions: number };
}

const FORMAT = 'pcl-registry-export/1';
/** What an imported id may be: the backends store it as a key and a column. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TYPES = new Set<string>(Object.values(ArtifactType));

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function exportRegistry(
  backend: IBackend,
  options: RegistryExportOptions = {}
): Promise<Result<string>> {
  const found = await backend.find(
    options.includeDeleted ? {} : { filter: { deleted: false } }
  );
  if (!found.ok) return found;

  const artifacts: Record<string, Artifact> = {};
  const versions: Record<string, Version[]> = {};
  let totalVersions = 0;
  for (const artifact of found.value) {
    artifacts[artifact.id] = artifact;
    if (!options.includeVersions) continue;
    const listed = await backend.listVersions(artifact.id);
    if (!listed.ok) return listed;
    if (listed.value.length > 0) {
      versions[artifact.id] = listed.value;
      totalVersions += listed.value.length;
    }
  }

  const document: RegistryExport = {
    format: FORMAT,
    exportedAt: new Date().toISOString(),
    artifacts,
    versions,
    metadata: { totalArtifacts: found.value.length, totalVersions },
  };
  return Ok(
    options.pretty
      ? JSON.stringify(document, null, 2)
      : JSON.stringify(document)
  );
}

/** An imported artefact, checked field by field; null with a reason otherwise. */
function readArtifact(
  raw: unknown
):
  | { artifact: Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'> }
  | { problem: string } {
  if (typeof raw !== 'object' || raw === null)
    return { problem: 'not an object' };
  const a = raw as Record<string, unknown>;
  const metadata = a.metadata as Record<string, unknown> | undefined;
  if (typeof a.type !== 'string' || !TYPES.has(a.type)) {
    return { problem: `unknown type ${JSON.stringify(a.type)}` };
  }
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    typeof metadata.name !== 'string' ||
    typeof metadata.version !== 'string'
  ) {
    return { problem: 'metadata.name and metadata.version must be strings' };
  }
  if (typeof a.source !== 'string')
    return { problem: 'source must be a string' };
  if (a.access !== undefined) {
    const problem = accessListProblem(a.access as Artifact['access'] & object);
    if (problem) return { problem };
  }
  const stats = (a.stats ?? {}) as Record<string, unknown>;
  const count = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : 0;

  return {
    artifact: {
      type: a.type as ArtifactType,
      metadata: {
        ...(metadata as unknown as Artifact['metadata']),
        tags: Array.isArray(metadata.tags) ? (metadata.tags as string[]) : [],
      },
      source: a.source,
      // Carried as exported; the backend refuses a list it would not store
      // (ADR-067 D12), and that refusal is this artefact's import error.
      ...(a.files !== undefined && {
        files: a.files as Artifact['files'],
      }),
      // Carried as exported; the backend refuses one it would not store
      // (ADR-077 D1).
      ...(a.manifest !== undefined &&
        a.manifest !== null && {
          manifest: a.manifest as Artifact['manifest'],
        }),
      stats: {
        downloads: count(stats.downloads),
        stars: count(stats.stars),
        views: count(stats.views),
        ...(typeof stats.lastAccessed === 'string'
          ? { lastAccessed: new Date(stats.lastAccessed) }
          : {}),
      },
      published: a.published === true,
      deleted: a.deleted === true,
      ...(a.access !== undefined
        ? { access: a.access as Artifact['access'] }
        : {}),
      ...(a.signature !== undefined
        ? { signature: a.signature as Artifact['signature'] }
        : {}),
      ...(Array.isArray(a.approvals)
        ? {
            approvals: (a.approvals as Record<string, unknown>[]).map(
              (approval) => ({
                ...(approval as unknown as NonNullable<
                  Artifact['approvals']
                >[number]),
                approvedAt: new Date(String(approval.approvedAt)),
              })
            ),
          }
        : {}),
    },
  };
}

export async function importRegistry(
  backend: IBackend,
  json: string,
  options: RegistryImportOptions = {}
): Promise<Result<RegistryImportReport>> {
  let document: RegistryExport;
  try {
    document = JSON.parse(json) as RegistryExport;
  } catch (error) {
    return Err({
      code: ErrorCode.IMPORT_ERROR,
      message: `The import is not JSON: ${messageOf(error)}`,
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (
    typeof document !== 'object' ||
    document === null ||
    typeof document.artifacts !== 'object' ||
    document.artifacts === null
  ) {
    return Err({
      code: ErrorCode.INVALID_IMPORT,
      message: 'Import data missing artifacts field',
    });
  }
  if (document.format !== undefined && document.format !== FORMAT) {
    return Err({
      code: ErrorCode.INVALID_IMPORT,
      message: `Unknown export format "${document.format}" (this version reads ${FORMAT})`,
    });
  }

  const live = await backend.find({ filter: { deleted: false } });
  if (!live.ok) return live;
  const liveBySlug = new Map<string, Artifact>();
  for (const artifact of live.value) {
    if (artifact.metadata.slug)
      liveBySlug.set(artifact.metadata.slug, artifact);
  }

  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];
  const duplicate = (message: string): void => {
    if (options.skipDuplicates) skipped++;
    else errors.push(message);
  };

  for (const [exportedId, raw] of Object.entries(document.artifacts)) {
    const read = readArtifact(raw);
    if ('problem' in read) {
      errors.push(`Artifact ${exportedId}: ${read.problem}`);
      continue;
    }
    if (!ID.test(exportedId)) {
      errors.push(
        `Artifact ${JSON.stringify(exportedId.slice(0, 64))}: not a registry id`
      );
      continue;
    }
    const incoming = read.artifact;
    const slug = incoming.metadata.slug;

    const existing = await backend.read(exportedId);
    if (!existing.ok) return existing;
    const holder = slug ? liveBySlug.get(slug) : undefined;

    if (existing.value !== null && !options.merge) {
      duplicate(`Duplicate artifact: id "${exportedId}" already exists`);
      continue;
    }
    if (holder !== undefined && holder.id !== exportedId && !incoming.deleted) {
      duplicate(
        `Duplicate artifact: slug "${slug}" is held by artifact "${holder.id}", ` +
          `not by "${exportedId}"; the import keeps ids and does not merge two of them`
      );
      continue;
    }

    const written =
      existing.value === null
        ? await backend.create({ ...incoming, id: exportedId })
        : await backend.update(exportedId, {
            ...(incoming as ArtifactUpdate),
            // A merge overwrites: an exported artefact without files has none.
            files: incoming.files ?? null,
            manifest: incoming.manifest ?? null,
          });
    if (!written.ok) {
      errors.push(`Artifact ${exportedId}: ${written.error.message}`);
      continue;
    }
    imported++;
    if (slug && !written.value.deleted) liveBySlug.set(slug, written.value);

    const rawVersions = document.versions?.[exportedId];
    if (!Array.isArray(rawVersions)) continue;
    for (const rawVersion of rawVersions as Record<string, unknown>[]) {
      if (
        typeof rawVersion?.version !== 'string' ||
        typeof rawVersion.source !== 'string'
      ) {
        errors.push(
          `Artifact ${exportedId}: a version lacks its number or source`
        );
        continue;
      }
      const yank = exportedYank(rawVersion);
      const recorded = await backend.createVersion({
        artifactId: written.value.id,
        version: rawVersion.version,
        source: rawVersion.source,
        ...(rawVersion.files !== undefined && {
          files: rawVersion.files as Version['files'],
        }),
        // A version exported before ADR-077 carries none and stays unknown.
        ...(rawVersion.manifest !== undefined &&
          rawVersion.manifest !== null && {
            manifest: rawVersion.manifest as Version['manifest'],
          }),
        // The signature frozen with the version (ADR-081): carried across,
        // or a re-imported signed version would read as unsigned.
        ...(rawVersion.signature !== undefined &&
          rawVersion.signature !== null && {
            signature: rawVersion.signature as Version['signature'],
          }),
        published: rawVersion.published === true,
        ...(typeof rawVersion.changelog === 'string'
          ? { changelog: rawVersion.changelog }
          : {}),
        ...(yank !== null && {
          yanked: true,
          yankedAt: yank.at,
          ...(yank.reason !== undefined && { yankReason: yank.reason }),
        }),
      });
      if (recorded.ok) continue;
      if (options.merge && recorded.error.code === 'DUPLICATE') {
        // A merge adds a yank the export records (ADR-065) and never
        // withdraws one held here: a yank is a warning, and an older export
        // must not silence it.
        const merged =
          yank === null
            ? null
            : await mergeYank(
                backend,
                written.value.id,
                rawVersion.version,
                yank
              );
        if (merged !== null) {
          errors.push(
            `Artifact ${exportedId}, version ${rawVersion.version}: ${merged}`
          );
        }
        continue;
      }
      errors.push(
        `Artifact ${exportedId}, version ${rawVersion.version}: ${recorded.error.message}`
      );
    }
  }

  return Ok({ imported, skipped, errors });
}

/**
 * The yank an exported version records (ADR-065), or null. A version with
 * `yanked: true` and no readable date keeps an invalid date, so the backend
 * refuses it with its own reason rather than this import inventing one.
 */
function exportedYank(
  raw: Record<string, unknown>
): { at: Date; reason?: string } | null {
  if (raw.yanked !== true) return null;
  const at =
    typeof raw.yankedAt === 'string' || raw.yankedAt instanceof Date
      ? new Date(raw.yankedAt)
      : new Date(Number.NaN);
  return {
    at,
    ...(typeof raw.yankReason === 'string' && { reason: raw.yankReason }),
  };
}

/** Writes `yank` on a version already held, unless it is yanked; the problem, or null. */
async function mergeYank(
  backend: IBackend,
  artifactId: string,
  version: string,
  yank: { at: Date; reason?: string }
): Promise<string | null> {
  const held = await backend.getVersion(artifactId, version);
  if (!held.ok) return held.error.message;
  if (held.value === null || held.value.yanked) return null;
  const written = await backend.setVersionYank(artifactId, version, yank);
  return written.ok ? null : written.error.message;
}

export async function exportRegistryToFile(
  backend: IBackend,
  filePath: string,
  options: RegistryExportOptions & { readonly compress?: boolean } = {}
): Promise<Result<void>> {
  const exported = await exportRegistry(backend, options);
  if (!exported.ok) return exported;
  const bytes = options.compress
    ? gzipSync(Buffer.from(exported.value, 'utf-8'))
    : Buffer.from(exported.value, 'utf-8');

  const temporary = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, filePath);
    return Ok(undefined);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // Not created, or already moved: nothing to clean.
    }
    return Err({
      code: ErrorCode.EXPORT_ERROR,
      message: `Failed to export to file: ${messageOf(error)}`,
      cause: error instanceof Error ? error : undefined,
    });
  }
}

export async function importRegistryFromFile(
  backend: IBackend,
  filePath: string,
  options: RegistryImportOptions & { readonly compressed?: boolean } = {}
): Promise<Result<RegistryImportReport>> {
  if (!existsSync(filePath)) {
    return Err({
      code: ErrorCode.FILE_NOT_FOUND,
      message: `Import file not found: ${filePath}`,
    });
  }
  let content: string;
  try {
    const bytes = readFileSync(filePath);
    content = (options.compressed ? gunzipSync(bytes) : bytes).toString(
      'utf-8'
    );
  } catch (error) {
    return Err({
      code: ErrorCode.IMPORT_ERROR,
      message: `Failed to import from file: ${messageOf(error)}`,
      cause: error instanceof Error ? error : undefined,
    });
  }
  return importRegistry(backend, content, options);
}
