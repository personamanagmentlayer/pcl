/**
 * `@pcl/sdk/http` — the HTTP registry server, for a host to run in its own
 * process beside its own runtime.
 *
 * What a host needs to serve the complete API without reimplementing its
 * authorization: the server and its launcher, the router, the account
 * service over a registry's account store (ADR-065) and the authentication
 * and role middleware built on it, the three privileged roles and how the environment
 * designates them, the agent instantiation route (ADR-044 D8) — off unless
 * the host passes `agents`, and then gated by `agent-operator` — and the
 * execution route (ADR-049) — off unless the host passes `execute`, and then
 * gated by `executor`. No privileged role implies another.
 */

export {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  HTTPRegistryServer,
  SERVE_HTTP_EXIT,
  StartupRefusedError,
  serveHttp,
  type ServeHttpOptions,
} from './server.js';
export type { RegistryConfig } from './types/config.js';
export { createRoutes, type RouteDependencies } from './routes/index.js';
export {
  createAgentsRoute,
  type AgentHost,
  type AgentRouteConfig,
} from './routes/agents.js';
export {
  EXECUTE_BODY_LIMIT_BYTES,
  EXECUTE_DEFAULTS,
  EXECUTE_ERRORS,
  EXECUTE_REFUSAL_REASONS,
  type ExecuteBudgetScope,
  type ExecuteErrorCode,
  type ExecuteRefusalReason,
  type ExecuteRouteConfig,
  type ExecuteRuntimeOptions,
  type ExecuteTargets,
} from './routes/execute.js';
export { TLS_ENV } from './utils/tls.js';
export {
  createAuthMiddleware,
  requireRole,
  type AuthMiddleware,
} from './middleware/auth.js';
export {
  createAccountService,
  MAX_SESSIONS_PER_ACCOUNT,
  ROLE_AGENT_OPERATOR,
  ROLE_EXECUTOR,
  ROLE_OPERATOR,
  ROLE_USER,
  type AccountService,
  type AuthenticatedUser,
  type OperatorAccount,
  type PrivilegedRole,
} from './services/auth.service.js';
export {
  AGENT_OPERATOR_ENV,
  EXECUTOR_ENV,
  OPERATOR_ENV,
  readOperatorConfiguration,
  type OperatorConfiguration,
  type RoleEnvironment,
} from './utils/operator.js';
