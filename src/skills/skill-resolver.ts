/**
 * Skill Resolver
 *
 * Resolves skill references to actual skill definitions:
 * - Local skills (.claude/skills/ directory)
 * - Registry skills (@org/package/skill format)
 * - Standard library skills (<category>/<name>/SKILL.md under the stdlib root)
 * - Remote skills (URLs)
 */

import { existsSync, readdirSync, statSync } from 'fs';
import { createHash } from 'node:crypto';
import { readFile } from 'fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import type { RegistryManager } from '../registry/manager';
import type { Result } from '../types';
import { Err as err, Ok as ok } from '../types';
import type { PCLSkill } from './skill-loader';
import { parseSkillMd } from './skill-loader';
import { parseScopedName } from '../registry/scope';

/** One exact semantic version: what an install pins. A range is refused. */
const EXACT_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const sha256Of = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Skill reference types
 */
export enum SkillRefType {
  /** Local file path */
  LOCAL = 'local',
  /** Registry reference (@org/package/skill) */
  REGISTRY = 'registry',
  /** Standard library (a bare skill name, located under the stdlib root) */
  STDLIB = 'stdlib',
  /** Remote URL */
  REMOTE = 'remote',
  /** Inline skill definition */
  INLINE = 'inline',
}

/**
 * Skill reference
 */
export interface SkillRef {
  /** Reference type */
  type: SkillRefType;
  /** Original reference string */
  ref: string;
  /** Parsed components */
  parsed: SkillRefParsed;
}

/**
 * Parsed skill reference components
 */
export interface SkillRefParsed {
  /** Organization (for registry refs) */
  org?: string;
  /** Package name (for registry refs) */
  package?: string;
  /** Skill name */
  name: string;
  /** Version (for registry refs) */
  version?: string;
  /** File path (for local refs) */
  path?: string;
  /** URL (for remote refs) */
  url?: string;
}

/**
 * Skill resolution result
 */
export interface SkillResolutionResult {
  /** Resolved skill */
  skill: PCLSkill;
  /** Source of resolution */
  source: string;
  /** Resolution type */
  type: SkillRefType;
  /** Whether skill was cached */
  cached: boolean;
  /** The registry artifact it was read from: what an install counts a download against. */
  artifactId?: string;
  /**
   * Exactly what was read, pinned: `stdlib:<category>/<name>`,
   * `registry:@org/package/name@<version>` or `file:<absolute path>`. An
   * install records it beside the SKILL.md, so a bare `from "<name>"` can be
   * traced to the document it composes, and a second install from another
   * source is refused rather than overwriting it.
   */
  identity?: string;
  /** SHA-256 (hex) of the document text read. */
  sha256?: string;
  /** The document text read, byte for byte: what an install writes. */
  document?: string;
}

/**
 * Skill resolution options
 */
export interface SkillResolverOptions {
  /** Base directory for resolving local paths */
  baseDir?: string;
  /** Path to .claude/skills directory */
  claudeSkillsDir?: string;
  /** Path to stdlib directory */
  stdlibDir?: string;
  /** Registry manager for resolving registry refs */
  registry?: RegistryManager;
  /** Enable caching */
  cache?: boolean;
  /**
   * Allow `https://` skill references. Off by default. A remote SKILL.md is
   * fetched without following redirects, within `REMOTE_SKILL_TIMEOUT_MS`
   * and `REMOTE_SKILL_MAX_BYTES`.
   */
  allowRemote?: boolean;
}

/** How long a remote SKILL.md may take to arrive. */
export const REMOTE_SKILL_TIMEOUT_MS = 10_000;
/** The largest remote SKILL.md read; a longer body is refused, not cut. */
export const REMOTE_SKILL_MAX_BYTES = 1024 * 1024;

/** The body of `response` as UTF-8, refused past `maxBytes` while reading. */
async function boundedText(
  response: Response,
  maxBytes: number
): Promise<string> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(
        `Remote skill is larger than ${maxBytes} bytes; it was not read`
      );
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Buffer.concat(chunks)
  );
}

/**
 * Locate the standard library shipped with this installation.
 *
 * This module runs from `src/skills/` under tsx and vitest and from the
 * bundled `dist/` tree in an installed package; those sit at different depths,
 * so the root is found by walking up to the nearest directory holding a
 * `package.json` — the package root — and taking its `stdlib/`. The walk stops
 * at that boundary, so a consuming project's own `stdlib/` is never picked up.
 *
 * The published package ships `stdlib/` (`package.json` `files`). The path is
 * still not guaranteed to exist — a trimmed install, a custom layout — and
 * resolution then fails with "Standard library skill not found" instead of
 * silently reading some other directory.
 */
export function defaultStdlibDir(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));

  let dir = moduleDir;
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) {
      return join(dir, 'stdlib');
    }

    const parent = dirname(dir);
    if (parent === dir) {
      // No package root above this module: fall back to the source layout.
      return join(moduleDir, '..', '..', 'stdlib');
    }
    dir = parent;
  }
}

/**
 * Skill Resolver
 */
export class SkillResolver {
  private options: Required<SkillResolverOptions>;
  private cache = new Map<string, SkillResolutionResult>();

  constructor(options: SkillResolverOptions = {}) {
    this.options = {
      baseDir: options.baseDir || process.cwd(),
      claudeSkillsDir:
        options.claudeSkillsDir || join(process.cwd(), '.claude', 'skills'),
      stdlibDir: options.stdlibDir || defaultStdlibDir(),
      registry: options.registry || undefined!,
      cache: options.cache ?? true,
      allowRemote: options.allowRemote ?? false,
    };
  }

  /**
   * Resolve a skill reference to a skill definition
   */
  async resolve(ref: string): Promise<Result<SkillResolutionResult, Error>> {
    // Check cache first
    // The cached resolution keeps where it came from: an install pins the
    // identity it records, and "cache" names no document.
    if (this.options.cache && this.cache.has(ref)) {
      return ok({ ...this.cache.get(ref)!, cached: true });
    }

    // Parse reference
    let parsed: SkillRef;
    try {
      parsed = this.parseRef(ref);
    } catch (error) {
      return err(error instanceof Error ? error : new Error(String(error)));
    }

    // Resolve based on type
    let result: Result<SkillResolutionResult, Error>;

    switch (parsed.type) {
      case SkillRefType.LOCAL:
        result = await this.resolveLocal(parsed);
        break;

      case SkillRefType.REGISTRY:
        result = await this.resolveRegistry(parsed);
        break;

      case SkillRefType.STDLIB:
        result = await this.resolveStdlib(parsed);
        break;

      case SkillRefType.REMOTE:
        result = await this.resolveRemote(parsed);
        break;

      default:
        return err(new Error(`Unknown skill reference type: ${parsed.type}`));
    }

    // Cache successful resolution
    if (result.ok && this.options.cache) {
      this.cache.set(ref, result.value);
    }

    return result;
  }

  /**
   * Resolve multiple skill references
   */
  async resolveMany(
    refs: string[]
  ): Promise<Map<string, Result<SkillResolutionResult, Error>>> {
    const results = new Map<string, Result<SkillResolutionResult, Error>>();

    // Resolve in parallel
    await Promise.all(
      refs.map(async (ref) => {
        const result = await this.resolve(ref);
        results.set(ref, result);
      })
    );

    return results;
  }

  /**
   * Parse skill reference string
   */
  parseRef(ref: string): SkillRef {
    // Registry reference: @org/package/skill[@version]
    if (ref.startsWith('@')) {
      return this.parseRegistryRef(ref);
    }

    // Remote URL: http(s)://...
    if (ref.startsWith('http://') || ref.startsWith('https://')) {
      return this.parseRemoteRef(ref);
    }

    // Local file path, either separator: ./skill.md, ..\skill.md, /abs/skill.md, C:\abs\skill.md
    if (/^\.\.?[\\/]/.test(ref) || isAbsolute(ref)) {
      return this.parseLocalRef(ref);
    }

    // Standard library: skill-name
    return this.parseStdlibRef(ref);
  }

  /**
   * Parse registry reference: @org/package/skill[@version]
   */
  private parseRegistryRef(ref: string): SkillRef {
    const match = ref.match(/^@([^/]+)\/([^/]+)\/([^@]+)(?:@(.+))?$/);

    if (!match) {
      throw new Error(`Invalid registry reference: ${ref}`);
    }

    const [, org, pkg, name, version] = match;

    return {
      type: SkillRefType.REGISTRY,
      ref,
      parsed: { org, package: pkg, name, version },
    };
  }

  /**
   * Parse remote URL reference
   */
  private parseRemoteRef(ref: string): SkillRef {
    try {
      new URL(ref); // Validate URL
    } catch {
      throw new Error(`Invalid URL: ${ref}`);
    }

    const name = ref.split('/').pop()?.replace(/\.md$/, '') || 'remote-skill';

    return {
      type: SkillRefType.REMOTE,
      ref,
      parsed: { name, url: ref },
    };
  }

  /**
   * Parse local file reference
   */
  private parseLocalRef(ref: string): SkillRef {
    const absPath = resolve(this.options.baseDir, ref);
    const name =
      ref.split(/[\\/]/).pop()?.replace(/\.md$/, '') || 'local-skill';

    return {
      type: SkillRefType.LOCAL,
      ref,
      parsed: { name, path: absPath },
    };
  }

  /**
   * Parse standard library reference
   */
  private parseStdlibRef(ref: string): SkillRef {
    return {
      type: SkillRefType.STDLIB,
      ref,
      parsed: { name: ref },
    };
  }

  /**
   * Resolve local file reference
   */
  private async resolveLocal(
    ref: SkillRef
  ): Promise<Result<SkillResolutionResult, Error>> {
    const path = ref.parsed.path!;

    if (!existsSync(path)) {
      // Try .claude/skills directory
      const claudePath = join(
        this.options.claudeSkillsDir,
        `${ref.parsed.name}.md`
      );

      if (existsSync(claudePath)) {
        return this.loadSkillFromPath(claudePath, SkillRefType.LOCAL);
      }

      return err(new Error(`Skill file not found: ${path}`));
    }

    return this.loadSkillFromPath(path, SkillRefType.LOCAL);
  }

  /**
   * Resolve `@org/package/name[@version]` by **exact** identity.
   *
   * It was a ranked text search taking the first hit: an artefact whose
   * description mentioned "acme/tools/code-review" could outrank, and be
   * installed as, `@acme/tools/code-review`, and the `@version` suffix was
   * search text, never compared with a version (dependency confusion,
   * CWE-427/829). Now: the artefact whose scoped name is exactly the
   * reference (its slug, unique among live artefacts — ADR-079), a skill,
   * published; then exactly the version asked for, or its head when none is.
   * No match, a yanked or unpublished version, a version range, or a document
   * naming another skill is refused. Ranked search stays `pcl skill search`'s.
   */
  private async resolveRegistry(
    ref: SkillRef
  ): Promise<Result<SkillResolutionResult, Error>> {
    if (!this.options.registry) {
      return err(new Error('Registry not configured'));
    }
    const registry = this.options.registry;
    const { org, package: pkg, name, version } = ref.parsed;
    const scoped = `@${org}/${pkg}/${name}`;
    if (parseScopedName(scoped) === null) {
      return err(
        new Error(
          `"${ref.ref}" is not a registry reference: write @org/package/skill[@version], each part lowercase letters, digits and hyphens`
        )
      );
    }
    if (version !== undefined && !EXACT_VERSION.test(version)) {
      return err(
        new Error(
          `"${ref.ref}" asks for "${version}", which is not one version: an install pins an exact version (${scoped}@1.2.0)`
        )
      );
    }

    const read = await registry.readBySlug(scoped);
    // A backend's own error can carry its connection string: never forwarded
    // (ADR-081 R7.1). The reference and the operation are named instead.
    if (!read.ok) {
      return err(
        new Error(`the registry could not be read while looking up ${scoped}`)
      );
    }
    const artifact = read.value;
    if (
      artifact === null ||
      artifact.type !== 'skill' ||
      artifact.deleted ||
      artifact.metadata.name !== scoped
    ) {
      return err(
        new Error(
          `No skill ${scoped} in the registry. A registry reference matches one artefact exactly; look for similar names with: pcl skill search ${name}`
        )
      );
    }
    // Provenance (ADR-079): a scoped name under an organisation nobody claims
    // was written without any ownership check — before ADR-079, or by an
    // import, which carries no membership. Public: needs read access only.
    const standing = await registry.scopeStanding(artifact.id);
    if (!standing.ok) {
      return err(
        new Error(
          `The provenance of ${scoped} cannot be checked: the registry could not be read`
        )
      );
    }
    if (standing.value !== 'claimed') {
      return err(
        new Error(
          `@${org} is not claimed: the provenance of ${scoped} is unverified; an administrator assigns the organisation with pcl registry org set`
        )
      );
    }
    if (!artifact.published) {
      return err(
        new Error(`${scoped} exists in the registry but is not published`)
      );
    }

    const wanted = version ?? artifact.metadata.version;
    const found = await registry.getVersion(artifact.id, wanted);
    if (!found.ok) {
      return err(
        new Error(
          `the registry could not be read while looking up ${scoped}@${wanted}`
        )
      );
    }
    const snapshot = found.value;
    if (snapshot === null) {
      const listed = await registry.listVersions(artifact.id);
      const known = listed.ok
        ? listed.value.map((v) => v.version).join(', ')
        : '(the versions could not be listed)';
      return err(
        new Error(
          `${scoped} has no version ${wanted}. Versions: ${known || 'none'}`
        )
      );
    }
    if (snapshot.version !== wanted) {
      return err(
        new Error(
          `${scoped}@${wanted} was answered with version ${snapshot.version}: refused`
        )
      );
    }
    if (snapshot.yanked) {
      return err(
        new Error(
          `${scoped}@${wanted} is yanked${snapshot.yankReason ? `: ${snapshot.yankReason}` : ''}. Install another version`
        )
      );
    }
    if (!snapshot.published) {
      return err(new Error(`${scoped}@${wanted} is not published`));
    }

    let skill: PCLSkill;
    try {
      skill = parseSkillMd(snapshot.source);
    } catch (error) {
      return err(
        new Error(
          `${scoped}@${wanted} is not a SKILL.md: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
    if (skill.name !== name) {
      return err(
        new Error(
          `${scoped}@${wanted} holds a skill named "${skill.name}", not "${name}": refused`
        )
      );
    }

    const identity = `registry:${scoped}@${wanted}`;
    return ok({
      skill,
      source: identity,
      type: SkillRefType.REGISTRY,
      cached: false,
      artifactId: artifact.id,
      identity,
      sha256: sha256Of(snapshot.source),
      document: snapshot.source,
    });
  }

  /**
   * Resolve standard library reference
   */
  private async resolveStdlib(
    ref: SkillRef
  ): Promise<Result<SkillResolutionResult, Error>> {
    const path = this.findStdlibSkill(ref.parsed.name);

    if (!path) {
      return err(
        new Error(
          `Standard library skill not found: ${ref.parsed.name}. A bare name is looked up in the standard library only, never in a registry: a registry skill is installed as @org/package/skill[@version]`
        )
      );
    }

    return this.loadSkillFromPath(path, SkillRefType.STDLIB);
  }

  /**
   * Locate a standard library skill on disk.
   *
   * The library stores each skill as `<category>/<name>/SKILL.md`. A flat
   * `<name>.md` and an uncategorised `<name>/SKILL.md` are also accepted so
   * that custom stdlib directories keep working.
   *
   * The name is used as a single path segment and is rejected if it contains
   * a separator or traversal, so a reference cannot escape the stdlib root.
   */
  private findStdlibSkill(name: string): string | null {
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..') {
      return null;
    }

    const root = this.options.stdlibDir;
    const direct = [join(root, `${name}.md`), join(root, name, 'SKILL.md')];

    for (const candidate of direct) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }

    let categories: string[];
    try {
      categories = readdirSync(root);
    } catch {
      return null;
    }

    for (const category of categories) {
      const candidate = join(root, category, name, 'SKILL.md');
      try {
        if (
          statSync(join(root, category)).isDirectory() &&
          existsSync(candidate)
        ) {
          return candidate;
        }
      } catch {
        // Unreadable entry - keep looking
      }
    }

    return null;
  }

  /**
   * Resolve remote URL reference
   */
  private async resolveRemote(
    ref: SkillRef
  ): Promise<Result<SkillResolutionResult, Error>> {
    if (!this.options.allowRemote) {
      return err(new Error('Remote skill loading is disabled'));
    }

    const url = ref.parsed.url!;
    // A skill is prompt text: one read in clear could be rewritten on the way.
    if (new URL(url).protocol !== 'https:') {
      return err(
        new Error(`Remote skills are fetched over https only, not ${url}`)
      );
    }

    try {
      // No redirect is followed: one could leave https or reach a host the
      // caller never named.
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(REMOTE_SKILL_TIMEOUT_MS),
      });

      if (!response.ok) {
        return err(
          new Error(`Failed to fetch remote skill: ${response.statusText}`)
        );
      }

      const content = await boundedText(response, REMOTE_SKILL_MAX_BYTES);
      const skill = parseSkillMd(content);

      return ok({
        skill,
        source: `remote:${url}`,
        type: SkillRefType.REMOTE,
        cached: false,
      });
    } catch (error) {
      return err(
        error instanceof Error
          ? error
          : new Error(`Failed to load remote skill: ${url}`)
      );
    }
  }

  /**
   * Load skill from file path
   */
  private async loadSkillFromPath(
    path: string,
    type: SkillRefType
  ): Promise<Result<SkillResolutionResult, Error>> {
    try {
      if (!path.endsWith('.md')) {
        throw new Error(
          'Unsupported skill format. Use .md for Claude Code format'
        );
      }
      const text = await readFile(path, 'utf-8');
      const skill = parseSkillMd(text);
      const identity =
        type === SkillRefType.STDLIB
          ? `stdlib:${relative(this.options.stdlibDir, path)
              .split(sep)
              .join('/')
              .replace(/\/SKILL\.md$/, '')
              .replace(/\.md$/, '')}`
          : `file:${resolve(path)}`;

      return ok({
        skill,
        source: path,
        type,
        cached: false,
        identity,
        sha256: sha256Of(text),
        document: text,
      });
    } catch (error) {
      return err(
        error instanceof Error
          ? error
          : new Error(`Failed to load skill: ${path}`)
      );
    }
  }

  /**
   * Clear resolution cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): { size: number; keys: string[] } {
    return {
      size: this.cache.size,
      keys: Array.from(this.cache.keys()),
    };
  }
}
