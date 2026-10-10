/**
 * Server configuration types
 */

import type { CorsOptions } from 'cors';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';

export interface RegistryConfig {
  /** Server port */
  port: number;
  /** Server host */
  host: string;
  /** CORS configuration */
  cors: CorsOptions;
  /**
   * Cost tracker registry backing `/api/v1/costs`.
   * Omitted: those routes answer 503 COST_TRACKING_DISABLED.
   */
  costRegistry?: CostTrackerRegistry;
}
