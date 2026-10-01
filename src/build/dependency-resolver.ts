/**
 * PCL Dependency Resolution
 * Resolve and install PCL package dependencies
 */

import type { PCLPackage } from './package-format';
import { InvalidRangeError, maxSatisfying } from './semver-range';

/**
 * Where published versions come from.
 *
 * Supplied by the caller — the CLI backs it with the configured registry — so
 * this module never opens a transport of its own and never answers from a
 * placeholder. A resolver without a source refuses rather than guessing.
 */
export interface VersionSource {
  /** Every version published for `name`, in any order. */
  versions(name: string): Promise<readonly string[]>;
  /**
   * What `name@version` declares it depends on.
   *
   * Optional: a source that cannot answer leaves transitive dependencies
   * unresolved rather than reporting an empty set as if it had checked.
   */
  manifestOf?(
    name: string,
    version: string
  ): Promise<{
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly integrity?: string;
  } | null>;
}

/** A dependency could not be resolved, with what the source does publish. */
export class UnresolvableDependencyError extends Error {
  constructor(
    readonly packageName: string,
    readonly versionSpec: string,
    readonly available: readonly string[]
  ) {
    super(
      available.length === 0
        ? `No version of "${packageName}" is published in the registry ` +
            `(needed ${versionSpec})`
        : `No published version of "${packageName}" satisfies ${versionSpec}. ` +
            `Available: ${[...available].sort().join(', ')}`
    );
    this.name = 'UnresolvableDependencyError';
  }
}

export interface DependencyNode {
  name: string;
  version: string;
  versionSpec: string;
  dependencies: Map<string, DependencyNode>;
  devDependencies: Map<string, DependencyNode>;
  /** Where the version came from, as the source labelled it. */
  resolved: string;
  integrity?: string;
}

export interface DependencyTree {
  root: DependencyNode;
  flattened: Map<string, DependencyNode>;
}

export interface ResolveOptions {
  /**
   * Where published versions come from.
   *
   * Required: resolution without a source is what produced `'1.0.0'` for every
   * dependency.
   */
  source: VersionSource;
  /** Label for the resolved location, recorded on each node. */
  registry?: string;
  production?: boolean;
  verbose?: boolean;
}

/**
 * Resolve dependency tree for a package
 */
export async function resolveDependencies(
  pkg: PCLPackage,
  options: ResolveOptions
): Promise<DependencyTree> {
  // A provenance label, not a download URL: it used to default to
  // `https://registry.pcl.dev`, a host no client in this repository contacts,
  // and the resolved location read as if a fetch had happened.
  const registry = options.registry ?? 'registry';

  // Create root node
  const root: DependencyNode = {
    name: pkg.name,
    version: pkg.version,
    versionSpec: pkg.version,
    dependencies: new Map(),
    devDependencies: new Map(),
    resolved: '',
  };

  // Resolve dependencies
  if (pkg.dependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.dependencies)) {
      const node = await resolveDependency(
        name,
        versionSpec,
        registry,
        new Set(),
        options
      );
      root.dependencies.set(name, node);
    }
  }

  // Resolve dev dependencies (unless --production)
  if (!options.production && pkg.devDependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.devDependencies)) {
      const node = await resolveDependency(
        name,
        versionSpec,
        registry,
        new Set(),
        options
      );
      root.devDependencies.set(name, node);
    }
  }

  // Flatten dependency tree
  const flattened = flattenDependencyTree(root);

  return { root, flattened };
}

/**
 * Resolve a single dependency recursively
 */
async function resolveDependency(
  name: string,
  versionSpec: string,
  registry: string,
  visited: Set<string>,
  options: ResolveOptions
): Promise<DependencyNode> {
  const key = `${name}@${versionSpec}`;

  // Check for circular dependencies
  if (visited.has(key)) {
    throw new Error(`Circular dependency detected: ${key}`);
  }
  visited.add(key);

  const version = await resolveVersion(name, versionSpec, options);
  const metadata = await fetchPackageMetadata(name, version, options);

  // Create node
  const node: DependencyNode = {
    name,
    version,
    versionSpec,
    dependencies: new Map(),
    devDependencies: new Map(),
    resolved: `${registry}:${name}@${version}`,
    integrity: metadata.integrity,
  };

  // Resolve transitive dependencies
  if (metadata.dependencies) {
    for (const [depName, depVersionSpec] of Object.entries(
      metadata.dependencies
    )) {
      const depNode = await resolveDependency(
        depName,
        depVersionSpec,
        registry,
        new Set(visited),
        options
      );
      node.dependencies.set(depName, depNode);
    }
  }

  return node;
}

/**
 * The highest published version of `name` that satisfies `versionSpec`.
 *
 * Every shape goes through the same path — exact, `latest`, caret, tilde and
 * comparison bounds — because they are all the same question asked of the
 * published list. The five functions this replaces each answered without
 * consulting it.
 */
async function resolveVersion(
  name: string,
  versionSpec: string,
  options: ResolveOptions
): Promise<string> {
  const available = await options.source.versions(name);

  let resolved: string | null;
  try {
    resolved = maxSatisfying(available, versionSpec);
  } catch (cause) {
    if (cause instanceof InvalidRangeError) {
      throw new Error(
        `"${name}" is required at ${versionSpec}, which is not a version range`,
        { cause }
      );
    }
    throw cause;
  }

  if (resolved === null) {
    throw new UnresolvableDependencyError(name, versionSpec, available);
  }

  if (options.verbose) {
    console.log(`Resolved ${name}@${versionSpec} to ${resolved}`);
  }
  return resolved;
}

/**
 * What `name@version` declares it depends on.
 *
 * A source that cannot answer yields no dependencies **and says so** when
 * verbose, rather than reporting an empty set as a checked result.
 */
async function fetchPackageMetadata(
  name: string,
  version: string,
  options: ResolveOptions
): Promise<{
  dependencies?: Readonly<Record<string, string>>;
  integrity?: string;
}> {
  if (options.source.manifestOf === undefined) {
    if (options.verbose) {
      console.log(
        `The version source cannot read manifests, so transitive ` +
          `dependencies of ${name}@${version} are not resolved`
      );
    }
    return {};
  }

  const manifest = await options.source.manifestOf(name, version);
  return manifest ?? {};
}

/**
 * Flatten dependency tree to map of unique packages
 */
function flattenDependencyTree(
  root: DependencyNode
): Map<string, DependencyNode> {
  const flattened = new Map<string, DependencyNode>();

  function traverse(node: DependencyNode) {
    // Add dependencies
    for (const [name, dep] of node.dependencies) {
      // Only add if not already present (deduplication)
      if (flattened.has(name)) {
        // Check for version conflicts
        const existing = flattened.get(name)!;
        if (existing.version !== dep.version) {
          console.warn(
            `Warning: Version conflict for ${name}: ${existing.version} vs ${dep.version}`
          );
        }
      } else {
        flattened.set(name, dep);
        traverse(dep);
      }
    }

    // Add dev dependencies
    for (const [name, dep] of node.devDependencies) {
      if (!flattened.has(name)) {
        flattened.set(name, dep);
        traverse(dep);
      }
    }
  }

  traverse(root);

  return flattened;
}

/**
 * Check for dependency conflicts in tree
 */
export function checkDependencyConflicts(tree: DependencyTree): Array<{
  package: string;
  versions: string[];
}> {
  const conflicts: Array<{ package: string; versions: string[] }> = [];
  const versionMap = new Map<string, Set<string>>();

  // Collect all versions for each package
  function traverse(node: DependencyNode) {
    for (const [name, dep] of node.dependencies) {
      if (!versionMap.has(name)) {
        versionMap.set(name, new Set());
      }
      versionMap.get(name)!.add(dep.version);
      traverse(dep);
    }

    for (const [name, dep] of node.devDependencies) {
      if (!versionMap.has(name)) {
        versionMap.set(name, new Set());
      }
      versionMap.get(name)!.add(dep.version);
      traverse(dep);
    }
  }

  traverse(tree.root);

  // Find conflicts (packages with multiple versions)
  for (const [name, versions] of versionMap) {
    if (versions.size > 1) {
      conflicts.push({
        package: name,
        versions: Array.from(versions),
      });
    }
  }

  return conflicts;
}

/**
 * Validate dependency tree integrity
 */
export function validateDependencyTree(tree: DependencyTree): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  function traverse(node: DependencyNode, path: string[] = []) {
    const currentPath = [...path, `${node.name}@${node.version}`];

    // Check for circular dependencies
    if (path.includes(`${node.name}@${node.version}`)) {
      errors.push(`Circular dependency: ${currentPath.join(' -> ')}`);
      return;
    }

    // Validate dependencies
    for (const [, dep] of node.dependencies) {
      traverse(dep, currentPath);
    }

    // Validate dev dependencies
    for (const [, dep] of node.devDependencies) {
      traverse(dep, currentPath);
    }
  }

  traverse(tree.root);

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Calculate install order from dependency tree
 */
export function calculateInstallOrder(tree: DependencyTree): string[] {
  const order: string[] = [];
  const visited = new Set<string>();

  function traverse(node: DependencyNode) {
    const key = `${node.name}@${node.version}`;

    if (visited.has(key)) {
      return;
    }

    // Visit dependencies first (depth-first)
    for (const dep of node.dependencies.values()) {
      traverse(dep);
    }

    for (const dep of node.devDependencies.values()) {
      traverse(dep);
    }

    // Then add current node
    if (node.name) {
      // Skip root
      order.push(key);
      visited.add(key);
    }
  }

  traverse(tree.root);

  return order;
}
