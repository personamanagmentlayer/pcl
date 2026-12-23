/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — the deployment posture, decided once
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three security decisions used to read `process.env.NODE_ENV === 'production'`
 * directly, and all three therefore **failed open**: a deployment that never
 * set the variable, or misspelled it, got the permissive branch.
 *
 *   - `utils/jwt.ts` accepted the hard-coded `dev-secret-change-in-production`,
 *     a secret published in this repository, so anyone could forge a token.
 *   - `server.ts` took its CORS origin from the config, whose development
 *     default is `'*'`.
 *   - `middleware/error-handler.ts` echoed `error.message` to the client.
 *
 * The polarity is inverted here: **hardened unless the environment explicitly
 * says otherwise.** `development` and `test` relax; `production`, an unset
 * variable, an empty one and `producton` all harden. An operator who wants the
 * permissive branch has to ask for it by name, which is the same trade
 * `requireSignatures` and `requireModelOwnership` make — a guarantee you did
 * not explicitly turn off is on.
 *
 * One module rather than three comparisons, because three comparisons are three
 * chances to get the polarity wrong, and the one that gets forgotten is the one
 * that matters.
 *
 * **One asymmetry worth knowing about.** This module trims and lowercases,
 * while Node itself, express and most dependencies compare `NODE_ENV` exactly.
 * So `NODE_ENV=" production "` runs *this* code hardened while express runs in
 * development mode — view caching off, other middleware verbose. The asymmetry
 * is strictly safer than its reverse, which is why it stays; it is written down
 * here so the next person reads it rather than discovers it.
 *
 * **Narrower than the posture, and routed through here anyway:** the rate
 * limiters relax for a test run and **not** for development — disabling rate
 * limiting in development is a regression nothing asked for — so they use
 * {@link isTestEnvironment} rather than the posture. They used to compare
 * `NODE_ENV === 'test'` raw and case-sensitively at six sites, which meant
 * `NODE_ENV=" test "` relaxed the posture *and* applied the limits: six call
 * sites holding a different notion of "test" than the module whose point is
 * that the question is answered once. A deployment that sets `NODE_ENV=test` in
 * production does disable the limiters, and that is an explicit operator choice
 * rather than an accident of an unset variable.
 *
 * @module @pcl/http/utils/environment
 */

/** What the runtime assumes about where it is deployed. */
export type DeploymentPosture = 'hardened' | 'relaxed';

/**
 * The only environments that relax a security decision.
 *
 * A closed list, matched exactly: anything else hardens. Declared here and
 * nowhere else, so a fourth call site cannot invent a fourth spelling.
 */
const RELAXED_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'development',
  'test',
]);

/**
 * Whether this process may take the permissive branch of a security decision.
 *
 * `relaxed` only for an explicit `development` or `test`. Everything else —
 * `production`, unset, empty, whitespace, a typo — is `hardened`, because an
 * absent answer is not a permissive one.
 */
export function deploymentPosture(
  env: NodeJS.ProcessEnv = process.env
): DeploymentPosture {
  const declared = env.NODE_ENV?.trim().toLowerCase() ?? '';
  return RELAXED_ENVIRONMENTS.has(declared) ? 'relaxed' : 'hardened';
}

/** Shorthand for the common branch. */
export function isHardened(env: NodeJS.ProcessEnv = process.env): boolean {
  return deploymentPosture(env) === 'hardened';
}

/**
 * Exactly a test run, normalised the same way the posture is.
 *
 * Narrower than `relaxed` on purpose: the rate limiters are relaxed for a test
 * run and **not** for development, because disabling rate limiting in
 * development is a regression nothing asked for. Keeping that distinction is
 * right; what was not defensible was six call sites deciding it with a raw,
 * case-sensitive comparison while this module trimmed and lowercased.
 *
 * The drift was reachable: `NODE_ENV=" test "` or `NODE_ENV=TEST` relaxed the
 * error messages, CORS and the JWT secret **and** applied the rate limits —
 * six sites holding a different notion of "test" than the module whose whole
 * point is that the question is answered once.
 */
export function isTestEnvironment(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (env.NODE_ENV?.trim().toLowerCase() ?? '') === 'test';
}

/**
 * Why this process is hardened, when the reason is worth telling an operator.
 *
 * Null when `NODE_ENV` names an environment this module understands: a
 * deployment that said `production` knows what it asked for, and one that said
 * `development` is not hardened at all. Non-null only for the case that used to
 * fail open silently — an unset or unrecognised value — so a developer running
 * the server without an environment is told why their errors are opaque
 * instead of discovering it.
 */
export function hardenedBecause(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const raw = env.NODE_ENV;
  const declared = raw?.trim().toLowerCase() ?? '';

  if (declared === 'production' || RELAXED_ENVIRONMENTS.has(declared)) {
    return null;
  }
  if (raw === undefined || declared === '') {
    // "restricted to the configured origins" is what this used to say, and it
    // was false: nothing was configured, and the branch substituted localhost.
    // The message states what actually happens.
    return 'NODE_ENV is not set, so this process runs hardened: internal error messages are withheld, no cross-origin request is answered unless ALLOWED_ORIGINS names an origin, and the built-in JWT secret is refused. Set NODE_ENV=development to relax that locally.';
  }
  return `NODE_ENV=${quoteForLog(raw)} is not an environment this server recognises, so it runs hardened. Use production, development or test.`;
}

/** Longest operator-supplied value echoed into a log line. */
const MAX_LOGGED_VALUE = 64;

/**
 * An operator-supplied value, safe to put on one line of a log.
 *
 * `NODE_ENV` reaches this message raw, and it is attacker-influenced wherever
 * the environment is. It never reaches a client, so this is not a disclosure —
 * but a value carrying a newline forges a log line, and one carrying a few
 * kilobytes buries the message it was meant to explain. Control characters are
 * escaped rather than stripped so the operator sees that something odd is in
 * their value instead of seeing a value that looks ordinary.
 */
function quoteForLog(value: string): string {
  const escaped = [...value]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (code < 0x20 || code === 0x7f) {
        return `\\x${code.toString(16).padStart(2, '0')}`;
      }
      return character === '"' ? '\\"' : character;
    })
    .join('');

  return escaped.length > MAX_LOGGED_VALUE
    ? `"${escaped.slice(0, MAX_LOGGED_VALUE)}…" (truncated)`
    : `"${escaped}"`;
}
