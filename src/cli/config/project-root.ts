/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Where the project is, seen from anywhere inside it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every path in the CLI was built from `process.cwd()`, so PCL only found a
 * project when the shell happened to sit at its root. Measured, same project,
 * same local registry:
 *
 * ```
 * from the project root  → No artifacts found            (the project registry)
 * from <project>/sub/dir → Developer, Simple Reviewer, …  (the GLOBAL registry)
 * ```
 *
 * A developer running `pcl registry list` from `src/personas/` read the global
 * registry without being told, and a `pcl registry publish` from there would
 * have published to the wrong place. `pcl build` from a subdirectory simply
 * said `pcl.json not found`.
 *
 * `git` and `npm` walk up; PCL did not. This module is that walk, in one place
 * so that `pcl.json`, `.pcl/config.json` and anything added later agree on
 * what "this project" means.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * What marks a directory as a PCL project root, nearest first.
 *
 * `pcl.json` comes first: it is the manifest a project is built from, and a
 * directory that has one is a project even without a `.pcl/` directory. A
 * `.pcl/` directory alone marks a project that only holds local configuration.
 */
const PROJECT_MARKERS = ['pcl.json', '.pcl'] as const;

/** True in the engine (ADR-073 E2): walks stop at the request's root. */
let confined = false;

/**
 * The root the host named for the request in progress (a real path), carried
 * through its synchronous and asynchronous work alike. Per request, never
 * accumulated: what a load sees cannot depend on which roots came before.
 */
const ceiling = new AsyncLocalStorage<string | undefined>();

/**
 * Confines every later walk up: it examines nothing above the root of the
 * request in progress, and nothing at all outside a request or under no root.
 * Called once, by the engine.
 */
export function confineProjectDiscovery(): void {
  confined = true;
}

/** Runs `body` with `root` (a real path, or none) as the ceiling of every walk up it makes. */
export function withProjectCeiling<T>(
  root: string | undefined,
  body: () => T
): T {
  return ceiling.run(root, body);
}

/**
 * The directories a walk up from `from` may examine, nearest first, when the
 * walk is confined: up to and including the request's root, none when `from`
 * is not under it or there is no root. Null when the walk is not confined.
 * Every walk up the loader makes (project root, repository root) goes through
 * it, so none looks above the root the host named.
 */
export function confinedAncestors(from: string): string[] | null {
  if (!confined) return null;
  const root = ceiling.getStore();
  if (root === undefined) return [];
  const chain: string[] = [];
  let at = from;
  for (;;) {
    chain.push(at);
    if (at === root) return chain;
    const up = dirname(at);
    if (up === at || up === '') return [];
    at = up;
  }
}

/**
 * The nearest ancestor of `from` that looks like a PCL project, or null.
 *
 * The walk stops at the filesystem root **and** at the user's home directory:
 * `~/.pcl` is the *global* configuration, never a project. Without that stop,
 * running PCL anywhere under the home directory would have found `~/.pcl` and
 * silently treated the whole home directory as one project.
 *
 * Confined (the engine), it stops at the root the host named for the request,
 * and examines nothing when `from` is not under it: a project whose
 * `pcl.json` is above that root is not seen, and its files are not read.
 */
export function findProjectRoot(from: string = process.cwd()): string | null {
  const home = homedir();

  // Only `dirname` and `join`, deliberately: the walk stops when `dirname`
  // stops moving, which is the filesystem root on every platform, and keeping
  // the dependency surface this small is what lets the module be exercised
  // with a mocked `node:path`.
  const chain = confinedAncestors(from);
  if (chain !== null) {
    for (const directory of chain) {
      if (directory === home) continue;
      for (const marker of PROJECT_MARKERS) {
        if (existsSync(join(directory, marker))) return directory;
      }
    }
    return null;
  }

  let current = from;
  for (;;) {
    if (current !== home) {
      for (const marker of PROJECT_MARKERS) {
        if (existsSync(join(current, marker))) return current;
      }
    }

    const parent = dirname(current);
    if (parent === current || parent === '') return null;
    current = parent;
  }
}

/** The root a project's code and texts are read from, or why there is none. */
export type ManifestRoot =
  | { readonly ok: true; readonly root: string }
  /** No marker at all above `from`. */
  | { readonly ok: false; readonly reason: 'none' }
  /** The nearest marker is a `.pcl/` folder, with no `pcl.json` beside it. */
  | {
      readonly ok: false;
      readonly reason: 'no-manifest';
      readonly root: string;
    };

/**
 * The project whose files PCL reads **and runs** — `fn` implementations,
 * resource resolvers, included texts, SKILL.md, imports (ADR-066 R3): the
 * nearest marked folder, which must hold a `pcl.json`.
 *
 * The nearest marker decides; there is no climb past it. A `.pcl/` folder
 * alone may be a tool's, left in a parent, and taking it for a project would
 * make the whole parent one — its `capabilities/` folder code PCL executes.
 * So `proj/pcl.json` with `proj/sub/.pcl/` gives `proj/sub` for a file under
 * `sub`, refused here (`no-manifest`), never `proj`. Local configuration and
 * the registry keep {@link findProjectRoot}: nothing there is executed.
 */
export function findManifestRoot(from: string = process.cwd()): ManifestRoot {
  const root = findProjectRoot(from);
  if (root === null) return { ok: false, reason: 'none' };
  if (!existsSync(join(root, 'pcl.json'))) {
    return { ok: false, reason: 'no-manifest', root };
  }
  return { ok: true, root };
}

/**
 * The project's `pcl.json`, found from anywhere inside the project.
 *
 * Returns null outside a project, so the caller can say "run pcl init" rather
 * than report a missing file the user never asked for.
 */
export function findProjectManifest(
  from: string = process.cwd()
): string | null {
  const root = findProjectRoot(from);
  if (root === null) return null;
  const manifest = join(root, 'pcl.json');
  return existsSync(manifest) ? manifest : null;
}

/**
 * The project's local config file, found from anywhere inside the project.
 *
 * The path is returned whether or not the file exists: a caller that writes
 * configuration needs the place, not only the file.
 */
export function projectConfigPath(from: string = process.cwd()): string | null {
  const root = findProjectRoot(from);
  return root === null ? null : join(root, '.pcl', 'config.json');
}

/** The global configuration directory, `~/.pcl`. Never a project. */
export function globalConfigDir(): string {
  return join(homedir(), '.pcl');
}
