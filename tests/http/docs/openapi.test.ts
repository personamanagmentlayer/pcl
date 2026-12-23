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

import { gzipSync } from 'node:zlib';
import type { Express } from 'express';
import request, { type Test } from 'supertest';
import { openApiSpec } from '../../../src/http/docs/openapi';
import {
  EXECUTE_BODY_LIMIT_BYTES,
  EXECUTE_ERRORS,
} from '../../../src/http/routes/execute';
import { HTTPRegistryServer } from '../../../src/http/server';
import { operatorToken, registerUser } from '../helpers/accounts';
import { agentHost } from '../helpers/agents';
import { memoryRegistry } from '../helpers/registry';
import {
  executeFixture,
  executorToken,
  untilAborted,
} from '../helpers/execute';

type Access =
  | 'anonymous'
  | 'optional'
  | 'token'
  | 'operator'
  | 'agent-operator'
  | 'executor';

const API: readonly [method: string, path: string, access: Access][] = [
  ['post', '/auth/register', 'anonymous'],
  ['post', '/auth/login', 'anonymous'],
  ['post', '/auth/refresh', 'anonymous'],
  ['post', '/auth/logout', 'token'],
  ['get', '/auth/me', 'token'],
  ['delete', '/auth/me', 'token'],
  ['get', '/artifacts', 'optional'],
  ['post', '/artifacts', 'token'],
  ['get', '/artifacts/{id}', 'optional'],
  ['put', '/artifacts/{id}', 'token'],
  ['delete', '/artifacts/{id}', 'token'],
  ['post', '/artifacts/{id}/star', 'token'],
  ['delete', '/artifacts/{id}/star', 'token'],
  ['post', '/artifacts/{id}/download', 'optional'],
  ['post', '/artifacts/{id}/reports', 'token'],
  ['get', '/reports', 'token'],
  ['get', '/artifacts/{artifactId}/versions', 'optional'],
  ['post', '/artifacts/{artifactId}/versions', 'token'],
  ['get', '/artifacts/{artifactId}/versions/latest', 'optional'],
  ['get', '/artifacts/{artifactId}/versions/{version}', 'optional'],
  ['put', '/artifacts/{artifactId}/versions/{version}/yank', 'token'],
  ['delete', '/artifacts/{artifactId}/versions/{version}/yank', 'token'],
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
  // ADR-044 D8: off by default, documented for the host that enables them.
  ['get', '/agents/templates', 'agent-operator'],
  ['post', '/agents', 'agent-operator'],
  ['delete', '/agents/{name}', 'agent-operator'],
  // ADR-049: off by default, documented for the host that configures it.
  ['post', '/execute', 'executor'],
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
      case 'agent-operator':
        expect(bearer && !anonymousAllowed).toBe(true);
        expect(operation['x-required-role']).toBe('agent-operator');
        break;
      case 'executor':
        expect(bearer && !anonymousAllowed).toBe(true);
        expect(operation['x-required-role']).toBe('executor');
        break;
    }
  });

  // ADR-049 B9: the closed vocabulary of the execution route, written by
  // hand in the document, is exactly the route's table. That the route emits
  // nothing outside the table is proven on the wire, below.
  it('every execute error code is documented, and the document names no other', () => {
    const documented = (
      paths['/execute']!.post as unknown as { 'x-error-codes': string[] }
    )['x-error-codes'];
    expect([...documented].sort()).toEqual(Object.keys(EXECUTE_ERRORS).sort());
    // Each status the route can answer is a documented response.
    const responses = Object.keys(
      (
        paths['/execute']!.post as unknown as {
          responses: Record<string, unknown>;
        }
      ).responses
    );
    for (const { status } of Object.values(EXECUTE_ERRORS)) {
      expect(responses, String(status)).toContain(String(status));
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
 * ADR-049 B9 on the wire: what the execution route actually answers.
 *
 * The table above is compared with the document; this compares it with the
 * responses. Every refusal the route can be driven into — at each layer a
 * request crosses (the route's own parser ahead of authentication, the shared
 * gate, the body schema, the allowlist, the runtime) — is sent to the live
 * app, and every non-2xx answer must carry a code of `EXECUTE_ERRORS` with
 * that code's status. A path that escaped to the server's generic handler
 * (`INTERNAL_ERROR`, `VALIDATION_ERROR`, a body-parser problem document)
 * fails here, whatever the document says.
 */
describe('the execution route emits its closed vocabulary and nothing else', () => {
  let server: HTTPRegistryServer | undefined;
  let app: Express;
  let fixture: ReturnType<typeof executeFixture>;
  let executor: string;
  let user: string;

  beforeAll(async () => {
    fixture = executeFixture({
      timeoutMs: 200,
      rate: { windowMs: 60_000, max: 100 },
    });
    server = new HTTPRegistryServer({ port: 0, execute: fixture.config });
    app = server.getApp();
    executor = await executorToken(server, 'vocabexec');
    user = await registerUser(app, 'vocabuser');
  });

  afterAll(async () => {
    await server?.stop();
  });

  const ECHO = { kind: 'persona', target: 'Echo', input: 'hello' };
  const echoBytes = Buffer.from(JSON.stringify(ECHO));

  /** A raw request: bytes sent as given, headers as given. */
  const raw = (
    token: string | null,
    headers: Readonly<Record<string, string>>,
    body: Buffer | string
  ) => {
    const call = request(app).post('/api/v1/execute');
    return (
      token === null ? call : call.set('Authorization', `Bearer ${token}`)
    )
      .set(headers)
      .serialize((data: unknown) => data as string)
      .send(body);
  };
  const json = { 'Content-Type': 'application/json' };

  it('answers every refusal from EXECUTE_ERRORS, at its status', async () => {
    const gzip = gzipSync(echoBytes);
    // Body-level refusals are sent both anonymous and as the executor: an
    // anonymous one is refused by the gate (or, for a body that is not JSON
    // or announces more than the route reads, ahead of it, unread), the
    // executor's by the route's parser — both must stay closed.
    const bodyCases: readonly [
      string,
      Record<string, string>,
      Buffer | string,
    ][] = [
      ['malformed JSON', json, '{"kind":'],
      ['a JSON array', json, '[1,2]'],
      ['a JSON string', json, '"persona"'],
      [
        'an unsupported charset',
        { 'Content-Type': 'application/json; charset=latin1' },
        echoBytes,
      ],
      [
        'an unsupported content encoding',
        { ...json, 'Content-Encoding': 'compress' },
        echoBytes,
      ],
      ['corrupt gzip', { ...json, 'Content-Encoding': 'gzip' }, 'not gzip'],
      [
        'truncated gzip',
        { ...json, 'Content-Encoding': 'gzip' },
        gzip.subarray(0, gzip.length - 12),
      ],
      [
        'corrupt deflate',
        { ...json, 'Content-Encoding': 'deflate' },
        'not deflate',
      ],
      ['corrupt brotli', { ...json, 'Content-Encoding': 'br' }, 'not brotli'],
      [
        'a body over the limit',
        json,
        JSON.stringify({
          ...ECHO,
          input: 'x'.repeat(EXECUTE_BODY_LIMIT_BYTES),
        }),
      ],
      [
        'a form body',
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        'kind=persona&target=Echo&input=x',
      ],
      ['a text body', { 'Content-Type': 'text/plain' }, 'hello'],
    ];
    const answered: { label: string; status: number; body: unknown }[] = [];
    const send = async (
      label: string,
      pending: ReturnType<typeof raw>
    ): Promise<void> => {
      const response = await pending;
      answered.push({ label, status: response.status, body: response.body });
    };

    for (const [label, headers, body] of bodyCases) {
      await send(`${label} (anonymous)`, raw(null, headers, body));
      await send(`${label} (executor)`, raw(executor, headers, body));
    }
    await send('no token', raw(null, json, JSON.stringify(ECHO)));
    await send(
      'a user without the role',
      raw(user, json, JSON.stringify(ECHO))
    );
    await send('an empty object', raw(executor, json, '{}'));
    await send(
      'an undeclared field',
      raw(executor, json, JSON.stringify({ ...ECHO, model: 'x' }))
    );
    await send(
      'images on a route that did not open them',
      raw(
        executor,
        json,
        JSON.stringify({
          ...ECHO,
          images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
        })
      )
    );
    await send(
      'an unlisted target',
      raw(executor, json, JSON.stringify({ ...ECHO, target: 'Hidden' }))
    );

    fixture.provider.behaviour = async () => {
      throw new Error('MARKER-upstream');
    };
    await send('a provider failure', raw(executor, json, JSON.stringify(ECHO)));
    fixture.provider.behaviour = untilAborted;
    await send('a deadline', raw(executor, json, JSON.stringify(ECHO)));
    fixture.provider.behaviour = async () => ({
      content: 'AKIAABCDEFGHIJKLMNOP',
      finishReason: 'stop',
    });
    await send(
      'a contract refusal',
      raw(executor, json, JSON.stringify({ ...ECHO, target: 'Guarded' }))
    );

    const table = EXECUTE_ERRORS as Record<string, { status: number }>;
    for (const { label, status, body } of answered) {
      const code = (body as { error?: { code?: unknown } }).error?.code;
      expect(
        typeof code === 'string' && code in table,
        `${label}: ${status} ${JSON.stringify(body)}`
      ).toBe(true);
      expect(status, `${label}: ${String(code)}`).toBe(
        table[code as string]!.status
      );
    }
    // The battery reached every layer, not only the parser.
    expect(
      new Set(
        answered.map(
          ({ body }) => (body as { error: { code: string } }).error.code
        )
      )
    ).toEqual(
      new Set([
        'EXECUTE_INVALID_BODY',
        'EXECUTE_BODY_TOO_LARGE',
        'UNAUTHORIZED',
        'FORBIDDEN',
        'EXECUTE_NOT_FOUND',
        'EXECUTE_PROVIDER_FAILED',
        'EXECUTE_TIMEOUT',
        'EXECUTE_CONTRACT_REFUSED',
      ])
    );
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
    // With agent instantiation enabled, so every documented operation is
    // served (ADR-044 D8); `agents-off.test.ts` proves the default serves none.
    server = new HTTPRegistryServer({
      port: 0,
      // The artifact, version and search routes exist over a registry
      // (ADR-056); without one they are a single 503 gate.
      registry: await memoryRegistry(),
      agents: { host: agentHost(), templates: ['Concierge'] },
      execute: executeFixture().config,
    });
    app = server.getApp();
    token = await operatorToken(server, 'openapiops');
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
