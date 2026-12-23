/**
 * Shared between `prove-the-frame.ts` and `live-call.ts`: rewrites `agent.pcl`'s
 * `access { path { } }` literals (`/srv/project`, `/srv/project/out`,
 * `/srv/project/.git`) to the real sandbox directories each script builds for
 * itself, so the frame a run proves is the frame it actually enforces — never
 * a coincidence of what already happens to exist on the machine running it.
 *
 * Why this is needed at all: an `access { }` rule keeps its `under "<root>"`
 * operand **as written** (`src/access/policy.ts`) — never canonicalised,
 * never resolved — because that is the literal `fs.realpath-inside-root`
 * (`src/access/resolvers/fs-realpath-inside-root.ts`) hands straight to
 * `fs.realpath()`. If the literal names a directory that is not really there,
 * the resolver throws (a root that does not exist is a configuration fault,
 * not "outside") and every write is refused — on a host where `/srv/project`
 * does not exist, or where an unrelated directory happens to sit there, this
 * is the only thing standing between "the frame holds" and "the frame holds
 * by accident". This file replaces the accident with a computed literal that
 * provably names the sandbox the calling script just created.
 *
 * @module examples/agent-demo/sandbox-paths
 */

import { join, parse as parsePath, sep } from 'node:path';

/**
 * The one POSIX-syntax literal (`platform: posix` requires a leading `/`,
 * `src/access/canonical.ts`) that, resolved through Node's own path handling
 * on **this** host OS, names `nativeAbsolutePath`.
 *
 * On POSIX, `nativeAbsolutePath` already starts with `/` and needs nothing.
 *
 * On Windows, verified empirically (not assumed): `fs.realpath('/a/b')`
 * resolves against the **drive of the current working directory**, not
 * against its full path — `fs.realpath('/Projets/x')` from a cwd of
 * `C:\Projets\pcl-lite` resolves to `C:\Projets\x`, discarding `\pcl-lite`.
 * So the literal this function returns only round-trips back to
 * `nativeAbsolutePath` when the process's cwd is on the same drive as
 * `nativeAbsolutePath` — true for a sandbox created next to this file inside
 * a checkout the script is itself running from, which is the only case this
 * module is used for.
 */
export function posixUnderLiteral(nativeAbsolutePath: string): string {
  const root = parsePath(nativeAbsolutePath).root;
  const rest = nativeAbsolutePath
    .slice(root.length)
    .split(sep)
    .filter((segment) => segment !== '')
    .join('/');
  return `/${rest}`;
}

/** Replaces `needle` in `source`, refusing to guess when it is not there exactly once. */
function replaceExactlyOnce(
  source: string,
  needle: string,
  replacement: string
): string {
  const parts = source.split(needle);
  if (parts.length - 1 !== 1) {
    throw new Error(
      `expected exactly one occurrence of ${JSON.stringify(needle)} in agent.pcl, found ${parts.length - 1} — ` +
        'the sandbox rewrite is out of sync with the file it rewrites'
    );
  }
  return parts.join(replacement);
}

export interface SandboxRoots {
  /** The literal that replaces `/srv/project`. */
  readonly root: string;
  /** The literal that replaces `/srv/project/out`. */
  readonly out: string;
  /** The literal that replaces `/srv/project/.git`. */
  readonly git: string;
}

/** The three literals for a sandbox whose `srv/project` sits at `sandboxProjectDir` (native path, no trailing separator). */
export function sandboxRootsFor(sandboxProjectDir: string): SandboxRoots {
  return {
    root: posixUnderLiteral(sandboxProjectDir),
    out: posixUnderLiteral(join(sandboxProjectDir, 'out')),
    git: posixUnderLiteral(join(sandboxProjectDir, '.git')),
  };
}

/**
 * Rewrites agent.pcl's three `/srv/project...` literals to `roots`, in the
 * source text, before it is parsed. This is the **only** departure from a
 * literal reading of `agent.pcl` these demo scripts make — see this
 * project's README, "What this does and does not demonstrate".
 */
export function rewriteSandboxRoots(
  source: string,
  roots: SandboxRoots
): string {
  let rewritten = source;
  rewritten = replaceExactlyOnce(
    rewritten,
    '"/srv/project/out"',
    JSON.stringify(roots.out)
  );
  rewritten = replaceExactlyOnce(
    rewritten,
    '"/srv/project/.git"',
    JSON.stringify(roots.git)
  );
  rewritten = replaceExactlyOnce(
    rewritten,
    '"/srv/project"',
    JSON.stringify(roots.root)
  );
  return rewritten;
}
