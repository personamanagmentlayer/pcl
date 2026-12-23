/**
 * The project's own manifest, read from disk.
 *
 * Shared by the capability handler (what the model is allowed to ask) and by
 * the gate verifier (what the run is allowed to believe). One reader, so a
 * verdict and the evidence that checks it cannot disagree about the facts.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root: this file is at `examples/uses case/dependency-triage/host`. */
export const PROJECT_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../..'
);

export interface ManifestEntry {
  /** Whether the project's package.json declares the package at all. */
  readonly declared: boolean;
  /** The declared range, e.g. `^7.7.4`. Null when not declared. */
  readonly range: string | null;
  /** The version actually present in node_modules. Null when absent. */
  readonly installed: string | null;
}

interface PackageJson {
  readonly version?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
}

function readJson(path: string): PackageJson | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as PackageJson;
  } catch {
    // Absent or unreadable is a fact to report, not an exception to propagate:
    // "not installed" is a legitimate answer, and a crash here would turn a
    // routine lookup into a failed run.
    return null;
  }
}

/**
 * A package name npm would accept, and nothing else.
 *
 * The name reaches a filesystem path, and it arrives from a model. Scoped
 * names are allowed (`@scope/name`); `.`, `..` and separators are not, so a
 * lookup cannot be steered out of `node_modules`.
 */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function isPackageName(name: string): boolean {
  return name.length > 0 && name.length <= 214 && PACKAGE_NAME.test(name);
}

export function lookupPackage(name: string): ManifestEntry {
  if (!isPackageName(name)) {
    return { declared: false, range: null, installed: null };
  }

  const root = readJson(join(PROJECT_ROOT, 'package.json'));
  const range =
    root?.dependencies?.[name] ??
    root?.devDependencies?.[name] ??
    root?.optionalDependencies?.[name] ??
    root?.peerDependencies?.[name] ??
    null;

  const installedManifest = readJson(
    join(PROJECT_ROOT, 'node_modules', ...name.split('/'), 'package.json')
  );

  return {
    declared: range !== null,
    range,
    installed: installedManifest?.version ?? null,
  };
}
