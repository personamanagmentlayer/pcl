/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `fs.realpath-inside-root`: is the path, once resolved, still under the
 * rule's root? (ADR-015 D6, amendment A17)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The lexical check (`under "/srv/out"`) cannot see a symbolic link: the
 * canonical `/srv/out/report` may be a link to `/etc/cron.d/x`. This resolver
 * asks the filesystem, after the syntax allowed:
 *
 *   1. the rule's root — its `under` operand — is resolved with `realpath`; a
 *      root that does not exist refuses;
 *   2. the target is resolved with `realpath`. A target that does not exist yet
 *      (a file about to be written) is resolved through its **nearest existing
 *      ancestor**, the missing tail appended as written — and a component that
 *      exists as a **dangling link** refuses, because writing through it would
 *      create its target wherever the link points;
 *   3. the resolved target must lie under the resolved root, compared segment
 *      by segment and **case-exactly**: `realpath` returns the casing the
 *      filesystem stores, so an exact comparison is the strict one on Windows
 *      and macOS too.
 *
 * For an allow rule, inside confirms and outside denies. For a deny rule the
 * resolver answers whether the rule applies once resolved: inside denies.
 *
 * **The limit, stated rather than hidden.** This decides at the moment of the
 * call. The handler opens the path later; a link created or swapped in between
 * is not seen (TOCTOU). PCL cannot close that window — only the code that opens
 * the file can, with `O_NOFOLLOW` / `openat2(RESOLVE_BENEATH)` where the OS has
 * them. What this guarantees is that no path that *already* escapes the root
 * through a link reaches the handler.
 *
 * Any filesystem error other than "does not exist" — permission denied, a loop
 * of links — throws, and the runtime turns a throw into a denial.
 *
 * @module @pcl/access/resolvers/fs-realpath-inside-root
 */

import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import type {
  ResolverRequest,
  ResolverVerdict,
  ResourceResolver,
} from '../resolver-registry';

export const FS_REALPATH_INSIDE_ROOT = 'fs.realpath-inside-root';

/** The filesystem calls this resolver makes, injectable for a test double. */
export interface FsProbe {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<unknown>;
}

const NODE_FS: FsProbe = {
  realpath: (p) => realpath(p),
  lstat: (p) => lstat(p),
};

function code(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/**
 * The real path of `target`, or — when it does not exist — of its nearest
 * existing ancestor with the missing tail appended. A dangling link anywhere in
 * the missing tail refuses.
 */
export async function resolveThroughNearestAncestor(
  target: string,
  fs: FsProbe = NODE_FS
): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
  }

  const missing: string[] = [];
  let current = target;
  for (;;) {
    // `realpath` failed on `current`: it either does not exist, or exists as a
    // link whose target does not. The second is the escape — refuse it.
    let present = true;
    try {
      await fs.lstat(current);
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
      present = false;
    }
    if (present) {
      throw new Error(
        'a dangling symbolic link in the path: writing through it would create its target wherever it points'
      );
    }

    const parent = dirname(current);
    if (parent === current) {
      throw new Error('no ancestor of the path exists');
    }
    missing.unshift(basename(current));
    current = parent;
    try {
      return join(await fs.realpath(current), ...missing);
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
    }
  }
}

/** Whether `inner` is `outer` or below it, segment by segment, exact case. */
export function segmentsInside(outer: string, inner: string): boolean {
  const split = (path: string) => path.split(sep).filter((part) => part !== '');
  const a = split(outer);
  const b = split(inner);
  if (b.length < a.length) return false;
  return a.every((segment, index) => segment === b[index]);
}

/** The roots a rule contains paths under: its `under` operands. */
function rootsOf(request: ResolverRequest): readonly string[] {
  return request.rule.clauses.flatMap((clause) =>
    clause.op === 'under' ? [clause.value] : []
  );
}

/** Builds the resolver; the filesystem probe is injectable for tests only. */
export function createFsRealpathInsideRoot(
  fs: FsProbe = NODE_FS
): ResourceResolver {
  return {
    id: FS_REALPATH_INSIDE_ROOT,
    async resolve(request: ResolverRequest): Promise<ResolverVerdict> {
      if (request.kind !== 'path') {
        throw new Error(`${FS_REALPATH_INSIDE_ROOT} decides path rules only`);
      }
      const roots = rootsOf(request);
      if (roots.length === 0) {
        throw new Error(
          `${FS_REALPATH_INSIDE_ROOT} needs the rule's under "<root>" to know what inside means`
        );
      }

      const target = await resolveThroughNearestAncestor(request.value, fs);
      let inside = false;
      for (const root of roots) {
        // A root that does not exist is a configuration fault, not "outside":
        // it throws, and the runtime refuses.
        const realRoot = await fs.realpath(root);
        if (segmentsInside(realRoot, target)) {
          inside = true;
          break;
        }
      }

      // An allow rule is confirmed inside and refused outside; a deny rule
      // applies inside — so the verdict is `allow` exactly when the two agree.
      return {
        verdict:
          (request.rule.effect === 'allow') === inside ? 'allow' : 'deny',
        // Content-free: whether, never where.
        evidence: { inside },
      };
    },
  };
}
