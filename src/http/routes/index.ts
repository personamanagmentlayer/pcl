/**
 * API Routes aggregator
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { ROLE_OPERATOR } from '../services/auth.service.js';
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
 * The gate in front of every operator surface: a valid token, and the
 * `operator` role read from the store.
 *
 * Authentication alone was the gate before, and registration is open — so
 * "operator surface" meant "anyone who registers", including starting the
 * profiler, resetting spend and deleting SLOs (BFLA). The role is granted
 * only to the account the environment designates (`seedOperatorAccount`);
 * with none designated, every operator route answers 403 to everyone.
 */
const operatorOnly = [authenticate, requireRole(ROLE_OPERATOR)];

/**
 * Build the versioned API router.
 *
 * Authorization policy, function by function:
 * - `/health/liveness`, `/health/readiness` and `/metrics` are anonymous:
 *   probe and scrape endpoints, which a token would break.
 * - `/auth/register`, `/auth/login`, `/auth/refresh` are anonymous by nature;
 *   `/auth/me` and `/auth/logout` require a token and act on its own subject.
 * - Artifact, version and search reads are anonymous for published objects;
 *   a token additionally shows its holder their own unpublished ones. Object
 *   by object, in the services: an object the caller may not see is 404.
 * - Artifact and version writes require a token, and ownership of the object.
 * - `/health/status`, `/health/components*`, `/profiler/*`, `/costs/*` and
 *   `/slo/*` are operator surfaces: process internals, spend, mutable state.
 */
export function createRoutes(deps: RouteDependencies = {}): Router {
  const routes = Router();

  // Mount authentication routes
  routes.use('/auth', authRoutes);

  // Mount artifact routes
  routes.use('/artifacts', artifactRoutes);

  // Mount search routes
  routes.use('/search', searchRoutes);

  // Anonymous observability: probes and scrape targets. The detailed health
  // views inside the health router take the operator gate.
  routes.use('/metrics', createMetricsRoute());
  routes.use('/health', createHealthRoute(operatorOnly));

  // Operator observability: process internals, spend, mutable state
  routes.use('/profiler', ...operatorOnly, createProfilerRoute());
  routes.use('/costs', ...operatorOnly, createCostsRoute(deps.costRegistry));
  routes.use('/slo', ...operatorOnly, createSLORoute());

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
