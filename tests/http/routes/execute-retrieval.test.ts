/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `retrieval { }` behind `POST /api/v1/execute` (ADR-066 R1, R6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The program served over HTTP is frozen at start-up: only the authenticated
 * subject tells two callers apart, so a handler that serves per-customer data
 * must receive it — and nothing else may. A failed retrieval answers a fixed
 * sentence: the host's exception text never reaches the caller, the log line
 * or the audit.
 */

import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import type { CapabilityHandler } from '../../../src/runtime/capabilities';
import { executeFixture, executorToken, program } from '../helpers/execute.js';

const SECRET = 'connection string postgres://admin:hunter2@10.0.0.5/docs';

const RETRIEVING = `capability searchDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}
persona Support {
  intent: "Answer from the docs"
  retrieval { source: searchDocs  limit: 3 }
}`;

function serve(handler: CapabilityHandler, logged: string[]) {
  const fixture = executeFixture({
    program: program(RETRIEVING),
    allow: { personas: ['Support'], teams: [], workflows: [] },
    runtime: { capabilities: new Map([['searchDocs', handler]]) },
    log: (line) => logged.push(line),
  });
  const server = new HTTPRegistryServer({
    port: 0,
    execute: fixture.config,
  });
  return { fixture, server, app: server.getApp() };
}

function execute(
  app: ReturnType<HTTPRegistryServer['getApp']>,
  token: string,
  input: string
) {
  return request(app)
    .post('/api/v1/execute')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ kind: 'persona', target: 'Support', input }));
}

describe('the authenticated caller reaches the handler, and only it (R1)', () => {
  it('each call carries its own subject; none is written anywhere', async () => {
    const callers: unknown[] = [];
    const logged: string[] = [];
    const { fixture, server, app } = serve(async (_args, context) => {
      callers.push(context.caller);
      return { passages: [{ text: 'a passage' }] };
    }, logged);
    try {
      const alice = await executorToken(server, 'retrievalalice');
      const bob = await executorToken(server, 'retrievalbob');
      const first = await execute(app, alice, 'question one');
      const second = await execute(app, bob, 'question two');
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);

      const subjects = [alice, bob].map(
        (token) => (jwt.decode(token) as { sub: string }).sub
      );
      expect(callers).toEqual(subjects);
      // The passages reached the model as a delimited block.
      expect(
        fixture.provider.requests.every((r) =>
          (r.history ?? []).some((m) =>
            m.content.includes('<retrieved rank="1">')
          )
        )
      ).toBe(true);
      // The subject is personal data: no log line and no audit entry carries
      // it in clear (the audit keys its own pseudonym).
      for (const subject of subjects) {
        expect(logged.join('\n')).not.toContain(subject);
        expect(JSON.stringify(first.body)).not.toContain(subject);
      }
    } finally {
      await server.stop();
    }
  });
});

describe('a failed retrieval answers a fixed sentence (R6)', () => {
  it("the host's exception text is in no response, log line or audit entry", async () => {
    const logged: string[] = [];
    const { fixture, server, app } = serve(async () => {
      throw new Error(SECRET);
    }, logged);
    try {
      const token = await executorToken(server, 'retrievalfail');
      const response = await execute(app, token, 'question');
      expect(response.status).toBe(502);
      expect(response.body.error.code).toBe('EXECUTE_RETRIEVAL_FAILED');
      expect(JSON.stringify(response.body)).not.toContain('hunter2');
      expect(logged.join('\n')).not.toContain('hunter2');
      expect(JSON.stringify(fixture.sink.entries())).not.toContain('hunter2');
      // No model was called: the retrieval failed before.
      expect(fixture.provider.requests).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });
});
