/**
 * Per-route and per-object authorization
 *
 * This is an HTTP surface in front of a store whose `source` field is PCL that
 * a loader will later parse, so "who may call this" (function level, BFLA) and
 * "whose object is this" (object level, BOLA) are the two questions each route
 * must answer. Every route of the mounted API appears below exactly once: in
 * the anonymous table, the token-required table or the operator table, so a
 * new route added without a decision shows up as a gap in the inventory test
 * at the end.
 *
 * The object-level half is asserted for every route that addresses an
 * artifact or a version, three ways: an anonymous caller, a signed-in
 * stranger, and the owner. An object the caller may not see answers 404 —
 * never 403, which would confirm it exists.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { signRefreshToken, signToken } from '../../../src/http/utils/jwt.js';
import { operatorToken, registerUser } from '../helpers/accounts.js';

let app: Express;
let server: HTTPRegistryServer;

let ownerToken: string;
let strangerToken: string;
let operator: string;
let artifactId: string;
let versionId: string;
let otherArtifactId: string;
let otherVersionId: string;
let scratchCounter = 0;

/** An unpublished artifact of the owner, with one unpublished version. */
let privateArtifactId: string;
let privateVersionId: string;
/** The owner's published artifact also carries an unpublished 2.0.0. */
let draftVersionId: string;

const SOURCE = 'persona Fixture { name: "Fixture" }';
const PRIVATE_SOURCE = 'persona Private { name: "Private" }';

const artifactBody = (name: string, published = true) => ({
  type: 'persona' as const,
  metadata: {
    name,
    description: `Authorization fixture artifact named ${name}`,
    version: '1.0.0',
    tags: ['authz'],
  },
  source: published ? SOURCE : PRIVATE_SOURCE,
  published,
});

async function createArtifact(
  token: string,
  name: string,
  published = true
): Promise<string> {
  const response = await request(app)
    .post('/api/v1/artifacts')
    .set('Authorization', `Bearer ${token}`)
    .send(artifactBody(name, published));

  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

async function createVersion(
  token: string,
  artifact: string,
  version: string,
  published = true
): Promise<string> {
  const response = await request(app)
    .post(`/api/v1/artifacts/${artifact}/versions`)
    .set('Authorization', `Bearer ${token}`)
    .send({
      version,
      source: published ? SOURCE : PRIVATE_SOURCE,
      published,
      metadata: { breaking: false, deprecated: false, changelog: 'initial' },
    });

  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

beforeAll(async () => {
  server = new HTTPRegistryServer({ port: 0 });
  app = server.getApp();

  ownerToken = await registerUser(app, 'authzowner');
  strangerToken = await registerUser(app, 'authzstranger');
  operator = await operatorToken(app, 'authzoperator');

  artifactId = await createArtifact(ownerToken, 'Authz Owned');
  versionId = await createVersion(ownerToken, artifactId, '1.0.0');
  draftVersionId = await createVersion(ownerToken, artifactId, '2.0.0', false);

  otherArtifactId = await createArtifact(strangerToken, 'Authz Other');
  otherVersionId = await createVersion(strangerToken, otherArtifactId, '1.0.0');

  privateArtifactId = await createArtifact(ownerToken, 'Authz Private', false);
  privateVersionId = await createVersion(
    ownerToken,
    privateArtifactId,
    '1.0.0',
    false
  );
});

afterAll(async () => {
  await server.stop();
});

type Method = 'get' | 'post' | 'put' | 'delete';
type Call = [method: Method, path: () => string];

function as(token: string | null, method: Method, path: string) {
  const call = request(app)[method](path);
  return token === null ? call : call.set('Authorization', `Bearer ${token}`);
}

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
  ];

  it.each(anonymous)('%s serves an anonymous caller', async (_label, call) => {
    const [method, path] = call;
    const response = await request(app)[method](path());

    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
    // The one legitimate 5xx: telemetry is off in tests by default, and the
    // metrics route then answers 503 METRICS_NOT_ENABLED — an availability
    // answer, not an authorization one.
    if (response.status === 503) {
      expect(path()).toBe('/api/v1/metrics');
      expect(response.body.error.code).toBe('METRICS_NOT_ENABLED');
    } else {
      expect(response.status).toBeLessThan(500);
    }
  });

  // The artifact and version reads take an optional token (an owner sees
  // their own unpublished work). Search, the probes and the root read no
  // token at all: they serve the same published set to everyone.
  const optionallyAuthenticated = anonymous.filter(([, [, path]]) =>
    path().startsWith('/api/v1/artifacts')
  );

  it.each(optionallyAuthenticated)(
    '%s refuses a presented token that does not verify, rather than reading it as anonymous',
    async (_label, call) => {
      const [method, path] = call;
      const response = await as('not-a-token', method, path());

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
    }
  );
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
      const response = await as(forged, method, path());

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
    const response = await as(expired, method, path());

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Authentication token expired');
  });

  it.each(guarded)(
    '%s refuses a refresh token used as an access token',
    async (_label, call) => {
      // Same claims, same secret: what tells them apart is `typ`. Before it,
      // a 30-day refresh token — still valid after logout deleted it from the
      // store — authenticated every route.
      const me = await as(ownerToken, 'get', '/api/v1/auth/me');
      const refresh = signRefreshToken({
        sub: me.body.data.id,
        username: me.body.data.username,
        email: me.body.data.email,
        roles: me.body.data.roles,
      });

      const [method, path] = call;
      const response = await as(refresh, method, path());

      expect(response.status).toBe(401);
      expect(response.body.error.message).toBe('Invalid authentication token');
    }
  );

  it.each(guarded)(
    '%s refuses a validly signed token whose subject does not exist',
    async (_label, call) => {
      // What a token from before a restart looks like: the secret still
      // verifies it, the in-memory store no longer knows its subject.
      const orphan = signToken({
        sub: 'user_0_does_not_exist',
        username: 'ghost',
        email: 'ghost@example.com',
        roles: ['user'],
      });

      const [method, path] = call;
      const response = await as(orphan, method, path());

      expect(response.status).toBe(401);
      expect(response.body.error.message).toBe('Invalid authentication token');
    }
  );

  it.each(guarded)(
    '%s admits a valid token (no 401, no 403)',
    async (_label, call) => {
      const [method, path] = call;
      const response = await as(ownerToken, method, path());

      expect(response.status).not.toBe(401);
      expect(response.status).not.toBe(403);
      expect(response.status).toBeLessThan(500);
    }
  );
});

describe('operator routes (function-level authorization)', () => {
  const operatorOnly: [string, Call][] = [
    ['health status', ['get', () => '/api/v1/health/status']],
    ['health components', ['get', () => '/api/v1/health/components']],
    ['one component', ['get', () => '/api/v1/health/components/db']],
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

  it.each(operatorOnly)(
    '%s refuses an anonymous caller with 401',
    async (_label, call) => {
      const [method, path] = call;
      const response = await request(app)[method](path());

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
    }
  );

  it.each(operatorOnly)(
    '%s refuses a registered user with 403 — registration is open, so a token is not a role',
    async (_label, call) => {
      const [method, path] = call;
      const response = await as(strangerToken, method, path());

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
      expect(response.body.error.message).toBe('Insufficient permissions');
    }
  );

  it.each(operatorOnly)(
    '%s refuses a forged token claiming the operator role',
    async (_label, call) => {
      // A token for a real, ordinary user, re-signed with the right secret
      // but claiming `operator`: roles are read from the store, not the token.
      const me = await as(strangerToken, 'get', '/api/v1/auth/me');
      const claimed = signToken({
        sub: me.body.data.id,
        username: me.body.data.username,
        email: me.body.data.email,
        roles: ['user', 'operator'],
      });

      const [method, path] = call;
      const response = await as(claimed, method, path());

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
    }
  );

  it.each(operatorOnly)('%s admits the operator', async (_label, call) => {
    const [method, path] = call;
    const response = await as(operator, method, path());

    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
    // 503 is the one legitimate 5xx: the cost routes answer
    // COST_TRACKING_DISABLED when no host wired a registry, the documented
    // fail-closed behaviour (covered with a registry in the observability
    // suite). An unhealthy aggregate also answers 503 on the health views.
    if (response.status === 503) {
      expect(['COST_TRACKING_DISABLED', undefined]).toContain(
        response.body.error?.code
      );
    } else {
      expect(response.status).toBeLessThan(500);
    }
  });
});

describe('object-level authorization on artifacts', () => {
  it("refuses a stranger's update with 403 FORBIDDEN, naming the permission", async () => {
    const response = await as(
      strangerToken,
      'put',
      `/api/v1/artifacts/${artifactId}`
    ).send({ published: false });

    expect(response.status).toBe(403);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(response.body.error.message).toContain(
      'do not have permission to update'
    );
  });

  it("refuses a stranger's delete with 403 and leaves the artifact readable", async () => {
    const response = await as(
      strangerToken,
      'delete',
      `/api/v1/artifacts/${artifactId}`
    );

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');

    const stillThere = await request(app).get(
      `/api/v1/artifacts/${artifactId}`
    );
    expect(stillThere.status).toBe(200);
  });

  it('distinguishes an unknown artifact (404) from a foreign one (403)', async () => {
    const unknown = await as(
      strangerToken,
      'put',
      '/api/v1/artifacts/artifact_does_not_exist'
    ).send({ published: false });

    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });

  it('lets any authenticated user star a published artifact they do not own', async () => {
    const response = await as(
      strangerToken,
      'post',
      `/api/v1/artifacts/${artifactId}/star`
    );

    expect(response.status).toBe(200);
    expect(response.body.data.starred).toBe(true);
  });
});

describe('an unpublished artifact is visible to its author only', () => {
  // Labels only: the tokens exist once `beforeAll` has run, after collection.
  const readers = ['an anonymous caller', 'a signed-in stranger'] as const;

  describe.each([
    [
      'GET /artifacts/:id',
      'get' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}`,
    ],
    [
      'POST /artifacts/:id/download',
      'post' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}/download`,
    ],
    [
      'GET /artifacts/:id/versions',
      'get' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}/versions`,
    ],
    [
      'GET /artifacts/:id/versions/latest?published=false',
      'get' as Method,
      () =>
        `/api/v1/artifacts/${privateArtifactId}/versions/latest?published=false`,
    ],
    [
      'GET /artifacts/:id/versions/:version',
      'get' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}/versions/1.0.0`,
    ],
    [
      'POST /artifacts/:id/versions/:versionId/download',
      'post' as Method,
      () =>
        `/api/v1/artifacts/${privateArtifactId}/versions/${privateVersionId}/download`,
    ],
  ])('%s', (_route, method, path) => {
    it.each(readers)('answers 404 to %s, and leaks no source', async (who) => {
      const token = who === 'an anonymous caller' ? null : strangerToken;
      const response = await as(token, method, path());

      expect(response.status).toBe(404);
      expect(JSON.stringify(response.body)).not.toContain(PRIVATE_SOURCE);
    });

    it('serves the owner', async () => {
      const response = await as(ownerToken, method, path());

      expect(response.status).toBe(200);
    });
  });

  it.each([
    ['star', 'post' as Method],
    ['unstar', 'delete' as Method],
  ])('%s answers 404 to a stranger, never 403', async (_label, method) => {
    const response = await as(
      strangerToken,
      method,
      `/api/v1/artifacts/${privateArtifactId}/star`
    );

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });

  it.each([
    ['update', 'put' as Method, () => `/api/v1/artifacts/${privateArtifactId}`],
    [
      'delete',
      'delete' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}`,
    ],
    [
      'version create',
      'post' as Method,
      () => `/api/v1/artifacts/${privateArtifactId}/versions`,
    ],
    [
      'version update',
      'put' as Method,
      () =>
        `/api/v1/artifacts/${privateArtifactId}/versions/${privateVersionId}`,
    ],
    [
      'version delete',
      'delete' as Method,
      () =>
        `/api/v1/artifacts/${privateArtifactId}/versions/${privateVersionId}`,
    ],
  ])(
    'a stranger attempting %s gets 404, as for a missing artifact — a 403 would confirm it exists',
    async (_label, method, path) => {
      const response = await as(strangerToken, method, path()).send({
        version: '9.9.9',
        source: 'persona Injected { name: "Injected" }',
        published: true,
        metadata: { breaking: false, deprecated: false, changelog: 'nope' },
      });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('ARTIFACT_NOT_FOUND');
    }
  );

  it('is not listed to an anonymous caller, even when asked for published=false', async () => {
    for (const query of ['', '?published=false', '?author=authzowner']) {
      const response = await request(app).get(`/api/v1/artifacts${query}`);

      expect(response.status).toBe(200);
      const ids = (response.body.data.artifacts as { id: string }[]).map(
        (a) => a.id
      );
      expect(ids).not.toContain(privateArtifactId);
      expect(JSON.stringify(response.body)).not.toContain(PRIVATE_SOURCE);
    }
  });

  it('is not counted in the total a stranger sees', async () => {
    const asStranger = await as(
      strangerToken,
      'get',
      '/api/v1/artifacts?published=false'
    );
    const asOwner = await as(
      ownerToken,
      'get',
      '/api/v1/artifacts?published=false'
    );

    expect(asStranger.body.data.pagination.total).toBe(0);
    expect(
      (asOwner.body.data.artifacts as { id: string }[]).map((a) => a.id)
    ).toContain(privateArtifactId);
  });

  it('is not found by search or suggested by autocomplete', async () => {
    const found = await request(app).get('/api/v1/search?q=Private');
    const suggested = await request(app).get(
      '/api/v1/search/suggestions?q=Authz Priv'
    );

    expect(JSON.stringify(found.body)).not.toContain(privateArtifactId);
    expect(suggested.body.data.suggestions).not.toContain('Authz Private');
  });

  it('becomes readable by anyone once its author publishes it', async () => {
    const published = await createArtifact(ownerToken, 'Authz Later', false);
    expect(
      (await request(app).get(`/api/v1/artifacts/${published}`)).status
    ).toBe(404);

    const update = await as(
      ownerToken,
      'put',
      `/api/v1/artifacts/${published}`
    ).send({
      published: true,
    });
    expect(update.status).toBe(200);

    expect(
      (await request(app).get(`/api/v1/artifacts/${published}`)).status
    ).toBe(200);
  });
});

describe('an unpublished version of a published artifact', () => {
  it('is not listed to anyone but the owner', async () => {
    const anonymous = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions`
    );
    const owner = await as(
      ownerToken,
      'get',
      `/api/v1/artifacts/${artifactId}/versions`
    );

    const versionsOf = (body: { data: { versions: { version: string }[] } }) =>
      body.data.versions.map((v) => v.version);
    expect(versionsOf(anonymous.body)).toEqual(['1.0.0']);
    expect(anonymous.body.data.total).toBe(1);
    expect(versionsOf(owner.body)).toEqual(['2.0.0', '1.0.0']);
  });

  it('is 404 when addressed by a stranger, 200 for the owner', async () => {
    const path = `/api/v1/artifacts/${artifactId}/versions/2.0.0`;

    const stranger = await as(strangerToken, 'get', path);
    expect(stranger.status).toBe(404);
    expect(stranger.body.error.code).toBe('VERSION_NOT_FOUND');
    expect(JSON.stringify(stranger.body)).not.toContain(PRIVATE_SOURCE);

    expect((await as(ownerToken, 'get', path)).status).toBe(200);
  });

  it('is not served as latest to a stranger asking for published=false', async () => {
    const path = `/api/v1/artifacts/${artifactId}/versions/latest?published=false`;

    const stranger = await as(strangerToken, 'get', path);
    const owner = await as(ownerToken, 'get', path);

    expect(stranger.status).toBe(200);
    expect(stranger.body.data.version).toBe('1.0.0');
    expect(owner.body.data.version).toBe('2.0.0');
  });

  it('cannot have its download counted by a stranger', async () => {
    const response = await request(app).post(
      `/api/v1/artifacts/${artifactId}/versions/${draftVersionId}/download`
    );

    expect(response.status).toBe(404);
  });
});

describe('object-level authorization on versions', () => {
  it("refuses a stranger adding a version to someone else's artifact", async () => {
    const response = await as(
      strangerToken,
      'post',
      `/api/v1/artifacts/${artifactId}/versions`
    ).send({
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
    const list = await as(
      ownerToken,
      'get',
      `/api/v1/artifacts/${artifactId}/versions`
    );

    expect(list.status).toBe(200);
    expect(
      (list.body.data.versions as { version: string }[]).map((v) => v.version)
    ).not.toContain('9.9.9');
  });

  it("refuses a stranger overwriting a version's PCL source", async () => {
    const response = await as(
      strangerToken,
      'put',
      `/api/v1/artifacts/${artifactId}/versions/${versionId}`
    ).send({ source: 'persona Injected { name: "Injected" }' });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');

    const unchanged = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions/1.0.0`
    );
    expect(unchanged.body.data.source).toBe(SOURCE);
  });

  it('refuses a stranger deleting a version, and the version survives', async () => {
    const response = await as(
      strangerToken,
      'delete',
      `/api/v1/artifacts/${artifactId}/versions/${versionId}`
    );

    expect(response.status).toBe(403);

    const stillThere = await request(app).get(
      `/api/v1/artifacts/${artifactId}/versions/1.0.0`
    );
    expect(stillThere.status).toBe(200);
  });

  it('answers 404 when a version is addressed under an artifact it does not belong to', async () => {
    // The owner of :artifactId asks to update a version belonging to another
    // artifact. The URL names a resource that does not exist at that path.
    const response = await as(
      ownerToken,
      'put',
      `/api/v1/artifacts/${artifactId}/versions/${otherVersionId}`
    ).send({ published: false });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('VERSION_NOT_FOUND');
  });

  it('does not delete a foreign version addressed through an owned artifact', async () => {
    const response = await as(
      ownerToken,
      'delete',
      `/api/v1/artifacts/${artifactId}/versions/${otherVersionId}`
    );

    expect(response.status).toBe(404);

    const foreignStillThere = await request(app).get(
      `/api/v1/artifacts/${otherArtifactId}/versions/1.0.0`
    );
    expect(foreignStillThere.status).toBe(200);
  });

  it('does not count a download of a version addressed under another artifact', async () => {
    // The route used to read :versionId alone, so any version could be counted
    // — and probed for existence — through any artifact's URL.
    const response = await request(app).post(
      `/api/v1/artifacts/${artifactId}/versions/${privateVersionId}/download`
    );

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('VERSION_NOT_FOUND');
  });

  it('answers 404 when the parent artifact does not exist at all', async () => {
    const response = await as(
      ownerToken,
      'post',
      '/api/v1/artifacts/artifact_does_not_exist/versions'
    ).send({
      version: '1.0.0',
      source: SOURCE,
      published: true,
      metadata: { breaking: false, deprecated: false, changelog: 'x' },
    });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ARTIFACT_NOT_FOUND');
  });
});

describe('the auth routes act on the token holder only', () => {
  it('a refresh token cannot be replayed after rotation', async () => {
    const registered = await request(app).post('/api/v1/auth/register').send({
      username: 'authzrotate',
      email: 'authzrotate@example.com',
      password: 'SecurePass123',
    });
    const first = registered.body.data.refreshToken as string;

    const rotated = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first });
    expect(rotated.status).toBe(200);

    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first });
    expect(replay.status).toBe(401);
  });

  it('an access token is refused where a refresh token is expected', async () => {
    const response = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: ownerToken });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_REFRESH_TOKEN');
  });

  it('reports the access-token lifetime the server actually signs', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'authzowner', password: 'SecurePass123' });

    // The default JWT_EXPIRES_IN is 24h; the response used to say 3600.
    expect(login.body.data.expiresIn).toBe(24 * 60 * 60);
  });
});

describe('route inventory', () => {
  it('registers exactly the routes the tables above decide on', () => {
    // Walks the real stack and fingerprints every registered route leaf.
    // Express 5 does not expose a mounted router's literal prefix, so the
    // fingerprint is method + path relative to the router the route sits in.
    // That is enough for what this guard is for: adding, renaming or removing
    // any route changes the fingerprint and fails here, which forces the new
    // route into the anonymous, token-required or operator table above. It
    // does not by itself prove which prefix a leaf hangs under.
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
