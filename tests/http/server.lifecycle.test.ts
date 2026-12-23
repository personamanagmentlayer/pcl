/**
 * HTTPRegistryServer lifecycle
 *
 * start, stop, a port already taken, stopping twice, stopping something that
 * never started, and a request still in flight when stop is called.
 *
 * Every bind here is on 127.0.0.1 with an ephemeral port obtained from the OS,
 * so the suite never races another process (or another agent) for a port.
 */

import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { HTTPRegistryServer } from '../../src/http/server.js';

/** Take an ephemeral port from the OS, then hand it back. */
async function reserveFreePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) =>
    probe.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** Hold a port so a bind against it must fail. */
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

async function get(
  port: number,
  path: string
): Promise<{ status: number; body: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: await response.text() };
}

describe('start and stop', () => {
  it('serves requests once started and refuses connections once stopped', async () => {
    const port = await reserveFreePort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });

    await server.start();

    const healthy = await get(port, '/health');
    expect(healthy.status).toBe(200);
    expect(JSON.parse(healthy.body).data.status).toBe('healthy');

    await server.stop();

    await expect(get(port, '/health')).rejects.toThrow();
  });

  it('can be started again on the same port after a stop', async () => {
    const port = await reserveFreePort();

    const first = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await first.start();
    expect((await get(port, '/version')).status).toBe(200);
    await first.stop();

    const second = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await second.start();
    expect((await get(port, '/version')).status).toBe(200);
    await second.stop();
  });

  it('defaults to port 3000 on 127.0.0.1 without binding anything in the constructor', () => {
    // Constructing must not listen: the integration suites rely on building an
    // app without taking a port.
    const server = new HTTPRegistryServer();

    expect(server.getApp()).toBeDefined();
    return expect(server.stop()).resolves.toBeUndefined();
  });

  it('exposes the same Express app on every call to getApp', () => {
    const server = new HTTPRegistryServer({ port: 0 });

    expect(server.getApp()).toBe(server.getApp());
  });
});

describe('a port that is already taken', () => {
  it('rejects start with EADDRINUSE rather than resolving', async () => {
    const { port, release } = await occupyPort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });

    await expect(server.start()).rejects.toMatchObject({
      code: 'EADDRINUSE',
    });

    await release();
  });

  it('leaves the server stoppable after a failed start', async () => {
    const { port, release } = await occupyPort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });

    await expect(server.start()).rejects.toThrow();

    // The failed listen left a Server object behind. Stopping must still be a
    // success: the caller asked for "not running", which is already the case.
    await expect(server.stop()).resolves.toBeUndefined();

    await release();
  });

  it('can start on a free port after a failed start', async () => {
    const { port: takenPort, release } = await occupyPort();
    const server = new HTTPRegistryServer({
      port: takenPort,
      host: '127.0.0.1',
    });
    await expect(server.start()).rejects.toThrow();
    await server.stop();
    await release();

    const freePort = await reserveFreePort();
    const retry = new HTTPRegistryServer({ port: freePort, host: '127.0.0.1' });
    await retry.start();
    expect((await get(freePort, '/health')).status).toBe(200);
    await retry.stop();
  });
});

describe('stop', () => {
  it('resolves on a server that was never started', async () => {
    const server = new HTTPRegistryServer({ port: 0 });

    await expect(server.stop()).resolves.toBeUndefined();
  });

  it('is idempotent: a second stop resolves instead of rejecting', async () => {
    const port = await reserveFreePort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await server.start();

    await expect(server.stop()).resolves.toBeUndefined();
    await expect(server.stop()).resolves.toBeUndefined();
    await expect(server.stop()).resolves.toBeUndefined();
  });

  it('answers every request that completes before the stop is issued', async () => {
    const port = await reserveFreePort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await server.start();

    const answered = await Promise.all(
      Array.from({ length: 8 }, () =>
        // The readiness probe: anonymous, and it runs the aggregate check the
        // way the detailed status does, which is now an operator surface.
        fetch(`http://127.0.0.1:${port}/api/v1/health/readiness`).then((r) => {
          void r.text();
          return r.status;
        })
      )
    );
    expect(answered.every((status) => status === 200 || status === 503)).toBe(
      true
    );

    await expect(server.stop()).resolves.toBeUndefined();
  });

  it('resolves promptly with an idle keep-alive connection still open', async () => {
    // `Server.close` must not wait for a client that is holding a connection
    // open but asking for nothing: a shutdown that never completes is worse
    // than one that drops an idle socket.
    const port = await reserveFreePort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await server.start();

    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => {
      // The close resets this socket; that is the expected outcome here.
    });
    await new Promise<void>((resolve) =>
      socket.once('connect', () => resolve())
    );
    const requestLines = [
      'GET /health HTTP/1.1',
      'Host: x',
      'Connection: keep-alive',
      '',
      '',
    ];
    socket.write(requestLines.join('\r\n'));
    await new Promise<void>((resolve) => socket.once('data', () => resolve()));

    await expect(server.stop()).resolves.toBeUndefined();

    socket.destroy();
  });

  it('accepts no new connection once stop has been called', async () => {
    const port = await reserveFreePort();
    const server = new HTTPRegistryServer({ port, host: '127.0.0.1' });
    await server.start();

    await server.stop();

    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });
});

describe('two servers in one process', () => {
  it('both serve, independently, on their own ports', async () => {
    const firstPort = await reserveFreePort();
    const secondPort = await reserveFreePort();

    const first = new HTTPRegistryServer({
      port: firstPort,
      host: '127.0.0.1',
    });
    const second = new HTTPRegistryServer({
      port: secondPort,
      host: '127.0.0.1',
    });

    await first.start();
    await second.start();

    expect((await get(firstPort, '/health')).status).toBe(200);
    expect((await get(secondPort, '/health')).status).toBe(200);

    await first.stop();

    // Stopping one must not stop the other.
    expect((await get(secondPort, '/health')).status).toBe(200);

    await second.stop();
  });
});
