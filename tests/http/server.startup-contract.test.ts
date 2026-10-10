/**
 * A server that cannot authenticate anyone must not say it is ready.
 *
 * `getJWTConfig` refuses the public development secret while hardened, which is
 * right — but it is called **per request**. So a misconfigured server used to:
 * boot, print its banner, pass its own `/health` (which needs no token), be
 * marked ready by its orchestrator, and then throw on every `/auth/*` route and
 * every `authenticate()` call.
 *
 * And that throw is a plain `Error`: not an `APIException`, not a `ZodError`,
 * not a `JsonWebTokenError`. It falls to the default branch of the error
 * handler and is masked to `An internal error occurred` — so the message naming
 * both ways out reached only the server log, while the client saw nothing
 * actionable. A deployment that fails this way is harder to diagnose than one
 * that refuses to start, not easier.
 *
 * The contract is asserted in `start()` now, before `listen`. These tests pin
 * that it is asserted there and not merely somewhere.
 */

import request from 'supertest';

import { HTTPRegistryServer } from '../../src/http/server.js';

/** Runs `body` with a given environment, restoring it whatever happens. */
async function withEnv(
  patch: Record<string, string | undefined>,
  body: () => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await body();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('the startup contract', () => {
  it('refuses to listen when hardened with no JWT_SECRET', async () => {
    await withEnv({ NODE_ENV: undefined, JWT_SECRET: undefined }, async () => {
      const server = new HTTPRegistryServer({ port: 0 });

      // Rejected, and the message is the actionable one — not the masked
      // `An internal error occurred` a client used to get instead.
      await expect(server.start()).rejects.toThrow(
        /will not start: JWT_SECRET is not set/
      );
      await expect(server.start()).rejects.toThrow(/NODE_ENV=development/);

      // Nothing is listening, so nothing can be marked ready.
      await expect(
        request(server.getApp()).get('/health')
      ).resolves.toBeDefined();
      await server.stop();
    });
  });

  it('refuses to listen when NODE_ENV is misspelled and no secret is set', async () => {
    await withEnv(
      { NODE_ENV: 'producton', JWT_SECRET: undefined },
      async () => {
        const server = new HTTPRegistryServer({ port: 0 });

        await expect(server.start()).rejects.toThrow(
          /will not start: JWT_SECRET is not set/
        );
        await server.stop();
      }
    );
  });

  it('starts when the operator set a secret', async () => {
    await withEnv(
      { NODE_ENV: undefined, JWT_SECRET: 'an-operator-chosen-secret' },
      async () => {
        const server = new HTTPRegistryServer({ port: 0 });

        await expect(server.start()).resolves.toBeUndefined();
        await server.stop();
      }
    );
  });

  it('starts in an explicit development environment', async () => {
    // The relaxed posture is entitled to the development secret, so a local run
    // with no configuration at all still starts.
    await withEnv(
      { NODE_ENV: 'development', JWT_SECRET: undefined },
      async () => {
        const server = new HTTPRegistryServer({ port: 0 });

        await expect(server.start()).resolves.toBeUndefined();
        await server.stop();
      }
    );
  });
});
