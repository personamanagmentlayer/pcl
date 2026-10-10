/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — which origins a hardened server may answer
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Hardening the posture was not enough, and the measurement says why.
 *
 * The hardened branch used to **substitute** a localhost pair when nothing was
 * configured: `['http://localhost:3000', 'http://localhost:5173']`. An array
 * origin takes a different path in `cors` than `'*'` — it *reflects the request
 * Origin* — and `credentials: true` is still emitted. Measured against the
 * installed cors 2.8.6:
 *
 * ```
 * origin: ['http://localhost:3000', …]  Origin: http://localhost:3000
 *   → Access-Control-Allow-Origin: http://localhost:3000
 *   → Access-Control-Allow-Credentials: true
 * ```
 *
 * A reflected concrete origin plus credentials is the combination a browser
 * honours. So any page a victim had open on their own dev server could make
 * credentialed cross-site requests to production and read the answers — the
 * cross-site read of authenticated responses the wildcard case had been
 * correctly cleared of, reintroduced by the branch meant to prevent it. And the
 * startup warning said "CORS is restricted to the configured origins" while
 * nobody had configured localhost. (OWASP A02 / CWE-942.)
 *
 * `origin: true` is worse still and the hardened branch passed it straight
 * through: `cors` then reflects **any** origin, with credentials.
 *
 * ```
 * origin: true   Origin: https://unrelated.example
 *   → Access-Control-Allow-Origin: https://unrelated.example
 *   → Access-Control-Allow-Credentials: true
 * ```
 *
 * So a hardened server never substitutes a host the operator did not name. It
 * serves the origins it was given, or it serves none — and it says which.
 *
 * And where the host **expressed** an origin this module will not honour
 * (`true`, a RegExp, a function), it **throws** rather than granting nothing.
 * Silently granting nothing would replace a restriction the host believes is in
 * force with a no-op whose only notice is a line on stdout, which is not a
 * channel a deployment reads — the declared-inert pathology this project
 * catalogues, in security clothing. An absence is warned; a discarded intent is
 * refused.
 *
 * **Why `false` and not an omitted option.** Measured, because the obvious
 * guesses are wrong: omitting `origin` leaves the package default `'*'` in
 * `assign({}, defaults, options)`, and an empty array still emits
 * `Access-Control-Allow-Credentials`. Only a falsy `origin` makes
 * `middlewareWrapper` skip its `originCallback` and call `next()` with no CORS
 * header at all (`cors/lib/index.js:206-226`), which is the same-origin-only
 * behaviour wanted here.
 *
 * @module @pcl/http/utils/cors-origin
 */

import type { CorsOptions } from 'cors';

/** The origin option to hand `cors`, and why it grants nothing when it does. */
export interface ResolvedCorsOrigin {
  /** Passed straight to `cors({ origin })`. `false` emits no CORS header. */
  readonly origin: CorsOptions['origin'];
  /**
   * Non-null only when nothing is granted, naming what was found and the
   * variable that fixes it. Printed at startup: a server that answers no
   * cross-origin request must not look like one that answers every request.
   */
  readonly deniedBecause: string | null;
  /**
   * Non-null when the host **expressed** an origin this module will not honour
   * — `true`, a RegExp, a function — and the server must therefore refuse to
   * start.
   *
   * Reported rather than thrown, and that distinction is the point. Throwing
   * here fires in the constructor, while the JWT contract fires in `start()`:
   * two failure points, two shapes, and an operator who fixes one then meets
   * the other. The startup preflight collects this with every other problem and
   * prints them **together**, once, with what to do about each.
   */
  readonly refusal: CorsOriginRefusal | null;
}

/** An expressed CORS origin that a hardened server will not serve. */
export interface CorsOriginRefusal {
  /** What was found, in the operator's own terms. */
  readonly found: string;
  /** Why it cannot be honoured while hardened. */
  readonly why: string;
}

/** Entries of `ALLOWED_ORIGINS`, trimmed, with blanks dropped. */
function listedOrigins(env: NodeJS.ProcessEnv): readonly string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

const SET_ALLOWED_ORIGINS =
  'Set ALLOWED_ORIGINS to a comma-separated list of origins to allow cross-origin requests.';

/** What the hardened branch does accept. Shown with every CORS refusal. */
export const HARDENED_CORS_ACCEPTS =
  'Set ALLOWED_ORIGINS to a comma-separated list of origins, or configure cors.origin as a concrete string or string[].';

/**
 * The origins a hardened server may answer.
 *
 * `ALLOWED_ORIGINS` first, because it is the only input an operator can set
 * without rebuilding. Then an explicit, concrete configured origin. An absence
 * — a wildcard, an empty list, nothing at all — grants **no** origin and says
 * so in {@link ResolvedCorsOrigin.deniedBecause}.
 *
 * Reports a {@link CorsOriginRefusal} for an origin the host **expressed** and
 * this function will not honour — `true`, a RegExp, a function. Those grant
 * nothing *and* refuse the start, because returning `false` silently would
 * replace a restriction the host believes is in force with a no-op announced
 * only on stdout. Absences (`'*'`, nothing, an empty list) grant nothing and
 * merely warn: nobody chose them, and the wildcard is this repository's own
 * default.
 */
export function resolveHardenedCorsOrigin(
  configured: CorsOptions['origin'],
  env: NodeJS.ProcessEnv = process.env
): ResolvedCorsOrigin {
  const listed = listedOrigins(env);
  if (listed.length > 0) {
    return { origin: [...listed], deniedBecause: null, refusal: null };
  }

  if (typeof configured === 'string') {
    if (configured !== '*' && configured.trim().length > 0) {
      return { origin: configured, deniedBecause: null, refusal: null };
    }
    return {
      origin: false,
      deniedBecause: `the configured CORS origin is "${configured}", which would answer any origin, so no cross-origin request is answered. ${SET_ALLOWED_ORIGINS}`,
      refusal: null,
    };
  }

  if (Array.isArray(configured)) {
    const concrete = configured.filter(
      (origin): origin is string =>
        typeof origin === 'string' && origin !== '*' && origin.trim().length > 0
    );
    if (concrete.length === configured.length && concrete.length > 0) {
      return { origin: concrete, deniedBecause: null, refusal: null };
    }
    return {
      origin: false,
      deniedBecause: `the configured CORS origin list is empty or contains an entry that is not a concrete origin, so no cross-origin request is answered. ${SET_ALLOWED_ORIGINS}`,
      refusal: null,
    };
  }

  // ── Below this line: the host **expressed** something, and it is being
  //    discarded. That refuses the start, rather than being warned about.
  //
  // The line is whether an intent exists to discard. A wildcard, an absent
  // value or an empty list are things nobody chose — the wildcard is this
  // repository's own constructor default — so granting nothing and warning is
  // the proportionate answer to an absence, and boot-blocking on a shipped
  // default would stop every existing deployment at once over a value no
  // operator set.
  //
  // A `true`, a RegExp or a function are different: someone wrote them.
  // Granting nothing silently would replace a restriction the host believes is
  // in force with a no-op, announced only on stdout — which is not a channel a
  // deployment reads. That is this repository's declared-inert pathology in
  // security clothing. So the discard refuses the start.
  //
  // **Reported, not thrown.** A throw here fires inside the constructor, while
  // the JWT contract fires in `start()`: an operator fixes one and then meets
  // the other. The preflight collects every problem and prints them together.

  if (configured === true) {
    // One meaning only: reflect any origin. With the default
    // `credentials: true` that is an unrestricted credentialed cross-site read,
    // and there is no legitimate hardened use of it.
    return {
      origin: false,
      deniedBecause: null,
      refusal: {
        found: 'is `true`',
        why: 'it reflects every origin, so with credentials enabled any site could read authenticated responses',
      },
    };
  }

  if (configured instanceof RegExp || typeof configured === 'function') {
    const kind = configured instanceof RegExp ? 'a RegExp' : 'a function';
    // Refused rather than evaluated: nothing here can tell a careful
    // `/^https:\/\/app\.example\.com$/` from `/example/`, and silently
    // dropping the predicate would leave the host believing it still applies.
    // If pattern-matched origins are a real need, that is a feature request
    // with its own review — not something to infer from a swallowed RegExp.
    return {
      origin: false,
      deniedBecause: null,
      refusal: {
        found: `is ${kind}`,
        why: 'a pattern cannot be audited here, and discarding it silently would leave a restriction you wrote applying to nothing',
      },
    };
  }

  return {
    origin: false,
    deniedBecause: `no CORS origin is configured, so no cross-origin request is answered. ${SET_ALLOWED_ORIGINS}`,
    refusal: null,
  };
}
