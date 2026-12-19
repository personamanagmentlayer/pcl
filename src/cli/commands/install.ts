/**
 * PCL Install Command
 * Install dependencies for PCL projects
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import type {
  LockDependency,
  PCLLockFile,
  PCLPackage,
} from '../../build/package-format.js';
import { validatePackage } from '../../build/package-format.js';
import { textReferencesOf } from '../../compose/text-sources.js';
import {
  assertNotLink,
  assertTableFolderInside,
  tableFilesToInstall,
  tableTarget,
} from '../table-files.js';
import { parse } from '../../parser/index.js';
import { ErrorCode } from '../../types/index.js';
import { maxSatisfying } from '../../build/semver-range.js';
import type { IRegistry } from '../../registry/interfaces.js';
import {
  findProjectManifest,
  findProjectRoot,
} from '../config/project-root.js';
import { createRegistry } from '../config/registry.js';
import { installPolicy } from '../install-policy.js';
import {
  draftVersions,
  publishedArtifact,
  registryVersionSource,
  yankedVersions,
  type YankedVersion,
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
   * Re-resolve every dependency against the registry and rewrite the lock,
   * instead of installing the versions and integrities pcl-lock.json already
   * records. Without it, an existing lock is binding: the install uses its
   * versions verbatim and refuses a download whose content no longer
   * matches its recorded integrity.
   */
  update?: boolean;
  /**
   * Install an artifact that is not published, in any environment, with a
   * warning (ADR-062). Without it, only `--env dev` / `PCL_ENV=dev` does.
   */
  allowUnpublished?: boolean;
  /** `dev`, `staging` or `prod` (ADR-062); `PCL_ENV` otherwise, `prod` by default. */
  env?: string;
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

/** The options, with what the install policy decided about drafts. */
type ResolvedOptions = InstallOptions & {
  /** Drafts are offered, and installed with a warning naming `reason`. */
  readonly includeUnpublished: boolean;
  readonly reason: string | null;
};

/**
 * Install PCL packages
 */
export async function installCommand(
  packages: string[] = [],
  installOptions: InstallOptions = {}
): Promise<void> {
  // Decided first: an unknown environment is refused before anything is read
  // or written, rather than read as the most permissive one.
  const policy = installPolicy(installOptions);
  if (!policy.ok) {
    console.error(color('red', `Error: ${policy.error}`));
    process.exit(1);
  }
  const options: ResolvedOptions = {
    ...installOptions,
    includeUnpublished: policy.value.unpublished === 'warn',
    reason: policy.value.reason,
  };

  // Found by walking up, like `pcl build`, `git` and `npm`: installing from a
  // subdirectory of a project used to write `pcl-lock.json` and
  // `pcl_modules/` into that subdirectory instead of the project root,
  // because the lookup never left `process.cwd()`. An explicit `--config` is
  // taken as given, the same as in `pcl build`.
  const configPath = options.config ?? findProjectManifest();

  if (configPath === null || !existsSync(configPath)) {
    console.error(color('red', 'Error: pcl.json not found'));
    console.log(
      color(
        'dim',
        findProjectRoot() === null
          ? 'Run "pcl init" to create a new project'
          : 'This directory is inside a PCL project that has no pcl.json. Run "pcl init" at its root.'
      )
    );
    process.exit(1);
  }

  const cwd = dirname(configPath);
  const lockPath = join(cwd, 'pcl-lock.json');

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

  // Generate/update lock file (atomic write). A package named on the command
  // line is an explicit request to (re)resolve it, independent of --update:
  // otherwise `pcl install foo@2.0.0` would install 2.0.0 and then overwrite
  // the lock entry straight back to whatever version it held before.
  const requestedNames = new Set(
    packages.map((spec) => parsePackageSpec(spec).name)
  );
  const newLockFile = await generateLockFile(
    registry,
    pkg,
    lockFile,
    requestedNames,
    cwd,
    options
  );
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
  options: ResolvedOptions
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
  options: ResolvedOptions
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
      await installLockedOrResolved(
        registry,
        name,
        versionSpec as string,
        lockFile?.dependencies?.[name],
        cwd,
        options
      );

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
        await installLockedOrResolved(
          registry,
          name,
          versionSpec as string,
          lockFile?.devDependencies?.[name],
          cwd,
          options,
          ' (dev)'
        );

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
  options: ResolvedOptions
): Promise<string> {
  const range = version ?? 'latest';
  const available = await registryVersionSource(registry, {
    includeUnpublished: options.includeUnpublished,
  }).versions(name);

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
    // A yanked version is never resolved (ADR-065); the one the range would
    // have reached is named, with its reason, rather than "nothing matches".
    const yanked = await yankedVersions(registry, name);
    const withdrawn = maxSatisfying(
      yanked.map((entry) => entry.version),
      range
    );
    if (withdrawn !== null) {
      throw new Error(
        yankRefusal(
          name,
          yanked.find((entry) => entry.version === withdrawn)!,
          available
        )
      );
    }
  }
  if (resolved === null && !options.includeUnpublished) {
    // What exists only as a draft is named, so its author is told to publish
    // rather than that nothing is there.
    const drafts = await draftVersions(registry, name);
    const matching = maxSatisfying(drafts, range);
    if (matching !== null) {
      throw new Error(
        `"${name}@${matching}" exists in the registry but is not published, ` +
          `and this environment installs published artifacts only. Publish it ` +
          `(pcl registry publish), or install the draft with --env dev or ` +
          `--allow-unpublished.`
      );
    }
  }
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
 * Install one dependency from `pcl.json`, honouring an existing lock entry.
 *
 * With a lock entry and no `--update`, this installs exactly the locked
 * version — no registry round-trip through `resolvePackageVersion`, which
 * resolves a range and could silently land on a different version than the
 * one the lock recorded — and refuses a download whose content no longer
 * matches the locked integrity. Without a lock entry, or under `--update`,
 * it resolves `versionSpec` against the registry as before.
 */
async function installLockedOrResolved(
  registry: IRegistry,
  name: string,
  versionSpec: string,
  locked: LockDependency | undefined,
  cwd: string,
  options: ResolvedOptions,
  label = ''
): Promise<void> {
  const useLock = locked !== undefined && !options.update;
  const resolvedVersion = useLock
    ? locked.version
    : await resolvePackageVersion(registry, name, versionSpec, options);

  if (options.verbose) {
    console.log(
      color(
        'dim',
        `Installing ${name}@${resolvedVersion}${label}${useLock ? ' (locked)' : ''}...`
      )
    );
  }

  await downloadPackage(
    registry,
    name,
    resolvedVersion,
    cwd,
    options,
    useLock ? { integrity: locked.integrity } : undefined
  );

  console.log(color('green', `✓ ${name}@${resolvedVersion}${label}`));
}

/**
 * The refusal of a yanked version (ADR-065): which one, why, and the way
 * forward — another version, or the lock that pins it.
 */
function yankRefusal(
  name: string,
  yanked: YankedVersion,
  available?: readonly string[]
): string {
  const others =
    available === undefined
      ? ''
      : available.length > 0
        ? ` Installable versions: ${[...available].sort().join(', ')}.`
        : ` No other version of "${name}" is installable.`;
  return (
    `"${name}@${yanked.version}" was yanked` +
    (yanked.reason ? `: ${yanked.reason}` : '') +
    `. A yanked version is not installed by a new resolution; only a ` +
    `pcl-lock.json that already pins it installs it.` +
    others
  );
}

/**
 * Download and install a package
 *
 * `pinned` is the lock entry being honoured, if any: it alone may install a
 * yanked version (ADR-065), and its integrity is checked.
 */
async function downloadPackage(
  registry: IRegistry,
  name: string,
  version: string,
  cwd: string,
  options: ResolvedOptions,
  pinned?: { readonly integrity?: string }
): Promise<void> {
  const expectedIntegrity = pinned?.integrity;
  const artifact = await publishedArtifact(registry, name, version, {
    includeUnpublished: options.includeUnpublished,
    includeYanked: pinned !== undefined,
  });
  if (artifact === null && pinned === undefined) {
    const yanked = (await yankedVersions(registry, name)).find(
      (entry) => entry.version === version
    );
    if (yanked !== undefined) {
      throw new Error(yankRefusal(name, yanked));
    }
  }
  if (artifact === null && !options.includeUnpublished) {
    if ((await draftVersions(registry, name)).includes(version)) {
      throw new Error(
        `"${name}@${version}" is not published, and this environment ` +
          `installs published artifacts only. Publish it, or install the ` +
          `draft with --env dev or --allow-unpublished.`
      );
    }
  }
  if (artifact === null) {
    // The version was resolved from this registry a moment ago, so its absence
    // means the registry changed under us. Reported rather than written as an
    // empty directory.
    throw new Error(
      `"${name}@${version}" disappeared from the registry between ` +
        `resolution and install`
    );
  }

  if (expectedIntegrity !== undefined) {
    const actualIntegrity = sha256Integrity(artifact.source);
    if (actualIntegrity !== expectedIntegrity) {
      // Fail closed: the lock exists to make a later install reproducible,
      // and a changed artifact under a version that was supposedly locked is
      // exactly what it exists to catch — not something to install anyway.
      throw new Error(
        `"${name}@${version}" failed its integrity check: pcl-lock.json ` +
          `recorded ${expectedIntegrity}, the registry now serves ` +
          `${actualIntegrity}. The published artifact changed since it was ` +
          `locked. Run with --update to accept the new content and ` +
          `rewrite the lock, or investigate why the registry changed.`
      );
    }
  }

  if (pinned !== undefined) {
    const yanked = (await yankedVersions(registry, name)).find(
      (entry) => entry.version === version
    );
    if (yanked !== undefined) {
      console.warn(
        color(
          'yellow',
          `⚠ ${name}@${version} was yanked${yanked.reason ? `: ${yanked.reason}` : ''}. ` +
            `Installed because pcl-lock.json pins it; run pcl install --update to move to a version that is not.`
        )
      );
    }
  }

  if (!artifact.published) {
    console.warn(
      color(
        'yellow',
        `⚠ ${name}@${version} is not published: installed because of ${options.reason ?? 'the install policy'}. ` +
          `Its source can still change under the same version.`
      )
    );
  }

  // An artifact naming a file's text holds less than it says: the text is
  // not in what the registry serves, nor in what its integrity covers, and
  // an installed package has no project of its own to read it from
  // (ADR-066 D2). Refused before anything is written.
  const parsedArtifact = parse(artifact.source);
  const textReferences = parsedArtifact.ok
    ? textReferencesOf(parsedArtifact.value.program)
    : [];
  if (textReferences.length > 0) {
    throw new Error(
      `${ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED}: "${name}@${version}" reads ${textReferences
        .map((reference) => `"${reference}"`)
        .join(
          ', '
        )} with const … from, and an installed artifact has no project to read it from: ` +
        'the text is outside what the registry serves and what its integrity covers. Ask its author to publish the text inline.'
    );
  }

  // A pinned table (ADR-067 D1) travels with the version that pins it, as
  // one of its files (D12): each must be there with the text its pin names,
  // and nothing else may be. The pin is in the source, which the lock's
  // integrity covers, so the lock covers the tables too. Refused before
  // anything is written, rather than installed to fail at load.
  const tables = tableFilesToInstall(
    `${name}@${version}`,
    parsedArtifact.ok ? parsedArtifact.value.program : null,
    artifact.files
  );
  if (!tables.ok) throw new Error(tables.message);

  const packageDir = join(cwd, 'pcl_modules', name);
  // Every target is decided, and confined, before the first write.
  const targets = tables.files.map((file) => ({
    file,
    target: tableTarget(packageDir, file.path, `${name}@${version}`),
  }));
  await mkdir(packageDir, { recursive: true });

  // The tables first, the source after: a source on disk always has its
  // tables beside it.
  for (const { file, target } of targets) {
    await mkdir(dirname(target), { recursive: true });
    assertTableFolderInside(
      packageDir,
      dirname(target),
      file.path,
      `${name}@${version}`
    );
    assertNotLink(target, `${name}@${version}`);
    await writeFile(target, file.text, 'utf-8');
  }

  // The artifact's own source, not a placeholder: the previous version wrote a
  // `package.json` with a name and a version and nothing else, and the command
  // reported success.
  assertNotLink(join(packageDir, `${name}.pcl`), `${name}@${version}`);
  assertNotLink(join(packageDir, 'pcl.json'), `${name}@${version}`);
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
    for (const { file } of targets) {
      console.log(color('dim', `  Wrote the pinned table ${file.path}`));
    }
  }
}

/**
 * Generate lock file from current dependencies.
 *
 * A dependency already in `previousLock` is carried over unchanged, with no
 * registry call at all: this is what makes the lock binding. It used to
 * re-resolve every dependency from its `pcl.json` range on every install,
 * which is indistinguishable from never having a lock file — a dependency
 * could silently move to a new version the moment the registry published
 * one, and the "locked" integrity it wrote described content nothing ever
 * checked again.
 *
 * A dependency is re-resolved anyway when `--update` was given, or when its
 * name is in `forceUpdate` — the packages named explicitly on this command
 * line, whose own install just (re)resolved them against `versionSpec`.
 */
async function generateLockFile(
  registry: IRegistry,
  pkg: PCLPackage,
  previousLock: PCLLockFile | null,
  forceUpdate: ReadonlySet<string>,
  cwd: string,
  options: ResolvedOptions
): Promise<PCLLockFile> {
  const lockFile: PCLLockFile = {
    version: '1.0.0',
    packageVersion: pkg.version,
    lockfileVersion: 1,
    dependencies: {},
    devDependencies: {},
    integrity: {},
  };

  const lockDependency = async (
    name: string,
    versionSpec: string,
    existing: Record<string, LockDependency> | undefined
  ): Promise<LockDependency> => {
    const locked = existing?.[name];
    if (locked !== undefined && !options.update && !forceUpdate.has(name)) {
      return locked;
    }
    const resolvedVersion = await resolvePackageVersion(
      registry,
      name,
      versionSpec,
      options
    );
    return lockEntry(registry, name, resolvedVersion, options);
  };

  // Add dependencies to lock file
  if (pkg.dependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.dependencies)) {
      lockFile.dependencies![name] = await lockDependency(
        name,
        versionSpec as string,
        previousLock?.dependencies
      );
    }
  }

  // Add dev dependencies to lock file (unless --production)
  if (!options.production && pkg.devDependencies) {
    for (const [name, versionSpec] of Object.entries(pkg.devDependencies)) {
      lockFile.devDependencies![name] = await lockDependency(
        name,
        versionSpec as string,
        previousLock?.devDependencies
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
  version: string,
  options: ResolvedOptions
): Promise<{
  version: string;
  resolved: string;
  integrity: string;
  dependencies: Record<string, string>;
}> {
  const artifact = await publishedArtifact(registry, name, version, {
    includeUnpublished: options.includeUnpublished,
  });
  if (artifact === null) {
    throw new Error(
      `Cannot lock "${name}@${version}": it is not in the configured registry`
    );
  }

  return {
    version,
    resolved: `registry:${artifact.id}`,
    integrity: sha256Integrity(artifact.source),
    // A PCL artifact carries no dependency manifest, so there is nothing to
    // record here. Empty because it is empty, not because it was not read.
    dependencies: {},
  };
}

/** The lock-file integrity string for one artifact's source. */
function sha256Integrity(source: string): string {
  return `sha256-${createHash('sha256').update(source).digest('base64')}`;
}
