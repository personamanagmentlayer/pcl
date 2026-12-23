/**
 * Server configuration types
 */

import type { CorsOptions } from 'cors';
import type { RegistryManager } from '../../registry/manager.js';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';
import type { AgentRouteConfig } from '../routes/agents.js';
import type { ExecuteRouteConfig } from '../routes/execute.js';

export interface RegistryConfig {
  /** Server port */
  port: number;
  /**
   * Server host. Defaults to `127.0.0.1`: listening beyond this machine is
   * chosen by naming the host, never by default.
   */
  host: string;
  /** CORS configuration */
  cors: CorsOptions;
  /**
   * How long `stop()` waits for requests in flight before closing their
   * connections, in milliseconds.
   */
  shutdownTimeoutMs: number;
  /**
   * The registry `/api/v1/artifacts` and `/api/v1/search` read and write
   * (ADR-056): the one the CLI uses, opened by `pcl serve http --backend`.
   * The server keeps no artifact state of its own. Omitted: those routes
   * answer 503 REGISTRY_UNAVAILABLE.
   */
  registry?: RegistryManager;
  /**
   * Cost tracker registry backing `/api/v1/costs` (operator only): the same
   * instance the runtimes that spend are given as `RuntimeConfig.costRegistry`,
   * or the route reads a counter nothing feeds. With `execute`, the route's
   * `execute.runtime.costRegistry` is used when this is omitted, and a
   * different instance here is refused at startup. `pcl serve http --program`
   * builds one and passes it to both.
   * Omitted (and no execution route registry): those routes answer 503
   * COST_TRACKING_DISABLED.
   */
  costRegistry?: CostTrackerRegistry;
  /**
   * The runtime whose templates `/api/v1/agents` instantiates, and the
   * templates it may (ADR-044 D8). **Off by default**: omitted, no agent
   * route exists. Given, every agent route requires the `agent-operator`
   * role, which `operator` never implies.
   */
  agents?: AgentRouteConfig;
  /**
   * `POST /api/v1/execute` (ADR-049): the program, the provider, the list of
   * targets a remote caller may run, the budgets, the audit log and the
   * bounds. **Off by default**: omitted, the path is the catch-all 404.
   * Given, it requires the `executor` role, which no other role implies; and
   * given incomplete, the server refuses to start, naming what is missing.
   */
  execute?: ExecuteRouteConfig;
}
