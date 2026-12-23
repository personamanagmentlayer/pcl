/**
 * The files an artefact carries beside its source (ADR-067 D12), and the one
 * rule every backend, the manager, the HTTP API and the CLI apply to them, so
 * six stores cannot disagree on what a valid file list is.
 *
 * A file is a pinned table (`table("./policies/x.json", sha256: "…")`) the
 * source names: `pcl registry create` reads it from the project, the registry
 * stores it with the version that carries it, and `pcl install` writes it
 * beside the installed `.pcl`. Its integrity is not the registry's to vouch
 * for: the source pins the SHA-256 of its text, the lock file's integrity
 * covers the source, and `pcl install` refuses a text that is not the pinned
 * one. This module only bounds what may be stored.
 *
 * The validation is positive and closed: a list of at most 16 objects with
 * exactly `path` and `text`; a path is relative, `/`-separated, made of
 * segments of letters, digits, `.`, `_` and `-` that start with a letter or a
 * digit (so no `..`, no hidden name, no drive, no absolute path), names a
 * `.json` file, is not the package manifest, and is unique without regard to
 * case; a text is UTF-8 (no unpaired surrogate), carries no control character
 * but tab and line breaks, and holds at most 256 KiB, 1 MiB for the list.
 * A refusal names the file by its index or its path, never by its text.
 *
 * @module @pcl/registry/files
 */

import type { ArtifactFile } from './interfaces';

/** The bounds of an artefact's files. */
export const ARTIFACT_FILE_LIMITS = {
  /** Files one artefact or version carries. */
  files: 16,
  /** Bytes of one file's text, as UTF-8 — the bound of a pinned table. */
  bytes: 256 * 1024,
  /** Bytes of every file's text together. */
  totalBytes: 1024 * 1024,
  /** Characters of a path. */
  pathLength: 255,
  /** Folders and file name of a path. */
  segments: 8,
} as const;

/**
 * One path segment: starts with a letter or a digit (never `.`, so neither a
 * hidden name nor `..`), and does not end with a dot, which Windows drops.
 */
const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;

/** Device names Windows reserves, whatever the extension after them. */
const RESERVED_STEMS = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

/** Folders whose files the project reader refuses (ADR-066 D3). */
const THIRD_PARTY = new Set(['node_modules', 'pcl_modules']);

/** The manifest `pcl install` writes beside the installed source. */
const PACKAGE_MANIFEST = 'pcl.json';

/**
 * Why `path` is not a path an artefact file may have, or null. Decided on the
 * string alone. The path is not quoted: the caller names where it came from.
 */
export function artifactFilePathProblem(path: unknown): string | null {
  if (typeof path !== 'string') return 'is a string';
  if (path.length === 0) return 'cannot be empty';
  if (path.length > ARTIFACT_FILE_LIMITS.pathLength) {
    return `holds at most ${ARTIFACT_FILE_LIMITS.pathLength} characters`;
  }
  const segments = path.split('/');
  if (segments.length > ARTIFACT_FILE_LIMITS.segments) {
    return `holds at most ${ARTIFACT_FILE_LIMITS.segments} segments`;
  }
  for (const segment of segments) {
    if (!SEGMENT.test(segment)) {
      return (
        'is a relative path of segments made of letters, digits, ".", "_" and "-", ' +
        'each starting with a letter or a digit: no "..", no hidden name, no absolute path, no backslash'
      );
    }
    if (RESERVED_STEMS.has(segment.split('.')[0].toUpperCase())) {
      return 'names a device Windows reserves (CON, NUL, COM1…)';
    }
    if (THIRD_PARTY.has(segment.toLowerCase())) {
      return 'lies in a folder of third-party code (node_modules, pcl_modules), which the project reader refuses';
    }
  }
  if (!path.endsWith('.json')) return 'names a .json file (a pinned table)';
  if (path.toLowerCase() === PACKAGE_MANIFEST) {
    return 'is the package manifest pcl install writes, pcl.json';
  }
  return null;
}

/**
 * Why `text` is not a text an artefact file may hold, or null: an unpaired
 * surrogate (no UTF-8 encoding exists for it) or a control character other
 * than tab, line feed and carriage return. Compared by code unit, so this
 * source file carries none of those characters itself.
 */
function textProblem(text: string): string | null {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return 'is not UTF-8 text: it holds an unpaired surrogate';
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return 'is not UTF-8 text: it holds an unpaired surrogate';
    }
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return 'holds a control character';
    }
    if (code >= 0x7f && code <= 0x9f) return 'holds a control character';
  }
  return null;
}

/**
 * Why `files` cannot be stored as an artefact's or a version's files, or
 * null. An empty list is refused: an artefact without files has none, so
 * there is one way to say so.
 */
export function artifactFilesProblem(files: unknown): string | null {
  if (!Array.isArray(files)) {
    return 'files is a list of { path, text } objects';
  }
  if (files.length === 0) {
    return 'files cannot be an empty list: an artifact that carries no file has no files field';
  }
  if (files.length > ARTIFACT_FILE_LIMITS.files) {
    return `files holds ${files.length} entries; an artifact carries at most ${ARTIFACT_FILE_LIMITS.files}`;
  }
  const seen = new Set<string>();
  let total = 0;
  for (const [index, entry] of files.entries()) {
    const at = `files[${index}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return `${at} is an object { path, text }`;
    }
    const keys = Object.keys(entry);
    if (keys.length !== 2 || !keys.includes('path') || !keys.includes('text')) {
      return `${at} has exactly two fields, path and text`;
    }
    const { path, text } = entry as { path: unknown; text: unknown };
    const pathProblem = artifactFilePathProblem(path);
    if (pathProblem !== null) return `${at}.path ${pathProblem}`;
    const name = path as string;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      return `${at}: "${name}" is named twice (paths compare without regard to case, as Windows and macOS do)`;
    }
    seen.add(key);
    if (typeof text !== 'string') return `${at}.text is a string`;
    const problem = textProblem(text);
    if (problem !== null) return `the text of "${name}" ${problem}`;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > ARTIFACT_FILE_LIMITS.bytes) {
      return `"${name}" holds ${bytes} bytes; a file holds at most ${ARTIFACT_FILE_LIMITS.bytes}`;
    }
    total += bytes;
  }
  if (total > ARTIFACT_FILE_LIMITS.totalBytes) {
    return `the files hold ${total} bytes together; an artifact carries at most ${ARTIFACT_FILE_LIMITS.totalBytes}`;
  }
  return null;
}

/**
 * Why an update's `files` cannot be written, or null: `null` removes the
 * files, `undefined` leaves them, anything else is a list to store.
 */
export function artifactFilesUpdateProblem(
  files: readonly ArtifactFile[] | null | undefined
): string | null {
  if (files === undefined || files === null) return null;
  return artifactFilesProblem(files);
}

/** A copy of `files` holding exactly `path` and `text`, in order. */
export function copyArtifactFiles(
  files: readonly ArtifactFile[]
): ArtifactFile[] {
  return files.map((file) => ({ path: file.path, text: file.text }));
}

/** Whether two file lists are the same files, in the same order. */
export function sameArtifactFiles(
  a: readonly ArtifactFile[] | undefined,
  b: readonly ArtifactFile[] | undefined
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.length === b.length &&
    a.every(
      (file, index) =>
        file.path === b[index].path && file.text === b[index].text
    )
  );
}

/** The column value a relational backend stores: JSON, or null for none. */
export function artifactFilesColumn(
  files: readonly ArtifactFile[] | null | undefined
): string | null {
  return files === undefined || files === null
    ? null
    : JSON.stringify(copyArtifactFiles(files));
}

/**
 * The files a store holds, read back: `undefined` for none (an artefact
 * written before the store knew files, or written without), the list
 * otherwise. Throws when the stored value is not a list this module accepts —
 * a list that cannot be read is not an empty one, and serving it would hand
 * `pcl install` files nobody validated.
 */
export function storedArtifactFiles(
  value: unknown
): ArtifactFile[] | undefined {
  if (value === null || value === undefined) return undefined;
  const problem = artifactFilesProblem(value);
  if (problem !== null) {
    throw new Error(`the stored files are refused: ${problem}`);
  }
  return copyArtifactFiles(value as ArtifactFile[]);
}

/** {@link storedArtifactFiles} for a column holding JSON text. */
export function storedArtifactFilesJson(
  column: string | null | undefined
): ArtifactFile[] | undefined {
  if (column === null || column === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(column);
  } catch (error) {
    throw new Error('the stored files are not JSON', { cause: error });
  }
  return storedArtifactFiles(parsed);
}
