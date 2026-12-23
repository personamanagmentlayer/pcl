/**
 * Version yank over HTTP (ADR-065).
 *
 * `PUT` / `DELETE /artifacts/:id/versions/:version/yank`: owner and editor
 * only, with the disclosure policy of ADR-056 — 404 for what the caller may
 * not read, 403 for what it may read but not change. A yanked version stays
 * readable at its number, leaves version lists and `latest`, and its
 * artifact leaves artifact lists and search while its current version is
 * yanked — each visible again with `includeYanked=true`.
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import type { RegistryManager } from '../../../src/registry/manager.js';
import { registerUser } from '../helpers/accounts.js';
import { memoryStore } from '../helpers/registry.js';

let app: Express;
let cli: RegistryManager;
const token: Record<'owner' | 'editor' | 'viewer' | 'stranger', string> = {
  owner: '',
  editor: '',
  viewer: '',
  stranger: '',
};
let publicId = '';
let draftId = '';

type Who = keyof typeof token;

function as(
  who: Who | null,
  method: 'get' | 'put' | 'delete' | 'post',
  path: string
) {
  const call = request(app)[method](path);
  return who === null
    ? call
    : call.set('Authorization', `Bearer ${token[who]}`);
}

const yankPath = (id: string, version = '1.0.0') =>
  `/api/v1/artifacts/${id}/versions/${version}/yank`;

beforeAll(async () => {
  const store = await memoryStore();
  cli = store.admin;
  const server = new HTTPRegistryServer({ port: 0, registry: store.registry });
  app = server.getApp();
  const ids: Partial<Record<Who, string>> = {};
  for (const who of Object.keys(token) as Who[]) {
    token[who] = await registerUser(app, `yank${who}`);
    ids[who] = (await as(who, 'get', '/api/v1/auth/me')).body.data.id;
  }

  const create = async (name: string, published: boolean) => {
    const response = await as('owner', 'post', '/api/v1/artifacts').send({
      type: 'persona',
      metadata: {
        name,
        description: `Yank fixture ${name}`,
        version: '1.0.0',
        tags: ['yank'],
      },
      source: `persona ${name.replaceAll(' ', '')} { name: "x" }`,
      published,
    });
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  };
  publicId = await create('Yank Public', true);
  draftId = await create('Yank Draft', false);
  for (const id of [publicId, draftId]) {
    const shared = await cli.setAccess(id, {
      owner: ids.owner!,
      editors: [ids.editor!],
      viewers: [ids.viewer!],
    });
    if (!shared.ok) throw new Error(shared.error.message);
  }
  // A second version, so withdrawing 2.0.0 leaves 1.0.0 as `latest`.
  const second = await as(
    'owner',
    'post',
    `/api/v1/artifacts/${publicId}/versions`
  ).send({
    version: '2.0.0',
    source: 'persona YankPublic { name: "two" }',
    published: true,
  });
  expect(second.status).toBe(201);
});

afterEach(async () => {
  for (const version of ['1.0.0', '2.0.0']) {
    await cli.unyank(publicId, version);
  }
});

describe('who may yank', () => {
  it('the owner yanks with a reason and reads it back', async () => {
    const yanked = await as('owner', 'put', yankPath(publicId, '2.0.0')).send({
      reason: 'leaks a credential',
    });
    expect(yanked.status).toBe(200);
    expect(yanked.body.data).toMatchObject({
      version: '2.0.0',
      yanked: true,
      yankReason: 'leaks a credential',
      source: 'persona YankPublic { name: "two" }',
    });
    expect(typeof yanked.body.data.yankedAt).toBe('string');
  });

  it('an editor yanks and withdraws the yank', async () => {
    expect(
      (await as('editor', 'put', yankPath(publicId)).send({})).status
    ).toBe(200);
    const withdrawn = await as('editor', 'delete', yankPath(publicId));
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.yanked).toBe(false);
  });

  it('a viewer and a stranger are 403 on a published artifact (BFLA)', async () => {
    for (const who of ['viewer', 'stranger'] as const) {
      for (const method of ['put', 'delete'] as const) {
        const response = await as(who, method, yankPath(publicId)).send({});
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('FORBIDDEN');
      }
    }
    const version = await cli.getVersion(publicId, '1.0.0');
    expect(version.ok && version.value?.yanked).toBe(false);
  });

  it('a stranger is 404 on an artifact it may not read (BOLA), as for a random id', async () => {
    const hidden = await as('stranger', 'put', yankPath(draftId)).send({});
    const random = await as(
      'stranger',
      'put',
      yankPath('3f0c2a52-6c0e-4b8a-9d55-0a0b2c3d4e5f')
    ).send({});
    expect(hidden.status).toBe(404);
    expect(random.status).toBe(404);
    expect(hidden.body.error.code).toBe(random.body.error.code);
    expect(hidden.body.error.detail).toBe(random.body.error.detail);
  });

  it('an anonymous caller is 401', async () => {
    expect((await as(null, 'put', yankPath(publicId))).status).toBe(401);
    expect((await as(null, 'delete', yankPath(publicId))).status).toBe(401);
  });
});

describe('what a yank refuses', () => {
  it('a version that is not recorded is 404 VERSION_NOT_FOUND', async () => {
    const response = await as('owner', 'put', yankPath(publicId, '9.9.9')).send(
      {}
    );
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('VERSION_NOT_FOUND');
  });

  it('a reason with a terminal escape, an unknown field, or 501 characters is 400', async () => {
    for (const body of [
      { reason: 'ok\u001b[2Jcleared' },
      { reason: 'ok', source: 'persona X {}' },
      { reason: 'x'.repeat(501) },
    ]) {
      const response = await as('owner', 'put', yankPath(publicId)).send(body);
      expect(response.status).toBe(400);
    }
  });
});

describe('what a yank changes', () => {
  beforeEach(async () => {
    const yanked = await as('owner', 'put', yankPath(publicId, '2.0.0')).send({
      reason: 'broken',
    });
    expect(yanked.status).toBe(200);
  });

  it('keeps the version readable at its number', async () => {
    const read = await as(
      null,
      'get',
      `/api/v1/artifacts/${publicId}/versions/2.0.0`
    );
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({
      yanked: true,
      yankReason: 'broken',
    });
  });

  it('leaves version lists and latest unless asked for', async () => {
    const listed = await as(
      null,
      'get',
      `/api/v1/artifacts/${publicId}/versions`
    );
    expect(
      listed.body.data.versions.map((v: { version: string }) => v.version)
    ).toEqual(['1.0.0']);
    const all = await as(
      null,
      'get',
      `/api/v1/artifacts/${publicId}/versions?includeYanked=true`
    );
    expect(
      all.body.data.versions.map((v: { version: string }) => v.version)
    ).toEqual(['2.0.0', '1.0.0']);
    const latest = await as(
      null,
      'get',
      `/api/v1/artifacts/${publicId}/versions/latest`
    );
    expect(latest.body.data.version).toBe('1.0.0');
    const misspelt = await as(
      null,
      'get',
      `/api/v1/artifacts/${publicId}/versions?includeYanked=yes`
    );
    expect(misspelt.status).toBe(400);
  });

  it('takes the artifact out of lists and search while its current version is yanked', async () => {
    const ids = (body: { data: { artifacts: { id: string }[] } }) =>
      body.data.artifacts.map((a) => a.id);
    const listed = await as(null, 'get', '/api/v1/artifacts');
    expect(ids(listed.body)).not.toContain(publicId);
    const all = await as(null, 'get', '/api/v1/artifacts?includeYanked=true');
    expect(ids(all.body)).toContain(publicId);

    const searched = await as(null, 'get', '/api/v1/search?q=Yank');
    expect(
      searched.body.data.results.map(
        (r: { artifact: { id: string } }) => r.artifact.id
      )
    ).not.toContain(publicId);
    const found = await as(
      null,
      'get',
      '/api/v1/search?q=Yank&includeYanked=true'
    );
    expect(
      found.body.data.results.map(
        (r: { artifact: { id: string } }) => r.artifact.id
      )
    ).toContain(publicId);

    // An older version yanked instead leaves the artifact listed.
    await as('owner', 'delete', yankPath(publicId, '2.0.0'));
    await as('owner', 'put', yankPath(publicId, '1.0.0')).send({});
    const again = await as(null, 'get', '/api/v1/artifacts');
    expect(ids(again.body)).toContain(publicId);
  });
});
