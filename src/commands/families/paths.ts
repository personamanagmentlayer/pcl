/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Where a command may read and write (ADR-007 D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A command's text may come from a chat message. The commands that touch the
 * file system — snapshot export, session import, module import, test run —
 * therefore accept a path only inside the working directory.
 *
 * This is the same confinement `pcl eval` applies to a suite file: without it,
 * `/persona export "../../.ssh/id_rsa"` would be a command that writes over a
 * key, and `import` would be an arbitrary file read.
 *
 * @module @pcl/commands/families/paths
 */

import { isAbsolute, relative, resolve } from 'node:path';

export interface ConfinedPath {
  readonly ok: boolean;
  readonly path: string;
  readonly reason?: string;
}

/**
 * Resolves `candidate` against the working directory and refuses anything that
 * escapes it — including an absolute path elsewhere, and any `..` that climbs
 * out after resolution.
 */
export function confine(candidate: string, cwd = process.cwd()): ConfinedPath {
  if (candidate.trim() === '') {
    return { ok: false, path: candidate, reason: 'the path is empty' };
  }

  const root = resolve(cwd);
  const target = resolve(root, candidate);
  const inside = relative(root, target);

  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    return {
      ok: false,
      path: target,
      reason: `"${candidate}" is outside the working directory`,
    };
  }

  return { ok: true, path: target };
}
