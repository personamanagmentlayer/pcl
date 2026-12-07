/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — who the operator is
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The operator surfaces (profiler, costs, SLOs, detailed health) need a role
 * that registration does not grant, so something outside the API must say who
 * holds it. That is the environment: three variables naming one account, which
 * the server creates before it listens (`seedOperatorAccount`).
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

/** The variables, named once. */
export const OPERATOR_ENV = {
  username: 'PCL_HTTP_OPERATOR_USERNAME',
  email: 'PCL_HTTP_OPERATOR_EMAIL',
  password: 'PCL_HTTP_OPERATOR_PASSWORD',
} as const;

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
 * Read the operator account from the environment.
 *
 * - none of the three set: `absent` — the operator surfaces answer 403 to
 *   everyone, which the server says at startup;
 * - some set, not all: `invalid` — an intent was expressed and cannot be
 *   honoured, so the start is refused rather than the intent dropped;
 * - all set: validated with the registration rules, so the operator password
 *   is held to the same policy as every other.
 */
export function readOperatorConfiguration(
  env: NodeJS.ProcessEnv = process.env
): OperatorConfiguration {
  const values = {
    username: env[OPERATOR_ENV.username] ?? '',
    email: env[OPERATOR_ENV.email] ?? '',
    password: env[OPERATOR_ENV.password] ?? '',
  };
  const set = (Object.keys(values) as (keyof typeof values)[]).filter(
    (key) => values[key] !== ''
  );

  if (set.length === 0) return { kind: 'absent' };

  if (set.length < 3) {
    const missing = (Object.keys(values) as (keyof typeof values)[])
      .filter((key) => values[key] === '')
      .map((key) => OPERATOR_ENV[key]);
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
        `${OPERATOR_ENV[issue.path[0] as keyof typeof OPERATOR_ENV] ?? 'value'}: ${issue.message}`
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
