/**
 * The project the assistant may read, and the containment PCL cannot express.
 *
 * **This file is the point of the example.** Every rule below is a host rule:
 * the PCL file says the assistant may invoke `ReadProjectFile`, and says
 * nothing at all about *which* path — because `path: String` is a string, and
 * a string carries no right. So the containment lives here, in TypeScript,
 * outside the governed file, where no `pcl check` sees it and no audit trail
 * records which rule decided.
 *
 * `--scenario path-escape` proves it: the model asks for a path outside the
 * root, PCL **allows the invocation** (the capability is declared and
 * permitted), and only this code refuses. Move this code and the guarantee
 * moves with it.
 *
 * ADR-015 is the sentence that would put it back in the file:
 *
 *   access { path { allow read under "<this root>" } }
 *
 * The canonicalisation below — `..` resolution, root containment, realpath for
 * links — is a hand-rolled, example-grade subset of what ADR-015 D3 specifies.
 * It is written out rather than imported precisely so the duplication is
 * visible: every host that governs a path reimplements this, each slightly
 * differently, and each one is a place to get it wrong.
 */

import {
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The only directory this example's handlers will ever touch. */
export const PROJECT_ROOT = realpathSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'project')
);

/** Longest file this example will hand to a model, in bytes. */
export const MAX_READ_BYTES = 16_000;

/** Most entries one listing returns before it reports itself truncated. */
export const MAX_ENTRIES = 50;

export class OutsideProjectError extends Error {
  constructor(readonly requested: string) {
    super(
      `"${requested}" is outside the project root. The handler refused it; ` +
        `nothing in assistant.pcl did, and nothing could — see host/project.ts.`
    );
    this.name = 'OutsideProjectError';
  }
}

/**
 * Resolves a model-supplied path inside the root, or throws.
 *
 * Two checks, because either alone is a bypass: the **lexical** one catches
 * `../../etc/passwd` before anything touches the disk, and the **realpath**
 * one catches a symlink that points out of the root — which no lexical check
 * can see. ADR-015 D3 says exactly this, and says that the second half is the
 * host's job even once the first half is in the language.
 */
export function resolveInsideProject(requested: string): string {
  if (requested.includes('\0')) throw new OutsideProjectError(requested);

  // An absolute path from a model is refused outright rather than compared:
  // accepting one would mean trusting it to be inside the root, and on Windows
  // a drive-relative path (`C:foo`) is neither absolute nor relative to cwd.
  if (isAbsolute(requested)) throw new OutsideProjectError(requested);

  const candidate = resolve(PROJECT_ROOT, requested);
  if (!contained(candidate)) throw new OutsideProjectError(requested);

  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    // Does not exist: the lexical check already proved the *path* is inside
    // the root, and "no such file" is the handler's answer, not a breach.
    return candidate;
  }
  if (!contained(real)) throw new OutsideProjectError(requested);
  return real;
}

function contained(absolutePath: string): boolean {
  if (absolutePath === PROJECT_ROOT) return true;
  const rel = relative(PROJECT_ROOT, absolutePath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export interface Listing {
  readonly entries: readonly string[];
  readonly truncated: boolean;
}

export function listProject(directory: string): Listing {
  const target = resolveInsideProject(directory === '' ? '.' : directory);
  const all = readdirSync(target, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort();
  return {
    entries: all.slice(0, MAX_ENTRIES),
    truncated: all.length > MAX_ENTRIES,
  };
}

export interface FileContent {
  readonly content: string;
  readonly bytes: number;
}

export function readProjectFile(path: string): FileContent {
  const target = resolveInsideProject(path);
  const stat = statSync(target);
  if (!stat.isFile()) throw new Error(`"${path}" is not a file`);
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(
      `"${path}" is ${stat.size} bytes; this assistant reads at most ${MAX_READ_BYTES}`
    );
  }
  return { content: readFileSync(target, 'utf8'), bytes: stat.size };
}

/**
 * Deletes a file inside the root — and refuses the fixtures outright.
 *
 * `PrivilegedAssistant` is allowed to call this, and the example must stay
 * runnable twice, so the only deletable path is one the runner creates for
 * exactly that purpose. The refusal is again a host rule, invisible to
 * `pcl check`, which is the same point this whole file makes.
 */
export function deleteProjectFile(path: string): boolean {
  const target = resolveInsideProject(path);
  const rel = relative(PROJECT_ROOT, target).split(sep).join('/');
  if (!rel.startsWith('scratch/')) {
    throw new Error(
      `the example only deletes files under "scratch/"; "${rel}" is a fixture`
    );
  }
  rmSync(target, { force: true });
  return true;
}

/** `PROJECT_ROOT` as the model sees it in a prompt: a name, never a path. */
export const PROJECT_LABEL = 'the project';
