/**
 * Whether `pcl install` may install an artefact that is not published
 * (ADR-062).
 *
 * The deployment environment decides, from `--env` or `PCL_ENV`:
 *
 * - `prod` and `staging` refuse a draft — what is installed there is what was
 *   published, and nothing a draft's author can still change;
 * - `dev` installs it, with a warning naming it;
 * - `--allow-unpublished` installs it anywhere, with the same warning: an
 *   explicit, visible override.
 *
 * Neither set means `prod`: the refusal is the default, never the exception.
 *
 * @module @pcl/cli/install-policy
 */

export const DEPLOYMENT_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;

export type DeploymentEnvironment = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

/** The variable read when `--env` is not given. */
export const DEPLOYMENT_ENV_VAR = 'PCL_ENV';

export type UnpublishedPolicy = 'refuse' | 'warn';

export interface InstallPolicy {
  readonly environment: DeploymentEnvironment;
  readonly unpublished: UnpublishedPolicy;
  /** Why drafts are installed, for the warning; null when they are refused. */
  readonly reason: string | null;
}

function isEnvironment(value: string): value is DeploymentEnvironment {
  return (DEPLOYMENT_ENVIRONMENTS as readonly string[]).includes(value);
}

/**
 * The policy for one install, or the reason the environment is unusable: an
 * unknown `PCL_ENV` is refused rather than read as the most permissive value.
 */
export function installPolicy(
  options: { readonly env?: string; readonly allowUnpublished?: boolean },
  environment: NodeJS.ProcessEnv = process.env
): { ok: true; value: InstallPolicy } | { ok: false; error: string } {
  const named = options.env ?? environment[DEPLOYMENT_ENV_VAR];
  const source = options.env !== undefined ? '--env' : DEPLOYMENT_ENV_VAR;
  const value = named === undefined || named === '' ? 'prod' : named;
  if (!isEnvironment(value)) {
    return {
      ok: false,
      error: `${source} is "${value}"; it is one of ${DEPLOYMENT_ENVIRONMENTS.join(', ')}`,
    };
  }

  if (options.allowUnpublished === true) {
    return {
      ok: true,
      value: {
        environment: value,
        unpublished: 'warn',
        reason: '--allow-unpublished',
      },
    };
  }
  if (value === 'dev') {
    return {
      ok: true,
      value: {
        environment: value,
        unpublished: 'warn',
        reason: `the ${value} environment`,
      },
    };
  }
  return {
    ok: true,
    value: { environment: value, unpublished: 'refuse', reason: null },
  };
}
