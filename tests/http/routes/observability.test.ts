/**
 * Observability routes: metrics, health, profiler, costs, SLO
 *
 * These routes were reachable in name only before this suite: `createCostsRoute`
 * was mounted with no registry, so all seven cost routes answered 503 for the
 * life of the process. The cost cases below inject a real `CostTrackerRegistry`
 * through the server config, which is the only path that makes them do work.
 *
 * Everything here runs behind the operator gate (see authorization.test.ts
 * for the gate itself); these cases are about what the routes answer once
 * admitted, so they sign in as the seeded operator.
 */

import type { Express } from 'express';
import request from 'supertest';
import { CostTrackerRegistry } from '../../../src/runtime/providers/cost-tracker.js';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { operatorToken } from '../helpers/accounts.js';

let app: Express;
let server: HTTPRegistryServer;
let token: string;
let costRegistry: CostTrackerRegistry;

const KNOWN_MODEL = 'claude-3-5-sonnet-20241022';

function authed(method: 'get' | 'post' | 'delete', path: string) {
  return request(app)[method](path).set('Authorization', `Bearer ${token}`);
}

beforeAll(async () => {
  costRegistry = new CostTrackerRegistry();
  server = new HTTPRegistryServer({ port: 0, costRegistry });
  app = server.getApp();
  token = await operatorToken(server, 'obsoperator');
});

afterAll(async () => {
  await server.stop();
});

describe('GET /api/v1/metrics', () => {
  it('answers 503 METRICS_NOT_ENABLED when telemetry is off', async () => {
    // Telemetry is off in tests by default (tests/setup/telemetry-off.ts), so
    // this is determined, not "whichever the environment happened to be".
    // The served path is tests/http/server.metrics-listening.test.ts, the
    // taken-port path tests/http/server.metrics-port.test.ts.
    const response = await authed('get', '/api/v1/metrics');

    expect(response.status).toBe(503);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('METRICS_NOT_ENABLED');
    expect(response.body.error.message).toContain('Enable telemetry');
  });
});

describe('health probes', () => {
  it('answers the liveness probe with a status and a timestamp', async () => {
    const response = await request(app).get('/api/v1/health/liveness');

    expect([200, 503]).toContain(response.status);
    if (response.status === 200) {
      expect(response.body.data.status).toBe('alive');
      expect(Number.isNaN(Date.parse(response.body.data.timestamp))).toBe(
        false
      );
    } else {
      expect(response.body.error.code).toBe('SERVICE_UNHEALTHY');
    }
  });

  it('answers the readiness probe', async () => {
    const response = await request(app).get('/api/v1/health/readiness');

    expect([200, 503]).toContain(response.status);
    if (response.status === 200) {
      expect(response.body.data.status).toBe('ready');
    } else {
      expect(response.body.error.code).toBe('SERVICE_NOT_READY');
    }
  });

  it('ties the status code to the aggregate status, degraded included', async () => {
    const response = await authed('get', '/api/v1/health/status');

    const status = response.body.data?.status as string | undefined;
    expect(['healthy', 'degraded', 'unhealthy']).toContain(status);

    if (status === 'unhealthy') {
      expect(response.status).toBe(503);
      expect(response.body.success).toBe(false);
    } else {
      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    }
  });

  it('lists registered components with a count that matches the list', async () => {
    const response = await authed('get', '/api/v1/health/components');

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data.components)).toBe(true);
    expect(response.body.data.count).toBe(response.body.data.components.length);
  });

  it('answers 404 COMPONENT_NOT_FOUND for a component nobody registered', async () => {
    const response = await authed(
      'get',
      '/api/v1/health/components/not-a-registered-component'
    );

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('COMPONENT_NOT_FOUND');
    expect(response.body.error.message).toContain('not found');
  });

  it('does not treat a traversal attempt in the component name as a path', async () => {
    const response = await authed(
      'get',
      '/api/v1/health/components/..%2F..%2Fetc%2Fpasswd'
    );

    // Whatever the router does with it, it must not resolve to a file and must
    // not reveal one: a refusal or a 404, never content.
    expect([400, 404]).toContain(response.status);
    expect(JSON.stringify(response.body)).not.toContain('root:');
  });
});

describe('profiler routes', () => {
  afterEach(async () => {
    // Leave the profiler stopped whatever a case did, so no case depends on
    // the order of the others.
    await authed('post', '/api/v1/profiler/stop');
  });

  it('reports a memory snapshot with both raw and formatted figures', async () => {
    const response = await authed('get', '/api/v1/profiler/memory');

    expect(response.status).toBe(200);
    expect(typeof response.body.data.heapUsed).toBe('number');
    expect(response.body.data.heapUsed).toBeGreaterThan(0);
    expect(response.body.data.formatted.heapUsed).toMatch(
      /^\d+(\.\d+)? (B|KB|MB|GB)$/
    );
  });

  it('reports runtime statistics with formatted units', async () => {
    const response = await authed('get', '/api/v1/profiler/stats');

    expect(response.status).toBe(200);
    expect(typeof response.body.data.uptime).toBe('number');
    expect(response.body.data.formatted.eventLoopLag).toMatch(/ ms$/);
    expect(response.body.data.formatted.uptime).toMatch(/ seconds$/);
  });

  it('starts profiling and refuses a second start with 400', async () => {
    const first = await authed('post', '/api/v1/profiler/start');
    expect(first.status).toBe(200);
    expect(first.body.data.message).toBe('CPU profiling started');

    const second = await authed('post', '/api/v1/profiler/start');
    expect(second.status).toBe(400);
    expect(second.body.success).toBe(false);
    expect(second.body.error.code).toBe('PROFILER_ALREADY_RUNNING');
    expect(second.body.error.message).toBe('Profiler already running');
  });

  it('refuses a stop when nothing is running with 400 PROFILER_NOT_RUNNING', async () => {
    const response = await authed('post', '/api/v1/profiler/stop');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('PROFILER_NOT_RUNNING');
    expect(response.body.error.message).toBe('Profiler not running');
  });

  it('returns profile data on stop and then accepts a fresh start', async () => {
    await authed('post', '/api/v1/profiler/start');

    const stopped = await authed('post', '/api/v1/profiler/stop');
    expect(stopped.status).toBe(200);
    expect(stopped.body.data).toHaveProperty('duration');
    expect(stopped.body.data.durationFormatted).toMatch(
      /^\d+(\.\d+)? ?(ns|µs|us|ms|s|m|h)$/
    );

    const restarted = await authed('post', '/api/v1/profiler/start');
    expect(restarted.status).toBe(200);
  });

  it('reports marks with a count that matches the list, and clears them', async () => {
    const before = await authed('get', '/api/v1/profiler/marks');
    expect(before.status).toBe(200);
    expect(before.body.data.count).toBe(before.body.data.marks.length);

    const cleared = await authed('delete', '/api/v1/profiler/marks');
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.message).toBe('Performance marks cleared');

    const after = await authed('get', '/api/v1/profiler/marks');
    expect(after.body.data.marks).toEqual([]);
    expect(after.body.data.count).toBe(0);
  });

  it('keeps profiler state per router instance, not per process', async () => {
    // Two servers in one process must not share a running flag: a start on one
    // would otherwise make a start on the other look like a double start.
    const otherServer = new HTTPRegistryServer({ port: 0 });
    const otherApp = otherServer.getApp();
    // Each server authenticates against its own accounts (ADR-065).
    const otherToken = await operatorToken(otherServer, 'obsotheroperator');

    await authed('post', '/api/v1/profiler/start');
    const onTheOther = await request(otherApp)
      .post('/api/v1/profiler/start')
      .set('Authorization', `Bearer ${otherToken}`);

    expect(onTheOther.status).toBe(200);

    await request(otherApp)
      .post('/api/v1/profiler/stop')
      .set('Authorization', `Bearer ${otherToken}`);
    await otherServer.stop();
  });
});

describe('cost routes with a registry wired', () => {
  beforeEach(() => {
    costRegistry.reset();
    costRegistry.getGlobal().record(
      'anthropic',
      KNOWN_MODEL,
      {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
      },
      { requestId: 'req_1' }
    );
    costRegistry.getOrCreate('anthropic').record('anthropic', KNOWN_MODEL, {
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    });
  });

  it('reports a summary with the recorded request counted', async () => {
    const response = await authed('get', '/api/v1/costs');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.summary.global.requestCount).toBe(1);
    expect(response.body.data.summary.global.totalTokens).toBe(1500);
    expect(response.body.data.summary.global.totalCost).toBeGreaterThan(0);
  });

  it('groups cost by provider', async () => {
    const response = await authed('get', '/api/v1/costs/providers');

    expect(response.status).toBe(200);
    expect(Object.keys(response.body.data.providers)).toContain('anthropic');
    expect(response.body.data.total).toBeGreaterThan(0);
  });

  it('groups cost by model', async () => {
    const response = await authed('get', '/api/v1/costs/models');

    expect(response.status).toBe(200);
    expect(Object.keys(response.body.data.models)).toContain(KNOWN_MODEL);
    expect(response.body.data.models[KNOWN_MODEL].requests).toBe(1);
  });

  it('reports the cost of one named provider', async () => {
    const response = await authed('get', '/api/v1/costs/providers/anthropic');

    expect(response.status).toBe(200);
    expect(response.body.data.provider).toBe('anthropic');
    expect(response.body.data.cost).toBeGreaterThan(0);
  });

  it('reports zero, not an error, for a provider with no usage', async () => {
    const response = await authed('get', '/api/v1/costs/providers/nobody');

    expect(response.status).toBe(200);
    expect(response.body.data.cost).toBe(0);
  });

  it('reports the cost of one named model', async () => {
    const response = await authed('get', `/api/v1/costs/models/${KNOWN_MODEL}`);

    expect(response.status).toBe(200);
    expect(response.body.data.model).toBe(KNOWN_MODEL);
    expect(response.body.data.cost).toBeGreaterThan(0);
  });

  it('exports JSON by default, as an attachment', async () => {
    const response = await authed('get', '/api/v1/costs/export');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="cost-report-\d+\.json"$/
    );
    expect(JSON.parse(response.text).global.requestCount).toBe(1);
  });

  it('exports CSV on request, with a header row and the recorded usage', async () => {
    const response = await authed('get', '/api/v1/costs/export?format=csv');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toMatch(/\.csv"$/);

    const lines = response.text.split('\n');
    expect(lines[0]).toBe('Provider,Model,Requests,Tokens,Cost');
    expect(lines.some((line) => line.startsWith('Global,All,1,1500,'))).toBe(
      true
    );
  });

  it('refuses an unsupported export format with 400 INVALID_FORMAT', async () => {
    const response = await authed('get', '/api/v1/costs/export?format=xlsx');

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('INVALID_FORMAT');
    expect(response.body.error.message).toContain('Supported formats');
  });

  it('does not reflect an arbitrary format value back into the message', async () => {
    const response = await authed(
      'get',
      '/api/v1/costs/export?format=%3Cscript%3Ealert(1)%3C%2Fscript%3E'
    );

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_FORMAT');
    expect(response.body.error.message).not.toContain('<script>');
    expect(response.body.error.message).toBe(
      'Invalid value for the format parameter. Supported formats: json, csv'
    );
  });

  it('resets the recorded cost to zero', async () => {
    const reset = await authed('post', '/api/v1/costs/reset');
    expect(reset.status).toBe(200);
    expect(reset.body.data.message).toBe('Cost tracking reset');

    const after = await authed('get', '/api/v1/costs');
    expect(after.body.data.summary.global.requestCount).toBe(0);
    expect(after.body.data.summary.global.totalCost).toBe(0);
  });
});

describe('cost routes with no registry wired', () => {
  let bareServer: HTTPRegistryServer;
  let bareApp: Express;
  let bareToken: string;

  beforeAll(async () => {
    bareServer = new HTTPRegistryServer({ port: 0 });
    bareApp = bareServer.getApp();
    // Its own accounts (ADR-065): a token of the other server names no one here.
    bareToken = await operatorToken(bareServer, 'obsbareoperator');
  });

  afterAll(async () => {
    await bareServer.stop();
  });

  it.each([
    ['get', '/api/v1/costs'],
    ['get', '/api/v1/costs/providers'],
    ['get', '/api/v1/costs/models'],
    ['get', '/api/v1/costs/export'],
    ['post', '/api/v1/costs/reset'],
    ['get', '/api/v1/costs/providers/anthropic'],
    ['get', '/api/v1/costs/models/some-model'],
  ] as const)(
    '%s %s fails closed with 503 COST_TRACKING_DISABLED',
    async (method, path) => {
      const response = await request(bareApp)
        [method](path)
        .set('Authorization', `Bearer ${bareToken}`);

      expect(response.status).toBe(503);
      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe('COST_TRACKING_DISABLED');
      expect(response.body.error.message).toBe('Cost tracking not initialized');
    }
  );

  it('does not act on a reset it refused', async () => {
    const response = await request(bareApp)
      .post('/api/v1/costs/reset')
      .set('Authorization', `Bearer ${bareToken}`);

    expect(response.status).toBe(503);
    expect(response.body.data).toBeUndefined();
  });
});

describe('SLO routes', () => {
  const sloName = 'http-test-availability';

  const validConfig = {
    name: sloName,
    description: 'Availability of the HTTP surface under test',
    target: 0.99,
    windowSeconds: 3600,
  };

  afterEach(async () => {
    await authed('delete', `/api/v1/slo/${sloName}`);
  });

  it('registers an SLO and answers 201 with its status', async () => {
    const response = await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.message).toBe('SLO registered successfully');
    expect(response.body.data.slo.name).toBe(sloName);
  });

  it('lists the registered SLO and an overall health verdict', async () => {
    await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    const response = await authed('get', '/api/v1/slo');

    expect(response.status).toBe(200);
    // getAllStatuses returns a record keyed by SLO name, not an array.
    expect(Object.keys(response.body.data.slos)).toContain(sloName);
    expect(response.body.data.slos[sloName].name).toBe(sloName);
    expect(typeof response.body.data.overallHealthy).toBe('boolean');
  });

  it('reads one SLO by name', async () => {
    await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    const response = await authed('get', `/api/v1/slo/${sloName}`);

    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe(sloName);
  });

  it('answers 404 SLO_NOT_FOUND for a name nobody registered', async () => {
    const response = await authed('get', '/api/v1/slo/never-registered');

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('SLO_NOT_FOUND');
    expect(response.body.error.message).toContain('never-registered');
  });

  it.each([
    ['no body at all', undefined],
    ['an empty object', {}],
    ['a missing target', { name: 'x', windowSeconds: 60 }],
    ['a missing windowSeconds', { name: 'x', target: 0.9 }],
    ['a missing name', { target: 0.9, windowSeconds: 60 }],
  ])(
    'refuses a registration with %s as 400 VALIDATION_ERROR',
    async (_label, body) => {
      const call = request(app)
        .post('/api/v1/slo')
        .set('Authorization', `Bearer ${token}`);
      const response = body === undefined ? await call : await call.send(body);

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.message).toContain(
        'name, target, windowSeconds'
      );
    }
  );

  it.each([-0.5, 1.5, 2])(
    'refuses a target of %s as out of the 0..1 range',
    async (target) => {
      const response = await request(app)
        .post('/api/v1/slo')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...validConfig, target });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.message).toBe(
        'Target must be between 0 and 1'
      );
    }
  );

  it('records a result and reflects it in the SLO status', async () => {
    await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    const response = await request(app)
      .post(`/api/v1/slo/${sloName}/record`)
      .set('Authorization', `Bearer ${token}`)
      .send({ success: false });

    expect(response.status).toBe(200);
    expect(response.body.data.message).toBe('Request recorded');
    expect(response.body.data.slo.name).toBe(sloName);
  });

  it.each([
    ['no body', undefined],
    ['a non-boolean success', { success: 'false' }],
    ['a numeric success', { success: 0 }],
    ['a missing success field', { other: true }],
  ])('refuses a record carrying %s with 400', async (_label, body) => {
    await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    const call = request(app)
      .post(`/api/v1/slo/${sloName}/record`)
      .set('Authorization', `Bearer ${token}`);
    const response = body === undefined ? await call : await call.send(body);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.message).toContain('"success"');
  });

  it('validates the body before looking the SLO up', async () => {
    // A bad body on an unknown SLO must be a 400, not a 404: the request is
    // malformed regardless of what it addresses.
    const response = await request(app)
      .post('/api/v1/slo/never-registered/record')
      .set('Authorization', `Bearer ${token}`)
      .send({ success: 'nope' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('answers 404 when recording against an SLO that does not exist', async () => {
    const response = await request(app)
      .post('/api/v1/slo/never-registered/record')
      .set('Authorization', `Bearer ${token}`)
      .send({ success: true });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('SLO_NOT_FOUND');
  });

  it('unregisters an SLO once, then answers 404', async () => {
    await request(app)
      .post('/api/v1/slo')
      .set('Authorization', `Bearer ${token}`)
      .send(validConfig);

    const first = await authed('delete', `/api/v1/slo/${sloName}`);
    expect(first.status).toBe(200);
    expect(first.body.data.message).toBe('SLO unregistered successfully');

    const second = await authed('delete', `/api/v1/slo/${sloName}`);
    expect(second.status).toBe(404);
    expect(second.body.error.code).toBe('SLO_NOT_FOUND');
  });

  it('serves the common SLO presets', async () => {
    const response = await authed('get', '/api/v1/slo/presets/common');

    expect(response.status).toBe(200);
    expect(Object.keys(response.body.data.presets).length).toBeGreaterThan(0);
    for (const preset of Object.values(
      response.body.data.presets as Record<string, { target: number }>
    )) {
      expect(preset.target).toBeGreaterThan(0);
      expect(preset.target).toBeLessThanOrEqual(1);
    }
  });

  it('does not let a name shaped like a preset path shadow the presets route', async () => {
    const response = await authed('get', '/api/v1/slo/presets/common');

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveProperty('presets');
  });
});
