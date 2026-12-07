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
import type { AddressInfo } from 'net';
import swaggerUi from 'swagger-ui-express';
import {
  initTelemetry,
  isInitialized_ as isTelemetryInitialized,
  metricsExporterStatus,
} from '../observability/telemetry.js';
import { openApiSpec } from './docs/openapi.js';
import { errorHandler } from './middleware/error-handler.js';
import { requestLogger } from './middleware/logger.js';
import { apiLimiter } from './middleware/rate-limit.js';
import { packageVersion } from '../package-version.js';
import { createRoutes } from './routes/index.js';
import { seedOperatorAccount } from './services/auth.service.js';
import type { RegistryConfig } from './types/config.js';
import { resolveHardenedCorsOrigin } from './utils/cors-origin.js';
import {
  deploymentPosture,
  hardenedBecause,
  isHardened,
  isTestEnvironment,
} from './utils/environment.js';
import { OPERATOR_ENV, readOperatorConfiguration } from './utils/operator.js';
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

/**
 * HTTP Registry Server
 */
export class HTTPRegistryServer {
  private app: Express;
  private server: Server | null = null;
  private config: RegistryConfig;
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

    // Initialize observability
    this.initializeObservability();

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
        tracing: {
          enabled: process.env.TRACING_ENABLED === 'true',
          endpoint:
            process.env.JAEGER_ENDPOINT || 'http://localhost:14268/api/traces',
        },
        logging: {
          enabled: process.env.LOGGING_ENABLED !== 'false',
          level:
            (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') ||
            'info',
        },
      });

      console.log('[Observability] Telemetry initialized');
      // No "metrics available" line here: whether the exporter bound its port
      // is known only once it tried. Telemetry prints that line when it is
      // true, and `start()` warns when it is not.
      if (process.env.TRACING_ENABLED === 'true') {
        console.log(
          `[Observability] Tracing enabled - exporting to ${process.env.JAEGER_ENDPOINT || 'http://localhost:14268/api/traces'}`
        );
      }
    } else {
      console.log(
        '[Observability] Telemetry disabled (set TELEMETRY_ENABLED=true to enable)'
      );
    }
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

    // Compression
    this.app.use(compression());

    // Body parsing
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '10mb' }));

    // Request logging
    this.app.use(requestLogger);

    // Global rate limiting (applied to all routes) - disabled in test mode.
    //
    // Narrower than the relaxed posture on purpose: a test run is relaxed here,
    // development is not, because silently disabling rate limiting in
    // development is a regression nothing asked for. Normalised through the
    // same module as the posture, so `NODE_ENV=" test "` cannot mean one thing
    // here and another there.
    if (!isTestEnvironment()) {
      this.app.use('/api', apiLimiter);
    }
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

    // Swagger/OpenAPI documentation
    this.app.use('/docs', swaggerUi.serve);
    this.app.get(
      '/docs',
      swaggerUi.setup(openApiSpec, {
        customCss: '.swagger-ui .topbar { display: none }',
        customSiteTitle: 'PCL Registry API Documentation',
      })
    );

    // OpenAPI spec JSON endpoint
    this.app.get('/openapi.json', (req: Request, res: Response) => {
      res.json(openApiSpec);
    });

    // Mount API routes
    this.app.use(
      '/api/v1',
      createRoutes({ costRegistry: this.config.costRegistry })
    );

    // 404 handler
    this.app.use((req: Request, res: Response) => {
      res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: `Route ${req.method} ${req.path} not found`,
          timestamp: new Date().toISOString(),
        },
      });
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
    const problems = collectStartupProblems(this.config.cors);
    if (problems.length > 0) {
      console.error(formatStartupRefusal(problems));
      throw new StartupRefusedError(summarizeStartupRefusal(problems));
    }

    // The operator account exists before the first request can, so nobody can
    // register its name first.
    const operator = readOperatorConfiguration();
    if (operator.kind === 'configured') {
      try {
        await seedOperatorAccount(operator.account);
      } catch (error) {
        throw new StartupRefusedError(
          `The operator account could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    await new Promise<void>((resolvePromise, reject) => {
      const server = createServer(this.app);
      this.server = server;

      server.once('error', reject);
      server.listen(this.config.port, this.config.host, () => {
        server.off('error', reject);
        resolvePromise();
      });
    });

    const { host, port } = this.getAddress()!;
    const base = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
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
    if (!isLoopback(host)) {
      console.warn(
        `⚠ Listening on ${host}, beyond this machine. Put TLS in front of it: this server speaks plain HTTP.`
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
   * Get Express app instance (for testing)
   */
  getApp(): Express {
    return this.app;
  }
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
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
