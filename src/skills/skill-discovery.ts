/**
 * Skill Discovery
 *
 * Enumerates skill entry points inside a search directory.
 *
 * Agent Skills v1.0 stores a skill as its own directory holding a SKILL.md.
 * The PCL standard library groups those directories by category, so a skill
 * file sits two levels below the library root:
 *
 *   stdlib/<category>/<skill-name>/SKILL.md
 *   .claude/skills/<skill-name>/SKILL.md
 *   .claude/skills/<skill-name>.md          (legacy flat file)
 *
 * All three shapes are recognised so that older layouts keep resolving.
 */

import { lstat, readdir, stat } from 'fs/promises';
import { join } from 'path';

/** How deep to look for `<dir>/.../SKILL.md` entry points. */
const MAX_DEPTH = 2;

/**
 * How deep `--recursive` looks. A tree deeper than this is refused rather
 * than walked: the walk is bounded, and a symbolic link to a directory is not
 * followed, so a link back up the tree cannot make it endless.
 */
export const MAX_RECURSIVE_DEPTH = 64;

export interface FindSkillFilesOptions {
  /**
   * Every depth, not the two the skill layouts use. Symbolic links to
   * directories are not followed; a tree deeper than
   * `MAX_RECURSIVE_DEPTH` is an error.
   */
  readonly recursive?: boolean;
}

/** Directory names that never contain a skill entry point. */
const IGNORED = new Set([
  'references',
  'scripts',
  'assets',
  'node_modules',
  'catalog',
  '.git',
]);

/**
 * List every skill entry point reachable from a search directory.
 *
 * @param dir - Directory to scan
 * @returns Absolute paths of skill files, sorted for deterministic results
 */
export async function findSkillFiles(
  dir: string,
  options: FindSkillFilesOptions = {}
): Promise<string[]> {
  const found: string[] = [];
  await collect(dir, 0, found, options.recursive === true);
  return found.sort();
}

async function collect(
  dir: string,
  depth: number,
  found: string[],
  recursive: boolean
): Promise<void> {
  if (recursive && depth > MAX_RECURSIVE_DEPTH) {
    throw new Error(
      `${dir} is more than ${MAX_RECURSIVE_DEPTH} directories deep: --recursive stops there`
    );
  }
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return; // Missing or unreadable directory is not an error here
  }

  const subdirectories: string[] = [];

  for (const entry of entries) {
    const full = join(dir, entry);

    if (entry.endsWith('.md')) {
      // At the top level a bare *.md is a legacy flat skill; deeper down only
      // SKILL.md is an entry point, everything else is supporting material.
      if (depth === 0 || entry === 'SKILL.md') {
        found.push(full);
      }
      continue;
    }

    if (
      (!recursive && depth >= MAX_DEPTH) ||
      IGNORED.has(entry) ||
      entry.startsWith('.')
    ) {
      continue;
    }

    try {
      const entryStat = recursive ? await lstat(full) : await stat(full);
      if (entryStat.isDirectory()) {
        subdirectories.push(full);
      }
    } catch {
      // Skip entries that cannot be stat'ed
    }
  }

  await Promise.all(
    subdirectories.map((sub) => collect(sub, depth + 1, found, recursive))
  );
}
