/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Resolving a version range against the versions that exist
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `dependency-resolver.ts` dispatched on the shape of a range — `^`, `~`, `>=`
 * — and then returned the base version with a `TODO`, for every shape. So
 * `^1.2.3` resolved to `1.2.3` whether or not `1.2.3` was published, and
 * `latest` resolved to the string `'1.0.0'`. A resolver that answers without
 * looking is worse than one that refuses: the answer is installed.
 *
 * The arithmetic lives here, over a list of versions the caller supplies. No
 * transport, no registry: this module decides which of the versions it is given
 * satisfies a range.
 *
 * @packageDocumentation
 * @module @pcl/build/semver-range
 */

/** A version broken into the parts a comparison needs. */
export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Pre-release identifiers, empty for a release. */
  readonly prerelease: readonly (string | number)[];
}

const VERSION =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parses a semantic version, or null when it is not one. */
export function parseVersion(version: string): ParsedVersion | null {
  const match = VERSION.exec(version.trim());
  if (match === null) return null;

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease:
      match[4] === undefined
        ? []
        : match[4]
            .split('.')
            .map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
  };
}

/**
 * Orders two versions as semver 2.0.0 does: -1, 0 or 1.
 *
 * A pre-release sorts before its release, and numeric identifiers compare
 * numerically — `1.0.0-alpha.9` precedes `1.0.0-alpha.10`, which a plain string
 * comparison gets backwards.
 */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }

  // A release outranks any pre-release of the same core version.
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i++) {
    const left = a.prerelease[i];
    const right = b.prerelease[i];

    // A shorter set of identifiers sorts first.
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;

    const bothNumbers = typeof left === 'number' && typeof right === 'number';
    if (bothNumbers) return left < right ? -1 : 1;
    // Numeric identifiers always sort before alphanumeric ones.
    if (typeof left === 'number') return -1;
    if (typeof right === 'number') return 1;
    return left < right ? -1 : 1;
  }

  return 0;
}

/** One bound of a range: an operator and the version it compares against. */
interface Bound {
  readonly operator: '>=' | '>' | '<=' | '<' | '=';
  readonly version: ParsedVersion;
}

function satisfiesBound(version: ParsedVersion, bound: Bound): boolean {
  const order = compareVersions(version, bound.version);

  switch (bound.operator) {
    case '>=':
      return order >= 0;
    case '>':
      return order > 0;
    case '<=':
      return order <= 0;
    case '<':
      return order < 0;
    case '=':
      return order === 0;
  }
}

/** A range could not be read. */
export class InvalidRangeError extends Error {
  constructor(
    readonly range: string,
    detail: string
  ) {
    super(`Cannot read version range "${range}": ${detail}`);
    this.name = 'InvalidRangeError';
  }
}

/**
 * Turns a range into the bounds a version must satisfy.
 *
 * Supports what PCL manifests use: an exact version, `latest`/`*`, a caret or
 * tilde range, and one or more comparison bounds separated by spaces.
 */
export function parseRange(range: string): readonly Bound[] {
  const text = range.trim();

  if (text === '' || text === '*' || text === 'latest') return [];

  if (text.startsWith('^')) {
    const base = parseVersion(text.slice(1));
    if (base === null) {
      throw new InvalidRangeError(range, 'the caret needs a version after it');
    }
    // `^1.2.3` allows changes that do not modify the left-most non-zero part:
    // `^0.2.3` is `>=0.2.3 <0.3.0`, and `^0.0.3` is exactly `0.0.3`.
    const upper: ParsedVersion =
      base.major > 0
        ? { major: base.major + 1, minor: 0, patch: 0, prerelease: [] }
        : base.minor > 0
          ? { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] }
          : { major: 0, minor: 0, patch: base.patch + 1, prerelease: [] };

    return [
      { operator: '>=', version: base },
      { operator: '<', version: upper },
    ];
  }

  if (text.startsWith('~')) {
    const base = parseVersion(text.slice(1));
    if (base === null) {
      throw new InvalidRangeError(range, 'the tilde needs a version after it');
    }
    return [
      { operator: '>=', version: base },
      {
        operator: '<',
        version: {
          major: base.major,
          minor: base.minor + 1,
          patch: 0,
          prerelease: [],
        },
      },
    ];
  }

  const bounds: Bound[] = [];
  for (const piece of text.split(/\s+/)) {
    const match = /^(>=|<=|>|<|=)?(.+)$/.exec(piece);
    if (match === null) {
      throw new InvalidRangeError(range, `"${piece}" is not a comparison`);
    }
    const version = parseVersion(match[2]);
    if (version === null) {
      throw new InvalidRangeError(
        range,
        `"${match[2]}" is not a semantic version`
      );
    }
    bounds.push({
      operator: (match[1] as Bound['operator']) ?? '=',
      version,
    });
  }
  return bounds;
}

/** True when `version` satisfies every bound of `range`. */
export function satisfies(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (parsed === null) return false;

  const bounds = parseRange(range);

  // A pre-release is only selected when the range names one, as npm does:
  // `^1.0.0` must not quietly install `2.0.0-beta.1`.
  if (parsed.prerelease.length > 0) {
    const rangeHasPrerelease = bounds.some(
      (bound) => bound.version.prerelease.length > 0
    );
    if (!rangeHasPrerelease) return false;
  }

  return bounds.every((bound) => satisfiesBound(parsed, bound));
}

/**
 * The highest of `available` that satisfies `range`, or null when none does.
 *
 * Returning null rather than a guess is the point: the caller reports which
 * versions exist, instead of installing one that does not.
 */
export function maxSatisfying(
  available: readonly string[],
  range: string
): string | null {
  const matching = available
    .map((version) => ({ version, parsed: parseVersion(version) }))
    .filter(
      (candidate): candidate is { version: string; parsed: ParsedVersion } =>
        candidate.parsed !== null && satisfies(candidate.version, range)
    );

  if (matching.length === 0) return null;

  return matching.reduce((best, candidate) =>
    compareVersions(candidate.parsed, best.parsed) > 0 ? candidate : best
  ).version;
}
