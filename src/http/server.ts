/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP Registry Server
 * Phase 3.4: REST API for remote PCL artifact registry
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import compression from 'compression';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { createServer, type Server } from 'http';
import swaggerUi from 'swagger-ui-express';
import {
  initTelemetry,
  isInitialized_ as isTelemetryInitialized,
} from '../observability/telemetry.js';
import { openApiSpec } from './docs/openapi.js';
import { errorHandler } from './middleware/error-handler.js';
import { requestLogger } from './middleware/logger.js';
import { apiLimiter } from './middleware/rate-limit.js';
import { createRoutes } from './routes/index.js';
import type { RegistryConfig } from './types/config.js';
import { resolveHardenedCorsOrigin } from './utils/cors-origin.js';
import {
  collectStartupProblems,
  formatStartupRefusal,
  summarizeStartupRefusal,
} from './utils/preflight.js';
import {
  deploymentPosture,
  hardenedBecause,
  isHardened,
  isTestEnvironment,
} from './utils/environment.js';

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
      port: config.port ?? 3000,
      host: config.host ?? '0.0.0.0',
      cors: config.cors ?? {
        origin: '*',
        credentials: true,
      },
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
      initTelemetry({
        serviceName: process.env.SERVICE_NAME || 'pcl-http-server',
        // Not `|| 'development'`. An unset variable labelled every span and
        // metric `development` while the server ran hardened — a dashboard
        // reading its own fleet as local work is how an unconfigured
        // deployment stays unnoticed. Reported as what it is.
        environment: process.env.NODE_ENV?.trim() || 'unspecified',
        metrics: {
          enabled: process.env.METRICS_ENABLED !== 'false',
          port: parseInt(process.env.METRICS_PORT || '9464', 10),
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
      if (process.env.METRICS_ENABLED !== 'false') {
        console.log(
          `[Observability] Metrics available at http://localhost:${process.env.METRICS_PORT || '9464'}/metrics`
        );
      }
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
          version: process.env.npm_package_version || '1.0.0',
        },
      });
    });

    // API version info
    this.app.get('/version', (req: Request, res: Response) => {
      res.json({
        success: true,
        data: {
          apiVersion: 'v1',
          serverVersion: process.env.npm_package_version || '1.0.0',
          node: process.version,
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
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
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
        // The preflight collects every problem — the secret, the CORS policy —
        // and prints one legible block naming each one, its consequence and the
        // exact line that fixes it. An operator who fixes one must not have to
        // boot again to discover the next.
        //
        // Empty in a relaxed posture, always: `development` and `test` are
        // never hardened, so a local run is never blocked here.
        const problems = collectStartupProblems(this.config.cors);
        if (problems.length > 0) {
          console.error(formatStartupRefusal(problems));
          reject(new Error(summarizeStartupRefusal(problems)));
          return;
        }

        this.server = createServer(this.app);

        this.server.listen(this.config.port, this.config.host, () => {
          console.log(`
╔════════════════════════════════════════════════════════════════╗
║                                                                ║
║              PCL HTTP Registry Server Started                  ║
║                                                                ║
╠════════════════════════════════════════════════════════════════╣
║                                                                ║
║  Server:     http://${this.config.host}:${this.config.port}                        ║
║  API:        http://${this.config.host}:${this.config.port}/api/v1                ║
║  Docs:       http://${this.config.host}:${this.config.port}/docs                  ║
║  Health:     http://${this.config.host}:${this.config.port}/health                ║
║  Version:    http://${this.config.host}:${this.config.port}/version               ║
║                                                                ║
║  Environment: ${process.env.NODE_ENV || '(not set)'}                              ║
║  Posture:     ${deploymentPosture()}                                 ║
║  Node.js:    ${process.version}                             ║
║                                                                ║
╚════════════════════════════════════════════════════════════════╝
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

          resolve();
        });

        this.server.on('error', (error: Error) => {
          reject(error);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * Stop the server
   *
   * `Server.close` stops accepting connections and waits for requests already
   * dispatched to a handler to finish, so no drain of our own is needed. A
   * request whose bytes arrived but which Node has not parsed yet is reset —
   * that is platform behaviour, not something this method can hold open.
   *
   * Idempotent: stopping an already-stopped or never-started server resolves.
   */
  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) {
        resolve();
        return;
      }

      const server = this.server;
      this.server = null;

      server.close((error) => {
        // A server that was created but never reached the listening state (a
        // failed start) reports ERR_SERVER_NOT_RUNNING. Stopping is still the
        // outcome the caller asked for, so do not surface it as a failure.
        if (
          error &&
          (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING'
        ) {
          reject(error);
          return;
        }
        console.log('PCL HTTP Registry Server stopped');
        resolve();
      });
    });
  }

  /**
   * Get Express app instance (for testing)
   */
  getApp(): Express {
    return this.app;
  }
}

/**
 * Start server if running directly
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = new HTTPRegistryServer();

  server.start().catch((error) => {
    console.error('Failed to start server:', error);
    process.exit(1);
  });

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    console.log('SIGTERM received, shutting down gracefully...');
    await server.stop();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    console.log('SIGINT received, shutting down gracefully...');
    await server.stop();
    process.exit(0);
  });
}
