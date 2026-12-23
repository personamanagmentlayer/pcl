/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The dependency manifest an artefact publishes (ADR-077)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `dependencies` and `peerDependencies`, each a map of artefact name (or slug)
 * to a version range `src/build/semver-range.ts` reads. Validated when it is
 * written, so a published snapshot never carries one the resolver refuses.
 *
 * @module @pcl/registry/manifest
 */

import { InvalidRangeError, parseRange } from '../build/semver-range';

/** The manifest keys; anything else is refused, never carried. */
const MANIFEST_KEYS = ['dependencies', 'peerDependencies'] as const;

/** At most this many entries across both maps. */
export const MAX_MANIFEST_ENTRIES = 256;

/**
 * The bound `RegistryManager` puts on an artefact name: a dependency names an
 * artefact by its name or its slug, so it is held to the name's length.
 */
const MAX_NAME_LENGTH = 255;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

/**
 * Every reason `manifest` cannot be stored, one sentence each; empty when it
 * can. `self` is the artefact's own name or slug: depending on itself is a
 * cycle of one.
 */
export function manifestProblems(manifest: unknown, self?: string): string[] {
  if (!isPlainObject(manifest)) {
    return [
      'The manifest must be an object with dependencies and/or peerDependencies',
    ];
  }
  const problems: string[] = [];
  for (const key of Object.keys(manifest)) {
    if (!(MANIFEST_KEYS as readonly string[]).includes(key)) {
      problems.push(
        `The manifest key "${key}" is not one of ${MANIFEST_KEYS.join(', ')}`
      );
    }
  }

  let entries = 0;
  const own = self?.trim().toLowerCase();
  for (const key of MANIFEST_KEYS) {
    const map = manifest[key];
    if (map === undefined) continue;
    if (!isPlainObject(map)) {
      problems.push(`${key} must map artifact names to version ranges`);
      continue;
    }
    for (const [name, range] of Object.entries(map)) {
      entries++;
      if (name.trim() === '' || name !== name.trim()) {
        problems.push(
          `${key} names ${JSON.stringify(name)}, which is not an artifact name`
        );
      } else if (name.length > MAX_NAME_LENGTH) {
        problems.push(
          `${key} names an artifact longer than ${MAX_NAME_LENGTH} characters`
        );
      } else if (
        [...name].some(
          (c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f
        )
      ) {
        problems.push(
          `${key} names ${JSON.stringify(name)}, which holds a control character`
        );
      } else if (own !== undefined && name.toLowerCase() === own) {
        problems.push(`${key} names the artifact itself ("${name}")`);
      }
      if (typeof range !== 'string') {
        problems.push(`${key}["${name}"] must be a version range string`);
        continue;
      }
      try {
        parseRange(range);
      } catch (error) {
        if (!(error instanceof InvalidRangeError)) throw error;
        problems.push(`${key}["${name}"]: ${error.message}`);
      }
    }
  }
  if (entries > MAX_MANIFEST_ENTRIES) {
    problems.push(
      `The manifest has ${entries} entries; at most ${MAX_MANIFEST_ENTRIES} are stored`
    );
  }
  return problems;
}

/**
 * The manifest as it is stored: empty maps dropped, and `undefined` when
 * nothing is left. Call only on a manifest `manifestProblems` accepted.
 */
export function normalizeManifest(manifest: {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}):
  | {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly peerDependencies?: Readonly<Record<string, string>>;
    }
  | undefined {
  const dependencies =
    manifest.dependencies && Object.keys(manifest.dependencies).length > 0
      ? { ...manifest.dependencies }
      : undefined;
  const peerDependencies =
    manifest.peerDependencies &&
    Object.keys(manifest.peerDependencies).length > 0
      ? { ...manifest.peerDependencies }
      : undefined;
  if (dependencies === undefined && peerDependencies === undefined) {
    return undefined;
  }
  return {
    ...(dependencies !== undefined && { dependencies }),
    ...(peerDependencies !== undefined && { peerDependencies }),
  };
}

/**
 * True when `a` and `b` declare the same requirements, whatever the order of
 * their keys; an absent manifest equals an empty one.
 */
export function sameManifest(
  a:
    | {
        readonly dependencies?: Readonly<Record<string, string>>;
        readonly peerDependencies?: Readonly<Record<string, string>>;
      }
    | undefined,
  b:
    | {
        readonly dependencies?: Readonly<Record<string, string>>;
        readonly peerDependencies?: Readonly<Record<string, string>>;
      }
    | undefined
): boolean {
  const sameMap = (
    x: Readonly<Record<string, string>> | undefined,
    y: Readonly<Record<string, string>> | undefined
  ): boolean => {
    const left = Object.entries(x ?? {});
    const right = y ?? {};
    return (
      left.length === Object.keys(right).length &&
      left.every(
        ([name, range]) =>
          Object.prototype.hasOwnProperty.call(right, name) &&
          right[name] === range
      )
    );
  };
  return (
    sameMap(a?.dependencies, b?.dependencies) &&
    sameMap(a?.peerDependencies, b?.peerDependencies)
  );
}

type Manifest = {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
};

/**
 * The problem with a manifest about to be stored, or null: what every backend
 * checks on the way in, whoever calls it (ADR-077 D1). `null` and absent are
 * not manifests and pass.
 */
export function manifestStoreProblem(manifest: unknown): string | null {
  if (manifest === undefined || manifest === null) return null;
  const problems = manifestProblems(manifest);
  return problems.length === 0 ? null : problems.join('; ');
}

/**
 * A manifest read back from a store: checked on the way out as on the way in
 * — one this registry would not write is refused, never served. Absent stays
 * absent.
 */
export function storedManifest(value: unknown): Manifest | undefined {
  if (value === null || value === undefined) return undefined;
  const problem = manifestStoreProblem(value);
  if (problem !== null) {
    throw new Error(`the stored manifest is refused: ${problem}`);
  }
  return normalizeManifest(value as Manifest);
}

/** {@link storedManifest} for a column holding JSON text. */
export function storedManifestJson(
  column: string | null | undefined
): Manifest | undefined {
  if (column === null || column === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(column);
  } catch (error) {
    throw new Error('the stored manifest is not JSON', { cause: error });
  }
  return storedManifest(parsed);
}

/** The JSON text a column stores for `manifest`; null for none (ADR-077). */
export function manifestColumn(
  manifest: Manifest | null | undefined
): string | null {
  if (manifest === null || manifest === undefined) return null;
  const normalized = normalizeManifest(manifest);
  return normalized === undefined ? null : JSON.stringify(normalized);
}

/**
 * The manifest a recorded version stores: always present, `{}` when it
 * declares nothing — so that an absent manifest means only "recorded before
 * ADR-077", unknown, and is never confused with "depends on nothing" (D5).
 */
export function recordedManifest(manifest: Manifest | undefined): Manifest {
  return (
    (manifest === undefined ? undefined : normalizeManifest(manifest)) ?? {}
  );
}

/** {@link storedManifest} for a recorded version: `{}` stays `{}`. */
export function storedRecordedManifest(value: unknown): Manifest | undefined {
  if (value === null || value === undefined) return undefined;
  return storedManifest(value) ?? {};
}

/** {@link storedManifestJson} for a recorded version: `{}` stays `{}`. */
export function storedRecordedManifestJson(
  column: string | null | undefined
): Manifest | undefined {
  if (column === null || column === undefined) return undefined;
  return storedManifestJson(column) ?? {};
}

/** The JSON text a version's column stores; null only when there is none. */
export function recordedManifestColumn(
  manifest: Manifest | null | undefined
): string | null {
  if (manifest === null || manifest === undefined) return null;
  return JSON.stringify(recordedManifest(manifest));
}
