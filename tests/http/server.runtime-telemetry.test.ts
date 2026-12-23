/**
 * What an operator sees after real executions: the Prometheus scrape of a
 * server whose execution route ran a persona, a team and a workflow, and the
 * OTLP requests a collector received.
 *
 * Before: the scrape held only `target_info` (no `record*` had a caller), and
 * spans went to the OTLP default whatever endpoint was configured.
 */

import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
} from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import request from 'supertest';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  shutdown as shutdownTelemetry,
  telemetryTracesEndpoint,
} from '../../src/observability/telemetry.js';
import { executeFixture, executorToken } from './helpers/execute.js';

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) =>
    probe.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** An OTLP receiver: records the path and content type of every request. */
const received: string[] = [];
let collector: Server;
let metricsPort: number;
let server: HTTPRegistryServer;
let scrape = '';
const saved: Record<string, string | undefined> = {};
const ENV = [
  'TELEMETRY_ENABLED',
  'METRICS_ENABLED',
  'METRICS_PORT',
  'TRACING_ENABLED',
  'TRACING_ENDPOINT',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
];

beforeAll(async () => {
  collector = createHttpServer((req: IncomingMessage, res) => {
    received.push(`${req.method} ${req.url} ${req.headers['content-type']}`);
    req.resume();
    req.on('end', () => res.end());
  });
  await new Promise<void>((resolve) =>
    collector.listen(0, '127.0.0.1', () => resolve())
  );
  const otlp = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
  metricsPort = await freePort();

  for (const key of ENV) saved[key] = process.env[key];
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.METRICS_ENABLED = 'true';
  process.env.METRICS_PORT = String(metricsPort);
  process.env.TRACING_ENABLED = 'true';
  process.env.TRACING_ENDPOINT = `${otlp}/v1/traces`;
  // The default every unset signal used to fall back to: pointed at the
  // receiver too, so a leak of metrics or logs would be seen.
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = otlp;
  vi.spyOn(console, 'log').mockImplementation(() => {});

  const fixture = executeFixture({
    allow: { personas: ['Echo'], teams: ['Pair'], workflows: ['Flow'] },
  });
  server = new HTTPRegistryServer({ port: 0, execute: fixture.config });
  const app = server.getApp();
  const token = await executorToken(server, 'telemetryexec');
  const execute = (body: unknown) =>
    request(app)
      .post('/api/v1/execute')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  expect(
    (await execute({ kind: 'persona', target: 'Echo', input: 'a' })).status
  ).toBe(200);
  expect(
    (await execute({ kind: 'team', target: 'Pair', input: 'b' })).status
  ).toBe(200);
  expect(
    (await execute({ kind: 'workflow', target: 'Flow', input: 'c' })).status
  ).toBe(200);
  fixture.provider.behaviour = async () => {
    throw new Error('upstream unavailable');
  };
  expect(
    (await execute({ kind: 'persona', target: 'Echo', input: 'd' })).status
  ).toBe(502);

  scrape = await (
    await fetch(`http://127.0.0.1:${metricsPort}/metrics`)
  ).text();
  // Shutdown flushes the batch span processor to the receiver.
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

/** The value of one series of the scrape. */
function series(name: string, labels: Record<string, string>): number | null {
  for (const line of scrape.split('\n')) {
    if (!line.startsWith(`${name}{`)) continue;
    if (
      Object.entries(labels).every(([k, v]) => line.includes(`${k}="${v}"`))
    ) {
      return Number(line.slice(line.lastIndexOf(' ') + 1));
    }
  }
  return null;
}

describe('the scrape after real executions', () => {
  it('carries the persona, team, workflow and provider series with their values', () => {
    expect(series('pcl_persona_messages_total', { persona_id: 'Echo' })).toBe(
      3
    );
    expect(
      series('pcl_persona_tokens_used_total', { persona_id: 'Echo' })
    ).toBe(45);
    expect(
      series('pcl_team_merges_total', { team_id: 'Pair', merge_mode: 'chain' })
    ).toBe(1);
    expect(
      series('pcl_workflow_executions_total', {
        workflow_name: 'Flow',
        status: 'completed',
      })
    ).toBe(1);
    expect(
      series('pcl_workflow_steps_total', {
        workflow_name: 'Flow',
        step_name: 'Echo',
      })
    ).toBe(1);
    expect(series('pcl_provider_requests_total', { provider: 'mock' })).toBe(4);
    expect(
      series('pcl_provider_errors_total', {
        provider: 'mock',
        error_type: 'exception',
      })
    ).toBe(1);
  });

  it('leaves no persona, team or workflow active once the requests are over', () => {
    expect(series('pcl_active_personas', { persona_id: 'Echo' })).toBe(0);
    expect(series('pcl_active_teams', { team_id: 'Pair' })).toBe(0);
    expect(series('pcl_active_workflows', { workflow_name: 'Flow' })).toBe(0);
  });

  it('buckets durations in seconds', () => {
    expect(scrape).toContain(
      'pcl_persona_response_duration_seconds_bucket{persona_id="Echo"'
    );
    expect(scrape).toMatch(
      /pcl_persona_response_duration_seconds_bucket\{[^}]*le="0\.005"\}/
    );
    expect(scrape).not.toMatch(
      /pcl_persona_response_duration_seconds_bucket\{[^}]*le="10000"\}/
    );
  });
});

describe('the OTLP receiver', () => {
  it('received the spans, at the configured endpoint, as OTLP protobuf', () => {
    expect(received).toContain('POST /v1/traces application/x-protobuf');
  });

  it('received nothing else: no metrics, no logs', () => {
    expect(
      received.filter((line) => !line.startsWith('POST /v1/traces '))
    ).toEqual([]);
  });

  it('is what telemetry reported before it stopped', () => {
    // Read after shutdown: null, as tracing is off now.
    expect(telemetryTracesEndpoint()).toBeNull();
  });
});
