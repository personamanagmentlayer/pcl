/**
 * Server configuration types
 */

import type { CorsOptions } from 'cors';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';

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
   * Cost tracker registry backing `/api/v1/costs`.
   * Omitted: those routes answer 503 COST_TRACKING_DISABLED.
   */
  costRegistry?: CostTrackerRegistry;
}
