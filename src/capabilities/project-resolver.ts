/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Which file in this project implements this declared name
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D4 and D7. A `fn` declares a capability's signature; the calculation
 * it names lives in the project, in the host's own language. This module is the
 * only place that turns a **declared name** into a **path**, and it is built so
 * that no string from a `.pcl` ever becomes part of one:
 *
 *   - the folder comes from the **manifest** (`capabilities.dir` in `pcl.json`,
 *     defaulting to `capabilities/`), never from a `.pcl` — a file that travels
 *     may not designate code on the machine that reads it (ADR-013 D1);
 *   - the file comes from the declared name plus a **fixed** extension list,
 *     and a name that is not a simple identifier is refused *before* any
 *     filesystem call, so `../../../etc/passwd` is not a name this module will
 *     ever stat;
 *   - after resolution the **real** path (symlinks followed) must still be
 *     inside the folder (D7). Without that check the folder would be a door to
 *     any point on the disk, and "the code lives in the project" would be
 *     displayed rather than verified.
 *
 * Two or more files for one name are **all** returned, not arbitrated: a
 * precedence rule nobody wrote is a decision nobody made. The analyzer refuses
 * the ambiguity, and `loadProjectCapabilities` refuses to load it.
 *
 * Synchronous throughout, because `CapabilityImplementationResolver` is: the
 * semantic analyzer is synchronous, and one directory listing is not a reason
 * to make every caller of `analyze` asynchronous.
 *
 * @module @pcl/capabilities/project-resolver
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import {
  isAbsolute,
  join,
  relative,
  resolve as resolvePath,
  sep,
} from 'node:path';
import type { PCLPackage } from '../build/package-format';
import { findProjectRoot } from '../cli/config/project-root';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  type CapabilityImplementationResolver,
} from '../types';
import { CapabilityImplementationError } from './errors';

/**
 * A declared name this module will build a path from.
 *
 * Anchored, no separator, no dot, no `..`: the whole traversal class is
 * excluded by construction rather than by sanitizing a string afterwards. The
 * parser only ever produces identifiers here, so this is defence in depth —
 * and depth is the point, since the value on the other side is a path.
 */
const CAPABILITY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Extensions an implementation may carry, in the order candidates are reported.
 *
 * `.ts`, `.js` and `.mjs` are ESM modules loaded in-process; `.cap.json` is a
 * subprocess descriptor (ADR-026 D6). The list is fixed in code: a
 * configurable extension list would be another way for a project to name what
 * gets imported.
 */
export const ESM_IMPLEMENTATION_EXTENSIONS = ['.ts', '.js', '.mjs'] as const;

/** Suffix of a subprocess descriptor, `<Name>.cap.json` (ADR-026 D4). */
export const SUBPROCESS_DESCRIPTOR_SUFFIX = '.cap.json';

/** Every suffix a file in the implementation folder may carry. */
const ALL_SUFFIXES: readonly string[] = [
  ...ESM_IMPLEMENTATION_EXTENSIONS,
  SUBPROCESS_DESCRIPTOR_SUFFIX,
];

/** How a resolved file is to be loaded. */
export type ImplementationKind = 'esm' | 'subprocess';

/** The kind of an implementation path, by its suffix. */
export function implementationKindOf(path: string): ImplementationKind {
  return path.endsWith(SUBPROCESS_DESCRIPTOR_SUFFIX) ? 'subprocess' : 'esm';
}

/**
 * True when `path` is inside `dir` — not `dir` itself, not an escape.
 *
 * The escape is the `..` **segment**, not the prefix: `..caps` is a child
 * whose name starts with two dots, and `pcl build` accepts it as one.
 */
function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

/**
 * The folder a project keeps its capability implementations in.
 *
 * `capabilities.dir` is read from the manifest and **confined to the project**:
 * `../elsewhere` is refused here rather than resolved, because a manifest is a
 * file a dependency can ship. An unreadable or malformed `pcl.json` is not a
 * reason to invent a folder — it throws, and the CLI reports it.
 */
export function resolveImplementationDir(root: string): string {
  const manifest = join(root, 'pcl.json');
  let declared: unknown;
  if (existsSync(manifest)) {
    let parsed: PCLPackage;
    try {
      parsed = JSON.parse(readFileSync(manifest, 'utf8')) as PCLPackage;
    } catch (error) {
      throw new CapabilityImplementationError(
        'invalid-descriptor',
        '(manifest)',
        `${manifest} is not valid JSON, so the capability implementation folder cannot be read`,
        { file: manifest, cause: error }
      );
    }
    declared = parsed.capabilities?.dir;
  }

  if (declared === undefined) return join(root, CAPABILITY_IMPLEMENTATION_DIR);

  if (typeof declared !== 'string' || declared.trim() === '') {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      '(manifest)',
      `"capabilities.dir" in ${manifest} must be a non-empty relative path, got ${JSON.stringify(declared)}`,
      { file: manifest }
    );
  }
  if (isAbsolute(declared)) {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      '(manifest)',
      `"capabilities.dir" in ${manifest} must be relative to the project, got the absolute path ${declared}`,
      { file: manifest }
    );
  }

  const dir = resolvePath(root, declared);
  if (!isInside(root, dir)) {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      '(manifest)',
      `"capabilities.dir" in ${manifest} points outside the project (${declared}); implementations live in the project, so the folder must too`,
      { file: manifest }
    );
  }
  return dir;
}

/**
 * The project resolver the analyzer and the CLI both ask.
 *
 * Beyond the injectable `CapabilityImplementationResolver` contract it adds
 * `implementedNames()`, which the CLI needs and the analyzer does not: the
 * analyzer asks about names a `.pcl` declared, while the CLI must populate
 * `RuntimeConfig.capabilities` for a session whose files are not loaded yet.
 */
export class ProjectCapabilityResolver implements CapabilityImplementationResolver {
  /**
   * @param root the project root (`findProjectRoot`)
   * @param dir   the implementation folder, absolute and inside `root`
   */
  constructor(
    readonly root: string,
    readonly dir: string
  ) {}

  /** The paths that would have matched, whether or not they exist. */
  candidates(name: string): readonly string[] {
    this.requireIdentifier(name);
    return ALL_SUFFIXES.map((suffix) => join(this.dir, `${name}${suffix}`));
  }

  /**
   * Every implementation found for this name — zero, one, or the ambiguity.
   *
   * Each hit is returned as its **real** path and only after the D7 check: a
   * symlink leading out of the folder throws rather than resolving, because a
   * silent drop would read as "not implemented" and send the author looking
   * for a file that is right there.
   *
   * The folder itself is held to the same rule against the project root: the
   * manifest check in `resolveImplementationDir` is lexical, so a
   * `capabilities` that is a link out of the project passes it, and would make
   * the whole folder the door D7 closes for a single file.
   *
   * A hit is an **exact** directory entry, not whatever `existsSync` accepts.
   * Windows and macOS compare names case-insensitively, so asking the
   * filesystem found `Analyze.mjs` for a declared `analyze` there and not on
   * Linux: one project, two verdicts, and a returned path whose casing was
   * the declaration's rather than the file's.
   */
  resolve(name: string): readonly string[] {
    this.requireIdentifier(name);

    let realDir: string;
    let entries: ReadonlySet<string>;
    try {
      realDir = realpathSync(this.dir);
      entries = new Set(readdirSync(realDir));
    } catch {
      // No folder at all: nothing is implemented. The analyzer's D5 refusal
      // names the candidates, so the author is told what to create.
      return [];
    }

    const realRoot = realpathSync(this.root);
    if (!isInside(realRoot, realDir)) {
      throw new CapabilityImplementationError(
        'outside-folder',
        name,
        `"${name}" cannot be resolved: the implementation folder ${this.dir} resolves to ${realDir}, ` +
          `which is outside the project ${realRoot} — implementations live in the project, so the folder must too`,
        { file: this.dir }
      );
    }

    const found: string[] = [];
    for (const suffix of ALL_SUFFIXES) {
      const entry = `${name}${suffix}`;
      if (!entries.has(entry)) continue;
      const candidate = join(this.dir, entry);
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        // A dangling link: the name is listed and nothing is behind it, so
        // there is no implementation to load — as before this check existed.
        continue;
      }
      if (!isInside(realDir, real)) {
        throw new CapabilityImplementationError(
          'outside-folder',
          name,
          `"${name}" resolves to ${real}, which is outside the implementation folder ${realDir} — ` +
            `a link out of the folder is refused, because the folder would otherwise be a door to any path on this machine`,
          { file: candidate }
        );
      }
      found.push(real);
    }
    return found;
  }

  /**
   * Every name this project implements, from the folder's own top-level files.
   *
   * **Top level only**: subdirectories are never scanned, which is what makes
   * shared code possible without it becoming a capability — `capabilities/`
   * holds one file per declared name, and `capabilities/lib/helpers.ts` is just
   * a module those files import.
   *
   * A file whose base name is not an identifier (`my-helper.ts`) is skipped: no
   * declaration can name it, so there is nothing to refuse. Returned sorted, so
   * two runs of the same project agree whatever order the filesystem lists in.
   */
  implementedNames(): readonly string[] {
    let entries: readonly string[];
    try {
      entries = readdirSync(this.dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() || entry.isSymbolicLink())
        .map((entry) => entry.name);
    } catch {
      return [];
    }

    const names = new Set<string>();
    for (const entry of entries) {
      const suffix = ALL_SUFFIXES.find((candidate) =>
        entry.endsWith(candidate)
      );
      if (suffix === undefined) continue;
      const name = entry.slice(0, entry.length - suffix.length);
      if (CAPABILITY_NAME.test(name)) names.add(name);
    }
    return [...names].sort();
  }

  private requireIdentifier(name: string): void {
    if (CAPABILITY_NAME.test(name)) return;
    throw new CapabilityImplementationError(
      'invalid-name',
      name,
      `"${name}" is not a simple identifier, so it is not resolved to a file at all — ` +
        `a capability is found by its declared name, never by a path`
    );
  }
}

/**
 * The resolver for the project `from` sits in, or null when there is none.
 *
 * Null is the fail-closed answer, not an absence of opinion: a `.pcl` that
 * arrived from a registry or an HTTP body has no project around it, so nothing
 * implements its `fn` declarations and ADR-026 D5 refuses them.
 */
export function createProjectCapabilityResolver(
  from: string = process.cwd()
): ProjectCapabilityResolver | null {
  const root = findProjectRoot(from);
  if (root === null) return null;
  return new ProjectCapabilityResolver(root, resolveImplementationDir(root));
}
