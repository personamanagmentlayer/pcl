/**
 * Tracing on, metrics off: strictly no metric leaves the process.
 *
 * Measured before the fix: with `METRICS_ENABLED=false` the SDK, handed no
 * metric reader, built a periodic OTLP exporter from the environment and
 * POSTed `/v1/metrics` to localhost:4318 regardless.
 */

import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  metricsExporterStatus,
  shutdown as shutdownTelemetry,
} from '../../src/observability/telemetry.js';
import { executeFixture, executorToken } from './helpers/execute.js';

const received: string[] = [];
let collector: Server;
let server: HTTPRegistryServer;
const saved: Record<string, string | undefined> = {};
const ENV = [
  'TELEMETRY_ENABLED',
  'METRICS_ENABLED',
  'TRACING_ENABLED',
  'TRACING_ENDPOINT',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_METRIC_EXPORT_INTERVAL',
];

beforeAll(async () => {
  collector = createHttpServer((req: IncomingMessage, res) => {
    received.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => res.end());
  });
  await new Promise<void>((resolve) =>
    collector.listen(0, '127.0.0.1', () => resolve())
  );
  const otlp = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;

  for (const key of ENV) saved[key] = process.env[key];
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.METRICS_ENABLED = 'false';
  process.env.TRACING_ENABLED = 'true';
  process.env.TRACING_ENDPOINT = `${otlp}/v1/traces`;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = otlp;
  // A leaking periodic reader would export within the test's lifetime.
  process.env.OTEL_METRIC_EXPORT_INTERVAL = '200';
  vi.spyOn(console, 'log').mockImplementation(() => {});

  const fixture = executeFixture();
  server = new HTTPRegistryServer({ port: 0, execute: fixture.config });
  const app = server.getApp();
  const token = await executorToken(server, 'metricsoffexec');
  const answered = await request(app)
    .post('/api/v1/execute')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    // A workflow: its run and steps are spans (`traceWorkflows`).
    .send(JSON.stringify({ kind: 'workflow', target: 'Flow', input: 'a' }));
  expect(answered.status).toBe(200);

  // Several export intervals of a reader that should not exist.
  await new Promise((resolve) => setTimeout(resolve, 800));
  await shutdownTelemetry();
}, 60_000);

afterAll(async () => {
  await server?.stop();
  await new Promise<void>((resolve) => collector.close(() => resolve()));
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

describe('metrics off, tracing on', () => {
  it('sends spans', () => {
    expect(received).toContain('POST /v1/traces');
  });

  it('sends no metric and no log record', () => {
    expect(received.filter((line) => line !== 'POST /v1/traces')).toEqual([]);
  });

  it('opens no metrics listener', async () => {
    expect(await metricsExporterStatus()).toEqual({ state: 'off' });
  });
});
