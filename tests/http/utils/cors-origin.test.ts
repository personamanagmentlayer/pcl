/**
 * A hardened server never substitutes an origin the operator did not name.
 *
 * Hardening the posture was not enough, and this file exists because the first
 * fix was worse than the defect. The hardened branch substituted
 * `['http://localhost:3000', 'http://localhost:5173']` when nothing was
 * configured — and an **array** origin makes `cors` reflect the request Origin
 * while still emitting `Access-Control-Allow-Credentials: true`. Measured
 * against the installed cors 2.8.6:
 *
 * ```
 * origin: [localhost…]  Origin: http://localhost:3000
 *   → Access-Control-Allow-Origin: http://localhost:3000   creds: true
 * origin: true          Origin: https://unrelated.example
 *   → Access-Control-Allow-Origin: https://unrelated.example  creds: true
 * ```
 *
 * A reflected concrete origin plus credentials is the combination a browser
 * honours, so a page on the victim's own dev server could read authenticated
 * production responses — the exact exposure the wildcard case had been cleared
 * of, reintroduced by the branch meant to prevent it.
 *
 * The first test suite did not catch it: it asserted only `not '*'` and `not
 * ORIGIN`, which a localhost array satisfies. These tests assert what is
 * granted, and the server-level ones assert the **absence** of the header.
 */

import { describe, expect, it } from 'vitest';

import { resolveHardenedCorsOrigin } from '../../../src/http/utils/cors-origin';

const LISTED = { ALLOWED_ORIGINS: 'https://app.example.com' };

describe('what a hardened server is allowed to answer', () => {
  it('serves the origins the operator listed', () => {
    const resolved = resolveHardenedCorsOrigin('*', {
      ALLOWED_ORIGINS: 'https://app.example.com, https://admin.example.com',
    });

    expect(resolved.origin).toEqual([
      'https://app.example.com',
      'https://admin.example.com',
    ]);
    expect(resolved.deniedBecause).toBeNull();
  });

  it('prefers the listed origins over anything configured in code', () => {
    // `ALLOWED_ORIGINS` is the only input an operator can change without a
    // rebuild, so it wins.
    const resolved = resolveHardenedCorsOrigin(true, LISTED);

    expect(resolved.origin).toEqual(['https://app.example.com']);
  });

  it('drops blanks from the list rather than allowing an empty origin', () => {
    const resolved = resolveHardenedCorsOrigin('*', {
      ALLOWED_ORIGINS: ' https://app.example.com , , ',
    });

    expect(resolved.origin).toEqual(['https://app.example.com']);
  });

  it('serves a concrete configured origin', () => {
    const resolved = resolveHardenedCorsOrigin('https://app.example.com', {});

    expect(resolved.origin).toBe('https://app.example.com');
    expect(resolved.deniedBecause).toBeNull();
  });

  it('serves a concrete configured list', () => {
    const resolved = resolveHardenedCorsOrigin(
      ['https://a.example.com', 'https://b.example.com'],
      {}
    );

    expect(resolved.origin).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
  });
});

describe('an absence grants nothing, and warns', () => {
  /**
   * Nobody chose these, so they warn rather than block a boot.
   *
   * The wildcard is this repository's own constructor default; refusing to
   * start on a shipped default would stop every existing deployment at once
   * over a value no operator ever set. A warning naming `ALLOWED_ORIGINS` is
   * the proportionate answer to an absence.
   */
  const absences: readonly [
    string,
    Parameters<typeof resolveHardenedCorsOrigin>[0],
  ][] = [
    ['a wildcard', '*'],
    ['an empty string', ''],
    ['false', false],
    ['nothing configured', undefined],
    ['an empty list', []],
    ['a list containing a wildcard', ['https://a.example.com', '*']],
  ];

  it.each(absences)('grants nothing for %s', (_label, configured) => {
    const resolved = resolveHardenedCorsOrigin(configured, {});

    // `false` and only `false`: measured, because the obvious guesses are
    // wrong. Omitting the option leaves the package default `'*'`, and an empty
    // array still emits `Access-Control-Allow-Credentials`. Only a falsy origin
    // makes `cors` skip its origin callback and set no CORS header at all.
    expect(resolved.origin).toBe(false);
    expect(resolved.deniedBecause).toContain('ALLOWED_ORIGINS');
  });

  it('names what it found, so the operator can see their own configuration', () => {
    expect(resolveHardenedCorsOrigin(undefined, {}).deniedBecause).toContain(
      'no CORS origin is configured'
    );
    expect(resolveHardenedCorsOrigin('*', {}).deniedBecause).toContain('"*"');
    expect(resolveHardenedCorsOrigin([], {}).deniedBecause).toContain('empty');
  });
});

describe('a discarded intent refuses the start, it is not warned about', () => {
  /**
   * Someone **wrote** these, and granting nothing silently would replace a
   * restriction the host believes is in force with a no-op whose only notice is
   * a line on stdout — not a channel a deployment reads. That is the
   * declared-inert pathology this project catalogues, in security clothing.
   *
   * **Reported, not thrown.** A throw fires in the constructor while the JWT
   * contract fires in `start()`: two failure points, and an operator who fixes
   * one then meets the other. The preflight collects this with every other
   * problem and prints them together, once.
   */
  it('reports a refusal for `true`, which has exactly one meaning', () => {
    const resolved = resolveHardenedCorsOrigin(true, {});

    expect(resolved.origin).toBe(false);
    expect(resolved.refusal?.found).toBe('is `true`');
    expect(resolved.refusal?.why).toContain('reflects every origin');
  });

  it('reports a refusal for a RegExp rather than dropping the predicate', () => {
    const resolved = resolveHardenedCorsOrigin(
      /^https:\/\/app\.example\.com$/,
      {}
    );

    expect(resolved.origin).toBe(false);
    expect(resolved.refusal?.found).toBe('is a RegExp');
  });

  it('reports a refusal for a function rather than dropping the predicate', () => {
    const resolved = resolveHardenedCorsOrigin(
      (_o: unknown, cb: unknown) => void cb,
      {}
    );

    expect(resolved.origin).toBe(false);
    expect(resolved.refusal?.found).toBe('is a function');
  });

  it('names the setting once, not twice', () => {
    // The first rendering printed "cors.origin cors.origin is `true`": the
    // refusal repeated the setting the formatter already prints.
    for (const configured of [true, /x/, () => undefined] as const) {
      expect(
        resolveHardenedCorsOrigin(configured, {}).refusal?.found
      ).not.toContain('cors.origin');
    }
  });

  it('does not refuse an absence, which warns instead', () => {
    // The line is whether an intent exists to discard.
    // Not `as const`: that makes the empty array `readonly []`, which the
    // `cors` option type does not accept. Typed through the parameter instead.
    const absences: Parameters<typeof resolveHardenedCorsOrigin>[0][] = [
      '*',
      '',
      undefined,
      false,
      [],
    ];
    for (const configured of absences) {
      const resolved = resolveHardenedCorsOrigin(configured, {});
      expect(resolved.refusal, String(configured)).toBeNull();
      expect(resolved.deniedBecause, String(configured)).not.toBeNull();
    }
  });

  it('still honours ALLOWED_ORIGINS, which is checked first', () => {
    // An operator who named their origins is not blocked by a leftover RegExp
    // in the code: the variable they can actually set wins, and nothing is
    // discarded.
    const resolved = resolveHardenedCorsOrigin(/anything/, LISTED);

    expect(resolved.origin).toEqual(['https://app.example.com']);
    expect(resolved.refusal).toBeNull();
  });
});
