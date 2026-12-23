/**
 * `GET /api/v1/costs` reads what `POST /api/v1/execute` spent.
 *
 * Each request runs on a runtime of its own (ADR-049 B12), and every one of
 * them records on the one `CostTrackerRegistry` the operator's route reads: a
 * cumulative total of counters and names, never a prompt or an output, so
 * sharing it across callers carries nothing of one caller to another.
 */

import request from 'supertest';
import {
  HTTPRegistryServer,
  StartupRefusedError,
} from '../../../src/http/server.js';
import { CostTrackerRegistry } from '../../../src/runtime/providers/cost-tracker';
import { operatorToken } from '../helpers/accounts.js';
import { executeFixture, executorToken } from '../helpers/execute.js';

const SECRET = 'CALLER-INPUT-THAT-MUST-NOT-LEAK';

describe('the costs route reads what the execution route spent', () => {
  it('totals every execution, across requests and callers, with no content in it', async () => {
    const costRegistry = new CostTrackerRegistry();
    const fixture = executeFixture();
    const server = new HTTPRegistryServer({
      port: 0,
      execute: {
        ...fixture.config,
        runtime: { ...fixture.config.runtime, costRegistry },
      },
    });
    const app = server.getApp();
    try {
      const operator = await operatorToken(server, 'costsoperator');
      const before = await request(app)
        .get('/api/v1/costs')
        .set('Authorization', `Bearer ${operator}`);
      expect(before.status).toBe(200);
      expect(before.body.data.summary.global.requestCount).toBe(0);

      const first = await executorToken(server, 'costsexecutor1');
      const second = await executorToken(server, 'costsexecutor2');
      for (const [token, body] of [
        [first, { kind: 'persona', target: 'Echo', input: SECRET }],
        [second, { kind: 'persona', target: 'Echo', input: 'other caller' }],
        [first, { kind: 'workflow', target: 'Flow', input: 'step' }],
        // The same request twice, from two callers: each runs on a runtime
        // of its own, whose cache starts empty (B12), so both are calls.
        [first, { kind: 'persona', target: 'Cached', input: 'same' }],
        [second, { kind: 'persona', target: 'Cached', input: 'same' }],
      ] as const) {
        const answer = await request(app)
          .post('/api/v1/execute')
          .set('Authorization', `Bearer ${token}`)
          .send(body);
        expect(answer.status).toBe(200);
      }
      expect(fixture.provider.requests).toHaveLength(5);

      const after = await request(app)
        .get('/api/v1/costs')
        .set('Authorization', `Bearer ${operator}`);
      expect(after.status).toBe(200);
      const global = after.body.data.summary.global;
      expect(global.requestCount).toBe(5);
      // SpyProvider reports 10 + 5 tokens per call.
      expect(global.totalTokens).toBe(75);
      expect(global.byPersona).toMatchObject({
        Echo: { requests: 3 },
        Cached: { requests: 2 },
      });
      expect(JSON.stringify(after.body)).not.toContain(SECRET);

      const csv = await request(app)
        .get('/api/v1/costs/export?format=csv')
        .set('Authorization', `Bearer ${operator}`);
      expect(csv.status).toBe(200);
      expect(csv.text).toContain('Global,All,5,75,');
      expect(csv.text).not.toContain(SECRET);

      // Still the operator's alone: an executor reads no total.
      const denied = await request(app)
        .get('/api/v1/costs')
        .set('Authorization', `Bearer ${first}`);
      expect(denied.status).toBe(403);
    } finally {
      await server.stop();
    }
  });

  it('refuses to start with a costs registry different from the one the route records on', async () => {
    const fixture = executeFixture();
    const server = new HTTPRegistryServer({
      port: 0,
      costRegistry: new CostTrackerRegistry(),
      execute: {
        ...fixture.config,
        runtime: {
          ...fixture.config.runtime,
          costRegistry: new CostTrackerRegistry(),
        },
      },
    });
    const printed: string[] = [];
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation((line: unknown) => printed.push(String(line)));
    try {
      await expect(server.start()).rejects.toBeInstanceOf(StartupRefusedError);
      expect(printed.join('\n')).toContain(
        'is a different registry from the one the execution route records on'
      );
    } finally {
      error.mockRestore();
      await server.stop();
    }
  });
});
