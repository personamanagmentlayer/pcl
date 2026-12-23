/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Version ordering for registry backends
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `listVersions` is where a caller learns which version is the newest, so the
 * order it returns is part of the backend contract rather than a presentation
 * detail. Two backends disagreed about it: the memory backend compared version
 * strings with `localeCompare`, which puts `9.0.0` ahead of `10.0.0`, and the
 * JSON-file backend ordered by creation time, which puts a late patch of an old
 * line ahead of a current major. Neither is semantic-version precedence, and a
 * caller reading `versions[0]` got a different answer per backend.
 *
 * @packageDocumentation
 * @module @pcl/registry/version/order
 */

import semver from 'semver';

/**
 * Compares two version strings by **descending** semantic-version precedence.
 *
 * A string that is not valid semver cannot be placed by precedence, so it sorts
 * after every valid version instead of throwing — a stored row must never make
 * `listVersions` fail — and two such strings compare equal, which leaves them in
 * their stored order under a stable sort. Ordering is therefore total and
 * depends on nothing but the arguments.
 */
export function compareVersionsDesc(a: string, b: string): number {
  const validA = semver.valid(a);
  const validB = semver.valid(b);

  if (validA !== null && validB !== null) {
    return semver.rcompare(validA, validB);
  }
  if (validA !== null) return -1;
  if (validB !== null) return 1;
  return 0;
}
