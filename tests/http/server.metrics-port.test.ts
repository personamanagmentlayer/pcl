/**
 * Two PCL servers on one machine: the second one's metrics port is taken.
 *
 * Telemetry is process-wide and off in tests by default
 * (`tests/setup/telemetry-off.ts`); this file turns it on, with the real
 * Prometheus exporter, a port the system handed out, and a listener already
 * holding that port — what a second `pcl serve http` on the same machine
 * meets. It used to print "Prometheus metrics available at …" and point at
 * the other process. The server must stay up, without metrics, and say so:
 * metrics are optional in this design (on by default, `METRICS_ENABLED=false`
 * turns them off), so a taken port is not a reason to refuse the start.
 */

import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  metricsExporterStatus,
  shutdown as shutdownTelemetry,
} from '../../src/observability/telemetry.js';

let holder: Server;
let port: number;
let server: HTTPRegistryServer | undefined;
const saved: Record<string, string | undefined> = {};
const warnings: string[] = [];
let warn: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  // Another process's metrics listener, on a port the OS chose.
  holder = createServer();
  await new Promise<void>((resolve) =>
    holder.listen(0, '127.0.0.1', () => resolve())
  );
  port = (holder.address() as AddressInfo).port;

  for (const key of ['TELEMETRY_ENABLED', 'METRICS_ENABLED', 'METRICS_PORT']) {
    saved[key] = process.env[key];
  }
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.METRICS_ENABLED = 'true';
  process.env.METRICS_PORT = String(port);

  warn = vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args.map(String).join(' '));
  });
  log = vi.spyOn(console, 'log').mockImplementation(() => {});

  server = new HTTPRegistryServer({ port: 0 });
  await server.start();
}, 30_000);

afterAll(async () => {
  await server?.stop();
  await shutdownTelemetry();
  await new Promise<void>((resolve) => holder.close(() => resolve()));
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  warn.mockRestore();
  log.mockRestore();
});

describe('a metrics port already in use', () => {
  it('leaves the HTTP server up and serving', async () => {
    const response = await request(server!.getApp()).get('/health');

    expect(response.status).toBe(200);
    expect(server!.getAddress()).not.toBeNull();
  });

  it('reports the exporter unavailable, with the port and the code', async () => {
    expect(await metricsExporterStatus()).toMatchObject({
      state: 'unavailable',
      host: '127.0.0.1',
      port,
      code: 'EADDRINUSE',
    });
  });

  it('logs one structured event naming the port and METRICS_PORT', () => {
    const structured = warnings
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(structured).toHaveLength(1);
    expect(structured[0]).toMatchObject({
      event: 'telemetry.metrics.unavailable',
      port,
      code: 'EADDRINUSE',
    });
    expect(String(structured[0].fix)).toContain('METRICS_PORT');
  });

  it('warns next to the banner that the server runs without metrics', () => {
    expect(
      warnings.some(
        (line) =>
          line.startsWith('⚠ Metrics unavailable') &&
          line.includes(`127.0.0.1:${port}`) &&
          line.includes('runs without metrics')
      )
    ).toBe(true);
  });

  it('never claims the metrics are available', () => {
    expect(
      log.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('Prometheus metrics available at')
      )
    ).toBe(false);
  });

  it('answers /api/v1/metrics with 503 METRICS_UNAVAILABLE, not a URL owned by another process', async () => {
    const response = await request(server!.getApp()).get('/api/v1/metrics');

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('METRICS_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain(String(port));
  });
});
