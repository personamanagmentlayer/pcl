/**
 * Metrics served, when the port is free.
 *
 * The counterpart of `server.metrics-port.test.ts`: telemetry turned on
 * explicitly (it is off in tests by default), the real Prometheus exporter,
 * on a free port the system handed out. With telemetry off by default, this
 * is the test that keeps the success path exercised.
 */

import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  metricsExporterStatus,
  shutdown as shutdownTelemetry,
} from '../../src/observability/telemetry.js';

let port: number;
let server: HTTPRegistryServer | undefined;
const saved: Record<string, string | undefined> = {};
let log: ReturnType<typeof vi.spyOn>;

/** A port the system says is free now. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) =>
    probe.listen(0, '127.0.0.1', () => resolve())
  );
  const { port: chosen } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return chosen;
}

beforeAll(async () => {
  port = await freePort();
  for (const key of ['TELEMETRY_ENABLED', 'METRICS_ENABLED', 'METRICS_PORT']) {
    saved[key] = process.env[key];
  }
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.METRICS_ENABLED = 'true';
  process.env.METRICS_PORT = String(port);
  log = vi.spyOn(console, 'log').mockImplementation(() => {});

  server = new HTTPRegistryServer({ port: 0 });
  await server.start();
}, 30_000);

afterAll(async () => {
  await server?.stop();
  await shutdownTelemetry();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  log.mockRestore();
});

describe('a free metrics port', () => {
  it('serves Prometheus metrics on it, on loopback', async () => {
    expect(await metricsExporterStatus()).toEqual({
      state: 'listening',
      host: '127.0.0.1',
      port,
      endpoint: '/metrics',
    });

    const scrape = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(scrape.status).toBe(200);
    expect(scrape.headers.get('content-type')).toContain('text/plain');
  });

  it('says where, once it is true', () => {
    expect(
      log.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes(
          `Prometheus metrics available at http://127.0.0.1:${port}/metrics`
        )
      )
    ).toBe(true);
  });

  it('answers /api/v1/metrics with the exporter location', async () => {
    const response = await request(server!.getApp()).get('/api/v1/metrics');

    expect(response.status).toBe(200);
    expect(response.body.data.exporterUrl).toContain(`:${port}/metrics`);
  });
});
