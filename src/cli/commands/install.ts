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
import {
  validatePackage,
  type EntryPointField,
} from '../../build/package-format.js';
import type * as AST from '../../ast/index.js';
import { indexProgramScopes } from '../../compose/scope.js';
import { entryFieldOf } from '../entry-points.js';
import { primaryDeclaration } from '../utils/primary-declaration.js';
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
import {
  calculateInstallOrder,
  DependencyConflictError,
  DependencyCycleError,
  PeerDependencyError,
  resolveDependencies,
  UnresolvableDependencyError,
  type DependencyNode,
  type DependencyTree,
  type VersionSource,
} from '../../build/dependency-resolver.js';
import type { IRegistry } from '../../registry/interfaces.js';
import {
  findProjectManifest,
  findProjectRoot,
} from '../config/project-root.js';
import {
  backendLocation,
  createRegistry,
  getBackendConfig,
} from '../config/registry.js';
import { randomBytes } from 'node:crypto';
import {
  LOCK_FORMAT_VERSION,
  LockFileError,
  parseLockText,
  updateLockFile,
} from '../../build/lock-file.js';
import { readSkillSourcesConfig } from '../../build/skill-sources.js';
import { readSourceText } from '../../loader/project-file.js';
import { installRemoteSkills, type RemoteSkillFlags } from './remote-skills.js';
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
  /**
   * `--offline`, `--locked` (ADR-081 D8): the remote skills the lock pins
   * are materialised from the backend `skillSources` names in the user's
   * global configuration — never from the registry packages come from (R1).
   */
  remoteSkills?: RemoteSkillFlags;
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

  // Load existing lock file if it exists. A lock file that exists but cannot
  // be parsed used to be treated as if it were absent: every dependency was
  // silently re-resolved against the registry, defeating the one guarantee a
  // lock file makes (the versions and integrities installed are exactly the
  // ones it recorded, not whatever the registry currently satisfies). A
  // corrupt lock is refused instead, unless `--update` — already the explicit
  // "re-resolve everything and rewrite the lock" request — is given.
  //
  // ADR-081 R4: the remote skills a lock pins make `--update` no excuse
  // either. A malformed `skills` section is refused always, and an
  // unparseable lock is refused with `--update` too when the project
  // configures remote skills — regenerating it would drop their pins, and
  // the next fetch would trust a registry on first use again.
  const remoteConfigured = hasRemoteSkillSources(pkg);
  let lockFile: PCLLockFile | null = null;
  if (existsSync(lockPath)) {
    let text: string | null;
    try {
      text = readFileSync(lockPath, 'utf-8');
    } catch {
      text = null;
    }
    const reading =
      text === null
        ? {
            ok: false as const,
            message: 'pcl-lock.json exists and cannot be read',
          }
        : parseLockText(text);
    if (reading.ok) {
      lockFile = reading.lock;
    } else if (text !== null && isJson(text)) {
      // JSON, and refused for its content — a malformed `skills` entry: a
      // hard refusal, `--update` or not (R4.5).
      console.error(color('red', `Error: ${reading.message}`));
      console.log(
        color(
          'dim',
          'A malformed pin is never read as "not pinned": restore pcl-lock.json from version control, or correct the entry it names.'
        )
      );
      process.exit(1);
    } else {
      if (!options.update || remoteConfigured) {
        console.error(
          color('red', 'Error: pcl-lock.json exists but could not be parsed.')
        );
        if (remoteConfigured && options.update) {
          console.error(
            color(
              'dim',
              '  This project pins remote skills (pcl.json skillSources): --update would drop their pins. Restore pcl-lock.json from version control.'
            )
          );
          process.exit(1);
        }
        console.log(
          color(
            'dim',
            'Run "pcl install --update" to re-resolve every dependency and ' +
              'regenerate pcl-lock.json, or delete the file yourself and run ' +
              '"pcl install" again.'
          )
        );
        process.exit(1);
      }
      console.warn(
        color(
          'yellow',
          'Warning: pcl-lock.json could not be parsed; --update re-resolves ' +
            'every dependency and regenerates it.'
        )
      );
    }
  }

  // The registry the CLI is configured against, unless the caller supplied one.
  // Opened once: resolution and install both read it, and a command that cannot
  // reach a registry must say so rather than write placeholder packages.
  const registry = options.registry ?? (await createRegistry());
  // Where packages are fetched from, credentials stripped, for the lock's
  // `url` (provenance only); null for an injected registry or a backend with
  // no network location.
  const location = options.registry === undefined ? configuredLocation() : null;

  // What the command line names is installed with what pcl.json already
  // needs, and resolved with it: a new package that conflicts with, or forms
  // a cycle with, the existing ones is refused before anything is written.
  const requested = packages.map(parsePackageSpec);
  const requestedNames = new Set(requested.map((spec) => spec.name));
  // Resolved as dependencies whatever --save-dev says: they were asked for,
  // so --production does not skip them.
  const wanted: PCLPackage = {
    ...pkg,
    dependencies: {
      ...pkg.dependencies,
      ...Object.fromEntries(
        requested.map((spec) => [spec.name, spec.version ?? 'latest'])
      ),
    },
  };

  const plan = await planInstall(
    registry,
    wanted,
    lockFile,
    requestedNames,
    options
  );
  if (!plan.ok) {
    console.error(color('red', `Error: ${plan.error}`));
    console.log(color('dim', 'Nothing was installed.'));
    process.exit(1);
  }
  const { tree, pinned } = plan.value;

  if (tree.flattened.size === 0) {
    console.log(color('yellow', 'No dependencies to install'));
  } else {
    await installTree(registry, tree, pinned, cwd, options);
  }

  // Save updated pcl.json if --save or --save-dev was used (atomic write)
  if ((options.save || options.saveDev) && packages.length > 0) {
    const into = options.saveDev ? 'devDependencies' : 'dependencies';
    for (const spec of requested) {
      pkg[into] = {
        ...pkg[into],
        [spec.name]:
          spec.version ?? tree.root.dependencies.get(spec.name)!.version,
      };
    }
    // A unique temporary name: a fixed one let two commands clobber each
    // other (the defect ADR-081 R4.7 fixed for the lock).
    const tempConfig = `${configPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tempConfig, JSON.stringify(pkg, null, 2), {
      encoding: 'utf-8',
      flag: 'wx',
    });
    await import('fs').then((fs) => fs.promises.rename(tempConfig, configPath));
    console.log(color('green', '\n✓ Updated pcl.json'));
  }

  // The lock covers what pcl.json needs — a package installed without --save
  // is not part of it — with every transitive package, flat.
  const newLockFile = await lockFrom(
    registry,
    tree,
    pkg,
    pinned,
    options,
    lockFile?.skills,
    location
  );
  // Read-modify-write under the exclusive pcl-lock.json.lock, through a
  // unique temporary file (ADR-081 R4.7). The `skills` section is the one in
  // the lock **now** — another command may have pinned a skill meanwhile —
  // and is never dropped (R4.3).
  try {
    await updateLockFile(
      cwd,
      (current) => ({
        ...newLockFile,
        ...(current?.skills !== undefined || newLockFile.skills !== undefined
          ? { skills: { ...newLockFile.skills, ...current?.skills } }
          : {}),
      }),
      options.update && !remoteConfigured ? { onUnreadable: () => null } : {}
    );
  } catch (error) {
    console.error(
      color(
        'red',
        `Error: ${error instanceof LockFileError ? error.message : 'pcl-lock.json could not be written'}`
      )
    );
    process.exit(1);
  }
  console.log(color('green', '✓ Updated pcl-lock.json'));

  // The remote skills the lock pins, materialised in .pcl/skills, and what
  // `main` names fetched and pinned (ADR-081 D8) — from the global backend
  // `skillSources` names, never from the package registry above (R1).
  const mainFile = typeof pkg.main === 'string' ? join(cwd, pkg.main) : null;
  let mainSource: string | null = null;
  if (mainFile !== null && existsSync(mainFile)) {
    try {
      mainSource = readSourceText(mainFile);
    } catch {
      mainSource = null;
    }
  }
  const skillsReady = await installRemoteSkills(
    cwd,
    mainFile !== null && mainSource !== null
      ? { file: mainFile, source: mainSource }
      : null,
    options.remoteSkills ?? {}
  );
  if (!skillsReady) process.exit(1);

  console.log(color('cyan', '\n✨ Installation complete!\n'));
}

/** A resolved tree, and the lock entries it honours, by name. */
interface InstallPlan {
  readonly tree: DependencyTree;
  readonly pinned: ReadonlyMap<string, LockDependency>;
}

/**
 * The whole tree to install (ADR-077 D5), resolved before anything is written.
 *
 * A name the lock records is pinned to its locked version — the lock is
 * binding — unless `--update` is given or the command line names it. Every
 * other name, and every transitive dependency the lock does not record, is
 * resolved against published versions. Cycles, conflicting requirements and
 * unsatisfied peers are refused here; a version whose dependency manifest is
 * unknown is reported.
 */
async function planInstall(
  registry: IRegistry,
  manifest: PCLPackage,
  lockFile: PCLLockFile | null,
  unpinned: ReadonlySet<string>,
  options: ResolvedOptions
): Promise<{ ok: true; value: InstallPlan } | { ok: false; error: string }> {
  const locked: Record<string, LockDependency> = options.update
    ? {}
    : { ...lockFile?.devDependencies, ...lockFile?.dependencies };
  const pinnedFor = (name: string): LockDependency | undefined =>
    unpinned.has(name) || !Object.hasOwn(locked, name)
      ? undefined
      : locked[name];

  const published = registryVersionSource(registry, {
    includeUnpublished: options.includeUnpublished,
  });
  const source: VersionSource = {
    versions: (name) => {
      const pin = pinnedFor(name);
      return pin !== undefined
        ? Promise.resolve([pin.version])
        : published.versions(name);
    },
    ...(published.manifestOf !== undefined && {
      manifestOf: published.manifestOf.bind(published),
    }),
  };

  let tree: DependencyTree;
  try {
    tree = await resolveDependencies(manifest, {
      source,
      registry: 'registry',
      production: options.production,
      verbose: options.verbose,
    });
  } catch (error) {
    if (error instanceof UnresolvableDependencyError) {
      const pin = pinnedFor(error.packageName);
      return {
        ok: false,
        error:
          pin !== undefined
            ? `pcl-lock.json pins ${error.packageName}@${pin.version}, which ${error.versionSpec} does not accept. ` +
              `Run "pcl install --update" to resolve it again, or "pcl install ${error.packageName}@<range>".`
            : await unresolvableMessage(
                registry,
                error.packageName,
                error.versionSpec,
                options
              ),
      };
    }
    if (
      error instanceof DependencyCycleError ||
      error instanceof DependencyConflictError ||
      error instanceof PeerDependencyError
    ) {
      return { ok: false, error: error.message };
    }
    // A registry that cannot be read, a range that is not one: said as is.
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (tree.manifestsUnread && options.verbose) {
    console.log(
      color(
        'dim',
        'The configured registry reads no dependency manifests: only the dependencies pcl.json names are resolved.'
      )
    );
  }
  for (const unknown of tree.unknownManifests) {
    console.warn(
      color(
        'yellow',
        `⚠ ${unknown} records no dependency manifest (published before ADR-077, or a draft): ` +
          `whatever it depends on is not installed. Republish it under a new version to record them.`
      )
    );
  }

  const pinned = new Map<string, LockDependency>();
  for (const node of tree.flattened.values()) {
    const pin = pinnedFor(node.name);
    if (pin !== undefined && pin.version === node.version) {
      pinned.set(node.name, pin);
    }
  }
  return { ok: true, value: { tree, pinned } };
}

/**
 * Installs every package of the tree, each after what it depends on. A
 * pinned package is checked against its locked integrity.
 */
async function installTree(
  registry: IRegistry,
  tree: DependencyTree,
  pinned: ReadonlyMap<string, LockDependency>,
  cwd: string,
  options: ResolvedOptions
): Promise<void> {
  // The order ends with the project itself, which is not installed: only
  // what the flat layout holds is.
  const order = calculateInstallOrder(tree)
    .map((key) => tree.flattened.get(key.slice(0, key.lastIndexOf('@'))))
    .filter((node): node is DependencyNode => node !== undefined);
  // What only the dev dependencies reach is labelled so.
  const production = new Set<string>();
  const stack = [...tree.root.dependencies.values()];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (production.has(node.name)) continue;
    production.add(node.name);
    stack.push(...node.dependencies.values());
  }
  console.log(color('cyan', `Installing ${order.length} package(s)...\n`));

  let installedCount = 0;
  let errorCount = 0;
  for (const node of order) {
    const pin = pinned.get(node.name);
    try {
      if (options.verbose) {
        console.log(
          color(
            'dim',
            `Installing ${node.name}@${node.version}${pin ? ' (locked)' : ''}...`
          )
        );
      }
      await downloadPackage(
        registry,
        node.name,
        node.version,
        cwd,
        options,
        pin !== undefined ? { integrity: pin.integrity } : undefined
      );
      const label = production.has(node.name) ? '' : ' (dev)';
      console.log(color('green', `✓ ${node.name}@${node.version}${label}`));
      installedCount++;
    } catch (error) {
      console.error(
        color(
          'red',
          `✗ ${node.name}: ${error instanceof Error ? error.message : String(error)}`
        )
      );
      errorCount++;
    }
  }

  console.log(
    color(
      'cyan',
      `\nInstallation: ${installedCount} succeeded, ${errorCount} failed`
    )
  );
  if (errorCount > 0) process.exit(1);
}

/**
 * Why `name` has no published version satisfying `range`: a yanked version
 * the range would have reached (ADR-065), a draft this environment does not
 * install (ADR-062), or nothing at all.
 */
async function unresolvableMessage(
  registry: IRegistry,
  name: string,
  range: string,
  options: ResolvedOptions
): Promise<string> {
  const available = await registryVersionSource(registry, {
    includeUnpublished: options.includeUnpublished,
  }).versions(name);
  const yanked = await yankedVersions(registry, name);
  const withdrawn = maxSatisfying(
    yanked.map((entry) => entry.version),
    range
  );
  if (withdrawn !== null) {
    return yankRefusal(
      name,
      yanked.find((entry) => entry.version === withdrawn)!,
      available
    );
  }
  if (!options.includeUnpublished) {
    const matching = maxSatisfying(await draftVersions(registry, name), range);
    if (matching !== null) {
      return (
        `"${name}@${matching}" exists in the registry but is not published, ` +
        `and this environment installs published artifacts only. Publish it ` +
        `(pcl registry publish), or install the draft with --env dev or ` +
        `--allow-unpublished.`
      );
    }
  }
  return available.length === 0
    ? `"${name}" is not published in the configured registry. ` +
        `Add it with \`pcl registry create\`, or point the CLI at a ` +
        `registry that has it.`
    : `No published version of "${name}" satisfies ${range}. ` +
        `Available: ${[...available].sort().join(', ')}`;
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
        // What the package exposes (ADR-078 D6): its published declaration,
        // when it exports it — a consumer imports nothing else.
        // Only a source that parses clean names what it exposes: the part
        // a reader resumed past an error is not what the file wrote.
        ...exposedEntry(
          parsedArtifact.ok && parsedArtifact.value.errors.length === 0
            ? parsedArtifact.value.program
            : null
        ),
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
 * The lock for what `pkg` needs, from the tree just installed (ADR-077 D5).
 *
 * Flat, like `pcl_modules`: `dependencies` holds every package the
 * production dependencies reach, transitively; `devDependencies` what only
 * the dev dependencies reach. Each entry records the versions its own
 * dependencies resolved to. A pinned entry is carried over, its version and
 * integrity unchanged.
 */
async function lockFrom(
  registry: IRegistry,
  tree: DependencyTree,
  pkg: PCLPackage,
  pinned: ReadonlyMap<string, LockDependency>,
  options: ResolvedOptions,
  skills: PCLLockFile['skills'],
  location: string | null
): Promise<PCLLockFile> {
  const reach = (names: readonly string[], into: Set<string>): Set<string> => {
    const stack = [...names];
    while (stack.length > 0) {
      const node = tree.flattened.get(stack.pop()!);
      if (node === undefined || into.has(node.name)) continue;
      into.add(node.name);
      stack.push(...node.dependencies.keys());
    }
    return into;
  };
  const production = reach(Object.keys(pkg.dependencies ?? {}), new Set());
  const dev = options.production
    ? new Set<string>()
    : reach(Object.keys(pkg.devDependencies ?? {}), new Set(production));
  for (const name of production) dev.delete(name);

  const entries = async (
    names: ReadonlySet<string>
  ): Promise<Record<string, LockDependency>> => {
    const locked: Record<string, LockDependency> = {};
    for (const name of [...names].sort()) {
      const node = tree.flattened.get(name)!;
      const dependencies = Object.fromEntries(
        [...node.dependencies.values()].map((dep) => [dep.name, dep.version])
      );
      const pin = pinned.get(name);
      locked[name] =
        pin !== undefined
          ? { ...pin, dependencies }
          : {
              ...(await lockEntry(
                registry,
                name,
                node.version,
                options,
                location
              )),
              dependencies,
            };
    }
    return locked;
  };

  return {
    version: LOCK_FORMAT_VERSION,
    packageVersion: pkg.version,
    lockfileVersion: 1,
    dependencies: await entries(production),
    devDependencies: await entries(dev),
    integrity: {},
    // The remote skills pinned by the lock read: kept, never rebuilt from
    // the dependency tree, which knows nothing of them (ADR-081 R4.3).
    ...(skills !== undefined ? { skills } : {}),
  };
}

/**
 * One lock-file entry, from what the registry actually holds: `resolved`
 * names the artifact in the configured registry, and `integrity` is a SHA-256
 * of its source, so a later install can tell the file changed.
 */
async function lockEntry(
  registry: IRegistry,
  name: string,
  version: string,
  options: ResolvedOptions,
  location: string | null
): Promise<{
  version: string;
  resolved: string;
  integrity: string;
  url: string | null;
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
    url: location,
  };
}

/** Whether `pkg` configures remote skills (`skillSources.registry`, ADR-081 D7). */
function hasRemoteSkillSources(pkg: PCLPackage): boolean {
  const sources = readSkillSourcesConfig(pkg.skillSources);
  return sources.ok && sources.registry !== null;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The configured package registry's network location, credentials
 * stripped, or null — never a host path, never a fabricated URL.
 */
function configuredLocation(): string | null {
  const config = getBackendConfig();
  return config === null ? null : backendLocation(config);
}

/**
 * The entry-point list an installed artifact's manifest declares: its primary
 * declaration (ADR-035) under the list of its kind, when the source exports
 * it; nothing otherwise.
 */
function exposedEntry(
  program: AST.Program | null
): Partial<Record<EntryPointField, string[]>> {
  if (program === null) return {};
  const primary = primaryDeclaration(program) as
    | (AST.Statement & { id?: AST.Identifier })
    | null;
  const field = primary === null ? null : entryFieldOf(primary.kind);
  const name = primary?.id?.name;
  if (field === null || name === undefined) return {};
  const exported =
    indexProgramScopes(program.statements).file.own(name)?.exported === true;
  return exported ? { [field]: [name] } : {};
}

/** The lock-file integrity string for one artifact's source. */
function sha256Integrity(source: string): string {
  return `sha256-${createHash('sha256').update(source).digest('base64')}`;
}
