/**
 * The permissive CORS origin is taken only when the environment asks for it.
 *
 * `setupMiddleware` read `NODE_ENV === 'production'` to decide between the
 * restricted origin list and `this.config.cors.origin`, whose default is `'*'`.
 * So a deployment that never set the variable — the case nothing announced —
 * served a wildcard origin it had not configured, and any site could read the
 * responses of every endpoint that does not require a credential.
 *
 * Not more than that: with `credentials: true` the `cors` package still answers
 * `*`, and a browser refuses to send credentials to a wildcard. So this was
 * never a cross-site read of *authenticated* responses — it was an unasked-for
 * one of everything else.
 *
 * The posture is decided once now (`utils/environment`), and these tests pin
 * the polarity at the edge rather than in the helper: the header on the wire is
 * the only thing a browser acts on.
 */

import request from 'supertest';
import type { Express } from 'express';

import { HTTPRegistryServer } from '../../src/http/server.js';

const ORIGIN = 'https://unrelated.example';

/** A server built **after** the environment is set: CORS is wired in the ctor. */
function serve(nodeEnv: string | undefined): {
  app: Express;
  stop: () => Promise<void>;
} {
  const previous = process.env.NODE_ENV;
  const previousAllowed = process.env.ALLOWED_ORIGINS;
  delete process.env.ALLOWED_ORIGINS;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;

  const server = new HTTPRegistryServer({ port: 0 });
  const app = server.getApp();

  if (previous === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previous;
  if (previousAllowed !== undefined) {
    process.env.ALLOWED_ORIGINS = previousAllowed;
  }

  return { app, stop: () => server.stop() };
}

describe('CORS origin by deployment posture', () => {
  /**
   * Asserted as **absence**, not as inequality.
   *
   * The first version of this suite checked `not '*'` and `not ORIGIN`, and a
   * substituted localhost array satisfied both while reflecting the Origin of
   * any page running on localhost. "Granted nothing" is the property; only the
   * missing header expresses it.
   */
  async function grantsNothing(app: Express, origin: string): Promise<void> {
    const response = await request(app).get('/health').set('Origin', origin);

    expect(response.headers).not.toHaveProperty('access-control-allow-origin');
    expect(response.headers).not.toHaveProperty(
      'access-control-allow-credentials'
    );
  }

  it('grants nothing to any origin when NODE_ENV is not set', async () => {
    // The defect: this configuration answered `*`, and then — after the first
    // fix — reflected localhost origins with credentials.
    const { app, stop } = serve(undefined);
    try {
      await grantsNothing(app, ORIGIN);
      await grantsNothing(app, 'http://localhost:3000');
      await grantsNothing(app, 'http://localhost:5173');
    } finally {
      await stop();
    }
  });

  it('grants nothing when NODE_ENV is misspelled', async () => {
    const { app, stop } = serve('producton');
    try {
      await grantsNothing(app, ORIGIN);
      await grantsNothing(app, 'http://localhost:3000');
    } finally {
      await stop();
    }
  });

  it('grants nothing in production with no origin configured', async () => {
    const { app, stop } = serve('production');
    try {
      await grantsNothing(app, ORIGIN);
      await grantsNothing(app, 'http://localhost:3000');
    } finally {
      await stop();
    }
  });

  it('still allows the configured wildcard in an explicit development run', async () => {
    // The inversion must not take local cross-origin work away from a
    // developer who asked for it by naming their environment.
    const { app, stop } = serve('development');
    try {
      const response = await request(app).get('/health').set('Origin', ORIGIN);

      expect(response.headers['access-control-allow-origin']).toBe('*');
    } finally {
      await stop();
    }
  });

  it('allows an origin the operator listed, whatever the posture', async () => {
    const previous = process.env.ALLOWED_ORIGINS;
    process.env.ALLOWED_ORIGINS = ORIGIN;
    const previousEnv = process.env.NODE_ENV;
    delete process.env.NODE_ENV;

    const server = new HTTPRegistryServer({ port: 0 });
    try {
      const response = await request(server.getApp())
        .get('/health')
        .set('Origin', ORIGIN);

      expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
    } finally {
      await server.stop();
      if (previous === undefined) delete process.env.ALLOWED_ORIGINS;
      else process.env.ALLOWED_ORIGINS = previous;
      if (previousEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnv;
    }
  });
});
