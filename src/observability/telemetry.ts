/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Telemetry Initialization
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * OpenTelemetry setup for distributed tracing, metrics, and structured logging
 *
 * @packageDocumentation
 * @module @pcl/observability/telemetry
 * @version 1.0.0
 */

import { DiagConsoleLogger, DiagLogLevel, diag } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { packageVersion } from '../package-version.js';

/** Where the Prometheus exporter listens unless a host is named. */
const LOOPBACK = '127.0.0.1';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface PrometheusConfig {
  readonly port?: number;
  readonly endpoint?: string;
  readonly host?: string;
}

export interface JaegerConfig {
  readonly endpoint?: string;
  readonly agentHost?: string;
  readonly agentPort?: number;
}

export interface ConsoleConfig {
  readonly enabled: boolean;
  readonly logLevel?: 'debug' | 'info' | 'warn' | 'error';
}

export interface TelemetryConfig {
  readonly serviceName: string;
  readonly serviceVersion?: string;
  readonly environment: string;
  readonly enableTracing: boolean;
  readonly enableMetrics: boolean;
  readonly metrics?: {
    enabled: boolean;
    port?: number;
  };
  readonly tracing?: {
    enabled: boolean;
    endpoint?: string;
  };
  readonly logging?: {
    enabled: boolean;
    level?: 'debug' | 'info' | 'warn' | 'error';
  };
  readonly exporters: {
    readonly prometheus?: PrometheusConfig;
    readonly jaeger?: JaegerConfig;
    readonly console?: ConsoleConfig;
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              DEFAULT CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const DEFAULT_CONFIG: TelemetryConfig = {
  serviceName: 'pcl-runtime',
  environment: 'development',
  enableTracing: false,
  enableMetrics: false,
  exporters: {
    prometheus: {
      port: 9464,
      endpoint: '/metrics',
      // Loopback. It was `0.0.0.0`, so enabling metrics published them,
      // unauthenticated, on every interface of the machine. Serving them
      // further is chosen by naming the host.
      host: LOOPBACK,
    },
    console: {
      enabled: false,
      logLevel: 'info',
    },
  },
};

// ═══════════════════════════════════════════════════════════════════════════════
//                              GLOBAL STATE
// ═══════════════════════════════════════════════════════════════════════════════

let sdk: NodeSDK | null = null;
/** The exporter while it is serving; null when off or when it could not bind. */
let prometheusExporter: PrometheusExporter | null = null;

/** What became of the metrics listener. */
export type MetricsExporterStatus =
  | { readonly state: 'off' }
  | {
      readonly state: 'listening';
      readonly host: string;
      readonly port: number;
      readonly endpoint: string;
    }
  | {
      readonly state: 'unavailable';
      readonly host: string;
      readonly port: number;
      /** The system error code, e.g. `EADDRINUSE`, `EACCES`. */
      readonly code: string;
      /** What to change, as an operator would. */
      readonly fix: string;
    };

let metricsStatus: Promise<MetricsExporterStatus> = Promise.resolve({
  state: 'off',
});
/**
 * Whether a diagnostic logger has already been registered. The OpenTelemetry
 * global diag API reports re-registration through the global error handler, so
 * re-initialising telemetry (hot reload, several entry points, a test suite)
 * would otherwise emit spurious errors and clobber the existing logger.
 */
let diagLoggerRegistered = false;
let isInitialized = false;

// ═══════════════════════════════════════════════════════════════════════════════
//                              INITIALIZATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Initialize OpenTelemetry SDK with provided configuration
 *
 * @param config - Telemetry configuration
 * @throws Error if already initialized
 */
export function initTelemetry(config: Partial<TelemetryConfig> = {}): void {
  if (isInitialized) {
    throw new Error(
      'Telemetry already initialized. Call shutdown() before reinitializing.'
    );
  }

  const fullConfig: TelemetryConfig = {
    ...DEFAULT_CONFIG,
    ...config,
    // The nested `tracing` / `metrics` options (used by the CLI and the HTTP
    // server) and the flat flags mean the same thing; either enables a signal.
    enableTracing:
      config.enableTracing ??
      config.tracing?.enabled ??
      DEFAULT_CONFIG.enableTracing,
    enableMetrics:
      config.enableMetrics ??
      config.metrics?.enabled ??
      DEFAULT_CONFIG.enableMetrics,
    exporters: {
      ...DEFAULT_CONFIG.exporters,
      ...config.exporters,
      prometheus: {
        ...DEFAULT_CONFIG.exporters.prometheus,
        ...config.exporters?.prometheus,
      },
      console: {
        enabled:
          config.exporters?.console?.enabled ??
          DEFAULT_CONFIG.exporters.console?.enabled ??
          false,
        logLevel:
          config.exporters?.console?.logLevel ||
          DEFAULT_CONFIG.exporters.console?.logLevel,
      } as ConsoleConfig,
    },
  };

  // Setup diagnostic logging if console exporter is enabled
  if (fullConfig.exporters.console?.enabled && !diagLoggerRegistered) {
    const logLevel = mapLogLevel(
      fullConfig.exporters.console.logLevel || 'info'
    );
    diag.setLogger(new DiagConsoleLogger(), logLevel);
    diagLoggerRegistered = true;
  }

  // Create resource identifying this service
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: fullConfig.serviceName,
    [ATTR_SERVICE_VERSION]: fullConfig.serviceVersion || packageVersion(),
    'deployment.environment': fullConfig.environment,
  });

  // Setup metric reader (Prometheus)
  //
  // Metrics are optional: a process whose metrics port is taken keeps running,
  // without metrics, and says so. It used to ignore the bind error the
  // exporter passed to its callback and print "Prometheus metrics available
  // at …" anyway — pointing scrapers at whichever process did own the port,
  // typically a second `pcl serve http` on the same machine. Started here
  // explicitly, with both outcomes handled, rather than from the exporter's
  // constructor.
  let exporter: PrometheusExporter | null = null;
  if (fullConfig.enableMetrics && fullConfig.exporters.prometheus) {
    const host = fullConfig.exporters.prometheus.host || LOOPBACK;
    const port = fullConfig.exporters.prometheus.port || 9464;
    const endpoint = fullConfig.exporters.prometheus.endpoint || '/metrics';
    exporter = new PrometheusExporter({
      port,
      endpoint,
      host,
      preventServerStart: true,
    });
    prometheusExporter = exporter;
    const started = exporter;
    metricsStatus = started.startServer().then(
      (): MetricsExporterStatus => {
        console.log(
          `Prometheus metrics available at http://${host.includes(':') ? `[${host}]` : host}:${port}${endpoint}`
        );
        return { state: 'listening', host, port, endpoint };
      },
      (error: unknown): MetricsExporterStatus => {
        const code =
          (error as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
        const fix =
          code === 'EADDRINUSE'
            ? `Port ${port} is taken, often by another PCL server on this machine: set METRICS_PORT to a free port, or METRICS_ENABLED=false.`
            : `Set METRICS_HOST and METRICS_PORT to an address this process may bind, or METRICS_ENABLED=false.`;
        // One structured line: a log pipeline can alert on the event name,
        // and a person reading the console sees the port and the fix.
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'telemetry.metrics.unavailable',
            host,
            port,
            code,
            fix,
            continuing: 'the process runs on without metrics',
          })
        );
        if (prometheusExporter === started) prometheusExporter = null;
        return { state: 'unavailable', host, port, code, fix };
      }
    );
  } else {
    metricsStatus = Promise.resolve({ state: 'off' });
  }

  // Initialize NodeSDK. Without explicit span processors the SDK configures
  // an OTLP trace exporter from the environment: when tracing is disabled no
  // span must leave the process, so no processor is registered.
  sdk = new NodeSDK({
    resource,
    ...(fullConfig.enableTracing ? {} : { spanProcessors: [] }),
    metricReader: exporter || undefined,
    instrumentations: fullConfig.enableTracing
      ? [
          getNodeAutoInstrumentations({
            // Disable instrumentations we don't need
            '@opentelemetry/instrumentation-fs': { enabled: false },
            '@opentelemetry/instrumentation-dns': { enabled: false },
            '@opentelemetry/instrumentation-net': { enabled: false },
          }),
        ]
      : [],
  });

  // Start the SDK
  sdk.start();

  isInitialized = true;

  // Setup graceful shutdown
  setupShutdownHandlers();
}

/**
 * Check if telemetry is initialized
 */
export function isInitialized_(): boolean {
  return isInitialized;
}

/**
 * Get the Prometheus exporter instance
 * @returns PrometheusExporter instance, or null when metrics are off or the
 *   exporter could not bind its port
 */
export function getPrometheusExporter(): PrometheusExporter | null {
  return prometheusExporter;
}

/**
 * What became of the metrics listener, once it is known: `off`, `listening`,
 * or `unavailable` with the port, the error code and the fix. Resolves, never
 * rejects.
 */
export function metricsExporterStatus(): Promise<MetricsExporterStatus> {
  return metricsStatus;
}

/**
 * Shutdown OpenTelemetry SDK gracefully
 */
export async function shutdown(): Promise<void> {
  if (!isInitialized || !sdk) {
    return;
  }

  try {
    await sdk.shutdown();

    // Stop Prometheus server if running
    if (prometheusExporter) {
      await prometheusExporter.shutdown();
      prometheusExporter = null;
    }
    metricsStatus = Promise.resolve({ state: 'off' });

    // Release the global diagnostic logger too, so a later init() can
    // register its own without tripping the re-registration warning.
    if (diagLoggerRegistered) {
      diag.disable();
      diagLoggerRegistered = false;
    }

    isInitialized = false;
    sdk = null;
  } catch (error) {
    console.error('Error during telemetry shutdown:', error);
    throw error;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Map string log level to DiagLogLevel
 */
function mapLogLevel(level: string): DiagLogLevel {
  switch (level.toLowerCase()) {
    case 'debug':
      return DiagLogLevel.DEBUG;
    case 'info':
      return DiagLogLevel.INFO;
    case 'warn':
      return DiagLogLevel.WARN;
    case 'error':
      return DiagLogLevel.ERROR;
    default:
      return DiagLogLevel.INFO;
  }
}

/**
 * Setup shutdown handlers for graceful termination
 */
function setupShutdownHandlers(): void {
  const shutdownHandler = async () => {
    try {
      await shutdown();
      process.exit(0);
    } catch (error) {
      console.error('Failed to shutdown telemetry:', error);
      process.exit(1);
    }
  };

  process.on('SIGTERM', shutdownHandler);
  process.on('SIGINT', shutdownHandler);
}
