/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — who the operator and the agent operator are
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The operator surfaces (profiler, costs, SLOs, detailed health) need a role
 * that registration does not grant, so something outside the API must say who
 * holds it. That is the environment: three variables naming one account, which
 * the server creates before it listens (`seedOperatorAccount`).
 *
 * The agent instantiation route (ADR-044) requires a role of its own,
 * `agent-operator`, designated the same way by three variables of its own.
 * It is never implied by `operator`: creating an agent puts host-supplied text
 * into an executed prompt, and a credential that reads dashboards must not be
 * able to do that.
 *
 * Three variables rather than a username allowlist: the user store is in
 * memory, so a name designated without its password could be registered by
 * whoever reached the server first after each restart.
 *
 * Read only from the environment, never from a flag or a file in the
 * repository: the password is a secret, and an argument ends up in the shell
 * history and the process list.
 *
 * @module @pcl/http/utils/operator
 */

import { RegisterSchema } from '../schemas/auth.schema.js';
import type { OperatorAccount } from '../services/auth.service.js';

/** The variables that designate one privileged account. */
export interface RoleEnvironment {
  readonly username: string;
  readonly email: string;
  readonly password: string;
}

/** The variables, named once. */
export const OPERATOR_ENV = {
  username: 'PCL_HTTP_OPERATOR_USERNAME',
  email: 'PCL_HTTP_OPERATOR_EMAIL',
  password: 'PCL_HTTP_OPERATOR_PASSWORD',
} as const satisfies RoleEnvironment;

/** The agent operator's variables (ADR-044 D8). */
export const AGENT_OPERATOR_ENV = {
  username: 'PCL_HTTP_AGENT_OPERATOR_USERNAME',
  email: 'PCL_HTTP_AGENT_OPERATOR_EMAIL',
  password: 'PCL_HTTP_AGENT_OPERATOR_PASSWORD',
} as const satisfies RoleEnvironment;

/**
 * The executor's variables (ADR-049 B2): the one account the execution route
 * `POST /api/v1/execute` answers. Its own three, never implied by and never
 * implying `operator` or `agent-operator`: a credential that reads dashboards
 * or creates agents must not be able to spend the model budget.
 */
export const EXECUTOR_ENV = {
  username: 'PCL_HTTP_EXECUTOR_USERNAME',
  email: 'PCL_HTTP_EXECUTOR_EMAIL',
  password: 'PCL_HTTP_EXECUTOR_PASSWORD',
} as const satisfies RoleEnvironment;

/**
 * The executor's designation shared with another privileged role: the same
 * username or the same email as the operator's or the agent operator's. Each
 * pair is named by its variables, never by a value.
 *
 * Refused at startup (ADR-049 B2): `seedOperatorAccount` grants a role to the
 * account already holding the username when the password verifies, so a
 * shared designation would silently make a dashboard or agent credential an
 * executor — one that spends the model budget. The operator and the agent
 * operator may still share an account, as ADR-044 documents: neither spends.
 */
export function sharedExecutorAccount(
  env: NodeJS.ProcessEnv = process.env
): readonly string[] {
  const executor = readOperatorConfiguration(env, EXECUTOR_ENV);
  if (executor.kind !== 'configured') return [];
  const shared: string[] = [];
  for (const names of [OPERATOR_ENV, AGENT_OPERATOR_ENV]) {
    const other = readOperatorConfiguration(env, names);
    if (other.kind !== 'configured') continue;
    if (
      other.account.username.toLowerCase() ===
      executor.account.username.toLowerCase()
    ) {
      shared.push(`${names.username} and ${EXECUTOR_ENV.username}`);
    }
    if (
      other.account.email.toLowerCase() === executor.account.email.toLowerCase()
    ) {
      shared.push(`${names.email} and ${EXECUTOR_ENV.email}`);
    }
  }
  return shared;
}

/** What the environment says about the operator. */
export type OperatorConfiguration =
  | { readonly kind: 'absent' }
  | { readonly kind: 'configured'; readonly account: OperatorAccount }
  | {
      readonly kind: 'invalid';
      /** What is wrong, naming variables and rules — never a value. */
      readonly problem: string;
    };

/**
 * Read a privileged account from the environment — the operator's by default,
 * the agent operator's with `AGENT_OPERATOR_ENV`.
 *
 * - none of the three set: `absent` — the operator surfaces answer 403 to
 *   everyone, which the server says at startup;
 * - some set, not all: `invalid` — an intent was expressed and cannot be
 *   honoured, so the start is refused rather than the intent dropped;
 * - all set: validated with the registration rules, so the operator password
 *   is held to the same policy as every other.
 */
export function readOperatorConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  names: RoleEnvironment = OPERATOR_ENV
): OperatorConfiguration {
  const values = {
    username: env[names.username] ?? '',
    email: env[names.email] ?? '',
    password: env[names.password] ?? '',
  };
  const set = (Object.keys(values) as (keyof typeof values)[]).filter(
    (key) => values[key] !== ''
  );

  if (set.length === 0) return { kind: 'absent' };

  if (set.length < 3) {
    const missing = (Object.keys(values) as (keyof typeof values)[])
      .filter((key) => values[key] === '')
      .map((key) => names[key]);
    return {
      kind: 'invalid',
      problem: `is incomplete: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set`,
    };
  }

  const parsed = RegisterSchema.safeParse(values);
  if (!parsed.success) {
    // The issue messages describe the rule ("must be at least 8 characters"),
    // never the value: zod does not echo input in these messages.
    const reasons = parsed.error.issues.map(
      (issue) =>
        `${names[issue.path[0] as keyof RoleEnvironment] ?? 'value'}: ${issue.message}`
    );
    return { kind: 'invalid', problem: `is not valid: ${reasons.join('; ')}` };
  }

  return {
    kind: 'configured',
    account: {
      username: parsed.data.username,
      email: parsed.data.email,
      password: parsed.data.password,
    },
  };
}
