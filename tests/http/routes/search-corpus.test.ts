/**
 * `GET /api/v1/search` searches published artifacts only, on every engine
 * this host can run (ADR-056; security review conditions 1 and 4).
 *
 * The owner of a draft — the caller with every role on it — searches a term
 * only that draft contains: no result, a total of 0, no snippet. Once it is
 * published, the same search finds it, so the absence is not vacuous. And the
 * corpus filter is the server's: a `published=false` parameter is refused.
 *
 * Engines: memory and JSON-file (BM25), SQLite (FTS5) on Node's built-in
 * engine behind the `better-sqlite3` API. PostgreSQL, MongoDB and
 * Elasticsearch do not run on this host; the registry suites cover them
 * against mocks.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { JSONFileBackend } from '../../../src/registry/backends/json-file.js';
import { MemoryBackend } from '../../../src/registry/backends/memory.js';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite.js';
import type { IBackend } from '../../../src/registry/interfaces.js';
import { RegistryManager } from '../../../src/registry/manager.js';
import { registerUser } from '../helpers/accounts.js';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } =
    await import('../../registry/backends/node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

interface Engine {
  readonly name: string;
  readonly open: () => Promise<{ backend: IBackend; cleanup: () => void }>;
}

const engines: readonly Engine[] = [
  {
    name: 'memory (BM25)',
    open: async () => ({ backend: new MemoryBackend(), cleanup: () => {} }),
  },
  {
    name: 'JSON file (BM25)',
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-http-search-'));
      return {
        backend: new JSONFileBackend({ filePath: join(dir, 'registry.json') }),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'SQLite (FTS5)',
    open: async () => ({
      backend: new SQLiteBackend({ filename: ':memory:' }),
      cleanup: () => {},
    }),
  },
];

describe.each(engines)('GET /api/v1/search on $name', ({ open }) => {
  let server: HTTPRegistryServer;
  let app: Express;
  let cleanup: () => void;
  let owner: string;

  beforeAll(async () => {
    const opened = await open();
    cleanup = opened.cleanup;
    const connected = await opened.backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    server = new HTTPRegistryServer({
      port: 0,
      registry: new RegistryManager({
        backend: opened.backend,
        principal: { id: 'http-test-base' },
      }),
    });
    app = server.getApp();
    owner = await registerUser(
      app,
      `searchowner${Math.random().toString(36).slice(2, 8)}`
    );
  });

  afterAll(async () => {
    await server.stop();
    cleanup();
  });

  it("finds nothing of the caller's own draft — no hit, total 0, no snippet — then finds it once published", async () => {
    const created = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${owner}`)
      .send({
        type: 'persona',
        metadata: {
          name: 'Zqxunique Draft',
          description: 'Holds the zqxunique term in its description too',
          version: '1.0.0',
          tags: ['zqxunique'],
        },
        source: 'persona Zqx { name: "zqxunique" }',
        published: false,
      });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const asOwner = await request(app)
      .get('/api/v1/search?q=zqxunique')
      .set('Authorization', `Bearer ${owner}`);
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.data.results).toEqual([]);
    expect(asOwner.body.data.total).toBe(0);
    expect(JSON.stringify(asOwner.body)).not.toContain('zqxunique</mark>');
    expect(JSON.stringify(asOwner.body)).not.toContain(id);

    const published = await request(app)
      .put(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ published: true });
    expect(published.status).toBe(200);

    const after = await request(app).get('/api/v1/search?q=zqxunique');
    expect(after.status).toBe(200);
    expect(after.body.data.total).toBe(1);
    expect(after.body.data.results[0].artifact.id).toBe(id);
    expect(JSON.stringify(after.body.data.results[0].highlights)).toContain(
      '<mark>'
    );
  });

  it.each(['published=false', 'readableBy=anyone', 'deleted=true'])(
    'refuses %s: the corpus filter is the server’s',
    async (parameter) => {
      const response = await request(app)
        .get(`/api/v1/search?q=zqxunique&${parameter}`)
        .set('Authorization', `Bearer ${owner}`);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  );

  it('answers a query with no word with 400 and the registry message', async () => {
    const response = await request(app).get('/api/v1/search?q=%21%21%21');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.detail).toContain('at least one word');
  });
});
