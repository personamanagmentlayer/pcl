/**
 * An artifact's files over HTTP (ADR-067 D12): accepted at creation, at an
 * update and with a new version; read with the artifact or the version that
 * carries them, under its access list (ADR-059) — a stranger reads none of
 * a draft's files, an anonymous caller reads a published artifact's — never
 * in a list, and refused (400) by the registry's one rule, naming the file,
 * never its text.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { registerUser } from '../helpers/accounts.js';
import { memoryRegistry } from '../helpers/registry.js';

let app: Express;
let server: HTTPRegistryServer;
let owner: string;
let stranger: string;

const TABLE = '{"format":"pcl.table.v1","kind":"route"}\n';
const FILES = [
  { path: 'policies/route.json', text: TABLE },
  { path: 'a.json', text: '{"x":1}\n' },
];

let counter = 0;
const body = (overrides: Record<string, unknown> = {}) => ({
  type: 'persona' as const,
  metadata: {
    name: `Files fixture ${++counter}`,
    description: 'An artifact that carries files',
    version: '1.0.0',
    tags: ['files'],
  },
  source: 'persona Router { intent: "route" }',
  published: true,
  ...overrides,
});

async function created(
  token: string,
  overrides: Record<string, unknown> = {}
): Promise<string> {
  const response = await request(app)
    .post('/api/v1/artifacts')
    .set('Authorization', `Bearer ${token}`)
    .send(body(overrides));
  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

beforeAll(async () => {
  server = new HTTPRegistryServer({
    port: 0,
    registry: await memoryRegistry(),
  });
  app = server.getApp();
  owner = await registerUser(app, 'filesowner');
  stranger = await registerUser(app, 'filesstranger');
});

afterAll(async () => {
  await server.stop();
});

describe('creating and reading an artifact with files', () => {
  it('stores the files, answers them, and gives them to any reader of a published artifact', async () => {
    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${owner}`)
      .send(body({ files: FILES }));
    expect(response.status).toBe(201);
    expect(response.body.data.files).toEqual(FILES);
    const id = response.body.data.id as string;

    const anonymous = await request(app).get(`/api/v1/artifacts/${id}`);
    expect(anonymous.status).toBe(200);
    expect(anonymous.body.data.files).toEqual(FILES);

    // Recorded with 1.0.0, the version created published.
    const version = await request(app).get(
      `/api/v1/artifacts/${id}/versions/1.0.0`
    );
    expect(version.status).toBe(200);
    expect(version.body.data.files).toEqual(FILES);
  });

  it('answers an artifact without files without the field', async () => {
    const id = await created(owner);
    const read = await request(app).get(`/api/v1/artifacts/${id}`);
    expect(read.status).toBe(200);
    expect('files' in read.body.data).toBe(false);
  });

  it('leaves files out of lists: a client reads the artifact to receive them', async () => {
    const id = await created(owner, { files: FILES });
    const listed = await request(app).get('/api/v1/artifacts?limit=100');
    expect(listed.status).toBe(200);
    const entry = listed.body.data.artifacts.find(
      (artifact: { id: string }) => artifact.id === id
    );
    expect(entry).toBeDefined();
    expect('files' in entry).toBe(false);

    const versions = await request(app).get(`/api/v1/artifacts/${id}/versions`);
    expect(versions.status).toBe(200);
    expect('files' in versions.body.data.versions[0]).toBe(false);
  });
});

describe('the access list decides who reads a file', () => {
  it('hides a draft’s files from a stranger and from an anonymous caller (404)', async () => {
    const id = await created(owner, { files: FILES, published: false });

    const mine = await request(app)
      .get(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${owner}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.files).toEqual(FILES);

    for (const caller of [stranger, undefined]) {
      const call = request(app).get(`/api/v1/artifacts/${id}`);
      const answered = await (caller === undefined
        ? call
        : call.set('Authorization', `Bearer ${caller}`));
      expect(answered.status).toBe(404);
      expect(JSON.stringify(answered.body)).not.toContain('pcl.table.v1');
    }
  });

  it('refuses a stranger’s update of another owner’s files (403), and changes nothing', async () => {
    const id = await created(owner, { files: FILES });
    const refused = await request(app)
      .put(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${stranger}`)
      .send({ files: null });
    expect(refused.status).toBe(403);
    const read = await request(app).get(`/api/v1/artifacts/${id}`);
    expect(read.body.data.files).toEqual(FILES);
  });
});

describe('changing the files', () => {
  it('replaces a draft’s files on update, and removes them with null', async () => {
    const id = await created(owner, { files: FILES, published: false });
    const replaced = await request(app)
      .put(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ files: [FILES[1]] });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.files).toEqual([FILES[1]]);

    const removed = await request(app)
      .put(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ files: null });
    expect(removed.status).toBe(200);
    expect('files' in removed.body.data).toBe(false);
  });

  it('refuses to change the files of a published version (400)', async () => {
    const id = await created(owner, { files: FILES });
    const refused = await request(app)
      .put(`/api/v1/artifacts/${id}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ files: [FILES[1]] });
    expect(refused.status).toBe(400);
    const version = await request(app).get(
      `/api/v1/artifacts/${id}/versions/1.0.0`
    );
    expect(version.body.data.files).toEqual(FILES);
  });

  it('records a new version with exactly the files sent with it', async () => {
    const id = await created(owner, { files: FILES });
    const withFiles = await request(app)
      .post(`/api/v1/artifacts/${id}/versions`)
      .set('Authorization', `Bearer ${owner}`)
      .send({
        version: '1.1.0',
        source: 'persona Router { intent: "route v2" }',
        files: [FILES[0]],
        published: true,
      });
    expect(withFiles.status).toBe(201);
    expect(withFiles.body.data.files).toEqual([FILES[0]]);

    const without = await request(app)
      .post(`/api/v1/artifacts/${id}/versions`)
      .set('Authorization', `Bearer ${owner}`)
      .send({
        version: '1.2.0',
        source: 'persona Router { intent: "route v3" }',
        published: true,
      });
    expect(without.status).toBe(201);
    expect('files' in without.body.data).toBe(false);

    // Each version keeps its own.
    const first = await request(app).get(
      `/api/v1/artifacts/${id}/versions/1.0.0`
    );
    expect(first.body.data.files).toEqual(FILES);
    const second = await request(app).get(
      `/api/v1/artifacts/${id}/versions/1.1.0`
    );
    expect(second.body.data.files).toEqual([FILES[0]]);
  });
});

describe('refusals', () => {
  it.each([
    ['an empty list', []],
    ['a path with ..', [{ path: '../x.json', text: '{}' }]],
    ['an extra field', [{ path: 'x.json', text: '{}', mode: 1 }]],
    [
      'seventeen files',
      Array.from({ length: 17 }, (_, i) => ({
        path: `t${i}.json`,
        text: '{}',
      })),
    ],
    [
      'a duplicate',
      [
        { path: 'x.json', text: '{}' },
        { path: 'X.json', text: '{}' },
      ],
    ],
    [
      'a file above 256 KiB',
      [{ path: 'x.json', text: 'x'.repeat(256 * 1024 + 1) }],
    ],
  ])('refuses %s at creation (400), storing nothing', async (_label, files) => {
    const name = `Refused ${++counter}`;
    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${owner}`)
      .send({ ...body(), metadata: { ...body().metadata, name }, files });
    expect(response.status).toBe(400);
    const listed = await request(app)
      .get('/api/v1/artifacts?limit=100')
      .set('Authorization', `Bearer ${owner}`);
    expect(
      listed.body.data.artifacts.some(
        (artifact: { metadata: { name: string } }) =>
          artifact.metadata.name === name
      )
    ).toBe(false);
  });

  it('names the refused file, never its text', async () => {
    const secret = 'sk-ant-must-not-come-back';
    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${owner}`)
      .send(
        body({
          files: [
            { path: 'leak.json', text: `${secret}${String.fromCharCode(7)}` },
          ],
        })
      );
    expect(response.status).toBe(400);
    const said = JSON.stringify(response.body);
    expect(said).toContain('leak.json');
    expect(said).not.toContain(secret);
  });

  it('refuses invalid files with a new version (400)', async () => {
    const id = await created(owner);
    const response = await request(app)
      .post(`/api/v1/artifacts/${id}/versions`)
      .set('Authorization', `Bearer ${owner}`)
      .send({
        version: '2.0.0',
        source: 'persona Router { intent: "v2" }',
        files: [{ path: '/abs.json', text: '{}' }],
        published: true,
      });
    expect(response.status).toBe(400);
  });
});
