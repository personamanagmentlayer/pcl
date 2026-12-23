/**
 * The project the assistant may read — and PCL's own governance of it.
 *
 * Until this pass, every rule here was a host rule: `assistant.pcl` said the
 * assistant may invoke `ReadProjectFile`, and nothing at all about *which*
 * path, because `path: String` is a string and a string carries no right.
 * `--scenario path-escape` proved it: the model asked for a path outside the
 * root, PCL **allowed the invocation**, and only this file's
 * `resolveInsideProject` refused. That was ADR-015's gap.
 *
 * It is closed now: `assistant.pcl` types `ReadProjectFile.path` and
 * `ListProjectFiles.directory` as `Path<read>`, `DeleteProjectFile.path` as
 * `Path<write>`, and declares `access { path { allow read under "/srv/project"
 * … allow write under "/srv/project/scratch" resolve_with
 * "fs.realpath-inside-root" } }`. PCL now refuses an escape **before** any
 * handler runs, as a `persona:access` `denied` event — not a
 * `persona:capability` `failed` one.
 *
 * **Why the committed file names `/srv/project` and not this checkout's real
 * path.** `/srv/project` is the literal `tests/examples/examples-compile.test.ts`
 * compiles — the same convention `examples/personas/sealed-assistant.pcl` and
 * `examples/agent-demo/agent.pcl` already ship. `rewriteProjectRoots` below
 * (same technique as `examples/agent-demo/sandbox-paths.ts`) replaces those
 * literals, in the source text, with this checkout's real path — **only**
 * `agent.ts` does this, before parsing, so a real run enforces the frame it
 * proves; `check.ts` reads the file exactly as committed, because that is
 * what `pcl check` and the example-compile suite hold it to.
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

/** `PROJECT_ROOT`'s own `scratch/` subdirectory, created per run. */
export const SCRATCH_ROOT = resolve(PROJECT_ROOT, 'scratch');

/**
 * The POSIX-syntax literal that, resolved through Node's own path handling on
 * **this** host OS, names `nativeAbsolutePath` — verified empirically against
 * the built-in `fs.realpath-inside-root` resolver
 * (`src/access/resolvers/fs-realpath-inside-root.ts`), which hands an
 * `under "…"` rule's operand straight to `fs.realpath()`.
 *
 * On POSIX, `nativeAbsolutePath` already starts with `/` and needs nothing.
 * On Windows, `fs.realpath('/a/b')` resolves against the **drive of the
 * current working directory**, not against its full path — so this literal
 * round-trips back to `nativeAbsolutePath` only when the process's cwd is on
 * the same drive as `nativeAbsolutePath`, true whenever these scripts are run
 * from this checkout (`npx tsx "examples/uses case/ai-agent-assistant/agent.ts"`).
 *
 * Exported: `host/offline.ts`'s scripted model must send capability arguments
 * in this exact format too — the same format the governed, rewritten rule's
 * canonical root is in — or PCL's own `canonicalPath` refuses them as not a
 * valid absolute path for `platform: posix` before `fs.realpath-inside-root`
 * is even reached.
 */
export function posixUnderLiteral(nativeAbsolutePath: string): string {
  const root = resolve(nativeAbsolutePath).match(/^[A-Za-z]:[\\/]|^\//)?.[0];
  const rest = (
    root ? nativeAbsolutePath.slice(root.length) : nativeAbsolutePath
  )
    .split(sep)
    .filter((segment) => segment !== '')
    .join('/');
  return `/${rest}`;
}

function replaceExactCount(
  source: string,
  needle: string,
  replacement: string,
  expected: number
): string {
  const parts = source.split(needle);
  if (parts.length - 1 !== expected) {
    throw new Error(
      `expected exactly ${expected} occurrence(s) of ${JSON.stringify(needle)} in assistant.pcl, found ${parts.length - 1} — ` +
        'the sandbox rewrite is out of sync with the file it rewrites'
    );
  }
  return parts.join(replacement);
}

/**
 * Rewrites `assistant.pcl`'s two `/srv/project...` literals to this
 * checkout's real path, in the source text, before it is parsed. The longer
 * literal (`/srv/project/scratch`, once — `PrivilegedAssistant`'s write rule)
 * is replaced first — it contains the shorter one as a prefix, so the order
 * matters. The shorter literal (`/srv/project`, twice — both personas' read
 * rule) is replaced second.
 *
 * This is the **only** departure from a literal reading of `assistant.pcl`
 * that `agent.ts` makes.
 */
export function rewriteProjectRoots(source: string): string {
  let rewritten = source;
  rewritten = replaceExactCount(
    rewritten,
    '"/srv/project/scratch"',
    JSON.stringify(posixUnderLiteral(SCRATCH_ROOT)),
    1
  );
  rewritten = replaceExactCount(
    rewritten,
    '"/srv/project"',
    JSON.stringify(posixUnderLiteral(PROJECT_ROOT)),
    2
  );
  return rewritten;
}

/** Longest file this example will hand to a model, in bytes. */
export const MAX_READ_BYTES = 16_000;

/** Most entries one listing returns before it reports itself truncated. */
export const MAX_ENTRIES = 50;

export class OutsideProjectError extends Error {
  constructor(readonly requested: string) {
    super(
      `"${requested}" is outside the project root, or not the canonical, ` +
        `absolute value PCL's own access decision should have handed this ` +
        `handler. This is the handler's own, second, TOCTOU-closing check — ` +
        `see host/project.ts.`
    );
    this.name = 'OutsideProjectError';
  }
}

/**
 * Re-checks a path PCL's own `access { path { } }` block already governed,
 * or throws.
 *
 * The argument arrives here **after** `Path<read>`/`Path<write>` validation,
 * `allow … resolve_with "fs.realpath-inside-root"` and canonicalisation — so
 * it is always absolute, lexically inside the root already (`..` resolved),
 * and symlink-resolved as of the moment the capability was called
 * (`docs/guides/ACCESS-CONTROL.md`, "An allowed handler receives the
 * canonical value, never the raw one"). A relative path here would mean this
 * function was reached without going through that governance at all.
 *
 * What this re-check adds: a **second** realpath, taken now rather than at
 * the moment of the access decision, closing the gap a symlink swapped in
 * between (TOCTOU) could otherwise open — the limit `fs.realpath-inside-root`
 * states about itself.
 */
export function resolveInsideProject(requested: string): string {
  if (requested.includes('\0')) throw new OutsideProjectError(requested);
  if (!isAbsolute(requested)) throw new OutsideProjectError(requested);

  // No containment check against the raw `requested` value here: it arrives
  // in the POSIX-syntax form `platform: posix` canonicalises to
  // (`host/project.ts`'s module comment), which is not string- or
  // `path.relative`-comparable to the native `PROJECT_ROOT` on Windows before
  // a real `realpath` normalises both to the same, native form. Comparing the
  // raw value here refused the project root itself — containment is checked
  // exactly once below, against the realpath-normalised value, which is also
  // the TOCTOU-closing check this function exists for.
  let real: string;
  try {
    real = realpathSync(requested);
  } catch {
    // Does not exist: PCL's own access decision already proved the *path* is
    // inside the root, and "no such file" is the handler's answer, not a
    // breach.
    return requested;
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
  const target = resolveInsideProject(directory);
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
 * exactly that purpose. `assistant.pcl` now governs the same restriction
 * declaratively (`access { path { allow write under "/srv/project/scratch"
 * resolve_with "fs.realpath-inside-root" } }`), so this check is the second,
 * TOCTOU-closing layer rather than the only one.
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
