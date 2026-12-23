/**
 * A telemetry configuration the server cannot honour refuses the start,
 * naming the setting — never a server that runs while its spans go somewhere
 * other than where the configuration says.
 */

import {
  HTTPRegistryServer,
  StartupRefusedError,
} from '../../src/http/server.js';
import {
  isInitialized_,
  shutdown as shutdownTelemetry,
} from '../../src/observability/telemetry.js';

const KEYS = [
  'TELEMETRY_ENABLED',
  'METRICS_ENABLED',
  'TRACING_ENABLED',
  'TRACING_ENDPOINT',
  'TRACING_SAMPLING_RATIO',
  'JAEGER_ENDPOINT',
  'OTEL_EXPORTER_JAEGER_ENDPOINT',
  'OTEL_EXPORTER_PROMETHEUS_PORT',
  'LOG_LEVEL',
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.METRICS_ENABLED = 'false';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  await shutdownTelemetry();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

async function refusal(): Promise<StartupRefusedError> {
  const server = new HTTPRegistryServer({ port: 0, host: '127.0.0.1' });
  try {
    await server.start();
  } catch (error) {
    return error as StartupRefusedError;
  } finally {
    await server.stop();
  }
  throw new Error('the server started');
}

describe('telemetry settings the server cannot honour', () => {
  it('refuses JAEGER_ENDPOINT, which nothing reads, and names the replacement', async () => {
    process.env.JAEGER_ENDPOINT = 'http://localhost:14268/api/traces';
    const error = await refusal();
    expect(error).toBeInstanceOf(StartupRefusedError);
    expect(error.message).toContain('JAEGER_ENDPOINT');
    const printed = vi
      .mocked(console.error)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(printed).toContain('TRACING_ENDPOINT');
  });

  it('refuses OTEL_EXPORTER_JAEGER_ENDPOINT, which nothing reads, and names the replacement', async () => {
    process.env.OTEL_EXPORTER_JAEGER_ENDPOINT =
      'http://localhost:14268/api/traces';
    const error = await refusal();
    expect(error).toBeInstanceOf(StartupRefusedError);
    expect(error.message).toContain('OTEL_EXPORTER_JAEGER_ENDPOINT');
    const printed = vi
      .mocked(console.error)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(printed).toContain('TRACING_ENDPOINT');
  });

  it('refuses OTEL_EXPORTER_PROMETHEUS_PORT, which nothing reads, and names the replacement', async () => {
    process.env.OTEL_EXPORTER_PROMETHEUS_PORT = '9090';
    const error = await refusal();
    expect(error).toBeInstanceOf(StartupRefusedError);
    expect(error.message).toContain('OTEL_EXPORTER_PROMETHEUS_PORT');
    const printed = vi
      .mocked(console.error)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(printed).toContain('METRICS_PORT');
  });

  it.each([
    ['TRACING_SAMPLING_RATIO', '1.5', 'samplingRatio'],
    ['TRACING_ENDPOINT', 'udp://jaeger:6831', 'http(s)'],
    ['LOG_LEVEL', 'verbose', 'log level'],
  ])('refuses %s=%s before telemetry starts', async (key, value, named) => {
    process.env.TRACING_ENABLED = 'true';
    process.env[key] = value;
    const error = await refusal();
    expect(error).toBeInstanceOf(StartupRefusedError);
    const printed = vi
      .mocked(console.error)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(printed).toContain(named);
    // Refused before anything was registered or exported.
    expect(isInitialized_()).toBe(false);
  });
});
