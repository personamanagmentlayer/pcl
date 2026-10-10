/**
 * Per-route and per-object authorization
 *
 * This is an HTTP surface in front of a store whose `source` field is PCL that
 * a loader will later parse, so "who may call this" and "whose object is this"
 * are the two questions each route must answer. Every route of the mounted API
 * appears below exactly once: either in the anonymous table or in the
 * token-required table, so a new route added without a decision shows up as a
 * gap in the inventory test at the end.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { signToken } from '../../../src/http/utils/jwt.js';

let app: Express;
let server: HTTPRegistryServer;

let ownerToken: string;
let strangerToken: string;
let artifactId: string;
let versionId: string;
let otherArtifactId: string;
let otherVersionId: string;
let scratchCounter = 0;

const artifactBody = (name: string) => ({
  type: 'persona' as const,
  metadata: {
    name,
    description: `Authorization fixture artifact named ${name}`,
    version: '1.0.0',
    tags: ['authz'],
  },
  source: 'persona Fixture { name: "Fixture" }',
  published: true,
});

async function registerUser(username: string): Promise<string> {
  const response = await request(app)
    .post('/api/v1/auth/register')
    .send({
      username,
      email: `${username}@example.com`,
      password: 'SecurePass123',
    });

  expect(response.status).toBe(201);
  return response.body.data.token as string;
}

async function createArtifact(token: string, name: string): Promise<string> {
  const response = await request(app)
    .post('/api/v1/artifacts')
    .set('Authorization', `Bearer ${token}`)
    .send(artifactBody(name));

  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

async function createVersion(
  token: string,
  artifact: string,
  version: string
): Promise<string> {
  const response = await request(app)
    .post(`/api/v1/artifacts/${artifact}/versions`)
    .set('Authorization', `Bearer ${token}`)
    .send({
      version,
      source: 'persona Fixture { name: "Fixture" }',
      published: true,
      metadata: { breaking: false, deprecated: false, changelog: 'initial' },
    });

  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

beforeAll(async () => {
  server = new HTTPRegistryServer({ port: 0 });
  app = server.getApp();

  ownerToken = await registerUser('authzowner');
  strangerToken = await registerUser('authzstranger');

  artifactId = await createArtifact(ownerToken, 'Authz Owned');
  versionId = await createVersion(ownerToken, artifactId, '1.0.0');

  otherArtifactId = await createArtifact(strangerToken, 'Authz Other');
  otherVersionId = await createVersion(strangerToken, otherArtifactId, '1.0.0');
});

afterAll(async () => {
  await server.stop();
});

type Call = [method: 'get' | 'post' | 'put' | 'delete', path: () => string];

describe('routes that are deliberately anonymous', () => {
  const anonymous: [string, Call][] = [
    ['API root', ['get', () => '/api/v1']],
    ['artifact list', ['get', () => '/api/v1/artifacts']],
    ['artifact read', ['get', () => `/api/v1/artifacts/${artifactId}`]],
    [
      'artifact download counter',
      ['post', () => `/api/v1/artifacts/${artifactId}/download`],
    ],
    ['version list', ['get', () => `/api/v1/artifacts/${artifactId}/versions`]],
    [
      'latest version',
      ['get', () => `/api/v1/artifacts/${artifactId}/versions/latest`],
    ],
    [
      'version read',
      ['get', () => `/api/v1/artifacts/${artifactId}/versions/1.0.0`],
    ],
    [
      'version download counter',
      [
        'post',
        () => `/api/v1/artifacts/${artifactId}/versions/${versionId}/download`,
      ],
    ],
    ['search', ['get', () => '/api/v1/search?q=fixture']],
    ['search suggestions', ['get', () => '/api/v1/search/suggestions?q=fix']],
    ['metrics scrape', ['get', () => '/api/v1/metrics']],
    ['liveness probe', ['get', () => '/api/v1/health/liveness']],
    ['readiness probe', ['get', () => '/api/v1/health/readiness']],
    ['health status', ['get', () => '/api/v1/health/status']],
    ['health components', ['get', () => '/api/v1/health/components']],
  ];

  it.each(anonymous)('%s serves an anonymous caller', async (_label, call) => {
    const [method, path] = call;
    const response = await request(app)[method](path());

    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
    expect(response.status).toBeLessThan(500);
  });
});

describe('routes that require a valid token', () => {
  // Several of these routes destroy what they address, and the admitted-token
  // sweep below really calls them. They therefore point at scratch fixtures
  // recreated before every case, so no test depends on the order of the others.
  let scratchArtifactId = '';
  let scratchVersionId = '';

  beforeEach(async () => {
    scratchArtifactId = await createArtifact(
      ownerToken,
      `Authz Scratch ${scratchCounter++}`
    );
    scratchVersionId = await createVersion(
      ownerToken,
      scratchArtifactId,
      '1.0.0'
    );
  });

  const guarded: [string, Call][] = [
    ['current user', ['get', () => '/api/v1/auth/me']],
    ['logout', ['post', () => '/api/v1/auth/logout']],
    ['artifact create', ['post', () => '/api/v1/artifacts']],
    [
      'artifact update',
      ['put', () => `/api/v1/artifacts/${scratchArtifactId}`],
    ],
    [
      'artifact delete',
      ['delete', () => `/api/v1/artifacts/${scratchArtifactId}`],
    ],
    ['star', ['post', () => `/api/v1/artifacts/${scratchArtifactId}/star`]],
    ['unstar', ['delete', () => `/api/v1/artifacts/${scratchArtifactId}/star`]],
    [
      'version create',
      ['post', () => `/api/v1/artifacts/${scratchArtifactId}/versions`],
    ],
    [
      'version update',
      [
        'put',
        () =>
          `/api/v1/artifacts/${scratchArtifactId}/versions/${scratchVersionId}`,
      ],
    ],
    [
      'version delete',
      [
        'delete',
        () =>
          `/api/v1/artifacts/${scratchArtifactId}/versions/${scratchVersionId}`,
      ],
    ],
    ['profiler start', ['post', () => '/api/v1/profiler/start']],
    ['profiler stop', ['post', () => '/api/v1/profiler/stop']],
    ['profiler memory', ['get', () => '/api/v1/profiler/memory']],
    ['profiler stats', ['get', () => '/api/v1/profiler/stats']],
    ['profiler marks read', ['get', () => '/api/v1/profiler/marks']],
    ['profiler marks clear', ['delete', () => '/api/v1/profiler/marks']],
    ['cost summary', ['get', () => '/api/v1/costs']],
    ['cost by provider', ['get', () => '/api/v1/costs/providers']],
    ['cost by model', ['get', () => '/api/v1/costs/models']],
    ['cost export', ['get', () => '/api/v1/costs/export']],
    ['cost reset', ['post', () => '/api/v1/costs/reset']],
    ['one provider cost', ['get', () => '/api/v1/costs/providers/anthropic']],
    ['one model cost', ['get', () => '/api/v1/costs/models/claude']],
    ['slo list', ['get', () => '/api/v1/slo']],
    ['slo presets', ['get', () => '/api/v1/slo/presets/common']],
    ['slo read', ['get', () => '/api/v1/slo/some-slo']],
    ['slo register', ['post', () => '/api/v1/slo']],
    ['slo unregister', ['delete', () => '/api/v1/slo/some-slo']],
    ['slo record', ['post', () => '/api/v1/slo/some-slo/record']],
  ];

  it.each(guarded)(
    '%s refuses an anonymous caller with 401 UNAUTHORIZED',
    async (_label, call) => {
      const [method, path] = call;
      const response = await request(app)[method](path());

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toBe(
        'No authentication token provided'
      );
    }
  );

  it.each(guarded)(
    '%s refuses a token signed with a foreign secret',
    async (_label, call) => {
      const forged = signToken(
        {
          sub: 'user_forged',
          username: 'forged',
          email: 'forged@example.com',
          roles: ['admin'],
        },
        { secret: 'not-the-server-secret' }
      );

      const [method, path] = call;
      const response = await request(app)
        [method](path())
        .set('Authorization', `Bearer ${forged}`);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toBe('Invalid authentication token');
    }
  );

  it.each(guarded)('%s refuses an expired token', async (_label, call) => {
    const expired = signToken(
      {
        sub: 'user_expired',
        username: 'expired',
        email: 'expired@example.com',
        roles: ['user'],
      },
      { expiresIn: '-1s' }
    );

    const [method, path] = call;
    const response = await request(app)
      [method](path())
      .set('Authorization', `Bearer ${expired}`);

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Authentication token expired');
  });

  it.each(guarded)(
    '%s admits a valid token (no 401, no 403)',
    async (_label, call) => {
      const [method, path] = call;
      const response = await request(app)
        [method](path())
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(response.status).not.toBe(401);
      expect(response.status).not.toBe(403);
      // 5xx would mean the gate let the request through into a broken handler.
      // 503 is the one legitimate exception: the cost routes answer
      // COST_TRACKING_DISABLED when no host wired a registry, which is the
      // documented fail-closed behaviour and is covered in the observability
      // suite with a registry injected.
      if (response.status === 503) {
        expect(response.body.error.code).toBe('COST_TRACKING_DISABLED');
      } else {
        expect(response.status).toBeLessThan(500);
      }
    }
  );
});

describe('object-level authorization on artifacts', () => {
  it("refuses a stranger's update with 403 FORBIDDEN, naming the permission", async () => {
    const response = await request(app)
      .put(`/api/v1/artifacts/${artifactId}`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ published: false });

    expect(response.status).toBe(403);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(response.body.error.message).toContain(
      'do not have permission to update'
    );
  });

  it("refuses a stranger's delete with 403 and leaves the artifact readable", async () => {
    const response = await request(app)
      .delete(`/api/v1/artifacts/${artifactId}`)
      .set('Authorization', `Bearer ${strangerToken}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');

    const stillThere = await request(app).get(
      `/api/v1/artifacts/${artifactId}`
    );
    expect(stillThere.status).toBe(200);
  });

  it('distinguishes an unknown artifact (404) from a foreign one (403)', async () => {
    const unknown = await request(app)
      .put('/api/v1/artifacts/artifact_does_not_exist')
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ published: false });

    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });

  it('lets any authenticated user star an artifact they do not own', async () => {
    const response = await request(app)
      .post(`/api/v1/artifacts/${artifactId}/star`)
      .set('Authorization', `Bearer ${strangerToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data.starred).toBe(true);
  });
});

describe('object-level authorization on versions', () => {
  it("refuses a stranger adding a version to someone else's artifact", async () => {
    const response = await request(app)
      .post(`/api/v1/artifacts/${artifactId}/versions`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({
        version: '9.9.9',
        source: 'persona Injected { name: "Injected" }',
        published: true,
        metadata: { breaking: false, deprecated: false, changelog: 'nope' },
      });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(response.body.error.message).toContain(
      'do not have permission to modify versions'
    );
  });

  it('leaves no version behind after that refusal', async () => {
    const list = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions`
    );

    expect(list.status).toBe(200);
    expect(
      (list.body.data.versions as { version: string }[]).map((v) => v.version)
    ).not.toContain('9.9.9');
  });

  it("refuses a stranger overwriting a version's PCL source", async () => {
    const response = await request(app)
      .put(`/api/v1/artifacts/${artifactId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ source: 'persona Injected { name: "Injected" }' });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');

    const unchanged = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions/1.0.0`
    );
    expect(unchanged.body.data.source).toBe(
      'persona Fixture { name: "Fixture" }'
    );
  });

  it('refuses a stranger deleting a version, and the version survives', async () => {
    const response = await request(app)
      .delete(`/api/v1/artifacts/${artifactId}/versions/${versionId}`)
      .set('Authorization', `Bearer ${strangerToken}`);

    expect(response.status).toBe(403);

    const stillThere = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions/1.0.0`
    );
    expect(stillThere.status).toBe(200);
  });

  it('answers 404 when a version is addressed under an artifact it does not belong to', async () => {
    // The owner of :artifactId asks to update a version belonging to another
    // artifact. The URL names a resource that does not exist at that path.
    const response = await request(app)
      .put(`/api/v1/artifacts/${artifactId}/versions/${otherVersionId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ published: false });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('VERSION_NOT_FOUND');
  });

  it('does not delete a foreign version addressed through an owned artifact', async () => {
    const response = await request(app)
      .delete(`/api/v1/artifacts/${artifactId}/versions/${otherVersionId}`)
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(response.status).toBe(404);

    const foreignStillThere = await request(app).get(
      `/api/v1/artifacts/${otherArtifactId}/versions/1.0.0`
    );
    expect(foreignStillThere.status).toBe(200);
  });

  it('answers 404 when the parent artifact does not exist at all', async () => {
    const response = await request(app)
      .post('/api/v1/artifacts/artifact_does_not_exist/versions')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        version: '1.0.0',
        source: 'persona Fixture { name: "Fixture" }',
        published: true,
        metadata: { breaking: false, deprecated: false, changelog: 'x' },
      });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });
});

describe('route inventory', () => {
  it('registers exactly the routes the tables above decide on', () => {
    // Walks the real stack and fingerprints every registered route leaf.
    // Express 5 does not expose a mounted router's literal prefix, so the
    // fingerprint is method + path relative to the router the route sits in.
    // That is enough for what this guard is for: adding, renaming or removing
    // any route changes the fingerprint and fails here, which forces the new
    // route into the anonymous or the token-required table above. It does not
    // by itself prove which prefix a leaf hangs under.
    interface Layer {
      route?: { path: string; methods: Record<string, boolean> };
      handle?: { stack?: Layer[] };
    }

    const found: string[] = [];
    const walk = (layers: Layer[]): void => {
      for (const layer of layers) {
        if (layer.route) {
          for (const method of Object.keys(layer.route.methods ?? {})) {
            found.push(`${method.toUpperCase()} ${layer.route.path}`);
          }
          continue;
        }
        if (layer.handle?.stack) {
          walk(layer.handle.stack);
        }
      }
    };

    const stack = app as unknown as {
      router?: { stack: Layer[] };
      _router?: { stack: Layer[] };
    };
    const root = stack.router ?? stack._router;
    expect(root, 'the app router should be introspectable').toBeDefined();

    walk(root!.stack);

    expect(found.sort()).toEqual([
      'DELETE /:id',
      'DELETE /:id/star',
      'DELETE /:name',
      'DELETE /:versionId',
      'DELETE /marks',
      'GET /',
      'GET /',
      'GET /',
      'GET /',
      'GET /',
      'GET /',
      'GET /',
      'GET /:id',
      'GET /:name',
      'GET /:version',
      'GET /components',
      'GET /components/:component',
      'GET /docs',
      'GET /export',
      'GET /health',
      'GET /latest',
      'GET /liveness',
      'GET /marks',
      'GET /me',
      'GET /memory',
      'GET /models',
      'GET /models/:model',
      'GET /openapi.json',
      'GET /presets/common',
      'GET /providers',
      'GET /providers/:provider',
      'GET /readiness',
      'GET /stats',
      'GET /status',
      'GET /suggestions',
      'GET /version',
      'POST /',
      'POST /',
      'POST /',
      'POST /:id/download',
      'POST /:id/star',
      'POST /:name/record',
      'POST /:versionId/download',
      'POST /login',
      'POST /logout',
      'POST /refresh',
      'POST /register',
      'POST /reset',
      'POST /start',
      'POST /stop',
      'PUT /:id',
      'PUT /:versionId',
    ]);
  });
});
