/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Pinned tables carried by a registry artefact (ADR-067 D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A `.pcl` that pins a table (`table("./policies/x.json", sha256: "…")`) reads
 * the table from its project. Published, it has no project: the registry
 * carries each table it pins as one of the artefact's `files`, and `pcl
 * install` writes them back beside the installed source.
 *
 * - {@link tableFilesToPublish} — `pcl registry create`: each table the source
 *   pins, read from the project by the loader's own reader (confined, bounded,
 *   no secret), checked against its pin and its kind, at its path relative to
 *   the `.pcl`. A table that cannot be read or does not match its pin refuses
 *   the publication.
 * - {@link tableFilesToInstall} — `pcl install`: every pinned table present in
 *   `files` with the text its pin names, and every file pinned by the source.
 *   Anything else refuses the install before anything is written.
 *
 * What covers a table's integrity is its pin: the pin is in the source, the
 * lock file's integrity covers the source, and a text is accepted only when
 * its SHA-256 is the pin — so a lock covers its tables transitively.
 *
 * @module @pcl/cli/table-files
 */

import { lstatSync, realpathSync } from 'fs';
import { isAbsolute, posix, relative, resolve } from 'path';
import type * as AST from '../ast';
import { pinnedTableDigest, readPinnedTable } from '../compose/pinned-table';
import { pinnedTableReferencesOf } from '../compose/text-sources';
import {
  artifactFilePathProblem,
  artifactFilesProblem,
} from '../registry/files';
import type { ArtifactFile } from '../registry/interfaces';
import type { TextSourceResolver } from '../semantic';
import { ErrorCode } from '../types';

export type TableFiles =
  | { readonly ok: true; readonly files: ArtifactFile[] }
  | { readonly ok: false; readonly message: string };

/**
 * The path a table written as `specifier` takes among an artefact's files:
 * relative to the `.pcl`, `/`-separated, without `./`, and never above the
 * `.pcl`'s folder — an installed package holds nothing outside its own.
 */
export function tableFilePath(
  specifier: string
):
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string } {
  if (specifier.includes('\\')) {
    return { ok: false, reason: 'uses a backslash' };
  }
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return { ok: false, reason: 'is not a path relative to the .pcl' };
  }
  const path = posix.normalize(specifier);
  if (path === '..' || path.startsWith('../')) {
    return {
      ok: false,
      reason:
        'lies above the folder of the .pcl, and a published artifact carries only the files below it: move the table beside or under the .pcl',
    };
  }
  const problem = artifactFilePathProblem(path);
  if (problem !== null) {
    return {
      ok: false,
      reason: `cannot be carried by the registry: its path ${problem}`,
    };
  }
  return { ok: true, path };
}

/**
 * The files `pcl registry create` publishes with `program`: each pinned
 * table, read through `resolver` (the loader's project reader for the
 * `.pcl`), checked against its pin and kind. An empty list for a program that
 * pins none.
 */
export function tableFilesToPublish(
  program: AST.Program,
  resolver: TextSourceResolver
): TableFiles {
  const byPath = new Map<string, ArtifactFile>();
  for (const site of pinnedTableReferencesOf(program)) {
    const named = `table("${site.path}")`;
    const placed = tableFilePath(site.path);
    if (!placed.ok) {
      return {
        ok: false,
        message: `${ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN}: ${named} ${placed.reason}`,
      };
    }
    const resolved = resolver.resolve(site.path, 'table');
    if (!resolved.ok) {
      return {
        ok: false,
        message: `${resolved.code}: ${named}: ${resolved.message}. ${resolved.suggestion}`,
      };
    }
    const text = resolved.text.text;
    const read = readPinnedTable(text, site.sha256, site.kind);
    if (!read.ok) {
      const code =
        read.reason === 'digest'
          ? ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST
          : ErrorCode.SEMANTIC_PINNED_TABLE_INVALID;
      return { ok: false, message: `${code}: ${named}: ${read.message}` };
    }
    const held = byPath.get(placed.path);
    if (held !== undefined && held.text !== text) {
      // Unreachable through one reader, which reads a path once; kept so two
      // spellings of one file can never publish two texts under one path.
      return {
        ok: false,
        message: `${ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST}: ${named} names "${placed.path}" with another text than an earlier reference to it`,
      };
    }
    byPath.set(placed.path, { path: placed.path, text });
  }
  const files = [...byPath.values()];
  if (files.length === 0) return { ok: true, files };
  const problem = artifactFilesProblem(files);
  if (problem !== null) {
    return {
      ok: false,
      message: `The registry cannot carry the tables this file pins: ${problem}`,
    };
  }
  return { ok: true, files };
}

/**
 * The files `pcl install` writes for `program` as published `name@version`:
 * exactly the tables it pins, each with the text its pin names. Refused —
 * before anything is written — when a pinned table is missing
 * (E_SEMANTIC_191), when a text is not the pinned one or not a table of its
 * kind (E_SEMANTIC_193, E_SEMANTIC_194), when a path would leave the package
 * (E_SEMANTIC_192), or when a file is pinned by nothing.
 */
export function tableFilesToInstall(
  label: string,
  program: AST.Program | null,
  files: readonly ArtifactFile[] | undefined
): TableFiles {
  if (files !== undefined) {
    // What the registry served is checked again: a store is not trusted to
    // have validated what it holds.
    const problem = artifactFilesProblem(files);
    if (problem !== null) {
      return {
        ok: false,
        message: `"${label}" carries files the registry should not have stored: ${problem}`,
      };
    }
  }
  const carried = new Map((files ?? []).map((file) => [file.path, file]));
  const used = new Set<string>();
  for (const site of program === null ? [] : pinnedTableReferencesOf(program)) {
    const named = `table("${site.path}")`;
    const placed = tableFilePath(site.path);
    if (!placed.ok) {
      return {
        ok: false,
        message: `${ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN}: "${label}" pins ${named}, which ${placed.reason}`,
      };
    }
    const file = carried.get(placed.path);
    if (file === undefined) {
      return {
        ok: false,
        message:
          `${ErrorCode.SEMANTIC_PINNED_TABLE_UNRESOLVED}: "${label}" pins ${named}, and the registry serves no file "${placed.path}" with it: an installed artifact could not load. ` +
          'Ask its author to publish it again from its project (pcl registry create <file> --publish), which carries the table.',
      };
    }
    if (pinnedTableDigest(file.text) !== site.sha256) {
      return {
        ok: false,
        message:
          `${ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST}: "${label}" pins ${named} with SHA-256 ${site.sha256}, ` +
          `and the file the registry serves has ${pinnedTableDigest(file.text)}: the table is not the one the source pins. Nothing was installed.`,
      };
    }
    const read = readPinnedTable(file.text, site.sha256, site.kind);
    if (!read.ok) {
      const code =
        read.reason === 'digest'
          ? ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST
          : ErrorCode.SEMANTIC_PINNED_TABLE_INVALID;
      return {
        ok: false,
        message: `${code}: "${label}" pins ${named}: ${read.message}`,
      };
    }
    used.add(placed.path);
  }
  for (const file of files ?? []) {
    if (!used.has(file.path)) {
      return {
        ok: false,
        message:
          `"${label}" carries "${file.path}", which no table(…) of its source pins: ` +
          'a file nothing reads is not installed, and the artifact is refused. Nothing was installed.',
      };
    }
  }
  return {
    ok: true,
    files: (files ?? []).map((file) => ({ path: file.path, text: file.text })),
  };
}

/**
 * Where a carried file is written: under `packageDir`, or a refusal. The
 * registry already refuses any path with `..`, a drive or a leading `/`;
 * this is decided again on the resolved path, because what an installer
 * writes is the last place a path could escape.
 */
export function tableTarget(
  packageDir: string,
  path: string,
  label: string
): string {
  const root = resolve(packageDir);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `${ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN}: "${label}" carries a file whose path leaves its package folder; nothing was installed.`
    );
  }
  return target;
}

/**
 * Refuses a folder that resolves outside `packageDir` once links are
 * followed — a link left in `pcl_modules/` would otherwise carry a write
 * anywhere it points.
 */
export function assertTableFolderInside(
  packageDir: string,
  folder: string,
  path: string,
  label: string
): void {
  const root = realpathSync(packageDir);
  const rel = relative(root, realpathSync(folder));
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `${ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN}: "${label}" carries "${path}", whose folder resolves outside its package folder (a link?); it was not written.`
    );
  }
}

/**
 * Refuses to write through a link already at `target` (security review F1):
 * a write follows a file link, so a link left in the package folder would
 * carry the write to wherever it points. A missing file is the usual case.
 */
export function assertNotLink(target: string, label: string): void {
  let link: boolean;
  try {
    link = lstatSync(target)?.isSymbolicLink() === true;
  } catch {
    return;
  }
  if (link) {
    throw new Error(
      `${ErrorCode.SEMANTIC_PINNED_TABLE_FORBIDDEN}: "${label}" would be written through a link at its install path; remove the link and install again.`
    );
  }
}
