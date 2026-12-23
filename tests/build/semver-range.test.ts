/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Version ranges resolve against the versions that exist
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `dependency-resolver.ts` dispatched on the shape of a range and then returned
 * the base version for every shape, with a `TODO`. `^1.2.3` resolved to `1.2.3`
 * whether or not it was published, and `latest` resolved to the literal string
 * `'1.0.0'`. The CLI printed the result as a success and wrote it to the lock
 * file.
 *
 * These tests are about the arithmetic that replaced it, and the refusal that
 * replaced the guess.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  InvalidRangeError,
  compareVersions,
  maxSatisfying,
  parseVersion,
  satisfies,
} from '../../src/build/semver-range';
import { present } from '../helpers/ast';

function version(text: string) {
  return present(parseVersion(text), `${text} as a version`);
}

describe('parseVersion', () => {
  it('reads the three numbers and the pre-release', () => {
    expect(version('1.2.3')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: [],
    });
    expect(version('1.0.0-alpha.2').prerelease).toEqual(['alpha', 2]);
  });

  it('ignores build metadata, which does not affect precedence', () => {
    expect(version('1.2.3+build.5')).toEqual(version('1.2.3'));
  });

  it.each(['1.2', 'v1.2.3', '1.2.3.4', 'latest', ''])(
    'refuses %p rather than inventing a version',
    (text) => {
      expect(parseVersion(text)).toBeNull();
    }
  );
});

describe('compareVersions', () => {
  it('orders by major, then minor, then patch', () => {
    expect(compareVersions(version('2.0.0'), version('1.9.9'))).toBe(1);
    expect(compareVersions(version('1.2.0'), version('1.1.9'))).toBe(-1 * -1);
    expect(compareVersions(version('1.1.1'), version('1.1.1'))).toBe(0);
  });

  it('places a pre-release before its release', () => {
    expect(compareVersions(version('1.0.0-rc.1'), version('1.0.0'))).toBe(-1);
  });

  it('compares numeric pre-release identifiers numerically', () => {
    // A string comparison puts `alpha.10` before `alpha.9`, which is the
    // ordering bug this exists to avoid.
    expect(
      compareVersions(version('1.0.0-alpha.10'), version('1.0.0-alpha.9'))
    ).toBe(1);
  });

  it('sorts a numeric identifier before an alphanumeric one', () => {
    expect(compareVersions(version('1.0.0-1'), version('1.0.0-alpha'))).toBe(
      -1
    );
  });

  it('treats a shorter identifier set as lower', () => {
    expect(
      compareVersions(version('1.0.0-alpha'), version('1.0.0-alpha.1'))
    ).toBe(-1);
  });
});

describe('satisfies — caret', () => {
  it('allows minor and patch changes above 1.0.0', () => {
    expect(satisfies('1.9.9', '^1.2.3')).toBe(true);
    expect(satisfies('1.2.3', '^1.2.3')).toBe(true);
    expect(satisfies('2.0.0', '^1.2.3')).toBe(false);
    expect(satisfies('1.2.2', '^1.2.3')).toBe(false);
  });

  it('allows only patch changes for 0.x', () => {
    // `^0.2.3` is `>=0.2.3 <0.3.0`: below 1.0.0 the minor is the breaking part.
    expect(satisfies('0.2.9', '^0.2.3')).toBe(true);
    expect(satisfies('0.3.0', '^0.2.3')).toBe(false);
  });

  it('pins 0.0.x exactly', () => {
    expect(satisfies('0.0.3', '^0.0.3')).toBe(true);
    expect(satisfies('0.0.4', '^0.0.3')).toBe(false);
  });
});

describe('satisfies — tilde and comparisons', () => {
  it('allows patch changes only', () => {
    expect(satisfies('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.3')).toBe(false);
  });

  it('reads several bounds separated by spaces', () => {
    expect(satisfies('1.5.0', '>=1.2.3 <2.0.0')).toBe(true);
    expect(satisfies('2.0.0', '>=1.2.3 <2.0.0')).toBe(false);
  });

  it('treats a bare version as exact', () => {
    expect(satisfies('1.2.3', '1.2.3')).toBe(true);
    expect(satisfies('1.2.4', '1.2.3')).toBe(false);
  });

  it('accepts anything for latest and *', () => {
    expect(satisfies('0.0.1', 'latest')).toBe(true);
    expect(satisfies('9.9.9', '*')).toBe(true);
  });
});

describe('satisfies — pre-releases are not selected by accident', () => {
  it('excludes a pre-release from a range that names none', () => {
    // `^1.0.0` must not install `2.0.0-beta.1`, nor `1.5.0-rc.1`.
    expect(satisfies('1.5.0-rc.1', '^1.0.0')).toBe(false);
  });

  it('includes one when the range names a pre-release', () => {
    expect(satisfies('1.0.0-rc.2', '>=1.0.0-rc.1')).toBe(true);
  });
});

describe('maxSatisfying', () => {
  const published = ['1.0.0', '1.2.3', '1.9.9', '2.0.0', '2.1.0-beta.1'];

  it('picks the highest version in range, not the one written', () => {
    // The replaced resolver returned `1.2.3` here: the base of the range.
    expect(maxSatisfying(published, '^1.2.3')).toBe('1.9.9');
  });

  it('picks the highest of all for latest', () => {
    // And not the string '1.0.0', which is what the placeholder returned.
    expect(maxSatisfying(published, 'latest')).toBe('2.0.0');
  });

  it('returns null when nothing satisfies the range', () => {
    expect(maxSatisfying(published, '^3.0.0')).toBeNull();
  });

  it('returns null for an empty registry rather than a default', () => {
    expect(maxSatisfying([], 'latest')).toBeNull();
  });

  it('ignores entries that are not versions', () => {
    expect(maxSatisfying(['not-a-version', '1.0.0'], 'latest')).toBe('1.0.0');
  });

  it('refuses a range it cannot read', () => {
    expect(() => maxSatisfying(published, '^nonsense')).toThrow(
      InvalidRangeError
    );
  });
});
