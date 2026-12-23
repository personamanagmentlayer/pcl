/**
 * Optional drivers of the registry backends: `pg`, `better-sqlite3`,
 * `mongodb`, `redis`, `@elastic/elasticsearch`,
 * `@opensearch-project/opensearch`, `meilisearch`.
 *
 * Each is an optional peer dependency, absent from a plain install, so no
 * module of this package imports one at load: the backend that needs it loads
 * it on first use, through here. A host that never selects the backend never
 * needs the package; one that selects it without installing it is told which
 * package, for which feature, and how to install it.
 */

import { ErrorCode } from '../types';

/** Why a backend could not load its driver. */
export class OptionalDependencyError extends Error {
  /**
   * `OPTIONAL_DEPENDENCY_MISSING`: the package is not installed.
   * `OPTIONAL_DEPENDENCY_FAILED`: it is installed and failed to load — a
   * native binding, a package of its own that is missing — so installing it
   * again would not help; the cause says why.
   */
  readonly code:
    | typeof ErrorCode.OPTIONAL_DEPENDENCY_MISSING
    | typeof ErrorCode.OPTIONAL_DEPENDENCY_FAILED;

  constructor(
    readonly packageName: string,
    readonly feature: string,
    missing: boolean,
    cause: unknown
  ) {
    super(
      missing
        ? `${feature} needs the package '${packageName}', an optional peer dependency that is not installed: run \`npm install ${packageName}\` to use it.`
        : `${feature} could not load the package '${packageName}': it is installed but failed to load (see the cause).`,
      { cause }
    );
    this.name = 'OptionalDependencyError';
    this.code = missing
      ? ErrorCode.OPTIONAL_DEPENDENCY_MISSING
      : ErrorCode.OPTIONAL_DEPENDENCY_FAILED;
  }
}

/**
 * True when `error` says that `packageName` itself cannot be found — by
 * Node's resolution code, or its wording ("Cannot find package 'x'") — and
 * names that package quoted. A package the driver needs and lacks names its
 * own name, the driver only in a path: that is a driver that failed to load,
 * and installing the driver again would not help.
 */
function names(error: Error, packageName: string): boolean {
  // Vite's loader (Vitest, a Vite-run host): `Could not resolve "x" imported
  // by "y"` — the missing package is the first name, never the importer.
  if (error.message.startsWith(`Could not resolve "${packageName}"`)) {
    return true;
  }
  const code = (error as { code?: unknown }).code;
  const resolution =
    code === 'ERR_MODULE_NOT_FOUND' ||
    code === 'MODULE_NOT_FOUND' ||
    /^Cannot find (package|module) /.test(error.message);
  return (
    resolution &&
    (error.message.includes(`'${packageName}'`) ||
      error.message.includes(`"${packageName}"`))
  );
}

/**
 * Loaders and bundlers wrap a resolution error in their own (its `cause`),
 * so the chain is read — a few links, never an unbounded walk.
 */
function isMissing(error: unknown, packageName: string): boolean {
  let link: unknown = error;
  for (let depth = 0; depth < 4 && link instanceof Error; depth++) {
    if (names(link, packageName)) return true;
    link = link.cause;
  }
  return false;
}

/**
 * Loads an optional driver. `load` is a literal `() => import('<package>')`,
 * so the import stays dynamic in the built output.
 */
export async function loadOptionalDependency<T>(
  packageName: string,
  feature: string,
  load: () => Promise<T>
): Promise<T> {
  try {
    return await load();
  } catch (cause) {
    throw new OptionalDependencyError(
      packageName,
      feature,
      isMissing(cause, packageName),
      cause
    );
  }
}
