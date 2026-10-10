/**
 * API Routes aggregator
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';
import { authenticate } from '../middleware/auth.js';
import { artifactRoutes } from './artifacts.js';
import { authRoutes } from './auth.js';
import { createCostsRoute } from './costs.js';
import { createHealthRoute } from './health.js';
import { createMetricsRoute } from './metrics.js';
import { createProfilerRoute } from './profiler.js';
import { searchRoutes } from './search.js';
import { createSLORoute } from './slo.js';

/**
 * Host-supplied dependencies for the API router.
 *
 * A dependency left out disables the routes that need it: they answer 503
 * rather than pretending to work (see `createCostsRoute`).
 */
export interface RouteDependencies {
  /** Cost tracker registry backing `/costs`. Omitted: `/costs/*` answers 503. */
  costRegistry?: CostTrackerRegistry;
}

/**
 * Build the versioned API router.
 *
 * Authorization policy for the observability surface:
 * - `/health/*` and `/metrics` are anonymous: they are probe and scrape
 *   endpoints, and breaking them breaks orchestrator liveness checks.
 * - `/profiler/*`, `/costs/*` and `/slo/*` are operator surfaces — they read
 *   process internals, expose spend, and mutate server state — so they require
 *   a valid access token. Role separation (operator vs ordinary user) is not
 *   expressible yet: registration grants `['user']` and no provisioning path
 *   grants anything else, so `requireRole` would make them unreachable.
 */
export function createRoutes(deps: RouteDependencies = {}): Router {
  const routes = Router();

  // Mount authentication routes
  routes.use('/auth', authRoutes);

  // Mount artifact routes
  routes.use('/artifacts', artifactRoutes);

  // Mount search routes
  routes.use('/search', searchRoutes);

  // Anonymous observability: probes and scrape targets
  routes.use('/metrics', createMetricsRoute());
  routes.use('/health', createHealthRoute());

  // Authenticated observability: process internals, spend, mutable state
  routes.use('/profiler', authenticate, createProfilerRoute());
  routes.use('/costs', authenticate, createCostsRoute(deps.costRegistry));
  routes.use('/slo', authenticate, createSLORoute());

  // API root route
  routes.get('/', (req: Request, res: Response) => {
    res.json({
      success: true,
      data: {
        message: 'PCL HTTP Registry API v1',
        endpoints: {
          health: '/health',
          version: '/version',
          auth: '/api/v1/auth',
          artifacts: '/api/v1/artifacts',
          search: '/api/v1/search',
          metrics: '/api/v1/metrics',
          healthStatus: '/api/v1/health',
          profiler: '/api/v1/profiler',
          costs: '/api/v1/costs',
          slo: '/api/v1/slo',
        },
        documentation: '/docs',
      },
    });
  });

  return routes;
}

/** Default API router, with no host dependencies wired. */
export const routes = createRoutes();
