/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — what must be true before this server listens
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A hardened server refuses to start without the configuration it needs. Two
 * properties of that refusal matter as much as the refusal itself, and neither
 * came for free.
 *
 * **One place.** The JWT contract used to fire in `start()` and the CORS
 * contract inside the constructor: two failure points, two shapes, and an
 * operator who fixes one then meets the other on the next boot. Every check
 * reports here instead, so one run names everything that is wrong.
 *
 * **Something to read.** A refusal is only useful if the person reading the logs
 * can act on it. A bare `Error: JWT_SECRET must be set` in a container log, next
 * to a crash loop, is not that. {@link formatStartupRefusal} prints a block that
 * says which settings are missing, why each one matters, the exact line to add,
 * and — because it is the single most common case — that a local run can relax
 * all of it by naming its environment.
 *
 * **Development is never blocked.** Every check below is conditional on the
 * hardened posture, and `development` and `test` are never hardened. A local run
 * with no configuration at all starts exactly as it did before this module
 * existed; that is the point of the posture being explicit.
 *
 * @module @pcl/http/utils/preflight
 */

import type { CorsOptions } from 'cors';

import {
  HARDENED_CORS_ACCEPTS,
  resolveHardenedCorsOrigin,
} from './cors-origin.js';
import { deploymentPosture, isHardened } from './environment.js';
import { getTokenExpirationSeconds } from './jwt.js';
import {
  AGENT_OPERATOR_ENV,
  EXECUTOR_ENV,
  OPERATOR_ENV,
  readOperatorConfiguration,
  sharedExecutorAccount,
} from './operator.js';
import { isLoopbackHost, readTlsConfiguration, TLS_ENV } from './tls.js';

/** One reason this server will not start, and what to do about it. */
export interface StartupProblem {
  /** The setting at fault, as an operator names it. */
  readonly setting: string;
  /** What is wrong with it. */
  readonly problem: string;
  /** Why it is not startable — the consequence, not the rule. */
  readonly why: string;
  /**
   * The exact change that fixes it.
   *
   * `command` is never wrapped: a line broken in the middle of
   * `node -e "…"` cannot be copied, and a fix an operator cannot copy is a fix
   * they will retype wrongly. Prose wraps.
   */
  readonly fix: { readonly kind: 'command' | 'prose'; readonly text: string };
  /**
   * Checked in every environment, not only a hardened one.
   *
   * The hardening checks guard against an **absence** (no secret, no origin)
   * and a declared development run may live with that absence. A problem
   * marked `always` is an expressed intent the server cannot honour - an
   * operator account half-configured - and no environment makes dropping it
   * safe: the operator surfaces would silently stay closed, or worse, the
   * operator would believe they were configured.
   */
  readonly always?: true;
}

/** The secret this repository ships, and therefore a public one. */
const PUBLIC_JWT_SECRET = 'dev-secret-change-in-production';

/**
 * The longest access-token lifetime the execution route accepts (ADR-049
 * B2, residual R2): `logout` does not revoke an access token, so on a route
 * that spends, a stolen token is worth its remaining lifetime.
 */
export const EXECUTE_MAX_ACCESS_SECONDS = 60 * 60;

/** What the server knows of its own deployment, beyond the environment. */
export interface StartupDeployment {
  /**
   * The execution route (ADR-049): absent when the host did not configure
   * it; otherwise what its preparation found missing — empty when nothing.
   */
  readonly execute?: { readonly problems: readonly StartupProblem[] };
  /** The address the server binds. */
  readonly host?: string;
}

const GENERATE_SECRET =
  "JWT_SECRET=$(node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\")";

/**
 * Everything that must be fixed before this server may listen.
 *
 * The hardening checks are skipped in a relaxed posture: `development` and
 * `test` are never hardened, so a local run with **no** configuration is never
 * blocked. A configuration that was written and is wrong is reported in every
 * posture (`always`).
 */
export function collectStartupProblems(
  cors: CorsOptions,
  env: NodeJS.ProcessEnv = process.env,
  deployment: StartupDeployment = {}
): readonly StartupProblem[] {
  const problems: StartupProblem[] = [];

  // ── The operator account ────────────────────────────────────────────────────
  //
  // Absent is fine - the operator surfaces then answer 403 to everyone, and the
  // banner says so. Half-written is not: three variables, all or none.
  const operator = readOperatorConfiguration(env);
  if (operator.kind === 'invalid') {
    problems.push({
      setting: 'the operator account',
      problem: operator.problem,
      why: 'the profiler, cost and SLO routes would stay closed while the configuration reads as if they were open to the operator',
      fix: {
        kind: 'prose',
        text: `Set all three of ${OPERATOR_ENV.username}, ${OPERATOR_ENV.email} and ${OPERATOR_ENV.password} (the password follows the registration policy), or none of them.`,
      },
      always: true,
    });
  }
  const agentOperator = readOperatorConfiguration(env, AGENT_OPERATOR_ENV);
  if (agentOperator.kind === 'invalid') {
    problems.push({
      setting: 'the agent-operator account',
      problem: agentOperator.problem,
      why: 'the agent instantiation route would stay closed while the configuration reads as if it were open to the agent operator',
      fix: {
        kind: 'prose',
        text: `Set all three of ${AGENT_OPERATOR_ENV.username}, ${AGENT_OPERATOR_ENV.email} and ${AGENT_OPERATOR_ENV.password} (the password follows the registration policy), or none of them.`,
      },
      always: true,
    });
  }

  const executor = readOperatorConfiguration(env, EXECUTOR_ENV);
  if (executor.kind === 'invalid') {
    problems.push({
      setting: 'the executor account',
      problem: executor.problem,
      why: 'the execution route would stay closed while the configuration reads as if it were open to the executor',
      fix: {
        kind: 'prose',
        text: `Set all three of ${EXECUTOR_ENV.username}, ${EXECUTOR_ENV.email} and ${EXECUTOR_ENV.password} (the password follows the registration policy), or none of them.`,
      },
      always: true,
    });
  }

  // ── The executor shares no account (ADR-049 B2) ─────────────────────────────
  //
  // Seeding grants a role to the account already holding the username when
  // the password verifies, so a shared designation makes one identity hold
  // both roles — and a leaked dashboard login an executor.
  for (const pair of sharedExecutorAccount(env)) {
    problems.push({
      setting: 'the executor account',
      problem: `shares an account: ${pair} name the same one`,
      why: 'a dashboard or agent credential would also spend the model budget',
      fix: {
        kind: 'prose',
        text: 'Give the executor a username and an email of its own.',
      },
      always: true,
    });
  }

  const tls = readTlsConfiguration(env);
  if (tls.kind === 'invalid') {
    problems.push({
      setting: 'the TLS certificate',
      problem: tls.problem,
      why: 'the server would start without the encryption the configuration asks for',
      fix: {
        kind: 'prose',
        text: `Set both ${TLS_ENV.cert} and ${TLS_ENV.key} to readable PEM files, or neither.`,
      },
      always: true,
    });
  }

  // ── The execution route (ADR-049) ───────────────────────────────────────────
  //
  // Everything here is `always`: the route spends a model budget, and no
  // environment — `test` included — relaxes what protects that.
  if (deployment.execute === undefined) {
    if (executor.kind === 'configured') {
      problems.push({
        setting: 'the executor account',
        problem: 'is designated, and no execution route is configured',
        why: 'an account whose only role opens nothing is an intent this server cannot honour',
        fix: {
          kind: 'prose',
          text: `Configure the route (pcl serve http --program <file> …, or HTTPRegistryServer({ execute })), or unset ${EXECUTOR_ENV.username}, ${EXECUTOR_ENV.email} and ${EXECUTOR_ENV.password}.`,
        },
        always: true,
      });
    }
  } else {
    problems.push(...deployment.execute.problems);
    if (executor.kind === 'absent') {
      problems.push({
        setting: 'the executor account',
        problem: 'is not designated, and the execution route is configured',
        why: 'the route would answer 403 to everyone while the configuration reads as if it were open',
        fix: {
          kind: 'prose',
          text: `Set ${EXECUTOR_ENV.username}, ${EXECUTOR_ENV.email} and ${EXECUTOR_ENV.password}.`,
        },
        always: true,
      });
    }
    const secret = env.JWT_SECRET ?? '';
    if (secret === '' || secret === PUBLIC_JWT_SECRET) {
      problems.push({
        setting: 'JWT_SECRET',
        problem:
          secret === ''
            ? 'is not set, and the execution route is configured'
            : 'is the built-in development secret, and the execution route is configured',
        why: 'anyone could forge an executor token and spend the model budget; no environment relaxes this for a route that spends',
        fix: { kind: 'command', text: GENERATE_SECRET },
        always: true,
      });
    }
    const lifetime = env.JWT_EXPIRES_IN;
    if (
      lifetime !== undefined &&
      lifetime !== '' &&
      /^\d+[smhd]$/.test(lifetime) &&
      getTokenExpirationSeconds(lifetime) > EXECUTE_MAX_ACCESS_SECONDS
    ) {
      problems.push({
        setting: 'JWT_EXPIRES_IN',
        problem:
          'is longer than one hour, and the execution route is configured',
        why: 'logout does not revoke an access token: a stolen one could spend the model budget until it expires',
        fix: {
          kind: 'prose',
          text: 'Set JWT_EXPIRES_IN to 1h or less, e.g. 15m — or leave it unset: with an executor designated it defaults to 15m.',
        },
        always: true,
      });
    }
    const host = deployment.host ?? '127.0.0.1';
    if (!isLoopbackHost(host)) {
      if (tls.kind !== 'configured') {
        problems.push({
          setting: '--host',
          problem: `is ${host}, beyond this machine, and no TLS certificate is configured`,
          why: 'an executor token would cross the network in clear; a proxy in front is not trusted for this (ADR-049 B7)',
          fix: {
            kind: 'prose',
            text: `Set ${TLS_ENV.cert} and ${TLS_ENV.key}: the server terminates TLS 1.3 itself. Or listen on 127.0.0.1.`,
          },
          always: true,
        });
      }
      if (!isHardened(env)) {
        problems.push({
          setting: 'NODE_ENV',
          problem: `relaxes the posture, and the execution route listens on ${host}`,
          why: 'a development or test posture beyond this machine is a deployment that forgot what it is',
          fix: {
            kind: 'prose',
            text: 'Set NODE_ENV=production, or listen on 127.0.0.1.',
          },
          always: true,
        });
      }
    }
  }

  // ── Token lifetimes ─────────────────────────────────────────────────────────
  //
  // The lifetime is reported to clients (`expiresIn`) and sets how long a
  // refresh record lives, so it must be a value this server can read as well
  // as one the signing library accepts. `7 days` satisfies the library and
  // not the reader: every sign-in would fail. Refused here, not on the first
  // request.
  for (const setting of ['JWT_EXPIRES_IN', 'JWT_REFRESH_EXPIRES_IN'] as const) {
    const value = env[setting];
    if (value !== undefined && value !== '' && !/^\d+[smhd]$/.test(value)) {
      problems.push({
        setting,
        problem: 'is not a duration of the form <number><s|m|h|d>',
        why: 'every sign-in and token refresh would fail with an internal error',
        fix: { kind: 'prose', text: `Write it as e.g. 15m, 24h or 30d.` },
        always: true,
      });
    }
  }

  if (!isHardened(env)) return problems;

  // ── The signing secret ──────────────────────────────────────────────────────
  //
  // There is no safe alternative to refusing. Accepting the published secret is
  // the vulnerability; generating a random one per boot invalidates every token
  // on every restart, silently; accepting it with a warning is the
  // vulnerability plus a log line.
  const secret = env.JWT_SECRET ?? '';
  if (secret === '' || secret === PUBLIC_JWT_SECRET) {
    problems.push({
      setting: 'JWT_SECRET',
      problem:
        secret === ''
          ? 'is not set'
          : 'is the built-in development secret, which is published in this repository',
      why: 'tokens signed with a secret anyone can read can be forged for any user',
      fix: { kind: 'command', text: GENERATE_SECRET },
    });
  }

  // ── The cross-origin policy ─────────────────────────────────────────────────
  //
  // Only an origin the host **expressed** and this server will not honour
  // refuses the start. An absence — a wildcard, an empty list, nothing — grants
  // no origin and merely warns: nobody chose it, and the wildcard is this
  // repository's own default, so refusing on it would stop every existing
  // deployment over a value no operator set.
  const origin = resolveHardenedCorsOrigin(cors.origin, env);
  if (origin.refusal !== null) {
    problems.push({
      setting: 'cors.origin',
      problem: origin.refusal.found,
      why: origin.refusal.why,
      fix: { kind: 'prose', text: HARDENED_CORS_ACCEPTS },
    });
  }

  return problems;
}

/** Box width of the startup banners, so the refusal matches them. */
const WIDTH = 64;

function boxLine(text = ''): string {
  const inner = text.slice(0, WIDTH - 4);
  return `║  ${inner.padEnd(WIDTH - 4)}║`;
}

/**
 * A labelled paragraph, wrapped with its continuations aligned under the text.
 *
 * Aligned because the first rendering was not: a continuation at the same
 * indent as its `Why` label read as a new, unlabelled item.
 */
function labelled(label: string, text: string): readonly string[] {
  const indent = '      ';
  const continuation = indent + ' '.repeat(label.length + 2);
  const limit = WIDTH + 8 - continuation.length;

  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current === '') current = word;
    else if (`${current} ${word}`.length <= limit)
      current = `${current} ${word}`;
    else {
      lines.push(
        (lines.length === 0 ? `${indent}${label}  ` : continuation) + current
      );
      current = word;
    }
  }
  if (current !== '') {
    lines.push(
      (lines.length === 0 ? `${indent}${label}  ` : continuation) + current
    );
  }
  return lines;
}

/**
 * The refusal an operator reads.
 *
 * Deliberately not a stack trace and not one line: the reader is looking at a
 * container log beside a restart loop, and needs to know what to change, not
 * where the exception was constructed. Every problem is shown, numbered, with
 * its consequence and the exact line that fixes it — then the one-line escape
 * for the case that is almost always the real one, a local run that never
 * named its environment.
 */
export function formatStartupRefusal(
  problems: readonly StartupProblem[],
  env: NodeJS.ProcessEnv = process.env
): string {
  const declared = env.NODE_ENV?.trim();
  const posture = `${deploymentPosture(env)} (NODE_ENV=${declared === undefined || declared === '' ? 'not set' : declared})`;

  const lines: string[] = [
    '',
    `╔${'═'.repeat(WIDTH - 2)}╗`,
    boxLine(),
    boxLine('PCL HTTP Registry Server — REFUSED TO START'),
    boxLine(),
    `╠${'═'.repeat(WIDTH - 2)}╣`,
    boxLine(),
    boxLine(`Posture:  ${posture}`),
    boxLine(
      `Problems: ${problems.length} setting${problems.length === 1 ? '' : 's'} must be fixed first`
    ),
    boxLine(),
    `╚${'═'.repeat(WIDTH - 2)}╝`,
    '',
  ];

  problems.forEach((problem, index) => {
    lines.push(`  [${index + 1}] ${problem.setting} ${problem.problem}`);
    lines.push(...labelled('Why', problem.why));
    // A command goes out whole, however long: it is meant to be copied.
    if (problem.fix.kind === 'command') {
      lines.push(`      Fix  ${problem.fix.text}`);
    } else {
      lines.push(...labelled('Fix', problem.fix.text));
    }
    lines.push('');
  });

  // The escape is offered only for what it actually relaxes.
  if (problems.some((problem) => problem.always !== true)) {
    lines.push(
      problems.some((problem) => problem.always === true)
        ? '  Running this locally? NODE_ENV=development relaxes the hardening checks'
        : '  Running this locally? NODE_ENV=development relaxes every check above.',
      ...(problems.some((problem) => problem.always === true)
        ? [
            '  above, but not the operator account, which is checked everywhere.',
          ]
        : []),
      '  An unset NODE_ENV is deliberately NOT read as development: that is the',
      '  defect this replaces — it accepted the public secret in silence.',
      ''
    );
  }

  return lines.join('\n');
}

/** The one-line message carried by the thrown error, for a caller that catches. */
export function summarizeStartupRefusal(
  problems: readonly StartupProblem[]
): string {
  const relaxable = problems.some((problem) => problem.always !== true);
  return (
    `This server will not start: ${problems.map((problem) => `${problem.setting} ${problem.problem}`).join('; ')}. ` +
    (relaxable
      ? 'See the block printed above for what to change, or set NODE_ENV=development for a local run.'
      : 'See the block printed above for what to change.')
  );
}
