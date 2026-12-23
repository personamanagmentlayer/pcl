/**
 * Object-level authorization of the HTTP API over the registry (ADR-056).
 *
 * OWASP A01 / API1 (BOLA) and API5 (BFLA): an authenticated caller changing
 * the id in the URL must not read, change, delete or count another
 * principal's object; a caller holding a read grant must not reach a write
 * function. Roles are the registry's access list (ADR-059), written here
 * through the registry itself, as the CLI writes them — the same store the
 * HTTP API serves, which is the point of ADR-056.
 *
 * Status policy asserted throughout: an object the caller may not read is
 * 404 (never 403, which would confirm it exists); an object the caller may
 * read but not act on is 403; both carry an RFC 7807 body.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import {
  ArtifactType,
  type Artifact,
} from '../../../src/registry/interfaces.js';
import type { RegistryManager } from '../../../src/registry/manager.js';
import { registerUser } from '../helpers/accounts.js';
import { memoryStore, type MemoryStore } from '../helpers/registry.js';

const PRIVATE_SOURCE = 'persona Secret { name: "Secret" }';
const PUBLIC_SOURCE = 'persona Public { name: "Public" }';
const INJECTED = 'persona Injected { name: "Injected" }';

let server: HTTPRegistryServer;
let app: Express;
let store: MemoryStore;
/** The registry as the CLI holds it: what every assertion on state reads. */
let cli: RegistryManager;

type Who = 'owner' | 'editor' | 'viewer' | 'stranger';
const token: Record<Who, string> = {
  owner: '',
  editor: '',
  viewer: '',
  stranger: '',
};
const userId: Record<Who, string> = {
  owner: '',
  editor: '',
  viewer: '',
  stranger: '',
};

/** Unpublished, shared with editor and viewer. */
let privateId = '';
/** Published at 1.0.0, shared with editor and viewer. */
let publicId = '';
/** The stranger's own draft: proves the stranger is a real, able writer. */
let strangerOwnId = '';

type Method = 'get' | 'post' | 'put' | 'delete';

function as(who: Who | null, method: Method, path: string) {
  const call = request(app)[method](path);
  return who === null
    ? call
    : call.set('Authorization', `Bearer ${token[who]}`);
}

async function createOverHttp(
  who: Who,
  name: string,
  published: boolean,
  source: string
): Promise<string> {
  const response = await as(who, 'post', '/api/v1/artifacts').send({
    type: 'persona',
    metadata: {
      name,
      description: `Object authorization fixture ${name}`,
      version: '1.0.0',
      tags: ['bola'],
    },
    source,
    published,
  });
  expect(response.status).toBe(201);
  return response.body.data.id as string;
}

async function stored(id: string): Promise<Artifact | null> {
  const read = await cli.read(id);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

async function versionsOf(id: string): Promise<string[]> {
  const listed = await cli.listVersions(id);
  if (!listed.ok) throw new Error(listed.error.message);
  return listed.value.map((v) => v.version).sort();
}

async function share(id: string): Promise<void> {
  const shared = await cli.setAccess(id, {
    owner: userId.owner,
    editors: [userId.editor],
    viewers: [userId.viewer],
  });
  if (!shared.ok) throw new Error(shared.error.message);
}

function expectProblem(
  response: request.Response,
  status: number,
  code: string,
  path: string
): void {
  expect(response.status).toBe(status);
  expect(response.body.success).toBe(false);
  expect(response.body.error).toMatchObject({
    type: `/errors/${code.toLowerCase().replaceAll('_', '-')}`,
    status,
    code,
    instance: path,
  });
  expect(typeof response.body.error.detail).toBe('string');
}

beforeAll(async () => {
  store = await memoryStore();
  cli = store.admin;
  server = new HTTPRegistryServer({ port: 0, registry: store.registry });
  app = server.getApp();

  for (const who of Object.keys(token) as Who[]) {
    token[who] = await registerUser(app, `bola${who}`);
    const me = await as(who, 'get', '/api/v1/auth/me');
    userId[who] = me.body.data.id as string;
  }

  privateId = await createOverHttp(
    'owner',
    'Bola Private',
    false,
    PRIVATE_SOURCE
  );
  publicId = await createOverHttp('owner', 'Bola Public', true, PUBLIC_SOURCE);
  strangerOwnId = await createOverHttp(
    'stranger',
    'Bola Own',
    false,
    PUBLIC_SOURCE
  );
  await share(privateId);
  await share(publicId);
});

afterAll(async () => {
  await server.stop();
});

describe('one store: the HTTP API serves the registry', () => {
  it('writes an artifact created over HTTP into the registry, owned by its creator', async () => {
    const artifact = await stored(privateId);

    expect(artifact?.source).toBe(PRIVATE_SOURCE);
    expect(artifact?.access?.owner).toBe(userId.owner);
  });

  it('records the published version of an artifact created published', async () => {
    expect(await versionsOf(publicId)).toEqual(['1.0.0']);
  });

  it('serves an artifact the CLI wrote, owned by its local operator', async () => {
    const created = await cli.create({
      type: ArtifactType.PERSONA,
      metadata: {
        name: 'Written By The CLI',
        version: '1.0.0',
        tags: [],
        description: 'Published through pcl registry publish',
      },
      source: 'persona FromCli { name: "FromCli" }',
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);

    const response = await request(app).get(
      `/api/v1/artifacts/${created.value.id}`
    );

    expect(response.status).toBe(200);
    expect(response.body.data.source).toBe(
      'persona FromCli { name: "FromCli" }'
    );
    expect(response.body.data.authorId).toBe('local:tester');

    // …and no HTTP user, not even one holding a role elsewhere, may change it.
    const path = `/api/v1/artifacts/${created.value.id}`;
    expectProblem(
      await as('owner', 'put', path).send({ source: INJECTED }),
      403,
      'FORBIDDEN',
      path
    );
  });
});

describe('BOLA: a stranger changing the id in the URL', () => {
  it('can write their own artifact — the refusals below are about the object, not the caller', async () => {
    const response = await as(
      'stranger',
      'put',
      `/api/v1/artifacts/${strangerOwnId}`
    ).send({
      source: 'persona Mine { name: "Mine" }',
    });

    expect(response.status).toBe(200);
  });

  describe.each([
    ['GET', 'get' as Method, () => `/api/v1/artifacts/${privateId}`],
    ['PUT', 'put' as Method, () => `/api/v1/artifacts/${privateId}`],
    ['DELETE', 'delete' as Method, () => `/api/v1/artifacts/${privateId}`],
    ['star', 'post' as Method, () => `/api/v1/artifacts/${privateId}/star`],
    ['unstar', 'delete' as Method, () => `/api/v1/artifacts/${privateId}/star`],
    [
      'download',
      'post' as Method,
      () => `/api/v1/artifacts/${privateId}/download`,
    ],
    [
      'version list',
      'get' as Method,
      () => `/api/v1/artifacts/${privateId}/versions`,
    ],
    [
      'version publish',
      'post' as Method,
      () => `/api/v1/artifacts/${privateId}/versions`,
    ],
  ])(
    '%s on an unpublished artifact of another owner',
    (_label, method, path) => {
      it('is 404 ARTIFACT_NOT_FOUND with an RFC 7807 body, leaks no source, changes nothing', async () => {
        const before = await stored(privateId);
        const response = await as('stranger', method, path()).send({
          version: '9.9.9',
          source: INJECTED,
          published: true,
        });

        expectProblem(response, 404, 'ARTIFACT_NOT_FOUND', path());
        expect(JSON.stringify(response.body)).not.toContain(PRIVATE_SOURCE);
        expect(await stored(privateId)).toEqual(before);
        expect(await versionsOf(privateId)).toEqual([]);
      });

      it('answers exactly as for an id that does not exist', async () => {
        const missing = path().replace(
          privateId,
          '00000000-0000-4000-8000-000000000000'
        );
        const body = { version: '9.9.9', source: INJECTED, published: true };
        const forPrivate = await as('stranger', method, path()).send(body);
        const forMissing = await as('stranger', method, missing).send(body);

        expect(forPrivate.status).toBe(forMissing.status);
        expect(forPrivate.body.error.code).toBe(forMissing.body.error.code);
        expect(forPrivate.body.error.detail).toBe(forMissing.body.error.detail);
      });
    }
  );

  describe.each([
    ['PUT', 'put' as Method, () => `/api/v1/artifacts/${publicId}`],
    ['DELETE', 'delete' as Method, () => `/api/v1/artifacts/${publicId}`],
    [
      'version publish',
      'post' as Method,
      () => `/api/v1/artifacts/${publicId}/versions`,
    ],
  ])('%s on a published artifact of another owner', (_label, method, path) => {
    it('is 403 FORBIDDEN with an RFC 7807 body, and changes nothing', async () => {
      const before = await stored(publicId);
      const versionsBefore = await versionsOf(publicId);
      const response = await as('stranger', method, path()).send({
        version: '9.9.9',
        source: INJECTED,
        published: true,
      });

      expectProblem(response, 403, 'FORBIDDEN', path());
      expect(await stored(publicId)).toEqual(before);
      expect(await versionsOf(publicId)).toEqual(versionsBefore);
    });
  });

  it('does not list an unpublished artifact of another owner, nor count it', async () => {
    const response = await as(
      'stranger',
      'get',
      '/api/v1/artifacts?published=false'
    );

    const ids = (response.body.data.artifacts as { id: string }[]).map(
      (a) => a.id
    );
    expect(ids).not.toContain(privateId);
    expect(ids).toContain(strangerOwnId);
    expect(response.body.data.pagination.total).toBe(1);
  });

  it('offers no route that changes or removes a recorded version', async () => {
    for (const method of ['put', 'delete'] as const) {
      const response = await as(
        'owner',
        method,
        `/api/v1/artifacts/${publicId}/versions/1.0.0`
      ).send({ source: INJECTED });
      expect(response.status).toBe(404);
    }
    const snapshot = await cli.getVersion(publicId, '1.0.0');
    expect(snapshot.ok && snapshot.value?.source).toBe(PUBLIC_SOURCE);
  });
});

describe('BFLA: a read grant does not open a write function', () => {
  it('a viewer reads the unpublished artifact', async () => {
    expect(
      (await as('viewer', 'get', `/api/v1/artifacts/${privateId}`)).status
    ).toBe(200);
  });

  it.each([
    ['update', 'put' as Method, () => `/api/v1/artifacts/${privateId}`],
    ['delete', 'delete' as Method, () => `/api/v1/artifacts/${privateId}`],
    [
      'version publish',
      'post' as Method,
      () => `/api/v1/artifacts/${privateId}/versions`,
    ],
  ])(
    'a viewer attempting %s is 403 and changes nothing',
    async (_label, method, path) => {
      const before = await stored(privateId);
      const response = await as('viewer', method, path()).send({
        version: '9.9.9',
        source: INJECTED,
        published: true,
      });

      expectProblem(response, 403, 'FORBIDDEN', path());
      expect(await stored(privateId)).toEqual(before);
      expect(await versionsOf(privateId)).toEqual([]);
    }
  );

  it('an editor updates the draft and publishes a version, but cannot delete', async () => {
    const update = await as(
      'editor',
      'put',
      `/api/v1/artifacts/${privateId}`
    ).send({
      source: 'persona Edited { name: "Edited" }',
    });
    expect(update.status).toBe(200);
    expect((await stored(privateId))?.source).toBe(
      'persona Edited { name: "Edited" }'
    );

    const version = await as(
      'editor',
      'post',
      `/api/v1/artifacts/${publicId}/versions`
    ).send({
      version: '1.1.0',
      source: 'persona PublicNext { name: "PublicNext" }',
      published: true,
    });
    expect(version.status).toBe(201);
    expect(version.body.data).toMatchObject({ id: '1.1.0', version: '1.1.0' });
    expect(await versionsOf(publicId)).toEqual(['1.0.0', '1.1.0']);

    const path = `/api/v1/artifacts/${privateId}`;
    expectProblem(await as('editor', 'delete', path), 403, 'FORBIDDEN', path);
    expect(await stored(privateId)).not.toBeNull();
  });

  it('nobody can change who owns the artifact: the update body has no access field', async () => {
    const response = await as(
      'editor',
      'put',
      `/api/v1/artifacts/${privateId}`
    ).send({
      access: { owner: userId.editor, editors: [], viewers: [] },
      authorId: userId.editor,
    });

    expect(response.status).toBe(200);
    expect((await stored(privateId))?.access).toEqual({
      owner: userId.owner,
      editors: [userId.editor],
      viewers: [userId.viewer],
    });
  });
});

describe('versions are immutable snapshots', () => {
  it('refuses a version body without published: true — a draft is not published by omission', async () => {
    const path = `/api/v1/artifacts/${publicId}/versions`;
    const response = await as('owner', 'post', path).send({
      version: '2.0.0',
      source: 'persona Two { name: "Two" }',
    });

    expect(response.status).toBe(400);
    expect(await versionsOf(publicId)).not.toContain('2.0.0');
  });

  it('refuses a field the registry would not record, rather than dropping it', async () => {
    const response = await as(
      'owner',
      'post',
      `/api/v1/artifacts/${publicId}/versions`
    ).send({
      version: '2.0.0',
      source: 'persona Two { name: "Two" }',
      published: true,
      metadata: { breaking: true },
    });

    expect(response.status).toBe(400);
  });

  it('refuses to change the source of a published artifact under the same version', async () => {
    const path = `/api/v1/artifacts/${publicId}`;
    const response = await as('owner', 'put', path).send({ source: INJECTED });

    expectProblem(response, 400, 'VALIDATION_ERROR', path);
    expect((await stored(publicId))?.source).not.toBe(INJECTED);
  });
});

describe('the owner', () => {
  it('deletes the artifact: it is erased from the registry, versions included', async () => {
    const id = await createOverHttp(
      'owner',
      'Bola Erased',
      true,
      PRIVATE_SOURCE
    );
    expect(await versionsOf(id)).toEqual(['1.0.0']);

    const response = await as('owner', 'delete', `/api/v1/artifacts/${id}`);

    expect(response.status).toBe(200);
    expect(await stored(id)).toBeNull();
    const versions = await store.backend.listVersions(id);
    expect(versions.ok && versions.value).toEqual([]);
  });
});

describe('an artifact written before object authorization (no access list)', () => {
  let legacyPublished = '';
  let legacyDraft = '';

  beforeAll(async () => {
    for (const published of [true, false]) {
      const created = await store.backend.create({
        type: ArtifactType.PERSONA,
        metadata: { name: `Legacy ${published}`, version: '1.0.0', tags: [] },
        source: 'persona Legacy { name: "Legacy" }',
        stats: { downloads: 0, stars: 0, views: 0 },
        published,
        deleted: false,
      });
      if (!created.ok) throw new Error(created.error.message);
      if (published) legacyPublished = created.value.id;
      else legacyDraft = created.value.id;
    }
  });

  it('is readable when published, and writable by no HTTP caller', async () => {
    expect(
      (await request(app).get(`/api/v1/artifacts/${legacyPublished}`)).status
    ).toBe(200);
    const path = `/api/v1/artifacts/${legacyPublished}`;
    expectProblem(
      await as('owner', 'put', path).send({ source: INJECTED }),
      403,
      'FORBIDDEN',
      path
    );
  });

  it('is not found by anyone when unpublished', async () => {
    const path = `/api/v1/artifacts/${legacyDraft}`;
    for (const who of ['owner', 'stranger'] as const) {
      expectProblem(
        await as(who, 'get', path),
        404,
        'ARTIFACT_NOT_FOUND',
        path
      );
    }
  });
});

describe('search suggestions show published artifacts only', () => {
  it('suggest no name, tag or keyword of a draft — to anyone — until it is published', async () => {
    const response = await as('owner', 'post', '/api/v1/artifacts').send({
      type: 'persona',
      metadata: {
        name: 'Zqxdraftname Persona',
        description: 'A draft whose every field carries a unique term',
        version: '1.0.0',
        tags: ['zqxdrafttag'],
        keywords: ['zqxdraftkeyword'],
      },
      source: 'persona Zqx { name: "zqx" }',
      published: false,
    });
    expect(response.status).toBe(201);
    const id = response.body.data.id as string;

    const suggestionsFor = async (who: Who | null) =>
      JSON.stringify(
        (await as(who, 'get', '/api/v1/search/suggestions?q=zqx')).body
      );

    // The owner holds every role on it; suggestions still ignore drafts.
    for (const who of [null, 'stranger', 'viewer', 'owner'] as const) {
      const body = await suggestionsFor(who);
      expect(body).not.toContain('zqxdraft');
      expect(body).not.toContain('Zqxdraftname');
    }

    const published = await as('owner', 'put', `/api/v1/artifacts/${id}`).send({
      published: true,
    });
    expect(published.status).toBe(200);

    const after = await suggestionsFor(null);
    expect(after).toContain('Zqxdraftname Persona');
    expect(after).toContain('zqxdrafttag');
    expect(after).toContain('zqxdraftkeyword');
  });
});

describe('fail closed', () => {
  it('refuses a list when the backend returns what the filter excludes, rather than leaking it', async () => {
    const unpublished = await stored(privateId);
    expect(unpublished?.published).toBe(false);
    // A backend that ignores `readableBy` and hands back everything.
    const leaky = vi
      .spyOn(store.backend, 'find')
      .mockResolvedValue({ ok: true, value: [unpublished!] });
    try {
      const response = await as('stranger', 'get', '/api/v1/artifacts');

      expectProblem(response, 500, 'REGISTRY_ERROR', '/api/v1/artifacts');
      expect(JSON.stringify(response.body)).not.toContain(privateId);
    } finally {
      leaky.mockRestore();
    }
  });

  it('answers a registry failure with a fixed sentence, never the backend message', async () => {
    const failing = vi.spyOn(store.backend, 'read').mockResolvedValue({
      ok: false,
      error: {
        code: 'CONNECTION_ERROR',
        message: 'connect ECONNREFUSED db.internal:5432 user=pcl_admin',
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const path = `/api/v1/artifacts/${publicId}`;
      const response = await request(app).get(path);

      expectProblem(response, 500, 'REGISTRY_ERROR', path);
      expect(JSON.stringify(response.body)).not.toContain('db.internal');
    } finally {
      failing.mockRestore();
      errors.mockRestore();
    }
  });

  it('closes the artifact and search routes with 503 when the server has no registry', async () => {
    const bare = new HTTPRegistryServer({ port: 0 });
    try {
      for (const path of ['/api/v1/artifacts', '/api/v1/search?q=x']) {
        const response = await request(bare.getApp()).get(path);
        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe('REGISTRY_UNAVAILABLE');
      }
    } finally {
      await bare.stop();
    }
  });
});
