/**
 * Input validation and failure behaviour at the HTTP boundary
 *
 * The `source` field of an artifact or a version is PCL that something will
 * later parse, so this is the untrusted-input frontier of the whole package.
 * Each case asserts the status, the error code, the actionable part of the
 * message and — where it matters — the absence of internals in the body.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { memoryRegistry } from '../helpers/registry.js';

let app: Express;
let server: HTTPRegistryServer;
let token: string;
let artifactId: string;

const VALID_SOURCE = 'persona Fixture { name: "Fixture" }';

function validArtifact(name = 'Validation Fixture') {
  return {
    type: 'persona' as const,
    metadata: {
      name,
      description: 'Artifact used by the input validation suite',
      version: '1.0.0',
      tags: ['validation'],
    },
    source: VALID_SOURCE,
    published: false,
  };
}

function authedPost(path: string) {
  return request(app).post(path).set('Authorization', `Bearer ${token}`);
}

beforeAll(async () => {
  server = new HTTPRegistryServer({
    port: 0,
    registry: await memoryRegistry(),
  });
  app = server.getApp();

  const registered = await request(app).post('/api/v1/auth/register').send({
    username: 'validationuser',
    email: 'validationuser@example.com',
    password: 'SecurePass123',
  });
  expect(registered.status).toBe(201);
  token = registered.body.data.token;

  const created = await authedPost('/api/v1/artifacts').send(validArtifact());
  expect(created.status).toBe(201);
  artifactId = created.body.data.id;
});

afterAll(async () => {
  await server.stop();
});

describe('malformed and mistyped request bodies', () => {
  it('refuses syntactically invalid JSON without leaking the parser internals', async () => {
    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send('{"type": "persona",');

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toMatch(/at .*\.(ts|js):\d+/);
    expect(serialized).not.toContain('node_modules');
    expect(serialized).not.toContain('body-parser');
  });

  it('refuses a JSON array where an object is required', async () => {
    const response = await authedPost('/api/v1/artifacts').send([
      validArtifact(),
    ]);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a request with no body at all', async () => {
    const response = await authedPost('/api/v1/artifacts');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a body sent as text/plain rather than JSON', async () => {
    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify(validArtifact()));

    // The JSON parser does not claim text/plain, so the body never becomes an
    // object and validation refuses it. What must not happen is a 2xx.
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it('refuses a payload above the 10mb body limit, and does not store it', async () => {
    const response = await authedPost('/api/v1/artifacts')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({
          ...validArtifact('Oversized'),
          source: 'x'.repeat(11 * 1024 * 1024),
        })
      );

    expect([400, 413]).toContain(response.status);

    const listed = await request(app).get('/api/v1/artifacts?search=Oversized');
    expect(listed.body.data.artifacts).toHaveLength(0);
  });

  it('refuses a source above the 100KB schema bound with a field-level detail', async () => {
    const response = await authedPost('/api/v1/artifacts').send({
      ...validArtifact('Too Long Source'),
      source: 'x'.repeat(100001),
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    const details = response.body.error.details as {
      field: string;
      message: string;
    }[];
    expect(details.map((d) => d.field)).toContain('source');
    expect(details.find((d) => d.field === 'source')?.message).toContain(
      '100KB'
    );
  });
});

describe('required and unknown fields', () => {
  it.each([
    ['type', 'type'],
    ['metadata', 'metadata'],
    ['source', 'source'],
  ])('names %s when it is missing', async (_label, field) => {
    const body = validArtifact('Missing Field') as Record<string, unknown>;
    delete body[field];

    const response = await authedPost('/api/v1/artifacts').send(body);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    const details = response.body.error.details as { field: string }[];
    expect(details.some((d) => d.field.startsWith(field))).toBe(true);
  });

  it('names the nested path of a missing metadata field', async () => {
    const body = validArtifact('Missing Nested');
    delete (body.metadata as Record<string, unknown>).description;

    const response = await authedPost('/api/v1/artifacts').send(body);

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('metadata.description');
  });

  it('refuses a type outside the enumeration', async () => {
    const response = await authedPost('/api/v1/artifacts').send({
      ...validArtifact('Bad Type'),
      type: 'daemon',
    });

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('type');
  });

  it('drops an unknown top-level field instead of storing it', async () => {
    const response = await authedPost('/api/v1/artifacts').send({
      ...validArtifact('Unknown Field'),
      authorId: 'user_someone_else',
      stats: { downloads: 9999, stars: 9999, views: 9999 },
    });

    expect(response.status).toBe(201);
    // Mass assignment must not reach the stored record: the author is the
    // caller, and the counters start at zero.
    expect(response.body.data.authorId).not.toBe('user_someone_else');
    expect(response.body.data.stats).toEqual({
      downloads: 0,
      stars: 0,
      views: 0,
    });
  });

  it('refuses to let an update reassign ownership', async () => {
    const response = await request(app)
      .put(`/api/v1/artifacts/${artifactId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ authorId: 'user_someone_else', published: true });

    expect(response.status).toBe(200);
    expect(response.body.data.authorId).not.toBe('user_someone_else');
  });

  it('refuses a name carrying characters outside the allowed set', async () => {
    const response = await authedPost('/api/v1/artifacts').send({
      ...validArtifact(),
      metadata: {
        ...validArtifact().metadata,
        name: '<script>alert(1)</script>',
      },
    });

    expect(response.status).toBe(400);
    const details = response.body.error.details as {
      field: string;
      message: string;
    }[];
    expect(details.map((d) => d.field)).toContain('metadata.name');
    expect(details.find((d) => d.field === 'metadata.name')?.message).toContain(
      'can only contain'
    );
  });
});

describe('path and query parameters', () => {
  it('answers 404 for an artifact id that does not exist', async () => {
    const response = await request(app).get(
      '/api/v1/artifacts/artifact_does_not_exist'
    );

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ARTIFACT_NOT_FOUND');
    expect(response.body.error.message).toBe('Artifact not found');
  });

  it.each([
    ['dot-dot segments', '/api/v1/artifacts/..%2F..%2F..%2Fetc%2Fpasswd'],
    ['a null byte', '/api/v1/artifacts/artifact_1%00.pcl'],
    ['a windows path', '/api/v1/artifacts/C%3A%5CWindows%5Csystem32'],
    ['an absolute posix path', '/api/v1/artifacts/%2Fetc%2Fshadow'],
  ])('does not resolve %s as a filesystem path', async (_label, path) => {
    const response = await request(app).get(path);

    expect(response.status).toBeGreaterThanOrEqual(400);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('root:');
    expect(serialized).not.toContain('ENOENT');
    expect(serialized).not.toMatch(/[A-Za-z]:\\\\/);
  });

  it('refuses a limit above the documented maximum', async () => {
    const response = await request(app).get('/api/v1/artifacts?limit=1000');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('limit');
  });

  it.each(['0', '-1', 'abc', '', '1.5'])(
    'refuses limit=%s rather than coercing it',
    async (limit) => {
      const response = await request(app).get(
        `/api/v1/artifacts?limit=${limit}`
      );

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  );

  it('refuses a negative offset', async () => {
    const response = await request(app).get('/api/v1/artifacts?offset=-5');

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('offset');
  });

  it('refuses a sort key outside the enumeration', async () => {
    const response = await request(app).get(
      '/api/v1/artifacts?sort=source:asc'
    );

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('sort');
  });

  it('applies the documented default sort when none is given', async () => {
    // The schema declares createdAt:desc as the default. It is applied, so
    // paging is over a stable order rather than over map insertion order.
    const first = await authedPost('/api/v1/artifacts').send(
      validArtifact('Sort Order One')
    );
    const second = await authedPost('/api/v1/artifacts').send(
      validArtifact('Sort Order Two')
    );
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const listed = await request(app).get('/api/v1/artifacts?limit=100');
    expect(listed.status).toBe(200);

    const timestamps = (
      listed.body.data.artifacts as { createdAt: string }[]
    ).map((a) => Date.parse(a.createdAt));
    const descending = [...timestamps].sort((a, b) => b - a);
    expect(timestamps).toEqual(descending);
  });

  it('returns the same page twice for the same query', async () => {
    const one = await request(app).get('/api/v1/artifacts?limit=2&offset=0');
    const two = await request(app).get('/api/v1/artifacts?limit=2&offset=0');

    expect(
      (one.body.data.artifacts as { id: string }[]).map((a) => a.id)
    ).toEqual((two.body.data.artifacts as { id: string }[]).map((a) => a.id));
  });
});

describe('version input', () => {
  it('refuses a version string that is not semver, naming the field', async () => {
    const response = await authedPost(
      `/api/v1/artifacts/${artifactId}/versions`
    ).send({
      version: 'v1',
      source: VALID_SOURCE,
      published: true,
      metadata: { breaking: false, deprecated: false, changelog: 'x' },
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    const details = response.body.error.details as {
      field: string;
      message: string;
    }[];
    expect(details.map((d) => d.field)).toContain('version');
    expect(details.find((d) => d.field === 'version')?.message).toMatch(
      /semver/i
    );
  });

  it('refuses a duplicate version with 409 and does not overwrite the first', async () => {
    // Its own draft: no version of it is recorded yet.
    const fresh = await authedPost('/api/v1/artifacts').send(
      validArtifact('Duplicate Version Fixture')
    );
    expect(fresh.status).toBe(201);
    const artifactId = fresh.body.data.id as string;
    const body = {
      version: '1.0.0',
      source: VALID_SOURCE,
      published: true,
    };

    const created = await authedPost(
      `/api/v1/artifacts/${artifactId}/versions`
    ).send(body);
    expect(created.status).toBe(201);

    const duplicate = await authedPost(
      `/api/v1/artifacts/${artifactId}/versions`
    ).send({ ...body, source: 'persona Overwritten { name: "x" }' });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('VERSION_EXISTS');

    const stored = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions/1.0.0`
    );
    expect(stored.body.data.source).toBe(VALID_SOURCE);
  });

  it('refuses a version older than the latest, naming both versions', async () => {
    await authedPost(`/api/v1/artifacts/${artifactId}/versions`).send({
      version: '2.0.0',
      source: VALID_SOURCE,
      published: true,
    });

    const response = await authedPost(
      `/api/v1/artifacts/${artifactId}/versions`
    ).send({
      version: '1.5.0',
      source: VALID_SOURCE,
      published: true,
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_VERSION');
    expect(response.body.error.message).toContain('1.5.0');
    expect(response.body.error.message).toContain('2.0.0');
  });
});

describe('authentication input', () => {
  it.each([
    ['too short', 'Short1', 'at least 8 characters'],
    ['no uppercase', 'alllowercase123', 'uppercase'],
    ['no lowercase', 'ALLUPPERCASE123', 'uppercase'],
    ['no digit', 'NoNumbersHere', 'uppercase'],
  ])(
    'refuses a registration password that is %s',
    async (_label, password, fragment) => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          username: `pw${Math.abs(password.length)}user`,
          email: `pw${password.length}@example.com`,
          password,
        });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      const details = response.body.error.details as {
        field: string;
        message: string;
      }[];
      expect(details.map((d) => d.field)).toContain('password');
      expect(details.find((d) => d.field === 'password')?.message).toContain(
        fragment
      );
    }
  );

  it('never echoes the submitted password back', async () => {
    const response = await request(app).post('/api/v1/auth/register').send({
      username: 'echouser',
      email: 'echouser@example.com',
      password: 'short',
    });

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain('short');
  });

  it('gives the same refusal for an unknown user and a wrong password', async () => {
    const unknown = await request(app).post('/api/v1/auth/login').send({
      username: 'nobodyatall',
      password: 'SecurePass123',
    });
    const wrongPassword = await request(app).post('/api/v1/auth/login').send({
      username: 'validationuser',
      password: 'WrongPass123',
    });

    // User enumeration: the two cases must be indistinguishable.
    expect(unknown.status).toBe(wrongPassword.status);
    expect(unknown.body.error.code).toBe(wrongPassword.body.error.code);
    expect(unknown.body.error.message).toBe(wrongPassword.body.error.message);
    expect(unknown.body.error.message).toBe('Invalid username or password');
  });

  it('refuses a username outside the allowed character set', async () => {
    const response = await request(app).post('/api/v1/auth/register').send({
      username: 'bad user!',
      email: 'baduser@example.com',
      password: 'SecurePass123',
    });

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('username');
  });

  it('refuses a malformed email', async () => {
    const response = await request(app).post('/api/v1/auth/register').send({
      username: 'bademailuser',
      email: 'not-an-email',
      password: 'SecurePass123',
    });

    expect(response.status).toBe(400);
    const details = response.body.error.details as { field: string }[];
    expect(details.map((d) => d.field)).toContain('email');
  });

  it('refuses a refresh with a token that was never issued', async () => {
    const response = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: 'not.a.token' });

    expect(response.status).toBe(401);
    expect(response.body.success).toBe(false);
    expect(JSON.stringify(response.body)).not.toMatch(/at .*\.(ts|js):\d+/);
  });
});

describe('unmatched routes', () => {
  it('answers 404 NOT_FOUND naming the method and path', async () => {
    const response = await request(app).get('/api/v1/not-a-route');

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('NOT_FOUND');
    expect(response.body.error.message).toBe(
      'Route GET /api/v1/not-a-route not found'
    );
  });

  it('answers 404 for a method the route does not implement', async () => {
    const response = await request(app).patch(
      `/api/v1/artifacts/${artifactId}`
    );

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});
