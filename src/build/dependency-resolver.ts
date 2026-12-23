/**
 * PCL Dependency Resolution (ADR-077)
 *
 * Resolves a project's dependencies, and theirs, against published versions
 * only, for an install layout that holds one version per name
 * (`pcl_modules/<name>`). A cycle, two incompatible requirements of one name,
 * or a peer the tree does not satisfy is refused before anything is written.
 */

import type { PCLPackage } from './package-format';
import { InvalidRangeError, maxSatisfying, satisfies } from './semver-range';

/** What a published version declares it needs (ADR-077 D1). */
export interface PublishedManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly integrity?: string;
}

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
   * What `name@version` declares it depends on, read from its published
   * snapshot (ADR-077 C2).
   *
   * Optional, and `null` for a version published with no manifest: such a
   * version's own dependencies are unknown, never reported as an empty set as
   * if they had been checked — the tree lists it in `unknownManifests`.
   */
  manifestOf?(name: string, version: string): Promise<PublishedManifest | null>;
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

/** A package that depends, through any path, on itself. */
export class DependencyCycleError extends Error {
  constructor(readonly path: readonly string[]) {
    super(`Circular dependency: ${path.join(' -> ')}`);
    this.name = 'DependencyCycleError';
  }
}

/** One name required at ranges no single version satisfies. */
export class DependencyConflictError extends Error {
  constructor(
    readonly packageName: string,
    readonly installed: {
      readonly version: string;
      readonly requiredBy: string;
    },
    readonly wanted: {
      readonly versionSpec: string;
      readonly requiredBy: string;
    }
  ) {
    super(
      `"${packageName}" is required at ${wanted.versionSpec} by ${wanted.requiredBy}, ` +
        `but ${installed.requiredBy} already needs ${packageName}@${installed.version}, ` +
        `which that range excludes; pcl_modules holds one version of each package. ` +
        `Align the two ranges, or upgrade the package that needs the older one.`
    );
    this.name = 'DependencyConflictError';
  }
}

/** A resolved package's peer the rest of the tree does not satisfy. */
export class PeerDependencyError extends Error {
  constructor(
    readonly packageName: string,
    readonly peer: string,
    readonly versionSpec: string,
    readonly found: string | null
  ) {
    super(
      found === null
        ? `${packageName} needs the peer ${peer}@${versionSpec}, which nothing in this project installs. Add "${peer}": "${versionSpec}" to dependencies in pcl.json.`
        : `${packageName} needs the peer ${peer}@${versionSpec}, and this project installs ${peer}@${found}. Change the range of ${peer} in pcl.json to one ${versionSpec} accepts.`
    );
    this.name = 'PeerDependencyError';
  }
}

export interface DependencyNode {
  name: string;
  version: string;
  versionSpec: string;
  dependencies: Map<string, DependencyNode>;
  devDependencies: Map<string, DependencyNode>;
  /** What its published manifest asks of its consumers. */
  peerDependencies?: Readonly<Record<string, string>>;
  /** Where the version came from, as the source labelled it. */
  resolved: string;
  integrity?: string;
}

export interface DependencyTree {
  root: DependencyNode;
  /** One node per name: the install layout. The root is not part of it. */
  flattened: Map<string, DependencyNode>;
  /**
   * `name@version` of every resolved version the source says has no recorded
   * manifest (published before ADR-077): its own dependencies were not
   * resolved, and the caller says so.
   */
  unknownManifests: string[];
  /**
   * The source reads no manifests at all (`manifestOf` absent): nothing
   * transitive was resolved, for any package.
   */
  manifestsUnread: boolean;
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

/** Resolution state shared by one `resolveDependencies` call. */
interface Walk {
  readonly registry: string;
  readonly options: ResolveOptions;
  /** Resolved nodes by lower-cased name, and who first required each. */
  readonly byName: Map<string, { node: DependencyNode; requiredBy: string }>;
  readonly unknownManifests: string[];
}

/**
 * Resolve the dependency tree of a package.
 *
 * Depth first, in declaration order, so the same manifest and the same
 * published versions always give the same tree. A name already resolved is
 * reused when its version satisfies the new range, and refused otherwise.
 */
export async function resolveDependencies(
  pkg: PCLPackage,
  options: ResolveOptions
): Promise<DependencyTree> {
  // A provenance label, not a download URL: it used to default to
  // `https://registry.pcl.dev`, a host no client in this repository contacts,
  // and the resolved location read as if a fetch had happened.
  const registry = options.registry ?? 'registry';

  const root: DependencyNode = {
    name: pkg.name,
    version: pkg.version,
    versionSpec: pkg.version,
    dependencies: new Map(),
    devDependencies: new Map(),
    resolved: '',
  };
  const walk: Walk = {
    registry,
    options,
    byName: new Map(),
    unknownManifests: [],
  };
  const path = [pkg.name];

  for (const [name, versionSpec] of Object.entries(pkg.dependencies ?? {})) {
    root.dependencies.set(
      name,
      await resolveDependency(name, versionSpec, path, walk)
    );
  }
  if (!options.production) {
    for (const [name, versionSpec] of Object.entries(
      pkg.devDependencies ?? {}
    )) {
      root.devDependencies.set(
        name,
        await resolveDependency(name, versionSpec, path, walk)
      );
    }
  }

  const flattened = new Map<string, DependencyNode>();
  for (const { node } of walk.byName.values()) flattened.set(node.name, node);
  checkPeers(flattened);

  return {
    root,
    flattened,
    unknownManifests: walk.unknownManifests,
    manifestsUnread: options.source.manifestOf === undefined,
  };
}

/** Resolve one requirement, and what it requires, below `path`. */
async function resolveDependency(
  name: string,
  versionSpec: string,
  path: readonly string[],
  walk: Walk
): Promise<DependencyNode> {
  const key = name.toLowerCase();
  // Keyed by name, root included: a package that comes back under any range
  // is a cycle, and the flat layout could not hold it twice anyway.
  const start = path.findIndex((step) => step.toLowerCase() === key);
  if (start !== -1) {
    throw new DependencyCycleError([...path.slice(start), name]);
  }

  const requiredBy = path[path.length - 1]!;
  const known = walk.byName.get(key);
  if (known !== undefined) {
    if (!satisfies(known.node.version, versionSpec)) {
      throw new DependencyConflictError(
        name,
        { version: known.node.version, requiredBy: known.requiredBy },
        { versionSpec, requiredBy }
      );
    }
    return known.node;
  }

  const version = await resolveVersion(name, versionSpec, walk.options);
  const manifest = await fetchPackageMetadata(name, version, walk);

  const node: DependencyNode = {
    name,
    version,
    versionSpec,
    dependencies: new Map(),
    devDependencies: new Map(),
    ...(manifest?.peerDependencies !== undefined && {
      peerDependencies: manifest.peerDependencies,
    }),
    resolved: `${walk.registry}:${name}@${version}`,
    integrity: manifest?.integrity,
  };
  // Registered before its own dependencies: a diamond reuses it, and a
  // dependency that leads back to it is a cycle, not a second resolution.
  walk.byName.set(key, { node, requiredBy });

  const below = [...path, name];
  for (const [depName, depSpec] of Object.entries(
    manifest?.dependencies ?? {}
  )) {
    node.dependencies.set(
      depName,
      await resolveDependency(depName, depSpec, below, walk)
    );
  }
  return node;
}

/** Every peer of every resolved package, against the one installed version. */
function checkPeers(flattened: ReadonlyMap<string, DependencyNode>): void {
  const byKey = new Map(
    [...flattened.values()].map((node) => [node.name.toLowerCase(), node])
  );
  for (const node of flattened.values()) {
    for (const [peer, range] of Object.entries(node.peerDependencies ?? {})) {
      const installed = byKey.get(peer.toLowerCase());
      if (installed === undefined || !satisfies(installed.version, range)) {
        throw new PeerDependencyError(
          node.name,
          peer,
          range,
          installed?.version ?? null
        );
      }
    }
  }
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
 * What `name@version` declares; null when the source reads no manifests, or
 * — recorded in `unknownManifests` — when this version recorded none.
 */
async function fetchPackageMetadata(
  name: string,
  version: string,
  walk: Walk
): Promise<PublishedManifest | null> {
  if (walk.options.source.manifestOf === undefined) return null;
  const manifest = await walk.options.source.manifestOf(name, version);
  if (manifest === null) walk.unknownManifests.push(`${name}@${version}`);
  return manifest;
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
