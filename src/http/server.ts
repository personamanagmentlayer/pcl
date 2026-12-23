/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP Registry Server
 * Phase 3.4: REST API for remote PCL artifact registry
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Launched by `pcl serve http` (ADR-033), which calls {@link serveHttp}. There
 * is no second launcher: this file used to start itself when run directly,
 * behind `import.meta.url === \`file://${process.argv[1]}\``, a comparison that
 * is never true on Windows (`file:///C:/…` against `file://C:\…`) and that a
 * bundler moving the module into a shared chunk breaks everywhere. Run directly,
 * the built file printed nothing, listened on nothing, and did not exit.
 */

import compression from 'compression';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { createServer, type Server } from 'http';
import { createServer as createTlsServer } from 'https';
import type { AddressInfo } from 'net';
import swaggerUi from 'swagger-ui-express';
import {
  recordCostMetrics,
  recordSchedulerMetrics,
} from '../observability/runtime-metrics.js';
import {
  initTelemetry,
  isInitialized_ as isTelemetryInitialized,
  metricsExporterStatus,
  TelemetryConfigurationError,
  telemetryTracesEndpoint,
} from '../observability/telemetry.js';
import { getHealthAggregator } from '../observability/health.js';
import { servedOpenApiSpec } from './docs/openapi.js';
import { errorHandler } from './middleware/error-handler.js';
import { sendProblem } from './utils/response.js';
import { requestLogger } from './middleware/logger.js';
import { auditOrigin } from './middleware/audit-origin.js';
import {
  apiLimiter,
  createApiLimiter,
  createAuthLimiter,
} from './middleware/rate-limit.js';
import { packageVersion } from '../package-version.js';
import {
  prepareExecuteRoute,
  type ExecuteRoute,
  type ExecuteRouteConfig,
} from './routes/execute.js';
import { createRoutes } from './routes/index.js';
import type { StartupProblem } from './utils/preflight.js';
import type { CostTrackerRegistry } from '../runtime/providers/cost-tracker.js';
import { MemoryBackend } from '../registry/backends/memory.js';
import type { AccountStore } from '../registry/interfaces.js';
import type { Result } from '../types/index.js';
import type { RegistryManager } from '../registry/manager.js';
import {
  createAccountService,
  ROLE_AGENT_OPERATOR,
  ROLE_EXECUTOR,
  type AccountService,
} from './services/auth.service.js';
import type { RegistryConfig } from './types/config.js';
import { resolveHardenedCorsOrigin } from './utils/cors-origin.js';
import {
  deploymentPosture,
  hardenedBecause,
  isHardened,
  isTestEnvironment,
} from './utils/environment.js';
import {
  AGENT_OPERATOR_ENV,
  EXECUTOR_ENV,
  OPERATOR_ENV,
  readOperatorConfiguration,
} from './utils/operator.js';
import {
  isLoopbackHost,
  readTlsConfiguration,
  TLS_MIN_VERSION,
} from './utils/tls.js';
import {
  collectStartupProblems,
  formatStartupRefusal,
  summarizeStartupRefusal,
} from './utils/preflight.js';

/**
 * The address a server binds when none is given: this machine only.
 *
 * It was `0.0.0.0`, every interface, so a server started to try something on
 * a laptop was reachable from the café network it sat on. Listening beyond
 * loopback is a deployment decision, and it is made by naming the host.
 */
export const DEFAULT_HOST = '127.0.0.1';

/** The port a server binds when none is given. */
export const DEFAULT_PORT = 3000;

/**
 * How long `stop()` lets requests in flight finish before closing their
 * connections, in milliseconds. A client holding a request open must not keep
 * a stopping server alive forever.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * The start was refused by the preflight: configuration, not a fault.
 *
 * Its own class so a launcher can tell "fix your settings" (exit 2) from "the
 * port is taken" (exit 1) without reading a message.
 */
export class StartupRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartupRefusedError';
  }
}

/** The readiness component the execution route registers (ADR-049 B10). */
const EXECUTE_READINESS = 'execute-audit';

/**
 * HTTP Registry Server
 */
export class HTTPRegistryServer {
  private app: Express;
  private server: Server | null = null;
  private config: RegistryConfig;
  /**
   * The execution route (ADR-049): null when not configured; otherwise its
   * preparation — the route, or what is missing for it to exist. A route
   * with anything missing is not mounted, and `start()` refuses.
   */
  private readonly execute:
    | { readonly ok: true; readonly route: ExecuteRoute }
    | { readonly ok: false; readonly problems: readonly StartupProblem[] }
    | null;
  /** True once `start()` registered the route's readiness check. */
  private readinessRegistered = false;
  /** Two cost registries where one is required; refused by `start()`. */
  private costRegistryProblem: StartupProblem | null = null;
  /** A telemetry configuration that cannot be honoured; refused by `start()`. */
  private telemetryProblems: StartupProblem[] = [];
  /** Unsubscribes `pcl_provider_cost_usd` from the cost registry. */
  private stopCostMetrics: (() => void) | null = null;
  private stopSchedulerMetrics: (() => void) | null = null;
  /**
   * The accounts every credential is checked against (ADR-065): stored in
   * the registry the server serves, so they survive a restart with the
   * artefacts they own; in a memory store of this server's own without one.
   */
  private readonly accounts: AccountService;
  /**
   * Why no cross-origin request is answered, when none is. Null otherwise.
   *
   * Resolved while the middleware is wired and printed at startup: a server
   * that answers no cross-origin request must not look like one that answers
   * every request, and the operator finds out before their first browser does.
   */
  private corsDeniedBecause: string | null = null;

  constructor(config: Partial<RegistryConfig> = {}) {
    this.config = {
      port: config.port ?? DEFAULT_PORT,
      host: config.host ?? DEFAULT_HOST,
      cors: config.cors ?? {
        origin: '*',
        credentials: true,
      },
      shutdownTimeoutMs:
        config.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      ...config,
    };

    // `/costs` reads the registry the execution route's runtimes record on:
    // one instance, or the route would read a counter nothing feeds.
    const routeRegistry = this.config.execute?.runtime?.costRegistry;
    if (routeRegistry !== undefined) {
      if (this.config.costRegistry === undefined) {
        this.config.costRegistry = routeRegistry;
      } else if (this.config.costRegistry !== routeRegistry) {
        this.costRegistryProblem = {
          setting: 'costRegistry',
          problem:
            'is a different registry from the one the execution route records on (execute.runtime.costRegistry)',
          why: 'GET /api/v1/costs would report a total no execution feeds, while the spend is counted where nobody reads it',
          fix: {
            kind: 'prose',
            text: 'Pass one CostTrackerRegistry instance to both, or give it only as execute.runtime.costRegistry.',
          },
          always: true,
        };
      }
    }

    // Initialize observability
    this.initializeObservability();

    this.execute =
      this.config.execute === undefined
        ? null
        : prepareExecuteRoute(this.config.execute);

    this.accounts = createAccountService(
      this.config.registry !== undefined
        ? this.config.registry.accounts()
        : ownAccountStore()
    );

    this.app = express();
    this.setupMiddleware();
    this.setupRoutes();
    this.setupErrorHandling();
  }

  /**
   * Initialize observability (telemetry, metrics, tracing)
   */
  private initializeObservability(): void {
    const telemetryEnabled = process.env.TELEMETRY_ENABLED !== 'false';

    // Read by nothing since tracing exports OTLP: an operator who set it
    // believes spans go there. Refused rather than ignored.
    if (process.env.JAEGER_ENDPOINT !== undefined) {
      this.telemetryProblems.push({
        setting: 'JAEGER_ENDPOINT',
        problem:
          'is no longer read: spans are exported over OTLP/HTTP, which Jaeger ingests natively (port 4318)',
        why: 'the traces would go to TRACING_ENDPOINT or the OTLP default while the configuration reads as if they went to Jaeger',
        fix: {
          kind: 'prose',
          text: 'Remove JAEGER_ENDPOINT and set TRACING_ENDPOINT=http://<jaeger-host>:4318/v1/traces.',
        },
        always: true,
      });
    }

    // The OpenTelemetry SDK's own standard variable names for the same two
    // settings. This process builds its exporters explicitly (OTLP for
    // traces, a pull-based Prometheus reader for metrics) rather than letting
    // the SDK auto-configure from the environment, so an operator following
    // generic OpenTelemetry documentation and setting these gets no error and
    // no effect: the server would quietly keep exporting to TRACING_ENDPOINT
    // (or its OTLP default) and listening on METRICS_PORT (or 9464) instead.
    if (process.env.OTEL_EXPORTER_JAEGER_ENDPOINT !== undefined) {
      this.telemetryProblems.push({
        setting: 'OTEL_EXPORTER_JAEGER_ENDPOINT',
        problem:
          'is not read: this server has no Jaeger-native exporter, only OTLP/HTTP, which Jaeger ingests natively (port 4318)',
        why: 'the traces would go to TRACING_ENDPOINT or the OTLP default while the configuration reads as if they went to Jaeger',
        fix: {
          kind: 'prose',
          text: 'Remove OTEL_EXPORTER_JAEGER_ENDPOINT and set TRACING_ENDPOINT=http://<jaeger-host>:4318/v1/traces.',
        },
        always: true,
      });
    }
    if (process.env.OTEL_EXPORTER_PROMETHEUS_PORT !== undefined) {
      this.telemetryProblems.push({
        setting: 'OTEL_EXPORTER_PROMETHEUS_PORT',
        problem:
          'is not read: the metrics listener takes its port from METRICS_PORT, not the OpenTelemetry SDK default variable',
        why: 'the metrics exporter would keep listening on METRICS_PORT (or 9464) while the configuration reads as if it moved',
        fix: {
          kind: 'prose',
          text: 'Remove OTEL_EXPORTER_PROMETHEUS_PORT and set METRICS_PORT instead.',
        },
        always: true,
      });
    }

    if (isTelemetryInitialized()) {
      // Telemetry is process-wide and `initTelemetry` throws on a second call.
      // A second server in the same process — or a restart — must not fail on
      // that: the running telemetry already covers it.
      console.log('[Observability] Telemetry already initialized, reusing it');
      return;
    }

    if (telemetryEnabled) {
      // The scrape endpoint is a second, unauthenticated listener. It stays on
      // loopback (the telemetry default) unless METRICS_HOST names another
      // host: exposing the API does not imply exposing its metrics. And
      // METRICS_PORT was passed as `metrics.port`, which the exporter does not
      // read — it always took 9464.
      const metricsHost = process.env.METRICS_HOST || '127.0.0.1';
      const metricsPort = parseInt(process.env.METRICS_PORT || '9464', 10);
      try {
        this.initTelemetryFromEnv(metricsHost, metricsPort);
      } catch (error) {
        if (!(error instanceof TelemetryConfigurationError)) throw error;
        this.telemetryProblems.push({
          setting: 'the telemetry configuration',
          problem: error.message,
          why: 'telemetry would export to, sample or listen on something other than what is configured',
          fix: {
            kind: 'prose',
            text: 'Correct TRACING_ENDPOINT, TRACING_SAMPLING_RATIO, METRICS_PORT or LOG_LEVEL as the problem names, or set TELEMETRY_ENABLED=false.',
          },
          always: true,
        });
        return;
      }

      console.log('[Observability] Telemetry initialized');
      // No "metrics available" line here: whether the exporter bound its port
      // is known only once it tried. Telemetry prints that line when it is
      // true, and `start()` warns when it is not.
      // The URL telemetry exports to, not the one the environment named: the
      // line used to say "exporting to Jaeger" while every span went to the
      // OTLP default.
      const traces = telemetryTracesEndpoint();
      if (traces !== null) {
        console.log(
          `[Observability] Tracing enabled - exporting spans over OTLP/HTTP to ${traces}`
        );
      }
    } else {
      console.log(
        '[Observability] Telemetry disabled (set TELEMETRY_ENABLED=true to enable)'
      );
    }
  }

  private initTelemetryFromEnv(metricsHost: string, metricsPort: number): void {
    initTelemetry({
      serviceName: process.env.SERVICE_NAME || 'pcl-http-server',
      // Not `|| 'development'`. An unset variable labelled every span and
      // metric `development` while the server ran hardened — a dashboard
      // reading its own fleet as local work is how an unconfigured
      // deployment stays unnoticed. Reported as what it is.
      environment: process.env.NODE_ENV?.trim() || 'unspecified',
      metrics: {
        enabled: process.env.METRICS_ENABLED !== 'false',
      },
      exporters: {
        prometheus: {
          host: metricsHost,
          port: metricsPort,
          endpoint: '/metrics',
        },
      },
      // OTLP/HTTP. Unset: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, then
      // OTEL_EXPORTER_OTLP_ENDPOINT, then localhost:4318 — telemetry
      // resolves it and reports the URL it actually uses.
      tracing: {
        enabled: process.env.TRACING_ENABLED === 'true',
        ...(process.env.TRACING_ENDPOINT?.trim()
          ? { endpoint: process.env.TRACING_ENDPOINT.trim() }
          : {}),
      },
      ...(process.env.TRACING_SAMPLING_RATIO?.trim()
        ? { samplingRatio: Number(process.env.TRACING_SAMPLING_RATIO) }
        : {}),
      logging: {
        enabled: process.env.LOGGING_ENABLED !== 'false',
        // Validated by telemetry: an unknown level is refused, not cast.
        level: (process.env.LOG_LEVEL?.trim() || 'info') as
          | 'debug'
          | 'info'
          | 'warn'
          | 'error',
      },
    });
  }

  /**
   * Setup middleware chain
   */
  private setupMiddleware(): void {
    // Security headers with CSP enabled
    this.app.use(
      helmet({
        contentSecurityPolicy: {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"], // Needed for Swagger UI
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'"],
          },
        },
        crossOriginEmbedderPolicy: false,
      })
    );

    // The permissive origin is taken only when the environment **explicitly**
    // relaxes it, and the hardened branch never substitutes a host the operator
    // did not name.
    //
    // Reading `NODE_ENV === 'production'` meant a deployment that never set the
    // variable served `this.config.cors.origin`, whose default is `'*'` — a
    // wildcard nobody configured. The first fix for that substituted a
    // localhost pair when nothing was configured, which was **worse**: an array
    // origin makes `cors` reflect the request Origin and still emit
    // `Access-Control-Allow-Credentials`, so a page on the victim's own dev
    // server could read authenticated production responses. Measured, not
    // reasoned — see `utils/cors-origin`, which owns the decision and the
    // reason it grants nothing.
    const resolvedOrigin = isHardened()
      ? resolveHardenedCorsOrigin(this.config.cors.origin)
      : { origin: this.config.cors.origin, deniedBecause: null };
    this.corsDeniedBecause = resolvedOrigin.deniedBecause;

    this.app.use(
      cors({
        origin: resolvedOrigin.origin,
        credentials: this.config.cors.credentials,
      })
    );

    // No proxy is trusted: `X-Forwarded-For` and `X-Forwarded-Proto` change
    // neither the address a limiter counts nor what counts as TLS (ADR-049
    // B7). Explicit, so a later `app.set('trust proxy', true)` is a visible
    // decision rather than a default someone flipped.
    this.app.set('trust proxy', false);

    // Compression
    this.app.use(compression());

    // The execution route claims its body here, ahead of the 10 MB parsers
    // below — which leave a claimed body unread — and reads it with its own
    // bounded parser once the caller passed the gate (ADR-049 B4, ADR-064).
    const executeRoute = this.executeRoute;
    if (executeRoute !== null) {
      this.app.use('/api/v1/execute', ...executeRoute.bodyParser);
    }
    const unlessClaimed =
      (parser: express.RequestHandler): express.RequestHandler =>
      (req, res, next) =>
        executeRoute?.ownsBody(req) === true ? next() : parser(req, res, next);

    // Body parsing
    this.app.use(unlessClaimed(express.json({ limit: '10mb' })));
    this.app.use(
      unlessClaimed(express.urlencoded({ extended: true, limit: '10mb' }))
    );

    // Request logging
    this.app.use(requestLogger);

    // Global rate limiting (applied to all routes) - disabled in test mode.
    //
    // Narrower than the relaxed posture on purpose: a test run is relaxed here,
    // development is not, because silently disabling rate limiting in
    // development is a regression nothing asked for. Normalised through the
    // same module as the posture, so `NODE_ENV=" test "` cannot mean one thing
    // here and another there.
    //
    // With the execution route configured, nothing relaxes it: a route that
    // spends a model budget is limited whatever NODE_ENV says, with a store
    // of this server's own (ADR-049).
    if (this.config.execute !== undefined) {
      this.app.use('/api', createApiLimiter());
    } else if (!isTestEnvironment()) {
      this.app.use('/api', apiLimiter);
    }

    // Last, after the body parsers: what a route writes to the registry's
    // audit trail names this request's client (ADR-075).
    this.app.use(auditOrigin);
  }

  /** The execution route when it is mounted, null otherwise. */
  private get executeRoute(): ExecuteRoute | null {
    return this.execute !== null && this.execute.ok ? this.execute.route : null;
  }

  /**
   * Setup API routes
   */
  private setupRoutes(): void {
    // Health check
    this.app.get('/health', (req: Request, res: Response) => {
      res.json({
        success: true,
        data: {
          status: 'healthy',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          version: packageVersion(),
        },
      });
    });

    // API version info. The Node.js version is not reported: an anonymous
    // route naming the exact runtime hands a scanner its exploit list.
    this.app.get('/version', (req: Request, res: Response) => {
      res.json({
        success: true,
        data: {
          apiVersion: 'v1',
          serverVersion: packageVersion(),
        },
      });
    });

    // Swagger/OpenAPI documentation. The execution route appears in it only
    // when it is mounted (ADR-049 B1).
    const spec = servedOpenApiSpec({ execute: this.executeRoute !== null });
    this.app.use('/docs', swaggerUi.serve);
    this.app.get(
      '/docs',
      swaggerUi.setup(spec, {
        customCss: '.swagger-ui .topbar { display: none }',
        customSiteTitle: 'PCL Registry API Documentation',
      })
    );

    // OpenAPI spec JSON endpoint
    this.app.get('/openapi.json', (req: Request, res: Response) => {
      res.json(spec);
    });

    // Mount API routes
    const executeRoute = this.executeRoute;
    this.app.use(
      '/api/v1',
      createRoutes({
        accounts: this.accounts,
        ...(this.config.registry !== undefined
          ? { registry: this.config.registry }
          : {}),
        costRegistry: this.config.costRegistry,
        agents: this.config.agents,
        ...(executeRoute !== null ? { execute: executeRoute } : {}),
        // With the route configured, sign-in is limited whatever NODE_ENV
        // says: it is what stands between a guess and the executor.
        ...(this.config.execute !== undefined
          ? { authLimiter: createAuthLimiter() }
          : {}),
      })
    );

    // 404 handler
    this.app.use((req: Request, res: Response) => {
      sendProblem(
        res,
        404,
        'NOT_FOUND',
        `Route ${req.method} ${req.path} not found`
      );
    });
  }

  /**
   * Setup error handling
   */
  private setupErrorHandling(): void {
    this.app.use(errorHandler);
  }

  /**
   * Start the server
   *
   * Rejects with {@link StartupRefusedError} when the configuration is refused,
   * and with the listen error (`EADDRINUSE`, `EACCES`, …) otherwise.
   */
  async start(): Promise<void> {
    // Asserted **before** listening, and all of it at once.
    //
    // `getJWTConfig` refuses the public development secret while hardened,
    // which is right — but it was called per request. So a misconfigured
    // server booted, printed its banner, passed its own `/health` (no token
    // needed), was marked ready by its orchestrator, and then threw a plain
    // `Error` on every `/auth/*` route and every `authenticate()` call. That
    // error is not an `APIException`, so the handler masked it to "An
    // internal error occurred" and the guidance reached only the log.
    //
    // The preflight collects every problem — the secret, the CORS policy, the
    // operator account — and prints one legible block naming each one, its
    // consequence and the exact line that fixes it. An operator who fixes one
    // must not have to boot again to discover the next.
    const problems = [
      ...collectStartupProblems(this.config.cors, process.env, {
        host: this.config.host,
        ...(this.execute !== null
          ? {
              execute: {
                problems: this.execute.ok ? [] : this.execute.problems,
              },
            }
          : {}),
      }),
      ...(this.costRegistryProblem !== null ? [this.costRegistryProblem] : []),
      ...this.telemetryProblems,
    ];
    if (problems.length > 0) {
      console.error(formatStartupRefusal(problems));
      throw new StartupRefusedError(summarizeStartupRefusal(problems));
    }

    // `pcl_provider_cost_usd` follows the registry `/costs` reads, for as
    // long as the server runs.
    if (
      this.config.costRegistry !== undefined &&
      this.stopCostMetrics === null
    ) {
      this.stopCostMetrics = recordCostMetrics(this.config.costRegistry);
    }
    // `pcl_scheduler_*` follows the bulkhead every request's provider calls
    // wait on (`RuntimeConfig.scheduler`), for as long as the server runs.
    const scheduler = this.config.execute?.runtime?.scheduler;
    if (scheduler !== undefined && this.stopSchedulerMetrics === null) {
      this.stopSchedulerMetrics = recordSchedulerMetrics(scheduler);
    }

    // The operator account exists before the first request can, so nobody can
    // register its name first.
    const operator = readOperatorConfiguration();
    if (operator.kind === 'configured') {
      try {
        await this.accounts.seedOperatorAccount(operator.account);
      } catch (error) {
        throw new StartupRefusedError(
          `The operator account could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    const agentOperator = readOperatorConfiguration(
      process.env,
      AGENT_OPERATOR_ENV
    );
    if (agentOperator.kind === 'configured') {
      try {
        await this.accounts.seedOperatorAccount(
          agentOperator.account,
          ROLE_AGENT_OPERATOR
        );
      } catch (error) {
        throw new StartupRefusedError(
          `The agent-operator account could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    // The executor too, before the first request — and only when the route
    // exists: the preflight refused a designation without one.
    const executor = readOperatorConfiguration(process.env, EXECUTOR_ENV);
    if (this.executeRoute !== null && executor.kind === 'configured') {
      try {
        await this.accounts.seedOperatorAccount(
          executor.account,
          ROLE_EXECUTOR
        );
      } catch (error) {
        throw new StartupRefusedError(
          `The executor account could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    // A failed audit log stops the route; the orchestrator learns it from
    // readiness rather than from the first refused call (ADR-049 B10).
    const executeRoute = this.executeRoute;
    if (executeRoute !== null) {
      getHealthAggregator().registerCheck(EXECUTE_READINESS, () =>
        executeRoute.ready()
          ? { status: 'healthy' }
          : {
              status: 'unhealthy',
              message:
                'The audit log failed: the execution route refuses every call until it is restored.',
            }
      );
      this.readinessRegistered = true;
    }

    // TLS 1.3, terminated here, when the environment names a certificate
    // (ADR-049 B7). The preflight refused an incomplete or unreadable one.
    const tls = readTlsConfiguration();
    await new Promise<void>((resolvePromise, reject) => {
      const server: Server =
        tls.kind === 'configured'
          ? (createTlsServer(
              { cert: tls.cert, key: tls.key, minVersion: TLS_MIN_VERSION },
              this.app
            ) as unknown as Server)
          : createServer(this.app);
      this.server = server;

      server.once('error', reject);
      server.listen(this.config.port, this.config.host, () => {
        server.off('error', reject);
        resolvePromise();
      });
    });

    const { host, port } = this.getAddress()!;
    const scheme = tls.kind === 'configured' ? 'https' : 'http';
    const base = `${scheme}://${host.includes(':') ? `[${host}]` : host}:${port}`;
    console.log(`
╔════════════════════════════════════════════════════════════════╗
║              PCL HTTP Registry Server Started                  ║
╚════════════════════════════════════════════════════════════════╝
  Server:       ${base}
  API:          ${base}/api/v1
  Docs:         ${base}/docs
  Health:       ${base}/health
  Version:      ${packageVersion()}
  Environment:  ${process.env.NODE_ENV || '(not set)'}
  Posture:      ${deploymentPosture()}
  Registry:     ${this.config.registry !== undefined ? 'served — /api/v1/artifacts and /search read and write it' : 'none — /api/v1/artifacts and /search answer 503'}
  Accounts:     ${this.config.registry !== undefined ? 'stored in the registry backend — kept across restarts' : 'in this process only — lost when the server stops'}
${executeBanner(executeRoute)}
`);

    // A silent hardening is the same defect as a silent relaxation: the
    // operator cannot see which branch they are on. Printed only when the
    // environment did not say — `production` and `development` are
    // self-explanatory, an unset or misspelled value is not.
    const reason = hardenedBecause();
    if (reason !== null) console.warn(`⚠ ${reason}`);
    if (this.corsDeniedBecause !== null) {
      console.warn(`⚠ CORS: ${this.corsDeniedBecause}`);
    }
    // Metrics are optional: a taken port leaves the server up without them,
    // and the operator is told — telemetry has already logged the structured
    // event; this is the line next to the banner.
    const metrics = await metricsExporterStatus();
    if (metrics.state === 'unavailable') {
      console.warn(
        `⚠ Metrics unavailable: ${metrics.host}:${metrics.port} could not be bound (${metrics.code}). The server runs without metrics. ${metrics.fix}`
      );
    }
    // Closed operator surfaces must not look like open ones.
    if (operator.kind === 'absent') {
      console.warn(
        `⚠ No operator account: /api/v1/profiler, /costs, /slo and /health/status answer 403 to everyone. Set ${OPERATOR_ENV.username}, ${OPERATOR_ENV.email} and ${OPERATOR_ENV.password} to designate one.`
      );
    }
    if (this.config.agents !== undefined && agentOperator.kind === 'absent') {
      console.warn(
        `⚠ No agent-operator account: /api/v1/agents answers 403 to everyone. Set ${AGENT_OPERATOR_ENV.username}, ${AGENT_OPERATOR_ENV.email} and ${AGENT_OPERATOR_ENV.password} to designate one.`
      );
    }
    if (!isLoopbackHost(host) && tls.kind !== 'configured') {
      console.warn(
        `⚠ Listening on ${host}, beyond this machine, in plain HTTP. Set PCL_HTTP_TLS_CERT and PCL_HTTP_TLS_KEY to terminate TLS 1.3 here.`
      );
    }
  }

  /**
   * The address the server is listening on, or null when it is not.
   *
   * With `port: 0` the operating system chooses the port; this is how a
   * caller learns which one.
   */
  getAddress(): { host: string; port: number } | null {
    const address = this.server?.address();
    if (!address || typeof address === 'string') return null;
    return { host: (address as AddressInfo).address, port: address.port };
  }

  /**
   * Stop the server
   *
   * `Server.close` stops accepting connections, closes idle keep-alive ones
   * and waits for requests already dispatched to a handler to finish. A
   * request still running after `shutdownTimeoutMs` has its connection closed:
   * a client holding a request open must not keep a stopping server alive.
   *
   * Idempotent: stopping an already-stopped or never-started server resolves.
   */
  async stop(): Promise<void> {
    if (this.readinessRegistered) {
      getHealthAggregator().unregisterCheck(EXECUTE_READINESS);
      this.readinessRegistered = false;
    }
    this.stopCostMetrics?.();
    this.stopCostMetrics = null;
    this.stopSchedulerMetrics?.();
    this.stopSchedulerMetrics = null;
    if (!this.server) {
      return;
    }

    const server = this.server;
    this.server = null;

    const deadline = setTimeout(() => {
      server.closeAllConnections();
    }, this.config.shutdownTimeoutMs);
    deadline.unref();

    try {
      await new Promise<void>((resolvePromise, reject) => {
        server.close((error) => {
          // A server that was created but never reached the listening state
          // (a failed start) reports ERR_SERVER_NOT_RUNNING. Stopping is still
          // the outcome the caller asked for, so do not surface it as a
          // failure.
          if (
            error &&
            (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING'
          ) {
            reject(error);
            return;
          }
          resolvePromise();
        });
      });
    } finally {
      clearTimeout(deadline);
    }
    console.log('PCL HTTP Registry Server stopped');
  }

  /**
   * The Express app, for in-process tests.
   *
   * Not a way to serve: {@link start} is the only supported path. Mounting
   * this app on a server of your own skips the preflight — the refusal of an
   * absent or public `JWT_SECRET` once the execution route is configured, the
   * CORS and TLS checks — and the seeding of the operator and executor
   * accounts and of the execution route's readiness check (ADR-049).
   */
  getApp(): Express {
    return this.app;
  }

  /**
   * The accounts this server authenticates against (ADR-065) — the
   * registry's when one is served. For a host that administers them in
   * process (seeding a designation, erasing an account) and for in-process
   * tests; `start()` seeds the environment's designations through it.
   */
  getAccounts(): AccountService {
    return this.accounts;
  }
}

/**
 * The account store of a server given no registry: a memory backend of its
 * own, connected before any call reaches it. Nothing survives the process —
 * the banner says so.
 */
function ownAccountStore(): AccountStore {
  const backend = new MemoryBackend();
  const connected = backend.connect();
  const ready =
    <A extends unknown[], R>(call: (...args: A) => Promise<Result<R>>) =>
    async (...args: A): Promise<Result<R>> => {
      const opened = await connected;
      return opened.ok ? call(...args) : opened;
    };
  return {
    createAccount: ready((account) => backend.createAccount(account)),
    readAccount: ready((id) => backend.readAccount(id)),
    findAccount: ready((lookup) => backend.findAccount(lookup)),
    updateAccount: ready((id, update) => backend.updateAccount(id, update)),
    deleteAccount: ready((id) => backend.deleteAccount(id)),
    saveSession: ready((session, bounds) =>
      backend.saveSession(session, bounds)
    ),
    takeSession: ready((digest, now) => backend.takeSession(digest, now)),
    deleteSessions: ready((accountId) => backend.deleteSessions(accountId)),
  };
}

/**
 * What the banner says of the execution route (ADR-049 B11): whether it is
 * mounted, the list, what the list reaches, the budgets and the bounds —
 * names and numbers, never a secret.
 */
function executeBanner(route: ExecuteRoute | null): string {
  if (route === null) {
    return '  Execute:      not mounted (POST /api/v1/execute is 404)';
  }
  const s = route.summary;
  const names = (entries: Readonly<Record<string, readonly string[]>>) =>
    Object.entries(entries)
      .filter(([, list]) => list.length > 0)
      .map(([kind, list]) => `${kind} ${list.join(', ')}`)
      .join('; ') || '(none)';
  const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;
  return [
    '  Execute:      POST /api/v1/execute, mounted — role executor only',
    `    allow:      ${names(s.allow)}`,
    `    reaches:    ${names(s.reachable)}`,
    `    budget:     ${s.budget.total} tokens in total, ${s.budget.perInvocation} per invocation; ${s.callerBudget.total} per caller per ${seconds(s.callerBudget.windowMs)}`,
    `    bounds:     timeout ${seconds(s.timeoutMs)}; ${s.maxConcurrent} in flight, ${s.maxConcurrentPerCaller} per caller; ${s.rate.max} per caller per ${seconds(s.rate.windowMs)}; input ${s.maxInputChars} characters; body ${s.bodyLimitBytes} bytes`,
    `    images:     ${s.images === null ? 'refused (not opened by the host)' : `at most ${s.images.maxImages} per request, ${s.images.maxTotalBytes} bytes decoded together`}`,
  ].join('\n');
}

/** What `pcl serve http` hands the server. */
export interface ServeHttpOptions {
  readonly port?: number;
  readonly host?: string;
  /**
   * Resolves the returned promise when aborted, after a graceful stop. By
   * default SIGINT and SIGTERM do.
   */
  readonly signal?: AbortSignal;
  /** The execution route (ADR-049): `pcl serve http --program` builds it. */
  readonly execute?: ExecuteRouteConfig;
  /** The registry the artifact routes serve (ADR-056); the caller owns it. */
  readonly registry?: RegistryManager;
  /**
   * What `GET /api/v1/costs` reads: the registry the execution route's
   * runtimes record on (`execute.runtime.costRegistry`) — the same instance.
   */
  readonly costRegistry?: CostTrackerRegistry;
}

/** Exit codes of {@link serveHttp}. */
export const SERVE_HTTP_EXIT = {
  OK: 0,
  FAILED: 1,
  CONFIGURATION: 2,
} as const;

/**
 * Start the registry server and run it until it is told to stop.
 *
 * The one launcher (`pcl serve http`). Resolves with an exit code: `0` after
 * a graceful stop, `2` when the configuration was refused (the refusal block
 * is already printed), `1` when the server could not listen.
 */
export async function serveHttp(
  options: ServeHttpOptions = {}
): Promise<number> {
  const server = new HTTPRegistryServer({
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(options.execute !== undefined ? { execute: options.execute } : {}),
    ...(options.registry !== undefined ? { registry: options.registry } : {}),
    ...(options.costRegistry !== undefined
      ? { costRegistry: options.costRegistry }
      : {}),
  });

  try {
    await server.start();
  } catch (error) {
    await server.stop();
    if (error instanceof StartupRefusedError) {
      console.error(error.message);
      return SERVE_HTTP_EXIT.CONFIGURATION;
    }
    const code = (error as NodeJS.ErrnoException).code;
    console.error(
      code === 'EADDRINUSE'
        ? `The server could not listen: ${options.host ?? DEFAULT_HOST}:${options.port ?? DEFAULT_PORT} is already in use.`
        : code === 'EACCES'
          ? `The server could not listen: binding ${options.host ?? DEFAULT_HOST}:${options.port ?? DEFAULT_PORT} is not permitted.`
          : `The server could not start: ${error instanceof Error ? error.message : String(error)}`
    );
    return SERVE_HTTP_EXIT.FAILED;
  }

  await new Promise<void>((resolvePromise) => {
    if (options.signal) {
      if (options.signal.aborted) resolvePromise();
      else
        options.signal.addEventListener('abort', () => resolvePromise(), {
          once: true,
        });
      return;
    }
    const onSignal = (name: string) => () => {
      console.log(`${name} received, shutting down gracefully...`);
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      resolvePromise();
    };
    const onInterrupt = onSignal('SIGINT');
    const onTerminate = onSignal('SIGTERM');
    process.once('SIGINT', onInterrupt);
    process.once('SIGTERM', onTerminate);
  });

  await server.stop();
  return SERVE_HTTP_EXIT.OK;
}
