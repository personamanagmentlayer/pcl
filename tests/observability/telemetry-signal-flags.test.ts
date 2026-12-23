/**
 * initTelemetry signal flags: no trace exporter without tracing, and the
 * nested `tracing` / `metrics` options used by the CLI and the HTTP server.
 */

import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import {
  initTelemetry,
  isInitialized_,
  shutdown,
} from '../../src/observability/telemetry';

vi.mock('@opentelemetry/sdk-node');
vi.mock('@opentelemetry/exporter-prometheus');
vi.mock('@opentelemetry/resources');
vi.mock('@opentelemetry/auto-instrumentations-node');

describe('initTelemetry signal flags', () => {
  beforeEach(async () => {
    if (isInitialized_()) await shutdown();
    vi.mocked(NodeSDK).mockReset();
    // Constructed with `new`: Vitest 4 requires a function, not an arrow.
    vi.mocked(NodeSDK).mockImplementation(function () {
      return {
        start: vi.fn(),
        shutdown: vi.fn().mockResolvedValue(undefined),
      } as never;
    });
    vi.mocked(PrometheusExporter).mockImplementation(function () {
      return {
        // The real exporter's startServer returns a promise; so must this.
        startServer: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
      } as never;
    });
    vi.mocked(resourceFromAttributes).mockReturnValue({} as never);
    vi.mocked(getNodeAutoInstrumentations).mockReturnValue([] as never);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process, 'on').mockImplementation(() => process as never);
  });

  afterEach(async () => {
    if (isInitialized_()) await shutdown();
    vi.restoreAllMocks();
  });

  const sdkOptions = () =>
    vi.mocked(NodeSDK).mock.calls[0][0] as Record<string, unknown>;

  it('registers no span processor when tracing is disabled', () => {
    initTelemetry({ serviceName: 'test' });
    expect(sdkOptions().spanProcessors).toEqual([]);
    expect(sdkOptions().instrumentations).toEqual([]);
  });

  it('registers its own OTLP span processor when tracing is enabled', () => {
    initTelemetry({ serviceName: 'test', enableTracing: true });
    // Never left to the SDK: from the environment it would export to the
    // OTLP default whatever endpoint was configured.
    expect(sdkOptions().spanProcessors).toEqual([
      expect.any(BatchSpanProcessor),
    ]);
    expect(getNodeAutoInstrumentations).toHaveBeenCalled();
  });

  it('honors the nested tracing option', () => {
    initTelemetry({ serviceName: 'test', tracing: { enabled: true } });
    expect(sdkOptions().spanProcessors).toHaveLength(1);
  });

  it('registers no metric reader and no log processor for a signal that is off', () => {
    initTelemetry({ serviceName: 'test', enableTracing: true });
    // Left unset, the SDK builds a periodic OTLP metric exporter and an OTLP
    // log exporter from the environment: metrics off still POSTed /v1/metrics.
    expect(sdkOptions().metricReaders).toEqual([]);
    expect(sdkOptions().logRecordProcessors).toEqual([]);
  });

  it('honors the nested metrics option', () => {
    initTelemetry({ serviceName: 'test', metrics: { enabled: true } });
    expect(PrometheusExporter).toHaveBeenCalled();
  });

  it('keeps tracing off when the nested option disables it', () => {
    initTelemetry({ serviceName: 'test', tracing: { enabled: false } });
    expect(sdkOptions().spanProcessors).toEqual([]);
  });
});
