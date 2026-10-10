/**
 * PCL Install Command
 * Install dependencies for PCL projects
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import type { PCLLockFile, PCLPackage } from '../../build/package-format.js';
import { validatePackage } from '../../build/package-format.js';
import { maxSatisfying } from '../../build/semver-range.js';
import type { IRegistry } from '../../registry/interfaces.js';
import { createRegistry } from '../config/registry.js';
import {
  publishedArtifact,
  registryVersionSource,
} from '../registry-version-source.js';

// Color utilities
// A local colour table with an unconditional `color()` stood here, so every
// line this command printed stayed coloured under `--no-color`, under
// NO_COLOR and on a pipe. The shared helper is the one `--no-color` switches
// off; the keys used here all exist in it.
import { color } from '../utils/colors.js';

interface InstallOptions {
  config?: string; // Path to pcl.json
  save?: boolean; // Save to dependencies
  saveDev?: boolean; // Save to devDependencies
  verbose?: boolean;
  production?: boolean; // Skip devDependencies
  /**
   * Registry to resolve and install from.
   *
   * Defaults to the one the CLI is configured against. Injectable so a test —
   * or a host embedding the CLI — can supply its own, instead of the command
   * being testable only against a placeholder that resolved everything to
   * `1.0.0`.
   */
  registry?: IRegistry;
}

/**
 * Install PCL packages
 */
export async function installCommand(
  packages: string[] = [],
  options: InstallOptions = {}
): Promise<void> {
  const cwd = process.cwd();
  const configPath = options.config || join(cwd, 'pcl.json');
  const lockPath = join(cwd, 'pcl-lock.json');

  // Load pcl.json
  if (!existsSync(configPath)) {
    console.error(color('red', 'Error: pcl.json not found'));
    console.log(color('dim', 'Run "pcl init" to create a new project'));
    process.exit(1);
  }

  const pkg: PCLPackage = JSON.parse(readFileSync(configPath, 'utf-8'));

  // Validate package
  const validation = validatePackage(pkg);
  if (!validation.valid) {
    console.error(color('red', 'Error: Invalid pcl.json:'));
    for (const error of validation.errors) {
      console.error(color('red', `  - ${error}`));
    }
    process.exit(1);
  }

  // Load existing lock file if it exists
  let lockFile: PCLLockFile | null = null;
  if (existsSync(lockPath)) {
    try {
      lockFile = JSON.parse(readFileSync(lockPath, 'utf-8'));
    } catch (error) {
      console.warn(color('yellow', 'Warning: Could not parse pcl-lock.json'));
    }
  }

  // The registry the CLI is configured against, unless the caller supplied one.
  // Opened once: resolution and install both read it, and a command that cannot
  // reach a registry must say so rather than write placeholder packages.
  const registry = options.registry ?? (await createRegistry());

  if (packages.length > 0) {
    await installPackages(registry, packages, pkg, lockFile, cwd, options);
  } else {
    await installAllDependencies(registry, pkg, lockFile, cwd, options);
  }

  // Save updated pcl.json if --save or --save-dev was used (atomic write)
  if ((options.save || options.saveDev) && packages.length > 0) {
    const tempConfig = `${configPath}.tmp`;
    await writeFile(tempConfig, JSON.stringify(pkg, null, 2), 'utf-8');
    await import('fs').then((fs) => fs.promises.rename(tempConfig, configPath));
    console.log(color('green', '\n✓ Updated pcl.json'));
  }

  // Generate/update lock file (atomic write)
  const newLockFile = await generateLockFile(registry, pkg, cwd, options);
  const tempLock = `${lockPath}.tmp`;
  await writeFile(tempLock, JSON.stringify(newLockFile, null, 2), 'utf-8');
  await import('fs').then((fs) => fs.promises.rename(tempLock, lockPath));
  console.log(color('green', '✓ Updated pcl-lock.json'));

  console.log(color('cyan', '\n✨ Installation complete!\n'));
}

/**
 * Install specific packages
 */
async function installPackages(
  registry: IRegistry,
  packages: string[],
  pkg: PCLPackage,
  lockFile: PCLLockFile | null,
  cwd: string,
  options: InstallOptions
): Promise<void> {
  console.log(color('cyan', `Installing ${packages.length} package(s)...\n`));

  let installedCount = 0;
  let errorCount = 0;

  for (const packageSpec of packages) {
    try {
      const { name, version } = parsePackageSpec(packageSpec);

      if (options.verbose) {
        console.log(color('dim', `Installing ${name}@${version}...`));
      }

      // Resolve package version
      const resolvedVersion = await resolvePackageVersion(
        registry,
        name,
        version,
        options
      );

      // Download and install package
      await downloadPackage(registry, name, resolvedVersion, cwd, options);

      // Update package.json dependencies
      if (options.save) {
        pkg.dependencies = pkg.dependencies || {};
        pkg.dependencies[name] = version || resolvedVersion;
      } else if (options.saveDev) {
        pkg.devDependencies = pkg.devDependencies || {};
        pkg.devDependencies[name] = version || resolvedVersion;
      }

      console.log(color('green', `✓ ${name}@${resolvedVersion}`));
      installedCount++;
    } catch (error) {
      console.error(
        color(
          'red',
          `✗ ${packageSpec}: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      errorCount++;
    }
  }

  console.log(
    color(
      'cyan',
      `\nPackage installation: ${installedCount} succeeded, ${errorCount} failed`
    )
  );

  if (errorCount > 0) {
    process.exit(1);
  }
}

/**
 * Install all dependencies from pcl.json
 */
async function installAllDependencies(
  registry: IRegistry,
  pkg: PCLPackage,
  lockFile: PCLLockFile | null,
  cwd: string,
  options: InstallOptions
): Promise<void> {
  const deps = pkg.dependencies || {};
  const devDeps = options.production ? {} : pkg.devDependencies || {};

  const allDeps = { ...deps, ...devDeps };
  const depCount = Object.keys(allDeps).length;

  if (depCount === 0) {
    console.log(color('yellow', 'No dependencies to install'));
    return;
  }

  console.log(color('cyan', `Installing ${depCount} package(s)...\n`));

  let installedCount = 0;
  let errorCount = 0;

  // Install dependencies
  for (const [name, versionSpec] of Object.entries(deps)) {
    try {
      const version = lockFile?.dependencies?.[name]?.version || versionSpec;

      if (options.verbose) {
        console.log(color('dim', `Installing ${name}@${version}...`));
      }

      const resolvedVersion = await resolvePackageVersion(
        registry,
        name,
        version,
        options
      );
      await downloadPackage(registry, name, resolvedVersion, cwd, options);

      console.log(color('green', `✓ ${name}@${resolvedVersion}`));
      installedCount++;
    } catch (error) {
      console.error(
        color(
          'red',
          `✗ ${name}: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      errorCount++;
    }
  }

  // Install dev dependencies (unless --production)
  if (!options.production) {
    for (const [name, versionSpec] of Object.entries(devDeps)) {
      try {
        const version =
          lockFile?.devDependencies?.[name]?.version || versionSpec;

        if (options.verbose) {
          console.log(color('dim', `Installing ${name}@${version} (dev)...`));
        }

        const resolvedVersion = await resolvePackageVersion(
          registry,
          name,
          version,
          options
        );
        await downloadPackage(registry, name, resolvedVersion, cwd, options);

        console.log(color('green', `✓ ${name}@${resolvedVersion} (dev)`));
        installedCount++;
      } catch (error) {
        console.error(
          color(
            'red',
            `✗ ${name}: ${error instanceof Error ? error.message : String(error)}`
          )
        );
        errorCount++;
      }
    }
  }

  console.log(
    color(
      'cyan',
      `\nInstallation: ${installedCount} succeeded, ${errorCount} failed`
    )
  );

  if (errorCount > 0) {
    process.exit(1);
  }
}

/**
 * Parse package specification (name@version)
 */
function parsePackageSpec(spec: string): { name: string; version?: string } {
  const atIndex = spec.lastIndexOf('@');

  if (atIndex <= 0) {
    // No version specified or scoped package without version
    return { name: spec };
  }

  // Check if @ is part of scope
  if (spec.startsWith('@')) {
    const secondAt = spec.indexOf('@', 1);
    if (secondAt === -1) {
      // Scoped package without version
      return { name: spec };
    }
    return {
      name: spec.substring(0, secondAt),
      version: spec.substring(secondAt + 1),
    };
  }

  return {
    name: spec.substring(0, atIndex),
    version: spec.substring(atIndex + 1),
  };
}

/**
 * Resolve package version from registry
 */
async function resolvePackageVersion(
  registry: IRegistry,
  name: string,
  version: string | undefined,
  options: InstallOptions
): Promise<string> {
  const range = version ?? 'latest';
  const available = await registryVersionSource(registry).versions(name);

  if (options.verbose) {
    console.log(
      color(
        'dim',
        `  ${name}: ${available.length} version(s) published, resolving ${range}`
      )
    );
  }

  const resolved = maxSatisfying(available, range);
  if (resolved === null) {
    // Refused, not defaulted: this function used to return '1.0.0' for
    // anything it could not resolve, and the caller printed it as a success.
    throw new Error(
      available.length === 0
        ? `"${name}" is not published in the configured registry. ` +
            `Add it with \`pcl registry create\`, or point the CLI at a ` +
            `registry that has it.`
        : `No published version of "${name}" satisfies ${range}. ` +
            `Available: ${[...available].sort().join(', ')}`
    );
  }
  return resolved;
}

/**
 * Download and install a package
 */
async function downloadPackage(
  registry: IRegistry,
  name: string,
  version: string,
  cwd: string,
  options: InstallOptions
): Promise<void> {
  const artifact = await publishedArtifact(registry, name, version);
  if (artifact === null) {
    // The version was resolved from this registry a moment ago, so its absence
    // means the registry changed under us. Reported rather than written as an
    // empty directory.
    throw new Error(
      `"${name}@${version}" disappeared from the registry between ` +
        `resolution and install`
    );
  }

  const packageDir = join(cwd, 'pcl_modules', name);
  await mkdir(packageDir, { recursive: true });

  // The artifact's own source, not a placeholder: the previous version wrote a
  // `package.json` with a name and a version and nothing else, and the command
  // reported success.
  await writeFile(join(packageDir, `${name}.pcl`), artifact.source, 'utf-8');
  await writeFile(
    join(packageDir, 'pcl.json'),
    `${JSON.stringify(
      {
        name: artifact.metadata.name,
        version: artifact.metadata.version,
        description: artifact.metadata.description,
        license: artifact.metadata.license,
        main: `${name}.pcl`,
      },
      null,
      2
    )}\n`,
    'utf-8'
  );

  if (options.verbose) {
    console.log(color('dim', `  Installing to ${packageDir}`));
    console.log(
      color('dim', `  Wrote ${artifact.source.length} bytes of source`)
    );
  }
}

/**
 * Generate lock file from current dependencies
 */
async function generateLockFile(
  registry: IRegistry,
  pkg: PCLPackage,
  cwd: string,
  options: InstallOptions
): Promise<PCLLockFile> {
  const lockFile: PCLLockFile = {
    version: '1.0.0',
    packageVersion: pkg.version,
    lockfileVersion: 1,
    dependencies: {},
    devDependencies: {},
    integrity: {},
  };

  // Add dependencies to lock file
  if (pkg.dependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.dependencies)) {
      const resolvedVersion = await resolvePackageVersion(
        registry,
        name,
        versionSpec as string,
        options
      );
      lockFile.dependencies![name] = await lockEntry(
        registry,
        name,
        resolvedVersion
      );
    }
  }

  // Add dev dependencies to lock file (unless --production)
  if (!options.production && pkg.devDependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.devDependencies)) {
      const resolvedVersion = await resolvePackageVersion(
        registry,
        name,
        versionSpec as string,
        options
      );
      lockFile.devDependencies![name] = await lockEntry(
        registry,
        name,
        resolvedVersion
      );
    }
  }

  return lockFile;
}

/**
 * One lock-file entry, from what the registry actually holds.
 *
 * The three fields were `https://registry.pcl.dev/…` with a `TODO`, an empty
 * integrity string and an empty dependency set — a lock file that locked
 * nothing while reading as if it did. `resolved` now names the artifact in the
 * configured registry, and `integrity` is a SHA-256 of the source that was
 * written, so a later install can tell the file changed.
 */
async function lockEntry(
  registry: IRegistry,
  name: string,
  version: string
): Promise<{
  version: string;
  resolved: string;
  integrity: string;
  dependencies: Record<string, string>;
}> {
  const artifact = await publishedArtifact(registry, name, version);
  if (artifact === null) {
    throw new Error(
      `Cannot lock "${name}@${version}": it is not in the configured registry`
    );
  }

  return {
    version,
    resolved: `registry:${artifact.id}`,
    integrity: `sha256-${createHash('sha256')
      .update(artifact.source)
      .digest('base64')}`,
    // A PCL artifact carries no dependency manifest, so there is nothing to
    // record here. Empty because it is empty, not because it was not read.
    dependencies: {},
  };
}
