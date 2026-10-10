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
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import type { RegistryManager } from '../registry/manager';
import type { Result } from '../types';
import { Err as err, Ok as ok } from '../types';
import type { PCLSkill } from './skill-loader';
import { loadSkillFromFile, parseSkillMd } from './skill-loader';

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
  /** Allow remote skill loading */
  allowRemote?: boolean;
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
 * The returned path is not guaranteed to exist: the published package's `files`
 * list does not include `stdlib/`. Resolution then fails with "Standard library
 * skill not found" instead of silently reading some other directory.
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
  private cache = new Map<string, PCLSkill>();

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
    if (this.options.cache && this.cache.has(ref)) {
      const skill = this.cache.get(ref)!;
      return ok({
        skill,
        source: 'cache',
        type: SkillRefType.INLINE,
        cached: true,
      });
    }

    // Parse reference
    const parsed = this.parseRef(ref);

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
      this.cache.set(ref, result.value.skill);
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

    // Local file path: ./path/to/skill.md or /abs/path/skill.md
    if (ref.startsWith('./') || ref.startsWith('../') || ref.startsWith('/')) {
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
    const name = ref.split('/').pop()?.replace(/\.md$/, '') || 'local-skill';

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
   * Resolve registry reference
   */
  private async resolveRegistry(
    ref: SkillRef
  ): Promise<Result<SkillResolutionResult, Error>> {
    if (!this.options.registry) {
      return err(new Error('Registry not configured'));
    }

    const { org, package: pkg, name, version } = ref.parsed;

    // Build registry query
    const query = `${org}/${pkg}/${name}`;
    const fullRef = version ? `${query}@${version}` : query;

    try {
      // Query registry
      const searchResult = await this.options.registry.search({
        query: fullRef,
        filter: { type: 'skill' as any },
        pagination: { limit: 1, offset: 0 },
      });

      if (!searchResult.ok || searchResult.value.length === 0) {
        return err(new Error(`Skill not found in registry: ${fullRef}`));
      }

      const artifact = searchResult.value[0].artifact;
      if (!artifact) {
        return err(new Error(`Artifact not found for skill: ${fullRef}`));
      }

      // Parse skill content
      const content = artifact.payload
        ? JSON.stringify(artifact.payload)
        : artifact.source;
      const skill = parseSkillMd(content);

      return ok({
        skill,
        source: `registry:${fullRef}`,
        type: SkillRefType.REGISTRY,
        cached: false,
      });
    } catch (error) {
      return err(
        error instanceof Error
          ? error
          : new Error(`Failed to resolve registry skill: ${fullRef}`)
      );
    }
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
        new Error(`Standard library skill not found: ${ref.parsed.name}`)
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

    try {
      // Fetch remote skill
      const response = await fetch(url);

      if (!response.ok) {
        return err(
          new Error(`Failed to fetch remote skill: ${response.statusText}`)
        );
      }

      const content = await response.text();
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
      const skill = await loadSkillFromFile(path);

      return ok({
        skill,
        source: path,
        type,
        cached: false,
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
