/**
 * API Routes aggregator
 */

import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import type { CostTrackerRegistry } from '../../runtime/providers/cost-tracker.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import {
  ROLE_AGENT_OPERATOR,
  ROLE_EXECUTOR,
  ROLE_OPERATOR,
  type AccountService,
} from '../services/auth.service.js';
import { createAuthController } from '../controllers/auth.controller.js';
import type { RegistryManager } from '../../registry/manager.js';
import { createArtifactController } from '../controllers/artifact.controller.js';
import { createReportController } from '../controllers/report.controller.js';
import { createSearchController } from '../controllers/search.controller.js';
import { createVersionController } from '../controllers/version.controller.js';
import { APIException } from '../middleware/error-handler.js';
import { createArtifactService } from '../services/artifact.service.js';
import { createReportService } from '../services/report.service.js';
import { createSearchService } from '../services/search.service.js';
import { createVersionService } from '../services/version.service.js';
import { createAgentsRoute, type AgentRouteConfig } from './agents.js';
import { createArtifactRoutes } from './artifacts.js';
import { createAuthRoutes } from './auth.js';
import type { ExecuteRoute } from './execute.js';
import { createCostsRoute } from './costs.js';
import { createHealthRoute } from './health.js';
import { createMetricsRoute } from './metrics.js';
import { createProfilerRoute } from './profiler.js';
import { createReportRoutes } from './reports.js';
import { createSearchRoutes } from './search.js';
import { createSLORoute } from './slo.js';

/**
 * Host-supplied dependencies for the API router.
 *
 * A dependency left out disables the routes that need it: they answer 503
 * rather than pretending to work (see `createCostsRoute`).
 */
export interface RouteDependencies {
  /**
   * The accounts every credential is checked against (ADR-065): those of
   * the registry the server serves, or of a memory store of its own.
   */
  accounts: AccountService;
  /**
   * The registry `/artifacts` and `/search` read and write (ADR-056).
   * Omitted: both answer 503 REGISTRY_UNAVAILABLE.
   */
  registry?: RegistryManager;
  /** Cost tracker registry backing `/costs`. Omitted: `/costs/*` answers 503. */
  costRegistry?: CostTrackerRegistry;
  /**
   * Agent instantiation (ADR-044 D8). Omitted — the default — no
   * `/agents` route is mounted: the path is the catch-all 404.
   */
  agents?: AgentRouteConfig;
  /**
   * The execution route, prepared by `prepareExecuteRoute` (ADR-049).
   * Omitted — the default — `/execute` is the catch-all 404, for every
   * caller, the `executor` role included.
   */
  execute?: ExecuteRoute;
  /**
   * The limiter in front of `/auth/register`, `/login` and `/refresh`.
   * Omitted: the shared one, which a test environment relaxes.
   */
  authLimiter?: RequestHandler;
}

/** What `/artifacts` and `/search` answer when no registry was given. */
const registryUnavailable: RequestHandler = (_req, _res, next) => {
  next(
    new APIException(
      503,
      'REGISTRY_UNAVAILABLE',
      'No registry is configured for this server'
    )
  );
};

/**
 * Build the versioned API router.
 *
 * Authorization policy, function by function:
 * - `/health/liveness`, `/health/readiness` and `/metrics` are anonymous:
 *   probe and scrape endpoints, which a token would break.
 * - `/auth/register`, `/auth/login`, `/auth/refresh` are anonymous by nature;
 *   `/auth/me` and `/auth/logout` require a token and act on its own subject.
 * - Artifact, version and search reads are anonymous for published objects;
 *   a token additionally shows the unpublished ones its holder has a role on
 *   (owner, editor, viewer — the registry's access list, ADR-059). Object by
 *   object, in the services: an object the caller may not read is 404.
 * - Artifact and version writes require a token and the registry's grant for
 *   that action on that object; a readable object without it is 403
 *   (ADR-056). No registry: `/artifacts`, `/search` and `/reports` answer
 *   503.
 * - Abuse reports require a token: filed on an artifact the caller may read
 *   and holds no write grant on; listed as the registry lets the caller see
 *   them (its own; an artifact's, without reporter, to its owner and
 *   editors). No route resolves one: that is the CLI administrator's.
 * - `/health/status`, `/health/components*`, `/profiler/*`, `/costs/*` and
 *   `/slo/*` are operator surfaces: process internals, spend, mutable state.
 * - `/agents/*` exists only when the host enables it (ADR-044 D8), and is an
 *   operator surface: it turns request data into prompt text. Per object,
 *   a template the host did not list and another identity's agent are 404.
 * - `/execute` exists only when the host configures it completely
 *   (ADR-049), and requires `executor`. Per object, a target the host did
 *   not list is 404, with the bytes of one nothing declares.
 */
export function createRoutes(deps: RouteDependencies): Router {
  const routes = Router();
  const auth = createAuthMiddleware(deps.accounts);

  /**
   * The gate in front of every operator surface: a valid token, and the
   * `operator` role the server designated from its environment.
   *
   * Authentication alone was the gate before, and registration is open — so
   * "operator surface" meant "anyone who registers", including starting the
   * profiler, resetting spend and deleting SLOs (BFLA). The role is granted
   * only to the account the environment designates (`seedOperatorAccount`);
   * with none designated, every operator route answers 403 to everyone.
   */
  const operatorOnly = [auth.authenticate, requireRole(ROLE_OPERATOR)];

  /**
   * The gate in front of the agent instantiation route (ADR-044 D8): a role
   * of its own, never implied by `operator` — a dashboard credential must
   * not be able to put host-supplied text into an executed prompt.
   */
  const agentOperatorOnly = [
    auth.authenticate,
    requireRole(ROLE_AGENT_OPERATOR),
  ];

  /**
   * The gate in front of the execution route (ADR-049 B2): a role of its
   * own, implied by no other and implying none.
   */
  const executorOnly = [auth.authenticate, requireRole(ROLE_EXECUTOR)];

  // Mount authentication routes
  routes.use(
    '/auth',
    createAuthRoutes({
      controller: createAuthController(deps.accounts),
      auth,
      ...(deps.authLimiter !== undefined && { limiter: deps.authLimiter }),
    })
  );

  // The registry surface (ADR-056): built over the host's registry, or
  // closed. Never an in-memory stand-in, which would be a second registry.
  if (deps.registry !== undefined) {
    const artifacts = createArtifactService(deps.registry);
    const reports = createReportController(
      createReportService(deps.registry, artifacts)
    );
    routes.use(
      '/artifacts',
      createArtifactRoutes({
        artifacts: createArtifactController(artifacts),
        versions: createVersionController(createVersionService(artifacts)),
        reports,
        auth,
      })
    );
    routes.use('/reports', createReportRoutes(reports, auth));
    routes.use(
      '/search',
      createSearchRoutes(createSearchController(createSearchService(artifacts)))
    );
  } else {
    routes.use('/artifacts', registryUnavailable);
    routes.use('/search', registryUnavailable);
    routes.use('/reports', registryUnavailable);
  }

  // Anonymous observability: probes and scrape targets. The detailed health
  // views inside the health router take the operator gate.
  routes.use('/metrics', createMetricsRoute());
  routes.use('/health', createHealthRoute(operatorOnly));

  // Operator observability: process internals, spend, mutable state
  routes.use('/profiler', ...operatorOnly, createProfilerRoute());
  routes.use('/costs', ...operatorOnly, createCostsRoute(deps.costRegistry));
  routes.use('/slo', ...operatorOnly, createSLORoute());

  // Off by default (ADR-044 D8): mounted only when the host asks for it.
  if (deps.agents !== undefined) {
    routes.use('/agents', ...agentOperatorOnly, createAgentsRoute(deps.agents));
  }

  // Off by default (ADR-049 B1): mounted only when the host configured it
  // completely. The recorder sits in front of the gate, to count and journal
  // its 401 and 403 (B10, B11).
  if (deps.execute !== undefined) {
    routes.use(
      '/execute',
      deps.execute.refusalRecorder,
      ...executorOnly,
      deps.execute.router
    );
  }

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
          reports: '/api/v1/reports',
          metrics: '/api/v1/metrics',
          healthStatus: '/api/v1/health',
          profiler: '/api/v1/profiler',
          costs: '/api/v1/costs',
          slo: '/api/v1/slo',
          ...(deps.agents !== undefined && { agents: '/api/v1/agents' }),
          ...(deps.execute !== undefined && { execute: '/api/v1/execute' }),
        },
        documentation: '/docs',
      },
    });
  });

  return routes;
}
