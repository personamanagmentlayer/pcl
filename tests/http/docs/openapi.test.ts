/**
 * The OpenAPI document says what the server does — every route, with the
 * access it actually requires.
 *
 * It documented ten of the API's routes, claimed an MIT licence for an
 * Apache-2.0 package, listed a production server that does not exist, and
 * said nothing about who may call what. A client generated from it could not
 * reach versions at all, and an integrator reading it could not tell an
 * operator surface from a public one.
 *
 * The list below is the API (paths under `/api/v1`) and the access level each
 * route enforces — the same decisions `routes/authorization.test.ts` proves on
 * the wire. A route added to the server without a line here is caught by the
 * route inventory there; a line here without a documented path fails here.
 */

import type { Express } from 'express';
import request, { type Test } from 'supertest';
import { openApiSpec } from '../../../src/http/docs/openapi';
import { HTTPRegistryServer } from '../../../src/http/server';
import { operatorToken } from '../helpers/accounts';

type Access = 'anonymous' | 'optional' | 'token' | 'operator';

const API: readonly [method: string, path: string, access: Access][] = [
  ['post', '/auth/register', 'anonymous'],
  ['post', '/auth/login', 'anonymous'],
  ['post', '/auth/refresh', 'anonymous'],
  ['post', '/auth/logout', 'token'],
  ['get', '/auth/me', 'token'],
  ['get', '/artifacts', 'optional'],
  ['post', '/artifacts', 'token'],
  ['get', '/artifacts/{id}', 'optional'],
  ['put', '/artifacts/{id}', 'token'],
  ['delete', '/artifacts/{id}', 'token'],
  ['post', '/artifacts/{id}/star', 'token'],
  ['delete', '/artifacts/{id}/star', 'token'],
  ['post', '/artifacts/{id}/download', 'optional'],
  ['get', '/artifacts/{artifactId}/versions', 'optional'],
  ['post', '/artifacts/{artifactId}/versions', 'token'],
  ['get', '/artifacts/{artifactId}/versions/latest', 'optional'],
  ['get', '/artifacts/{artifactId}/versions/{version}', 'optional'],
  ['put', '/artifacts/{artifactId}/versions/{versionId}', 'token'],
  ['delete', '/artifacts/{artifactId}/versions/{versionId}', 'token'],
  ['post', '/artifacts/{artifactId}/versions/{versionId}/download', 'optional'],
  ['get', '/search', 'anonymous'],
  ['get', '/search/suggestions', 'anonymous'],
  ['get', '/metrics', 'anonymous'],
  ['get', '/health/liveness', 'anonymous'],
  ['get', '/health/readiness', 'anonymous'],
  ['get', '/health/status', 'operator'],
  ['get', '/health/components', 'operator'],
  ['get', '/health/components/{component}', 'operator'],
  ['post', '/profiler/start', 'operator'],
  ['post', '/profiler/stop', 'operator'],
  ['get', '/profiler/memory', 'operator'],
  ['get', '/profiler/stats', 'operator'],
  ['get', '/profiler/marks', 'operator'],
  ['delete', '/profiler/marks', 'operator'],
  ['get', '/costs', 'operator'],
  ['get', '/costs/providers', 'operator'],
  ['get', '/costs/providers/{provider}', 'operator'],
  ['get', '/costs/models', 'operator'],
  ['get', '/costs/models/{model}', 'operator'],
  ['get', '/costs/export', 'operator'],
  ['post', '/costs/reset', 'operator'],
  ['get', '/slo', 'operator'],
  ['post', '/slo', 'operator'],
  ['get', '/slo/presets/common', 'operator'],
  ['get', '/slo/{name}', 'operator'],
  ['delete', '/slo/{name}', 'operator'],
  ['post', '/slo/{name}/record', 'operator'],
];

interface Operation {
  readonly security?: readonly Record<string, unknown>[];
  readonly 'x-required-role'?: string;
}

const paths = openApiSpec.paths as unknown as Record<
  string,
  Record<string, Operation>
>;

describe('the OpenAPI document', () => {
  it.each(API)('documents %s %s', (method, path) => {
    expect(paths[path]?.[method], `${method} ${path}`).toBeDefined();
  });

  it('documents nothing the server does not serve', () => {
    const declared = new Set(API.map(([m, p]) => `${m} ${p}`));
    const documented = Object.entries(paths).flatMap(([path, operations]) =>
      Object.keys(operations).map((method) => `${method} ${path}`)
    );

    expect(documented.filter((op) => !declared.has(op))).toEqual([]);
  });

  it.each(API)('states the access %s %s requires', (method, path, access) => {
    const operation = paths[path][method];
    const schemes = operation.security ?? [];
    const anonymousAllowed =
      schemes.length === 0 || schemes.some((s) => Object.keys(s).length === 0);
    const bearer = schemes.some((s) => 'bearerAuth' in s);

    switch (access) {
      case 'anonymous':
        expect(bearer).toBe(false);
        break;
      case 'optional':
        expect(anonymousAllowed && bearer).toBe(true);
        break;
      case 'token':
        expect(bearer && !anonymousAllowed).toBe(true);
        expect(operation['x-required-role']).toBeUndefined();
        break;
      case 'operator':
        expect(bearer && !anonymousAllowed).toBe(true);
        expect(operation['x-required-role']).toBe('operator');
        break;
    }
  });

  it('names the licence the package carries, and no server that does not exist', () => {
    expect(openApiSpec.info.license.name).toBe('Apache-2.0');
    expect(openApiSpec.servers.map((s) => s.url)).toEqual([
      'http://127.0.0.1:3000/api/v1',
    ]);
  });
});

/**
 * The document against the live router, in both directions.
 *
 * Every documented operation is sent to the real app, with the operator's
 * token so no gate hides it: none may reach the app's catch-all 404
 * ("Route … not found"). And the router holds exactly as many API route leaves
 * as the document has operations — so a route the router serves and the
 * document omits fails here, not only in the inventory.
 */
describe('the OpenAPI document against the router', () => {
  let app: Express;
  let server: HTTPRegistryServer | undefined;
  let token: string;

  // The server and the helpers are imported at the top of the file, not
  // inside this hook. Imported here, the module graph (Express, Swagger UI,
  // the OpenTelemetry SDK) loaded inside the hook — measured at 4.6–5.4 s on
  // an idle machine, half the 10 s hook budget — so under full-suite load the
  // hook timed out before it had built anything. Loaded at collection, the
  // hook only builds the app and seeds the operator (about 0.5 s).
  beforeAll(async () => {
    server = new HTTPRegistryServer({ port: 0 });
    app = server.getApp();
    token = await operatorToken(app, 'openapiops');
  });

  afterAll(async () => {
    // Safe when the hook above failed before assigning: the failure that
    // matters is reported once, not followed by a TypeError here.
    await server?.stop();
  });

  const concrete = (path: string) =>
    `/api/v1${path.replace(/\{[^}]+\}/g, (name) => (name === '{version}' ? '1.0.0' : 'x'))}`;

  it.each(API)('%s %s is served by the router', async (method, path) => {
    const response = await (
      request(app) as unknown as Record<string, (p: string) => Test>
    )
      [method](concrete(path))
      .set('Authorization', `Bearer ${token}`);

    const body = response.body as {
      error?: { code?: string; message?: string };
    };
    expect(
      body.error?.code === 'NOT_FOUND' &&
        /^Route /.test(body.error.message ?? ''),
      `${method} ${path} fell through to the catch-all 404`
    ).toBe(false);
  });

  it('documents as many operations as the router has API route leaves', () => {
    interface Layer {
      route?: { path: string; methods: Record<string, boolean> };
      handle?: { stack?: Layer[] };
    }
    let leaves = 0;
    const walk = (layers: Layer[], underApi: boolean): void => {
      for (const layer of layers) {
        if (layer.route) {
          if (underApi) leaves += Object.keys(layer.route.methods).length;
          continue;
        }
        if (layer.handle?.stack) walk(layer.handle.stack, true);
      }
    };
    const root = (app as unknown as { router: { stack: Layer[] } }).router;
    // Top-level routes (/health, /version, /docs, /openapi.json) are outside
    // the API; everything under a mounted router is the API, `GET /` (the API
    // root) included, which the document does not describe.
    walk(root.stack, false);

    expect(leaves - 1).toBe(API.length);
  });
});
