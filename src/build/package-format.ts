/**
 * PCL Package Format
 * Defines the structure of pcl.json (PCL project manifest)
 */

import type { SkillLock, SkillSourcesConfig } from './skill-sources';
import { readSkillSourcesConfig } from './skill-sources';
export type { SkillLock, SkillSourcesConfig } from './skill-sources';

/**
 * PCL Package Manifest (pcl.json)
 */
export interface PCLPackage {
  // Package metadata
  name: string;
  version: string;
  description?: string;
  license?: string;
  author?: string | Author;
  homepage?: string;
  repository?: string | Repository;

  // Entry points (ADR-078): what the package exposes.
  /** The main `.pcl` file, relative to the project root. */
  main?: string;
  /** Names of the exported personas the package exposes. */
  personas?: string[];
  /** Names of the exported teams the package exposes. */
  teams?: string[];
  /** Names of the exported workflows the package exposes. */
  workflows?: string[];
  /** Names of the exported skills the package exposes. */
  skills?: string[];

  // Dependencies
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;

  // Build configuration
  build?: BuildConfig;

  /**
   * Where this project keeps its capability implementations (ADR-026 D4).
   *
   * The folder is named **here**, in the manifest, and never in a `.pcl`: a
   * `.pcl` travels, and a file that could name a path would designate code on
   * the machine that reads it (ADR-013 D1).
   */
  capabilities?: CapabilitiesConfig;

  /**
   * The project's human-approval settings (ADR-031 D29): `within` is the
   * timeout an `approval` entry or step uses when it declares none of its own
   * (`"15m"`, 1s…24h). Absent, such an approval is refused — PCL never picks
   * how long a human has.
   */
  approval?: ApprovalConfig;

  /**
   * Where a skill name the project cannot resolve locally is looked up
   * (ADR-081 D7): one registry backend of the user's **global**
   * configuration, one scope for bare names, and the closed list of
   * organisations an explicit `@org/…` reference may name. Absent: no remote
   * step exists — no network, no lock read. Validated by
   * `readSkillSourcesConfig` (`build/skill-sources`).
   */
  skillSources?: SkillSourcesConfig;

  // Publishing
  files?: string[];
  private?: boolean;

  // Metadata
  keywords?: string[];
  engines?: {
    pcl?: string;
    node?: string;
  };
}

export interface Author {
  name: string;
  email?: string;
  url?: string;
}

export interface Repository {
  type: string;
  url: string;
  directory?: string;
}

/** Human-approval settings (ADR-031). */
export interface ApprovalConfig {
  within?: string;
}

/** Capability implementation settings (ADR-026 D4). */
export interface CapabilitiesConfig {
  /**
   * Folder holding one implementation per declared name, relative to the
   * project root. Defaults to `capabilities`. Must stay inside the project.
   */
  dir?: string;
}

export interface BuildConfig {
  // Output directory
  outDir?: string; // Default: "dist"

  // Source directory
  srcDir?: string; // Default: "src"

  // Target formats
  targets?: BuildTarget[];

  // Include/exclude patterns
  include?: string[];
  exclude?: string[];

  // Bundling options
  bundle?: boolean; // Bundle dependencies
  minify?: boolean; // Minify output
  sourcemap?: boolean; // Generate sourcemaps

  // Type checking
  strict?: boolean; // Strict type checking
  skipTypeCheck?: boolean; // Skip type checking
}

export type BuildTarget =
  | 'prompt' // Generate prompts
  | 'json' // Generate JSON
  | 'yaml' // Generate YAML
  | 'typescript' // Generate TypeScript
  | 'markdown' // Generate documentation
  | 'python'; // A program's types for a Python host (ADR-073 D5)

/**
 * PCL Lock File (pcl-lock.json)
 */
export interface PCLLockFile {
  version: string; // Lock file format version
  packageVersion: string; // Package version when locked
  lockfileVersion: number; // Lockfile format version (1, 2, 3...)

  // Dependency tree
  dependencies?: Record<string, LockDependency>;
  devDependencies?: Record<string, LockDependency>;

  // Integrity hashes
  integrity?: Record<string, string>;

  /**
   * Remote skills pinned on first use (ADR-081 D7, R4), by the reference as
   * written: a bare name (`python-basics`) or an explicit `@org/…`
   * specifier. Every writer of the lock reads and keeps this section.
   */
  skills?: Record<string, SkillLock>;
}

export interface LockDependency {
  version: string;
  /** The artifact's identity in the registry it was resolved from (`registry:<id>`). */
  resolved?: string;
  /**
   * Where it was fetched: the configured backend's network location with
   * every credential stripped (`postgres://host:5432/db`), or null when the
   * backend has none (a json-file or SQLite registry, an injected registry)
   * — never a host path, never a fabricated URL. Provenance for a reader:
   * the integrity is what a later install verifies, never this field.
   */
  url?: string | null;
  integrity?: string; // Integrity hash (SHA-512)
  dependencies?: Record<string, string>; // Nested dependencies
}

/**
 * Default package.json template
 */
export const DEFAULT_PACKAGE: Partial<PCLPackage> = {
  version: '1.0.0',
  main: 'src/index.pcl',
  build: {
    outDir: 'dist',
    srcDir: 'src',
    targets: ['prompt', 'json'],
    bundle: false,
    minify: false,
    sourcemap: false,
    strict: false,
  },
  engines: {
    pcl: '^1.0.0',
    node: '>=20.0.0',
  },
};

/** The entry-point lists of a manifest (ADR-078 D2). */
export const ENTRY_POINT_FIELDS = [
  'personas',
  'teams',
  'workflows',
  'skills',
] as const;
export type EntryPointField = (typeof ENTRY_POINT_FIELDS)[number];

/** The declaration kind each list names. */
export const ENTRY_POINT_KIND: Readonly<Record<EntryPointField, string>> = {
  personas: 'persona',
  teams: 'team',
  workflows: 'workflow',
  skills: 'skill',
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True when `path` is absolute, or climbs out of the project. */
function outsideProject(path: string): boolean {
  return (
    path.startsWith('/') ||
    path.startsWith('\\') ||
    /^[A-Za-z]:/.test(path) ||
    path.split(/[\\/]/).includes('..')
  );
}

/**
 * Validate package.json
 */
export function validatePackage(pkg: PCLPackage): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // Required fields
  if (!pkg.name) {
    errors.push('Missing required field: name');
  } else {
    // Validate name format (npm package name rules)
    const namePattern =
      /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
    if (!namePattern.test(pkg.name)) {
      errors.push(
        `Invalid package name: "${pkg.name}". Must follow npm naming rules (lowercase, hyphens, dots, underscores)`
      );
    }
  }

  if (!pkg.version) {
    errors.push('Missing required field: version');
  } else {
    // Validate semver format
    const semverPattern =
      /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;
    if (!semverPattern.test(pkg.version)) {
      errors.push(
        `Invalid version: "${pkg.version}". Must follow semver format (e.g., 1.0.0)`
      );
    }
  }

  // A manifest names no command to run (ADR-013, ADR-078 D1).
  if (Object.hasOwn(pkg, 'scripts')) {
    errors.push(
      'pcl.json declares "scripts", which PCL never runs: move them to package.json, where npm runs them'
    );
  }

  // Validate main file (ADR-078 D3)
  if (pkg.main !== undefined) {
    if (typeof pkg.main !== 'string' || !pkg.main.endsWith('.pcl')) {
      errors.push(
        `Main file must be a .pcl file, got: ${JSON.stringify(pkg.main)}`
      );
    } else if (outsideProject(pkg.main)) {
      errors.push(
        `Invalid main: "${pkg.main}". Must be a relative path inside the project`
      );
    }
  }

  // Entry-point lists are names of declarations (ADR-078 D2).
  for (const field of ENTRY_POINT_FIELDS) {
    const names: unknown = pkg[field];
    if (names === undefined) continue;
    if (!Array.isArray(names)) {
      errors.push(
        `Invalid ${field}: must be a list of ${ENTRY_POINT_KIND[field]} names`
      );
      continue;
    }
    const seen = new Set<string>();
    for (const name of names as unknown[]) {
      if (typeof name !== 'string' || !IDENTIFIER.test(name)) {
        errors.push(
          `Invalid ${field} entry ${JSON.stringify(name)}: list the name of an exported ${ENTRY_POINT_KIND[field]}, not a file or a pattern`
        );
      } else if (seen.has(name)) {
        errors.push(`${field} lists "${name}" twice`);
      } else {
        seen.add(name);
      }
    }
  }

  // Where remote skills come from (ADR-081 D7): checked here so `pcl build`
  // and `pcl install` refuse what loading would.
  if (Object.hasOwn(pkg, 'skillSources')) {
    const sources = readSkillSourcesConfig(pkg.skillSources);
    if (!sources.ok) errors.push(sources.message);
  }

  // Validate build targets
  if (pkg.build?.targets) {
    const validTargets: BuildTarget[] = [
      'prompt',
      'json',
      'yaml',
      'typescript',
      'markdown',
      'python',
    ];
    for (const target of pkg.build.targets) {
      if (!validTargets.includes(target)) {
        errors.push(
          `Invalid build target: "${target}". Must be one of: ${validTargets.join(', ')}`
        );
      }
    }
  }

  // Validate the capability implementation folder (ADR-026 D4). Reported here
  // rather than discovered when a run resolves a `fn`: `pcl build` reads this
  // manifest, and a folder pointing outside the project is a manifest defect.
  const dir = pkg.capabilities?.dir;
  if (dir !== undefined) {
    if (typeof dir !== 'string' || dir.trim() === '') {
      errors.push(
        `Invalid capabilities.dir: ${JSON.stringify(dir)}. Must be a non-empty path relative to the project root`
      );
    } else if (outsideProject(dir)) {
      errors.push(
        `Invalid capabilities.dir: "${dir}". Must be a relative path inside the project — implementations live in the project, so the folder must too`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Merge package configurations (for overrides)
 */
export function mergePackages(
  base: PCLPackage,
  override: Partial<PCLPackage>
): PCLPackage {
  return {
    ...base,
    ...override,
    dependencies: {
      ...base.dependencies,
      ...override.dependencies,
    },
    devDependencies: {
      ...base.devDependencies,
      ...override.devDependencies,
    },
    build: {
      ...base.build,
      ...override.build,
    },
  };
}
