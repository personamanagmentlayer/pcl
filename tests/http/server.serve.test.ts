/**
 * `serveHttp`, the launcher behind `pcl serve http` (ADR-033).
 *
 * What it owes an operator: it binds this machine unless told otherwise, it
 * refuses an unsafe configuration with exit 2 before listening, it says when
 * it cannot listen with exit 1, it creates the operator account before the
 * first request, and it stops — gracefully, and within a bound even when a
 * client holds a connection open.
 *
 * Every bind is on 127.0.0.1 with port 0, so nothing races another process.
 */

import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import request from 'supertest';
import {
  DEFAULT_HOST,
  HTTPRegistryServer,
  SERVE_HTTP_EXIT,
  serveHttp,
} from '../../src/http/server.js';
import { OPERATOR_ENV } from '../../src/http/utils/operator.js';

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  body: () => Promise<T>
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await body();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function occupyPort(): Promise<{
  port: number;
  release: () => Promise<void>;
}> {
  const holder: Server = createServer();
  await new Promise<void>((resolve) =>
    holder.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = holder.address() as AddressInfo;
  return {
    port,
    release: () =>
      new Promise<void>((resolve) => holder.close(() => resolve())),
  };
}

describe('the default bind', () => {
  it('is loopback, not every interface', async () => {
    expect(DEFAULT_HOST).toBe('127.0.0.1');

    const server = new HTTPRegistryServer({ port: 0 });
    await server.start();
    try {
      expect(server.getAddress()?.host).toBe('127.0.0.1');
    } finally {
      await server.stop();
    }
  });
});

describe('serveHttp', () => {
  it('answers exit 2 for a refused configuration, and listens on nothing', async () => {
    const code = await withEnv(
      { NODE_ENV: 'production', JWT_SECRET: undefined },
      () => serveHttp({ port: 0, signal: AbortSignal.abort() })
    );

    expect(code).toBe(SERVE_HTTP_EXIT.CONFIGURATION);
  });

  it('answers exit 2 for a half-written operator account', async () => {
    const code = await withEnv(
      { [OPERATOR_ENV.username]: 'ops', [OPERATOR_ENV.email]: undefined },
      () => serveHttp({ port: 0, signal: AbortSignal.abort() })
    );

    expect(code).toBe(SERVE_HTTP_EXIT.CONFIGURATION);
  });

  it('answers exit 1 when the port is taken', async () => {
    const { port, release } = await occupyPort();
    try {
      const code = await serveHttp({
        port,
        host: '127.0.0.1',
        signal: new AbortController().signal,
      });
      expect(code).toBe(SERVE_HTTP_EXIT.FAILED);
    } finally {
      await release();
    }
  });

  it('serves until aborted, then stops gracefully with exit 0', async () => {
    const controller = new AbortController();
    const { port, release } = await occupyPort();
    await release();

    const running = serveHttp({ port, signal: controller.signal });

    // Poll until the listener is up rather than sleeping a fixed time. The
    // bound is a deadline, not an attempt count: under a loaded run fifty
    // 50 ms attempts can all land before the listener, though nothing is
    // wrong. It returns as soon as the server answers.
    await vi.waitFor(
      async () => {
        const status = await fetch(`http://127.0.0.1:${port}/health`)
          .then((r) => r.status)
          .catch(() => 0);
        expect(status).toBe(200);
      },
      { timeout: 20_000, interval: 50 }
    );

    controller.abort();
    await expect(running).resolves.toBe(SERVE_HTTP_EXIT.OK);
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });
});

describe('the operator account is created before the first request', () => {
  it('can sign in and reach an operator route the moment the server listens', async () => {
    await withEnv(
      {
        [OPERATOR_ENV.username]: 'seededops',
        [OPERATOR_ENV.email]: 'seededops@example.com',
        [OPERATOR_ENV.password]: 'SecurePass123',
      },
      async () => {
        const server = new HTTPRegistryServer({ port: 0 });
        await server.start();
        try {
          const app = server.getApp();

          // Nobody can take the name: it is already registered.
          const squat = await request(app).post('/api/v1/auth/register').send({
            username: 'seededops',
            email: 'squatter@example.com',
            password: 'SecurePass123',
          });
          expect(squat.status).toBe(409);

          const login = await request(app)
            .post('/api/v1/auth/login')
            .send({ username: 'seededops', password: 'SecurePass123' });
          expect(login.status).toBe(200);
          expect(login.body.data.user.roles).toEqual(['user', 'operator']);

          const profiler = await request(app)
            .get('/api/v1/profiler/memory')
            .set('Authorization', `Bearer ${login.body.data.token}`);
          expect(profiler.status).toBe(200);
        } finally {
          await server.stop();
        }
      }
    );
  });

  it('refuses to start when the name is already held with another password', async () => {
    await withEnv(
      {
        [OPERATOR_ENV.username]: 'heldops',
        [OPERATOR_ENV.email]: 'heldops@example.com',
        [OPERATOR_ENV.password]: 'SecurePass123',
      },
      async () => {
        const first = new HTTPRegistryServer({ port: 0 });
        // Someone registered the name in this process before the operator
        // was designated, with their own password.
        const registered = await request(first.getApp())
          .post('/api/v1/auth/register')
          .send({
            username: 'heldops',
            email: 'someone@example.com',
            password: 'OtherPass456',
          });
        expect(registered.status).toBe(201);

        await expect(first.start()).rejects.toThrow(
          /operator account could not be created/
        );
        await first.stop();
      }
    );
  });
});

describe('stopping', () => {
  it('closes a connection still sending its request once the shutdown bound passes', async () => {
    // A client that sent half a request line holds its connection open, and
    // Server.close waits for it — until the header timeout, a minute. The
    // shutdown bound closes it instead.
    const server = new HTTPRegistryServer({
      port: 0,
      shutdownTimeoutMs: 200,
    });
    await server.start();
    const { port } = server.getAddress()!;

    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => {
      // The forced close resets this socket; that is the point.
    });
    await new Promise<void>((resolve) =>
      socket.once('connect', () => resolve())
    );
    socket.write('GET /health HTTP/1.1\r\nHost: x\r\n');

    const started = Date.now();
    await expect(server.stop()).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5_000);
    socket.destroy();
  });
});
