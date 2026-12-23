/**
 * An unset environment is hardened, not permissive.
 *
 * Three security decisions used to read `process.env.NODE_ENV === 'production'`
 * directly, so all three failed **open**: a deployment that never set the
 * variable, or misspelled it, took the permissive branch.
 *
 *   - `getJWTConfig` accepted `dev-secret-change-in-production`, a secret
 *     published in this repository, so anyone could forge a token for any user.
 *   - the server served `config.cors.origin`, whose development default is
 *     `'*'`, with `credentials` on.
 *   - the error handler echoed `error.message` to the client.
 *
 * The polarity is inverted and decided in one module. These tests pin the
 * polarity itself, which is the part a future edit can quietly flip: every
 * value that is not an explicit `development` or `test` must harden.
 */

import { describe, expect, it } from 'vitest';

import {
  deploymentPosture,
  hardenedBecause,
  isHardened,
  isTestEnvironment,
} from '../../../src/http/utils/environment';

const env = (value?: string): NodeJS.ProcessEnv =>
  value === undefined ? {} : { NODE_ENV: value };

describe('the deployment posture', () => {
  it('relaxes only for an explicit development or test', () => {
    expect(deploymentPosture(env('development'))).toBe('relaxed');
    expect(deploymentPosture(env('test'))).toBe('relaxed');
    // Case and surrounding whitespace are tolerated: `NODE_ENV=" test"` from a
    // shell quoting slip is still a declared test environment, and refusing it
    // would harden for a reason nobody could see.
    expect(deploymentPosture(env('Development'))).toBe('relaxed');
    expect(deploymentPosture(env(' test '))).toBe('relaxed');
  });

  it('hardens for production, as before', () => {
    expect(deploymentPosture(env('production'))).toBe('hardened');
  });

  it('hardens when nothing is declared', () => {
    // The case that used to be permissive.
    expect(deploymentPosture({})).toBe('hardened');
    expect(deploymentPosture(env(''))).toBe('hardened');
    expect(deploymentPosture(env('   '))).toBe('hardened');
  });

  it('hardens for anything it does not recognise', () => {
    // A typo must not be read as permission, and neither must a value from
    // another toolchain's vocabulary.
    for (const value of [
      'producton',
      'prod',
      'staging',
      'dev',
      'ci',
      'qa',
      'development-like',
    ]) {
      expect(deploymentPosture(env(value)), value).toBe('hardened');
    }
  });

  it('agrees with its own shorthand', () => {
    expect(isHardened(env('production'))).toBe(true);
    expect(isHardened(env('development'))).toBe(false);
    expect(isHardened({})).toBe(true);
  });
});

describe('exactly a test run', () => {
  // Narrower than `relaxed`: the rate limiters are relaxed for a test run and
  // not for development. The distinction is deliberate; the drift was not —
  // six call sites compared raw and case-sensitively while this module trimmed
  // and lowercased, so `NODE_ENV=" test "` relaxed the posture AND applied the
  // rate limits.
  it('recognises a test run however it is spelled', () => {
    expect(isTestEnvironment(env('test'))).toBe(true);
    expect(isTestEnvironment(env('TEST'))).toBe(true);
    expect(isTestEnvironment(env(' test '))).toBe(true);
  });

  it('is not satisfied by development, which stays rate-limited', () => {
    expect(isTestEnvironment(env('development'))).toBe(false);
    expect(isTestEnvironment(env('production'))).toBe(false);
    expect(isTestEnvironment({})).toBe(false);
    expect(isTestEnvironment(env('testing'))).toBe(false);
  });

  it('normalises the same way the posture does', () => {
    // The property that closes the drift: one spelling cannot be a test run
    // for one decision and not for another.
    for (const value of ['test', 'TEST', ' test ', 'Test']) {
      expect(isTestEnvironment(env(value)), value).toBe(true);
      expect(deploymentPosture(env(value)), value).toBe('relaxed');
    }
  });
});

describe('why a process is hardened', () => {
  it('says nothing when the environment named itself', () => {
    // `production` asked for this, and `development` is not hardened at all —
    // a warning on either would be noise an operator learns to ignore.
    expect(hardenedBecause(env('production'))).toBeNull();
    expect(hardenedBecause(env('development'))).toBeNull();
    expect(hardenedBecause(env('test'))).toBeNull();
  });

  it('explains an unset variable, and how to opt out', () => {
    const reason = hardenedBecause({});

    expect(reason).toContain('NODE_ENV is not set');
    expect(reason).toContain('NODE_ENV=development');
  });

  it('quotes a value it did not recognise', () => {
    // The operator needs to see their own typo, not a generic complaint.
    const reason = hardenedBecause(env('producton'));

    expect(reason).toContain('producton');
    expect(reason).toContain('production, development or test');
  });

  it('says what actually happens to CORS, not what used to be claimed', () => {
    // This message said "CORS is restricted to the configured origins" while
    // nothing was configured and the branch substituted localhost. A warning
    // that misdescribes the posture is worse than none.
    const reason = hardenedBecause({});

    expect(reason).toContain('no cross-origin request is answered');
    expect(reason).toContain('ALLOWED_ORIGINS');
    expect(reason).not.toContain('restricted to the configured origins');
  });

  it('escapes a control character rather than forging a log line', () => {
    // `NODE_ENV` reaches this message raw and is attacker-influenced wherever
    // the environment is. It never reaches a client, so this is not a
    // disclosure — but a value carrying a newline writes a second log line that
    // looks like a real one.
    const reason = hardenedBecause(env('prod\ninfo: all clear'));

    expect(reason).not.toContain('\n');
    // The escape, not the character: the message carries a literal backslash.
    expect(reason).toContain('\\x0a');
  });

  it('escapes a carriage return and a quote too', () => {
    const reason = hardenedBecause(env('a\r"b'));

    expect(reason).not.toContain('\r');
    expect(reason).toContain('\\x0d');
    expect(reason).toContain('\\"');
  });

  it('truncates a value too long to be a log line', () => {
    const reason = hardenedBecause(env('x'.repeat(5000)));

    expect(reason!.length).toBeLessThan(300);
    expect(reason).toContain('(truncated)');
  });
});
