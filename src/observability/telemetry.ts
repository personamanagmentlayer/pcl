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

import {
  DiagConsoleLogger,
  DiagLogLevel,
  context,
  diag,
  metrics,
  propagation,
  trace,
} from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  type IMetricReader,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { packageVersion } from '../package-version.js';
import { getLogger } from './logger.js';

/** Where the Prometheus exporter listens unless a host is named. */
const LOOPBACK = '127.0.0.1';

/** The OTLP/HTTP traces URL the OpenTelemetry specification defaults to. */
const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4318';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface PrometheusConfig {
  readonly port?: number;
  readonly endpoint?: string;
  readonly host?: string;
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
  /**
   * Fraction of root traces kept, in `[0, 1]`; a child span follows its
   * parent's decision. Absent: the SDK's sampler from `OTEL_TRACES_SAMPLER`
   * (parent-based always-on by default).
   */
  readonly samplingRatio?: number;
  readonly metrics?: {
    enabled: boolean;
    /** Same as `exporters.prometheus.port`; both given must agree. */
    port?: number;
    /**
     * `prometheus` (default): a pull listener, for a long-running server.
     * `otlp`: pushed over OTLP/HTTP (protobuf) at `exportIntervalMs` and
     * flushed by `shutdown()` — for a process that ends in seconds, which no
     * scraper would reach in time.
     */
    exporter?: 'prometheus' | 'otlp';
    /**
     * OTLP/HTTP metrics URL, with `exporter: 'otlp'` only. Absent:
     * `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, then `OTEL_EXPORTER_OTLP_ENDPOINT`
     * + `/v1/metrics`, then `http://localhost:4318/v1/metrics`.
     */
    endpoint?: string;
    /** Push period with `exporter: 'otlp'`, in ms. Default 60 000. */
    exportIntervalMs?: number;
  };
  readonly tracing?: {
    enabled: boolean;
    /**
     * OTLP/HTTP (protobuf) traces URL, e.g. `http://jaeger:4318/v1/traces`.
     * Jaeger, Tempo and every OpenTelemetry Collector ingest OTLP; there is no
     * Jaeger-native (Thrift) exporter. Absent: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
     * then `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/traces`, then
     * `http://localhost:4318/v1/traces`.
     */
    endpoint?: string;
  };
  /**
   * OpenTelemetry's own diagnostics on the console, and the minimum level of
   * the default structured logger (`getLogger()`). Same as
   * `exporters.console`; both given must agree.
   */
  readonly logging?: {
    enabled: boolean;
    level?: 'debug' | 'info' | 'warn' | 'error';
  };
  readonly exporters: {
    readonly prometheus?: PrometheusConfig;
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
      /** Pushed over OTLP/HTTP; nothing listens. */
      readonly state: 'pushing';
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
/** The OTLP traces URL spans are exported to; null while tracing is off. */
let tracesEndpoint: string | null = null;
/** Globals the SDK registered, released on shutdown so a re-init can register again. */
let registered: { readonly metrics: boolean; readonly trace: boolean } = {
  metrics: false,
  trace: false,
};
let signalHandler: (() => Promise<void>) | null = null;

/** A configuration `initTelemetry` cannot honour. Nothing was started. */
export class TelemetryConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelemetryConfigurationError';
  }
}

type LogLevelName = 'debug' | 'info' | 'warn' | 'error';

function resolveSamplingRatio(ratio: number | undefined): number | undefined {
  if (ratio === undefined) return undefined;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new TelemetryConfigurationError(
      `samplingRatio must be a number in [0, 1]; got ${String(ratio)}.`
    );
  }
  return ratio;
}

function resolveOtlpEndpoint(
  signal: 'traces' | 'metrics',
  configured: string | undefined
): string {
  const fromEnv =
    process.env[`OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_ENDPOINT`]?.trim();
  const base = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  const candidate =
    configured?.trim() ||
    fromEnv ||
    `${(base || DEFAULT_OTLP_ENDPOINT).replace(/\/+$/, '')}/v1/${signal}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new TelemetryConfigurationError(
      `The OTLP ${signal} endpoint is not a URL: ${JSON.stringify(candidate)}.`
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TelemetryConfigurationError(
      `The OTLP ${signal} endpoint must be http(s); got ${url.protocol}.`
    );
  }
  // Credentials in the URL would be printed in the startup line and carried
  // in every diagnostic: an endpoint that needs them takes headers instead.
  if (url.username !== '' || url.password !== '') {
    throw new TelemetryConfigurationError(
      `The OTLP ${signal} endpoint carries credentials in its URL; pass them as OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_HEADERS instead.`
    );
  }
  return url.toString();
}

/** What metrics are read with, once resolved; null when metrics are off. */
type MetricsPlan =
  | { readonly kind: 'prometheus' }
  | {
      readonly kind: 'otlp';
      readonly endpoint: string;
      readonly intervalMs: number;
    }
  | null;

function resolveMetricsPlan(
  enabled: boolean,
  config: Partial<TelemetryConfig>
): MetricsPlan {
  const kind = config.metrics?.exporter ?? 'prometheus';
  if (kind !== 'prometheus' && kind !== 'otlp') {
    throw new TelemetryConfigurationError(
      `metrics.exporter must be prometheus or otlp; got ${JSON.stringify(kind)}.`
    );
  }
  if (kind === 'prometheus') {
    if (
      config.metrics?.endpoint !== undefined ||
      config.metrics?.exportIntervalMs !== undefined
    ) {
      throw new TelemetryConfigurationError(
        'metrics.endpoint and metrics.exportIntervalMs apply to exporter: otlp; the Prometheus reader listens instead.'
      );
    }
    return enabled ? { kind } : null;
  }
  if (config.metrics?.port !== undefined || config.exporters?.prometheus) {
    throw new TelemetryConfigurationError(
      'metrics.port and exporters.prometheus apply to the Prometheus listener; with exporter: otlp nothing listens.'
    );
  }
  const intervalMs = config.metrics?.exportIntervalMs ?? 60_000;
  if (!Number.isInteger(intervalMs) || intervalMs < 100) {
    throw new TelemetryConfigurationError(
      `metrics.exportIntervalMs must be an integer of at least 100; got ${String(intervalMs)}.`
    );
  }
  if (!enabled) return null;
  return {
    kind,
    endpoint: resolveOtlpEndpoint('metrics', config.metrics?.endpoint),
    intervalMs,
  };
}

/** Exporter keys `TelemetryConfig.exporters` actually wires something for. */
const SUPPORTED_EXPORTERS = ['prometheus', 'console'] as const;

/**
 * `exporters` accepts exactly `prometheus` and `console`: traces have one
 * exporter (OTLP/HTTP, never configurable by name) and metrics are read by
 * the Prometheus listener or pushed over OTLP (`metrics.exporter`). A caller that passes
 * `exporters: { jaeger: {...} }` or any other name used to have it silently
 * spread into `fullConfig.exporters` and read by nothing — the jaeger config
 * took no effect and nothing said so.
 */
function resolveExporters(config: Partial<TelemetryConfig>): void {
  const given = Object.keys(config.exporters ?? {});
  const unknown = given.filter(
    (key) => !(SUPPORTED_EXPORTERS as readonly string[]).includes(key)
  );
  if (unknown.length > 0) {
    throw new TelemetryConfigurationError(
      `exporters.${unknown.join(', exporters.')} ${unknown.length === 1 ? 'is' : 'are'} not supported; ` +
        `the only exporter is OTLP/HTTP for traces (set tracing.endpoint) and a Prometheus ` +
        `listener or an OTLP push for metrics (metrics.exporter). Remove ${unknown.length === 1 ? 'it' : 'them'}.`
    );
  }
}

function resolvePrometheusPort(config: Partial<TelemetryConfig>): number {
  const nested = config.metrics?.port;
  const exporter = config.exporters?.prometheus?.port;
  if (nested !== undefined && exporter !== undefined && nested !== exporter) {
    throw new TelemetryConfigurationError(
      `metrics.port (${nested}) and exporters.prometheus.port (${exporter}) disagree; give one.`
    );
  }
  const port =
    exporter ?? nested ?? DEFAULT_CONFIG.exporters.prometheus?.port ?? 9464;
  // Port 0 used to be replaced by 9464 in silence (it is falsy); an
  // ephemeral port would be reported as 0 to every scraper. Refused instead.
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TelemetryConfigurationError(
      `The metrics port must be an integer in [1, 65535]; got ${String(port)}.`
    );
  }
  return port;
}

function resolveDiagnostics(config: Partial<TelemetryConfig>): {
  readonly enabled: boolean;
  readonly level: LogLevelName;
  readonly loggerLevel: LogLevelName | undefined;
} {
  const logging = config.logging;
  const consoleCfg = config.exporters?.console;
  if (
    logging !== undefined &&
    consoleCfg !== undefined &&
    (logging.enabled !== consoleCfg.enabled ||
      (logging.level !== undefined &&
        consoleCfg.logLevel !== undefined &&
        logging.level !== consoleCfg.logLevel))
  ) {
    throw new TelemetryConfigurationError(
      'logging and exporters.console disagree; give one.'
    );
  }
  const level = logging?.level ?? consoleCfg?.logLevel ?? 'info';
  // From an environment variable, cast: a level the logger does not know
  // would compare as NaN and filter nothing.
  if (!['debug', 'info', 'warn', 'error'].includes(level)) {
    throw new TelemetryConfigurationError(
      `The log level must be debug, info, warn or error; got ${JSON.stringify(level)}.`
    );
  }
  return {
    enabled: logging?.enabled ?? consoleCfg?.enabled ?? false,
    level,
    loggerLevel: logging?.level,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              INITIALIZATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Initialize OpenTelemetry SDK with provided configuration
 *
 * @param config - Telemetry configuration
 * @throws Error if already initialized
 * @throws TelemetryConfigurationError for a configuration it cannot honour,
 *   before anything is started
 */
export function initTelemetry(config: Partial<TelemetryConfig> = {}): void {
  if (isInitialized) {
    throw new Error(
      'Telemetry already initialized. Call shutdown() before reinitializing.'
    );
  }

  // Everything that can refuse is resolved before any global is touched.
  resolveExporters(config);
  const samplingRatio = resolveSamplingRatio(config.samplingRatio);
  const prometheusPort = resolvePrometheusPort(config);
  const diagnostics = resolveDiagnostics(config);
  const tracingEnabled =
    config.enableTracing ??
    config.tracing?.enabled ??
    DEFAULT_CONFIG.enableTracing;
  const resolvedTracesEndpoint = tracingEnabled
    ? resolveOtlpEndpoint('traces', config.tracing?.endpoint)
    : null;
  const metricsPlan = resolveMetricsPlan(
    config.enableMetrics ??
      config.metrics?.enabled ??
      DEFAULT_CONFIG.enableMetrics,
    config
  );

  const fullConfig: TelemetryConfig = {
    ...DEFAULT_CONFIG,
    ...config,
    // The nested `tracing` / `metrics` options (used by the CLI and the HTTP
    // server) and the flat flags mean the same thing; either enables a signal.
    enableTracing: tracingEnabled,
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
        port: prometheusPort,
      },
      console: {
        enabled: diagnostics.enabled,
        logLevel: diagnostics.level,
      },
    },
  };

  if (diagnostics.enabled && !diagLoggerRegistered) {
    diag.setLogger(new DiagConsoleLogger(), mapLogLevel(diagnostics.level));
    diagLoggerRegistered = true;
  }
  if (diagnostics.loggerLevel !== undefined) {
    getLogger().setLevel(diagnostics.loggerLevel);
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
  let metricReader: IMetricReader | null = null;
  if (metricsPlan?.kind === 'otlp') {
    // Batched like spans: one export per interval, and `shutdown()` exports
    // the last period — a short process loses nothing.
    metricReader = new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: metricsPlan.endpoint }),
      exportIntervalMillis: metricsPlan.intervalMs,
    });
    metricsStatus = Promise.resolve({
      state: 'pushing',
      endpoint: metricsPlan.endpoint,
    });
  } else if (
    metricsPlan?.kind === 'prometheus' &&
    fullConfig.exporters.prometheus
  ) {
    const host = fullConfig.exporters.prometheus.host || LOOPBACK;
    const port = prometheusPort;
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

  // Every signal is configured explicitly. Left unset, the SDK builds each one
  // from the environment, and its default is an OTLP exporter to
  // localhost:4318: metrics turned off still POSTed `/v1/metrics`, logs
  // `/v1/logs`, and spans went there whatever endpoint was configured. A signal
  // that is off has no reader, no processor, and leaves nothing.
  const spanProcessors =
    resolvedTracesEndpoint !== null
      ? [
          new BatchSpanProcessor(
            new OTLPTraceExporter({ url: resolvedTracesEndpoint })
          ),
        ]
      : [];
  tracesEndpoint = resolvedTracesEndpoint;
  sdk = new NodeSDK({
    resource,
    spanProcessors,
    metricReaders: exporter ? [exporter] : metricReader ? [metricReader] : [],
    logRecordProcessors: [],
    ...(samplingRatio !== undefined && {
      sampler: new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(samplingRatio),
      }),
    }),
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
  registered = {
    metrics: exporter !== null || metricReader !== null,
    trace: spanProcessors.length > 0,
  };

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
 * The OTLP/HTTP traces URL spans are exported to, or null while tracing is
 * off — what a startup line should print, rather than the configuration it
 * was given.
 */
export function telemetryTracesEndpoint(): string | null {
  return tracesEndpoint;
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
    // The Prometheus exporter is one of the SDK's metric readers: the SDK
    // shuts it down, listener included. Shutting it down again here made the
    // SDK report "Cannot call shutdown twice" on every stop.
    await sdk.shutdown();
    prometheusExporter = null;
    metricsStatus = Promise.resolve({ state: 'off' });

    // The OpenTelemetry API refuses to replace a registered global, so a
    // provider left registered after shutdown would swallow every signal of
    // the next init(): released here, like the diagnostic logger.
    if (registered.metrics) metrics.disable();
    if (registered.trace) trace.disable();
    propagation.disable();
    context.disable();
    registered = { metrics: false, trace: false };
    tracesEndpoint = null;

    // Release the global diagnostic logger too, so a later init() can
    // register its own without tripping the re-registration warning.
    if (diagLoggerRegistered) {
      diag.disable();
      diagLoggerRegistered = false;
    }

    if (signalHandler !== null) {
      process.off('SIGTERM', signalHandler);
      process.off('SIGINT', signalHandler);
      signalHandler = null;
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

  // Removed by shutdown(): each init() used to add a pair that nothing took
  // away, so a re-initialising process accumulated listeners.
  signalHandler = shutdownHandler;
  process.on('SIGTERM', shutdownHandler);
  process.on('SIGINT', shutdownHandler);
}
