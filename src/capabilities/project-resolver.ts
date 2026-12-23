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
import { findManifestRoot } from '../cli/config/project-root';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  VERIFIER_ID_PATTERN,
  type CapabilityImplementationResolver,
} from '../types';
import { CapabilityImplementationError } from './errors';
import { parseApprovalDuration } from '../compose/approval';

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

/**
 * The infix that puts a resource resolver in its own namespace (ADR-015 A17):
 * `capabilities/<id>.resolver.ts`, `.js`, `.mjs` or `<id>.resolver.cap.json`.
 *
 * A capability name is an identifier, with no dot, so `<name>.ts` and
 * `<id>.resolver.ts` can never be the same file, and the capability scan
 * (`implementedNames`) skips every resolver file by construction. The id maps
 * to the file name verbatim: a resolver id is lowercase segments separated by
 * `.` or `-` (`VERIFIER_ID_PATTERN`), with no separator, no leading dot and no
 * `..`, so it is never a path.
 */
export const RESOLVER_FILE_INFIX = '.resolver';

/** Win32 device names: `con.resolver.ts` would name the console, not a file. */
const WINDOWS_DEVICE_NAMES =
  /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/;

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
 *
 * Exported because it is **the** confinement of a project path: the import
 * resolver (ADR-037 D2) uses it through `confineToProject`, rather than a
 * second copy of the rule.
 */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

/** Why a path was not confined to the project, for the caller's message. */
export type ConfinementFailure =
  | { readonly reason: 'outside' }
  | { readonly reason: 'missing' }
  | { readonly reason: 'case'; readonly actual: string }
  | { readonly reason: 'link'; readonly real: string };

export type ConfinedPath =
  | { readonly ok: true; readonly real: string }
  | ({ readonly ok: false } & ConfinementFailure);

/**
 * The real path of `path`, if it is a file or folder **inside** the project
 * `root` — the confinement of ADR-026 D7, for a path a `.pcl` wrote
 * (ADR-037 D2):
 *
 * - lexically inside the root, then every segment an **exact** directory
 *   entry: Windows and macOS would otherwise accept `Lib/Shared.pcl` for
 *   `lib/shared.pcl`, and the same project would load on one machine and not
 *   on another — the reason `resolve` above matches entries, not `existsSync`;
 * - then the **real** path (links followed) still inside the real root: a
 *   link inside the project that points out of it is the door D7 closes.
 */
export function confineToProject(root: string, path: string): ConfinedPath {
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  const lexical = resolvePath(path);
  const base = isInside(root, lexical)
    ? root
    : isInside(realRoot, lexical)
      ? realRoot
      : null;
  if (base === null) return { ok: false, reason: 'outside' };

  let dir = base;
  for (const segment of relative(base, lexical).split(sep)) {
    let entries: readonly string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return { ok: false, reason: 'missing' };
    }
    if (!entries.includes(segment)) {
      const lower = segment.toLowerCase();
      const actual = entries.find((entry) => entry.toLowerCase() === lower);
      return actual === undefined
        ? { ok: false, reason: 'missing' }
        : { ok: false, reason: 'case', actual };
    }
    dir = join(dir, segment);
  }

  let real: string;
  try {
    real = realpathSync(lexical);
  } catch {
    // Listed, and nothing behind it: a dangling link.
    return { ok: false, reason: 'missing' };
  }
  if (!isInside(realRoot, real)) return { ok: false, reason: 'link', real };
  return { ok: true, real };
}

/**
 * The project's approval timeout (`pcl.json` → `approval.within`, ADR-031
 * D29), in milliseconds, or null when the manifest declares none. A value that
 * is not a duration within 1s…24h throws: a malformed default is not a reason
 * to fall back to none, nor to a number PCL would have to invent.
 */
export function resolveApprovalWithin(root: string): number | null {
  const manifest = join(root, 'pcl.json');
  if (!existsSync(manifest)) return null;
  let parsed: PCLPackage;
  try {
    parsed = JSON.parse(readFileSync(manifest, 'utf8')) as PCLPackage;
  } catch (error) {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      '(manifest)',
      `${manifest} is not valid JSON, so the approval timeout cannot be read`,
      { file: manifest, cause: error }
    );
  }
  const declared = parsed.approval?.within;
  if (declared === undefined) return null;
  const ms = parseApprovalDuration(declared);
  if (ms === null) {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      '(manifest)',
      `"approval.within" in ${manifest} must be a duration between 1s and 24h such as "15m", got ${JSON.stringify(declared)}`,
      { file: manifest }
    );
  }
  return ms;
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

  /**
   * The paths that would have matched, whether or not they exist.
   *
   * A key's segments before the last are folders, each checked before it
   * becomes one: `Owner::name` (an interface's `fn`, an override — ADR-040)
   * is `<dir>/<Owner>/<name>.<ext>`, and a capability declared in `module
   * Tools` is `<dir>/Tools/<name>.<ext>` (ADR-041 D3) — `Tools::Owner::name`
   * when it is owned too.
   */
  candidates(name: string): readonly string[] {
    const { folders, base } = this.requireKey(name);
    const folder = join(this.dir, ...folders);
    return ALL_SUFFIXES.map((suffix) => join(folder, `${base}${suffix}`));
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
    const { folders, base } = this.requireKey(name);
    return this.resolveEntries(
      name,
      ALL_SUFFIXES.map((suffix) => `${base}${suffix}`),
      folders
    );
  }

  /**
   * Every file implementing the resource resolver `id` (ADR-015 A17):
   * `<id>.resolver.ts|.js|.mjs|.cap.json`, under exactly the confinement a
   * capability gets — the same lookup, not a copy of it.
   */
  resolveResolver(id: string): readonly string[] {
    this.requireResolverId(id);
    return this.resolveEntries(
      id,
      ALL_SUFFIXES.map((suffix) => `${id}${RESOLVER_FILE_INFIX}${suffix}`)
    );
  }

  /** The resolver files that would have matched, whether or not they exist. */
  resolverCandidates(id: string): readonly string[] {
    this.requireResolverId(id);
    return ALL_SUFFIXES.map((suffix) =>
      join(this.dir, `${id}${RESOLVER_FILE_INFIX}${suffix}`)
    );
  }

  /**
   * Every resolver id the folder implements, from its top-level files — the
   * LSP's completion list and the CLI's load list. Sorted.
   */
  resolverIds(): readonly string[] {
    const ids = new Set<string>();
    for (const entry of this.topLevelFiles()) {
      const suffix = ALL_SUFFIXES.find((candidate) =>
        entry.endsWith(`${RESOLVER_FILE_INFIX}${candidate}`)
      );
      if (suffix === undefined) continue;
      const id = entry.slice(
        0,
        entry.length - RESOLVER_FILE_INFIX.length - suffix.length
      );
      if (isResolverId(id)) ids.add(id);
    }
    return [...ids].sort();
  }

  /**
   * The confined lookup both namespaces share: exact directory entries, real
   * paths, the folder held inside the project and every hit inside the folder.
   */
  private resolveEntries(
    name: string,
    wanted: readonly string[],
    /** The subfolders a key's leading segments name: modules, then an owner. */
    folders: readonly string[] = []
  ): readonly string[] {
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

    // Each subfolder is held to the folder's own rule (D7): an exact entry —
    // `Searchable` is not `searchable` on any platform — whose real path
    // stays inside the implementation folder. A subfolder that is a link out
    // of it would be the door D7 closes, one level down; checked at every
    // level, so a link two levels down is refused as one at the first.
    let folder = this.dir;
    let realFolder = realDir;
    for (const segment of folders) {
      if (!entries.has(segment)) return [];
      folder = join(folder, segment);
      try {
        realFolder = realpathSync(folder);
        entries = new Set(readdirSync(realFolder));
      } catch {
        return [];
      }
      if (!isInside(realDir, realFolder)) {
        throw new CapabilityImplementationError(
          'outside-folder',
          name,
          `"${name}" cannot be resolved: ${folder} resolves to ${realFolder}, which is outside the implementation folder ${realDir} — ` +
            `an owner's or a module's folder is held inside it like every implementation`,
          { file: folder }
        );
      }
    }

    const found: string[] = [];
    for (const entry of wanted) {
      if (!entries.has(entry)) continue;
      const candidate = join(folder, entry);
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        // A dangling link: the name is listed and nothing is behind it, so
        // there is no implementation to load — as before this check existed.
        continue;
      }
      if (!isInside(realFolder, real) || !isInside(realDir, real)) {
        throw new CapabilityImplementationError(
          'outside-folder',
          name,
          `"${name}" resolves to ${real}, which is outside the implementation folder ${realFolder} — ` +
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
    const names = new Set<string>();
    for (const entry of this.topLevelFiles()) {
      const suffix = ALL_SUFFIXES.find((candidate) =>
        entry.endsWith(candidate)
      );
      if (suffix === undefined) continue;
      const name = entry.slice(0, entry.length - suffix.length);
      if (CAPABILITY_NAME.test(name)) names.add(name);
    }
    return [...names].sort();
  }

  /** The folder's top-level files and links; none when it does not exist. */
  private topLevelFiles(): readonly string[] {
    try {
      return readdirSync(this.dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() || entry.isSymbolicLink())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  private requireResolverId(id: string): void {
    if (isResolverId(id)) return;
    throw new CapabilityImplementationError(
      'invalid-name',
      id,
      `"${id}" is not a resolver id this folder can hold — lowercase segments separated by "." or "-", ` +
        `whose first segment is not a Windows device name — so it is not resolved to a file at all`
    );
  }

  /**
   * A key's segments, each refused **before** it touches the disk:
   * identifiers — `name`, `Owner::name` (ADR-040), with the path of the
   * modules declaring it in front (ADR-041 D3) — none a Windows device name:
   * `nul.ts` or `con/search.ts` would open a device, not a file.
   */
  private requireKey(key: string): {
    readonly folders: readonly string[];
    readonly base: string;
  } {
    const segments = key.split('::');
    const valid = segments.every(
      (segment) =>
        CAPABILITY_NAME.test(segment) &&
        !WINDOWS_DEVICE_NAMES.test(segment.toLowerCase())
    );
    if (!valid) {
      throw new CapabilityImplementationError(
        'invalid-name',
        key,
        `"${key}" is not a capability key — identifiers joined by :: (name, Owner::name, Module::Owner::name), none of them a Windows device name — ` +
          `so it is not resolved to a file at all: a capability is found by its declared name, never by a path`
      );
    }
    return { folders: segments.slice(0, -1), base: segments.at(-1)! };
  }
}

/**
 * Whether `id` is a resolver id that can name a file on every platform: the
 * resolver id pattern, bounded, and not a Win32 device name before its first
 * dot (`con.x.resolver.ts` would open the console on Windows).
 */
function isResolverId(id: string): boolean {
  if (id.length === 0 || id.length > 128 || !VERIFIER_ID_PATTERN.test(id)) {
    return false;
  }
  return !WINDOWS_DEVICE_NAMES.test(id.split('.')[0]!);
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
  // The root must hold a pcl.json (ADR-066 R3, extended to implementations
  // by decision of 2026-12-18): a `.pcl/` folder alone may be a tool's, left
  // in a parent, and would make the whole parent the project whose
  // `capabilities/` folder holds code PCL runs. No pcl.json, no
  // implementation — and no resource resolver, which this resolver finds too.
  const found = findManifestRoot(from);
  if (!found.ok) return null;
  const root = found.root;
  return new ProjectCapabilityResolver(root, resolveImplementationDir(root));
}
