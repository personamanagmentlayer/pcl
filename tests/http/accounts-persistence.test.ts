/**
 * Accounts live in the registry the server serves (ADR-065).
 *
 * The defect this closes: accounts were kept in the server's memory while
 * the artefacts they own were persisted, so a restart handed a returning
 * user a new principal id and took away write access to everything they had
 * created. Here a real server is started, stopped and started again over the
 * same store — a JSON file, then a SQLite file — and the same person keeps
 * the same principal, the same grants and the same refresh session. The
 * disclosure policy of ADR-056 (404 for what the caller may not read, 403 for
 * what it may read but not change) holds across the restart, and privileged
 * designations are not carried over: they follow the environment.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTTPRegistryServer } from '../../src/http/server.js';
import { JSONFileBackend } from '../../src/registry/backends/json-file.js';
import { SQLiteBackend } from '../../src/registry/backends/sqlite.js';
import type { IBackend } from '../../src/registry/interfaces.js';
import { RegistryManager } from '../../src/registry/manager.js';

// `better-sqlite3` is not installed on this host: Node's own SQLite engine
// behind the same API, as the registry backend suites run it.
vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } =
    await import('../registry/backends/node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

const PASSWORD = 'SecurePass123';

interface Running {
  readonly server: HTTPRegistryServer;
  readonly backend: IBackend;
  readonly base: string;
}

const kinds: readonly [string, (dir: string) => IBackend][] = [
  [
    'a JSON-file registry',
    (dir) => new JSONFileBackend({ filePath: join(dir, 'registry.json') }),
  ],
  [
    'a SQLite registry',
    (dir) => new SQLiteBackend({ filename: join(dir, 'registry.db') }),
  ],
];

describe.each(kinds)('accounts across a restart, over %s', (_kind, open) => {
  let dir: string;
  let running: Running | null = null;

  async function start(): Promise<Running> {
    const backend = open(dir);
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const registry = new RegistryManager({
      backend,
      principal: { id: 'http-server:test' },
    });
    const server = new HTTPRegistryServer({
      port: 0,
      host: '127.0.0.1',
      registry,
    });
    await server.start();
    const address = server.getAddress();
    if (address === null) throw new Error('the server is not listening');
    running = {
      server,
      backend,
      base: `http://127.0.0.1:${address.port}/api/v1`,
    };
    return running;
  }

  async function stop(): Promise<void> {
    if (running === null) return;
    await running.server.stop();
    await running.backend.disconnect();
    running = null;
  }

  async function call(
    run: Running,
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {}
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${run.base}${path}`, {
      method,
      headers: {
        ...(options.body !== undefined && {
          'content-type': 'application/json',
        }),
        ...(options.token !== undefined && {
          authorization: `Bearer ${options.token}`,
        }),
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  async function register(run: Running, username: string) {
    const response = await call(run, 'POST', '/auth/register', {
      body: { username, email: `${username}@example.com`, password: PASSWORD },
    });
    expect(response.status).toBe(201);
    return response.body.data as {
      user: { id: string };
      token: string;
      refreshToken: string;
    };
  }

  async function login(run: Running, username: string) {
    const response = await call(run, 'POST', '/auth/login', {
      body: { username, password: PASSWORD },
    });
    return response;
  }

  async function createArtifact(
    run: Running,
    token: string,
    name: string,
    published: boolean
  ): Promise<string> {
    const response = await call(run, 'POST', '/artifacts', {
      token,
      body: {
        type: 'persona',
        metadata: {
          name,
          description: `Restart fixture ${name}`,
          version: '1.0.0',
          tags: ['restart'],
        },
        source: `persona ${name.replaceAll(' ', '')} { name: "x" }`,
        published,
      },
    });
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-accounts-restart-'));
  });

  afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the principal, its write access and its session after a restart', async () => {
    const first = await start();
    const ada = await register(first, 'restartada');
    const eve = await register(first, 'restarteve');
    const draft = await createArtifact(first, ada.token, 'Ada Draft', false);
    const shared = await createArtifact(first, ada.token, 'Ada Public', true);
    await stop();

    const second = await start();

    // Same person, same principal id: the owner on the access lists.
    const signedIn = await login(second, 'restartada');
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.user.id).toBe(ada.user.id);

    // Write access survives, with a token from either side of the restart.
    for (const token of [ada.token, signedIn.body.data.token as string]) {
      const updated = await call(second, 'PUT', `/artifacts/${draft}`, {
        token,
        body: { metadata: { description: 'Edited after a restart' } },
      });
      expect(updated.status).toBe(200);
    }

    // The refresh session issued before the restart is spent once.
    const refreshed = await call(second, 'POST', '/auth/refresh', {
      body: { refreshToken: ada.refreshToken },
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.user.id).toBe(ada.user.id);
    const replayed = await call(second, 'POST', '/auth/refresh', {
      body: { refreshToken: ada.refreshToken },
    });
    expect(replayed.status).toBe(401);

    // The disclosure policy holds: 404 for what eve may not read, 403 for
    // what she may read but not change.
    const eveAgain = await login(second, 'restarteve');
    expect(eveAgain.body.data.user.id).toBe(eve.user.id);
    const eveToken = eveAgain.body.data.token as string;
    const hidden = await call(second, 'PUT', `/artifacts/${draft}`, {
      token: eveToken,
      body: { metadata: { description: 'Hijacked by a stranger' } },
    });
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('ARTIFACT_NOT_FOUND');
    const visible = await call(second, 'PUT', `/artifacts/${shared}`, {
      token: eveToken,
      body: { metadata: { description: 'Hijacked by a stranger' } },
    });
    expect(visible.status).toBe(403);

    // The name stays taken: uniqueness is the store's.
    const taken = await call(second, 'POST', '/auth/register', {
      body: {
        username: 'RESTARTADA',
        email: 'other@example.com',
        password: PASSWORD,
      },
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('USERNAME_TAKEN');
  });

  it('does not carry a privileged designation over a restart', async () => {
    const first = await start();
    await first.server.getAccounts().seedOperatorAccount({
      username: 'restartops',
      email: 'restartops@example.com',
      password: PASSWORD,
    });
    const before = await login(first, 'restartops');
    const allowed = await call(first, 'GET', '/health/status', {
      token: before.body.data.token,
    });
    expect(allowed.status).toBe(200);
    await stop();

    // Started without the designation: the account exists, the role does not.
    const second = await start();
    const after = await login(second, 'restartops');
    expect(after.status).toBe(200);
    expect(after.body.data.user.roles).toEqual(['user']);
    const refused = await call(second, 'GET', '/health/status', {
      token: after.body.data.token,
    });
    expect(refused.status).toBe(403);
  });

  it('erases an account on request, password required, and leaves its artefacts to an administrator', async () => {
    const run = await start();
    const ada = await register(run, 'eraseada');
    const draft = await createArtifact(run, ada.token, 'Erase Draft', false);

    const noPassword = await call(run, 'DELETE', '/auth/me', {
      token: ada.token,
      body: {},
    });
    expect(noPassword.status).toBe(400);
    const wrong = await call(run, 'DELETE', '/auth/me', {
      token: ada.token,
      body: { password: 'WrongPass123' },
    });
    expect(wrong.status).toBe(401);

    const erased = await call(run, 'DELETE', '/auth/me', {
      token: ada.token,
      body: { password: PASSWORD },
    });
    expect(erased.status).toBe(200);

    // The token names no one now; neither does the refresh session.
    expect(
      (await call(run, 'GET', '/auth/me', { token: ada.token })).status
    ).toBe(401);
    expect(
      (
        await call(run, 'POST', '/auth/refresh', {
          body: { refreshToken: ada.refreshToken },
        })
      ).status
    ).toBe(401);
    expect((await login(run, 'eraseada')).status).toBe(401);

    // The artefact is still there, owned by the erased id.
    const admin = new RegistryManager({
      backend: run.backend,
      principal: { id: 'local:tester', admin: true },
    });
    const kept = await admin.read(draft);
    expect(kept.ok && kept.value?.access?.owner).toBe(ada.user.id);

    // A new account of the same name is a different principal.
    const again = await register(run, 'eraseada');
    expect(again.user.id).not.toBe(ada.user.id);
    const foreign = await call(run, 'GET', `/artifacts/${draft}`, {
      token: again.token,
    });
    expect(foreign.status).toBe(404);
  });
});
