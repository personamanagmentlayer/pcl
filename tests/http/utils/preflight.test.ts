/**
 * Development is never blocked; a hardened server refuses with something to read.
 *
 * Three properties, in the order they matter:
 *
 * 1. **A local run is never stopped.** Every check is conditional on the
 *    hardened posture, and `development` and `test` are never hardened. This is
 *    asserted first because it is the property a contributor notices.
 * 2. **A hardened server will not listen without its configuration.** There is
 *    no safe alternative for the signing secret: accepting the published one is
 *    the vulnerability, generating one per boot invalidates every token on every
 *    restart silently, and accepting it with a warning is the vulnerability plus
 *    a log line.
 * 3. **The refusal is readable.** One block, every problem at once, each with its
 *    consequence and the exact line that fixes it. The first version failed all
 *    three of those: it fired from two different places, so an operator fixed one
 *    problem and met the other on the next boot; it repeated the setting name;
 *    and it wrapped the `node -e` command across lines, so the one thing meant
 *    to be copied could not be.
 */

import { describe, expect, it } from 'vitest';

import {
  collectStartupProblems,
  formatStartupRefusal,
  summarizeStartupRefusal,
} from '../../../src/http/utils/preflight';

const WILDCARD = { origin: '*', credentials: true } as const;

describe('a relaxed posture is never blocked', () => {
  it('finds nothing to fix in development, whatever is configured', () => {
    for (const cors of [
      WILDCARD,
      { origin: true },
      { origin: /x/ },
      { origin: undefined },
    ]) {
      expect(
        collectStartupProblems(cors, { NODE_ENV: 'development' }),
        JSON.stringify(cors)
      ).toEqual([]);
    }
  });

  it('finds nothing to fix in a test run', () => {
    expect(collectStartupProblems(WILDCARD, { NODE_ENV: 'test' })).toEqual([]);
  });

  it('is relaxed however development is spelled', () => {
    expect(
      collectStartupProblems(WILDCARD, { NODE_ENV: ' Development ' })
    ).toEqual([]);
  });
});

describe('a hardened posture requires its configuration', () => {
  it('refuses an unset secret', () => {
    const problems = collectStartupProblems(WILDCARD, {
      NODE_ENV: 'production',
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.setting).toBe('JWT_SECRET');
    expect(problems[0]!.problem).toBe('is not set');
  });

  it('refuses the published development secret, not only an absent one', () => {
    // The hole this closes: a deployment that copied `.env.example` verbatim
    // has a secret **set**, and it is the one printed in this repository.
    const problems = collectStartupProblems(WILDCARD, {
      NODE_ENV: 'production',
      JWT_SECRET: 'dev-secret-change-in-production',
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]!.problem).toContain('published in this repository');
  });

  it('accepts an operator secret and a listed origin', () => {
    expect(
      collectStartupProblems(WILDCARD, {
        NODE_ENV: 'production',
        JWT_SECRET: 'an-operator-chosen-secret',
        ALLOWED_ORIGINS: 'https://app.example.com',
      })
    ).toEqual([]);
  });

  it('does not refuse a missing CORS configuration, which only warns', () => {
    // An absence grants no origin and the server still starts: the wildcard is
    // this repository's own default, and refusing on it would stop every
    // existing deployment over a value no operator set.
    const problems = collectStartupProblems(WILDCARD, {
      NODE_ENV: 'production',
      JWT_SECRET: 'an-operator-chosen-secret',
    });

    expect(problems).toEqual([]);
  });

  it('refuses an expressed origin it will not honour', () => {
    const problems = collectStartupProblems(
      { origin: true, credentials: true },
      { NODE_ENV: 'production', JWT_SECRET: 'an-operator-chosen-secret' }
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]!.setting).toBe('cors.origin');
  });

  it('reports every problem at once, not the first one', () => {
    // The property the two-failure-point design could not have: an operator
    // who fixes one problem must not boot again to discover the next.
    const problems = collectStartupProblems(
      { origin: true, credentials: true },
      { NODE_ENV: 'production' }
    );

    expect(problems.map((problem) => problem.setting)).toEqual([
      'JWT_SECRET',
      'cors.origin',
    ]);
  });
});

describe('the refusal an operator reads', () => {
  const problems = collectStartupProblems(
    { origin: true, credentials: true },
    { NODE_ENV: 'production' }
  );
  const block = formatStartupRefusal(problems, { NODE_ENV: 'production' });

  it('says it refused, and under which posture', () => {
    expect(block).toContain('REFUSED TO START');
    expect(block).toContain('hardened (NODE_ENV=production)');
    expect(block).toContain('2 settings must be fixed first');
  });

  it('gives each problem its consequence and its fix', () => {
    expect(block).toContain('[1] JWT_SECRET is not set');
    expect(block).toContain('[2] cors.origin is `true`');
    expect(block).toContain('ALLOWED_ORIGINS');

    // Asserted on the collapsed text: the explanation wraps, so a contiguous
    // sentence is not a property of the rendering. Testing it as one would pin
    // the wrap points rather than the content.
    const collapsed = block.replace(/\s+/g, ' ');
    expect(collapsed).toContain('can be forged for any user');
    expect(collapsed).toContain('reflects every origin');
  });

  it('keeps the command on one line, so it can be copied', () => {
    // It wrapped across two lines in the first rendering, which makes the one
    // thing meant to be copied the one thing that cannot be.
    const commandLine = block
      .split('\n')
      .find((line) => line.includes('JWT_SECRET=$('));

    expect(commandLine).toBeDefined();
    expect(commandLine).toContain("randomBytes(32).toString('hex')");
    expect(commandLine!.trimEnd().endsWith('")')).toBe(true);
  });

  it('names the setting once', () => {
    expect(block).not.toContain('cors.origin cors.origin');
  });

  it('aligns a wrapped explanation under its own text', () => {
    // A continuation at the label's indent read as a new, unlabelled item.
    const lines = block.split('\n');
    const why = lines.findIndex((line) => line.includes('Why  tokens signed'));
    expect(why).toBeGreaterThan(-1);
    expect(lines[why + 1]).toMatch(/^ {11}\S/);
  });

  it('tells a local reader how to relax all of it', () => {
    expect(block).toContain('NODE_ENV=development relaxes every check above');
  });

  it('says why an unset NODE_ENV is not read as development', () => {
    // Without this line the hardening looks arbitrary to whoever meets it.
    expect(block).toContain('deliberately NOT read as development');
  });

  it('carries the same facts in the thrown message, for a caller that catches', () => {
    const summary = summarizeStartupRefusal(problems);

    expect(summary).toContain('JWT_SECRET is not set');
    expect(summary).toContain('cors.origin is `true`');
    expect(summary).toContain('NODE_ENV=development');
  });
});
