/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Version ordering is a contract, not a presentation detail
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `listVersions` is where a caller learns which version is newest, so the
 * comparator behind it decides what "latest" means. The two backends that
 * implement it used to disagree — `localeCompare` on one, creation time on the
 * other — and `localeCompare` is the dangerous one: it reads version strings as
 * text, so `9.0.0` sorts above `10.0.0` and a caller taking `versions[0]`
 * installs a version a major behind.
 *
 * These cases are the ones a text comparison gets wrong, plus the two that
 * cannot be allowed to throw: a stored row that is not valid semver, and a sort
 * made entirely of them.
 */

import { describe, expect, it } from 'vitest';
import { compareVersionsDesc } from '../../../src/registry/version/order';

describe('compareVersionsDesc', () => {
  it('puts the higher version first', () => {
    expect(compareVersionsDesc('2.0.0', '1.0.0')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.0', '2.0.0')).toBeGreaterThan(0);
    expect(compareVersionsDesc('1.0.0', '1.0.0')).toBe(0);
  });

  it('compares numerically, where a string comparison fails', () => {
    // The whole reason this module exists.
    expect(compareVersionsDesc('10.0.0', '9.0.0')).toBeLessThan(0);
    expect(compareVersionsDesc('1.10.0', '1.9.0')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.10', '1.0.9')).toBeLessThan(0);
    expect(compareVersionsDesc('2.0.0', '10.0.0')).toBeGreaterThan(0);
  });

  it('sorts a list the way semantic-version precedence requires', () => {
    const sorted = ['1.0.0', '9.0.0', '2.10.0', '10.0.0', '2.2.0'].sort(
      compareVersionsDesc
    );
    expect(sorted).toEqual(['10.0.0', '9.0.0', '2.10.0', '2.2.0', '1.0.0']);
  });

  it('ranks a prerelease below the release it precedes', () => {
    expect(compareVersionsDesc('1.0.0', '1.0.0-rc.1')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.0-rc.1', '1.0.0-beta')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.0-beta', '1.0.0-alpha')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.0-rc.2', '1.0.0-rc.10')).toBeGreaterThan(0);
  });

  it('treats build metadata as outside precedence', () => {
    expect(compareVersionsDesc('1.0.0+build.2', '1.0.0+build.1')).toBe(0);
  });

  it('places a version it cannot parse after every version it can', () => {
    // A stored row must never make listVersions throw, and an unparseable
    // version cannot be placed by precedence — so it goes last rather than
    // being guessed at.
    expect(compareVersionsDesc('latest', '1.0.0')).toBeGreaterThan(0);
    expect(compareVersionsDesc('1.0.0', 'latest')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0', '1.0.0')).toBeGreaterThan(0);
    expect(compareVersionsDesc('', '0.0.1')).toBeGreaterThan(0);
  });

  it('reads a leading v as the same version, because semver does', () => {
    // Measured, not assumed: `semver.valid('v1.0.0')` is `'1.0.0'`. Ordering
    // follows that — the two have the same precedence — while
    // `SemverManager.isValid` separately refuses the spelling on input.
    expect(compareVersionsDesc('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersionsDesc('v2.0.0', '1.0.0')).toBeLessThan(0);
  });

  it('leaves two unparseable versions in the order they were stored', () => {
    expect(compareVersionsDesc('latest', 'nightly')).toBe(0);

    const stored = ['latest', '1.0.0', 'nightly', '2.0.0'];
    expect([...stored].sort(compareVersionsDesc)).toEqual([
      '2.0.0',
      '1.0.0',
      'latest',
      'nightly',
    ]);
  });

  it('is antisymmetric, so the order does not depend on the comparison order', () => {
    const versions = ['1.0.0', '2.0.0', '10.0.0', '1.0.0-rc.1', 'latest'];
    for (const a of versions) {
      for (const b of versions) {
        const forward = compareVersionsDesc(a, b);
        const backward = compareVersionsDesc(b, a);
        // Summed rather than negated: `Math.sign(0)` is `0` and `-0`, which
        // `Object.is` separates.
        expect(Math.sign(forward) + Math.sign(backward)).toBe(0);
      }
    }
  });

  it('gives the same answer for the same input, run after run', () => {
    const input = ['3.1.4', '1.5.9', '2.6.5', '3.1.4-rc.1', 'unparseable'];
    const first = [...input].sort(compareVersionsDesc);
    const second = [...input].sort(compareVersionsDesc);
    expect(second).toEqual(first);
  });
});
