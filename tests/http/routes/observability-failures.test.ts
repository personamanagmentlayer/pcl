/**
 * Failure paths of the observability routes
 *
 * Every handler in metrics, health, profiler, costs and SLO ends in a catch
 * that answers 500 with its own code. Those branches were never exercised, so
 * this suite makes each underlying collaborator throw and asserts the status,
 * the code, and that nothing of the exception reaches the client.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import type { CostTrackerRegistry } from '../../../src/runtime/providers/cost-tracker.js';
import { operatorToken } from '../helpers/accounts.js';

// Hoisted with the mocks below, which use them: the server is imported
// statically, so its module graph — and these factories — load at collection,
// not inside `beforeAll` under the hook's time budget.
const { throwing, SECRET_IN_MESSAGE } = vi.hoisted(() => ({
  throwing: (message: string) => () => {
    throw new Error(message);
  },
  SECRET_IN_MESSAGE:
    'ENOENT open C:\\Projets\\pcl\\secrets\\token.key password=hunter2',
}));

vi.mock('../../../src/observability/telemetry.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../src/observability/telemetry.js')
    >();
  return {
    ...actual,
    getPrometheusExporter: vi.fn(() => null),
  };
});

vi.mock('../../../src/observability/health.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../src/observability/health.js')
    >();
  return {
    ...actual,
    getHealthAggregator: vi.fn(() => ({
      isAlive: vi.fn().mockRejectedValue(new Error(SECRET_IN_MESSAGE)),
      isReady: vi.fn().mockRejectedValue(new Error(SECRET_IN_MESSAGE)),
      checkAll: vi.fn().mockRejectedValue(new Error(SECRET_IN_MESSAGE)),
      checkComponent: vi.fn().mockRejectedValue(new Error(SECRET_IN_MESSAGE)),
      getComponents: throwing(SECRET_IN_MESSAGE),
    })),
  };
});

vi.mock('../../../src/observability/profiler.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../src/observability/profiler.js')
    >();
  return {
    ...actual,
    getProfiler: vi.fn(() => ({
      startCPUProfiling: throwing(SECRET_IN_MESSAGE),
      stopCPUProfiling: throwing(SECRET_IN_MESSAGE),
      getMemorySnapshot: throwing(SECRET_IN_MESSAGE),
      getRuntimeStats: vi.fn().mockRejectedValue(new Error(SECRET_IN_MESSAGE)),
      getMarks: throwing(SECRET_IN_MESSAGE),
      clearMarks: throwing(SECRET_IN_MESSAGE),
    })),
  };
});

vi.mock('../../../src/observability/slo.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/observability/slo.js')>();
  return {
    ...actual,
    getSLORegistry: vi.fn(() => ({
      getAllStatuses: throwing(SECRET_IN_MESSAGE),
      isHealthy: throwing(SECRET_IN_MESSAGE),
      get: throwing(SECRET_IN_MESSAGE),
      register: throwing(SECRET_IN_MESSAGE),
      unregister: throwing(SECRET_IN_MESSAGE),
    })),
  };
});

let app: Express;
let server: HTTPRegistryServer | undefined;
let token: string;
let costRegistry: {
  getStats: () => never;
  exportCSV: () => never;
  exportJSON: () => never;
  reset: () => never;
  getProviderCost: () => never;
  getModelCost: () => never;
};

// The server is imported statically (`vi.mock` is hoisted above it, so the
// mocks still apply): imported inside this hook, the module graph loaded under
// the hook's time budget, which is what made the sibling OpenAPI suite time out
// under full-suite load.
beforeAll(async () => {
  costRegistry = {
    getStats: throwing(SECRET_IN_MESSAGE),
    exportCSV: throwing(SECRET_IN_MESSAGE),
    exportJSON: throwing(SECRET_IN_MESSAGE),
    reset: throwing(SECRET_IN_MESSAGE),
    getProviderCost: throwing(SECRET_IN_MESSAGE),
    getModelCost: throwing(SECRET_IN_MESSAGE),
  } as unknown as typeof costRegistry;

  // A throwing stand-in, typed as the real registry: the route only needs the
  // shape, and what is under test is what it does when the collaborator fails.
  server = new HTTPRegistryServer({
    port: 0,
    costRegistry: costRegistry as unknown as CostTrackerRegistry,
  });
  app = server.getApp();

  token = await operatorToken(server, 'obsfailuser');
});

afterAll(async () => {
  // Safe when the hook above failed before assigning.
  await server?.stop();
});

function authed(method: 'get' | 'post' | 'delete', path: string) {
  return request(app)[method](path).set('Authorization', `Bearer ${token}`);
}

function expectNoInternals(body: unknown): void {
  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain('hunter2');
  expect(serialized).not.toContain('token.key');
  expect(serialized).not.toContain('C:\\\\Projets');
  expect(serialized).not.toContain('ENOENT');
  expect(serialized).not.toMatch(/at .*\.(ts|js):\d+/);
}

describe('metrics when no exporter is initialized', () => {
  it('answers 503 METRICS_NOT_ENABLED with a remedy, not an exception', async () => {
    const response = await authed('get', '/api/v1/metrics');

    expect(response.status).toBe(503);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('METRICS_NOT_ENABLED');
    expect(response.body.error.message).toContain('Enable telemetry');
    expectNoInternals(response.body);
  });
});

describe('health routes when the aggregator throws', () => {
  it.each([
    ['get', '/api/v1/health/liveness'],
    ['get', '/api/v1/health/readiness'],
    ['get', '/api/v1/health/status'],
    ['get', '/api/v1/health/components'],
    ['get', '/api/v1/health/components/db'],
  ] as const)('%s %s answers 500 HEALTH_CHECK_ERROR', async (method, path) => {
    // The probes are anonymous; the detailed views take the operator token.
    // Sending it to all five changes nothing for the probes.
    const response = await authed(method, path);

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('HEALTH_CHECK_ERROR');
    expectNoInternals(response.body);
  });
});

describe('profiler routes when the profiler throws', () => {
  it.each([
    ['post', '/api/v1/profiler/start'],
    ['get', '/api/v1/profiler/memory'],
    ['get', '/api/v1/profiler/stats'],
    ['get', '/api/v1/profiler/marks'],
    ['delete', '/api/v1/profiler/marks'],
  ] as const)('%s %s answers 500 PROFILER_ERROR', async (method, path) => {
    const response = await authed(method, path);

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('PROFILER_ERROR');
    expectNoInternals(response.body);
  });

  it('does not leave the profiler marked as running after a failed start', async () => {
    const failedStart = await authed('post', '/api/v1/profiler/start');
    expect(failedStart.status).toBe(500);

    // If the flag had been set before the failure, this would be
    // PROFILER_ALREADY_RUNNING instead of a fresh 500.
    const secondAttempt = await authed('post', '/api/v1/profiler/start');
    expect(secondAttempt.status).toBe(500);
    expect(secondAttempt.body.error.code).toBe('PROFILER_ERROR');
  });

  it('answers 400 PROFILER_NOT_RUNNING for a stop before any start', async () => {
    const response = await authed('post', '/api/v1/profiler/stop');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('PROFILER_NOT_RUNNING');
  });
});

describe('cost routes when the registry throws', () => {
  it.each([
    ['get', '/api/v1/costs'],
    ['get', '/api/v1/costs/providers'],
    ['get', '/api/v1/costs/models'],
    ['get', '/api/v1/costs/export'],
    ['get', '/api/v1/costs/export?format=csv'],
    ['post', '/api/v1/costs/reset'],
    ['get', '/api/v1/costs/providers/anthropic'],
    ['get', '/api/v1/costs/models/some-model'],
  ] as const)('%s %s answers 500 COST_TRACKING_ERROR', async (method, path) => {
    const response = await authed(method, path);

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('COST_TRACKING_ERROR');
    expectNoInternals(response.body);
  });
});

describe('SLO routes when the registry throws', () => {
  it.each([
    ['get', '/api/v1/slo'],
    ['get', '/api/v1/slo/anything'],
    ['delete', '/api/v1/slo/anything'],
  ] as const)('%s %s answers 500 SLO_ERROR', async (method, path) => {
    const response = await authed(method, path);

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('SLO_ERROR');
    expectNoInternals(response.body);
  });

  it('answers 500 SLO_ERROR when registration throws past validation', async () => {
    const response = await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'x', target: 0.99, windowSeconds: 60 });

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('SLO_ERROR');
    expectNoInternals(response.body);
  });

  it('answers 500 SLO_ERROR when a record lookup throws past validation', async () => {
    const response = await request(app)
      .post('/api/v1/slo/anything/record')
      .set('Authorization', `Bearer ${token}`)
      .send({ success: true });

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('SLO_ERROR');
    expectNoInternals(response.body);
  });

  it('still validates the body before reaching the throwing registry', async () => {
    const response = await request(app)
      .post('/api/v1/slo/anything/record')
      .set('Authorization', `Bearer ${token}`)
      .send({ success: 'yes' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });
});
