/**
 * Authentication and authorization middleware
 *
 * These are the gates in front of every mutating route, so each test names the
 * exact status, the exact error code and the actionable part of the message —
 * a test that passes on the wrong refusal proves nothing.
 *
 * The accounts are real: `authenticate` reads the subject of a token from the
 * user store and takes its roles from there, so a token for a subject nobody
 * registered is refused. The fixtures register through the service, the way
 * the API does.
 */

import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from 'express';
import {
  createAuthMiddleware,
  requireRole,
} from '../../../src/http/middleware/auth';
import { createAccountService } from '../../../src/http/services/auth.service';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { signRefreshToken, signToken } from '../../../src/http/utils/jwt';
import type { JWTPayload } from '../../../src/http/utils/jwt';

interface Captured {
  status?: number;
  body?: unknown;
}

function makeRes(captured: Captured, done: () => void = () => {}): Response {
  const res = {
    status(code: number) {
      captured.status = code;
      return res;
    },
    // A refusal is a problem document (`application/problem+json`).
    type() {
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      done();
      return res;
    },
  } as unknown as Response;
  return res;
}

/**
 * Runs a credential middleware until it answers or calls `next`: it resolves
 * the account in the store asynchronously and returns nothing to await.
 */
function run(
  handler: RequestHandler,
  req: Request,
  captured: Captured,
  next: (...args: unknown[]) => unknown = vi.fn()
): Promise<void> {
  return new Promise<void>((resolve) => {
    handler(req, makeRes(captured, resolve), ((...args: unknown[]) => {
      next(...args);
      resolve();
    }) as NextFunction);
  });
}

const store = new MemoryBackend();
const accounts = createAccountService(store);
const { authenticate, optionalAuthenticate } = createAuthMiddleware(accounts);

function makeReq(authorization?: string, user?: JWTPayload): Request {
  return {
    headers: authorization === undefined ? {} : { authorization },
    user,
  } as unknown as Request;
}

let gate: { id: string; username: string; email: string };

beforeAll(async () => {
  await store.connect();
  const registered = await accounts.registerUser({
    username: 'gate',
    email: 'gate@example.com',
    password: 'SecurePass123',
  });
  gate = {
    id: registered.user.id,
    username: registered.user.username,
    email: registered.user.email,
  };
});

/** A correctly signed access token for the registered gate user. */
function tokenFor(roles: string[]): string {
  return signToken({
    sub: gate.id,
    username: gate.username,
    email: gate.email,
    roles,
  });
}

function errorBody(captured: Captured): {
  success: boolean;
  error: { code: string; message: string; timestamp: string };
} {
  return captured.body as {
    success: boolean;
    error: { code: string; message: string; timestamp: string };
  };
}

describe('authenticate', () => {
  it('admits a request carrying a valid Bearer token and populates req.user', async () => {
    const req = makeReq(`Bearer ${tokenFor(['user'])}`);
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, req, captured, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
    expect(req.user?.sub).toBe(gate.id);
    expect(req.user?.roles).toEqual(['user']);
  });

  it('takes the roles from the store, not from the token', async () => {
    // Correctly signed, claiming a role the account does not hold.
    const req = makeReq(`Bearer ${tokenFor(['user', 'operator', 'admin'])}`);
    const next = vi.fn();

    await run(authenticate, req, {}, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.roles).toEqual(['user']);
  });

  it('sees a role granted after the token was signed', async () => {
    await accounts.registerUser({
      username: 'promoted',
      email: 'promoted@example.com',
      password: 'SecurePass123',
    });
    // Sign in as the plain user, then promote the account.
    const signedIn = await accounts.loginUser({
      username: 'promoted',
      password: 'SecurePass123',
    });
    await accounts.seedOperatorAccount({
      username: 'promoted',
      email: 'promoted@example.com',
      password: 'SecurePass123',
    });

    const req = makeReq(`Bearer ${signedIn.token}`);
    await run(authenticate, req, {}, vi.fn());

    expect(signedIn.user.roles).toEqual(['user']);
    expect(req.user?.roles).toEqual(['user', 'operator']);
  });

  it('refuses a request with no Authorization header', async () => {
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).success).toBe(false);
    expect(errorBody(captured).error.code).toBe('UNAUTHORIZED');
    expect(errorBody(captured).error.message).toBe(
      'No authentication token provided'
    );
  });

  it.each([
    ['an empty header', ''],
    ['a bare token with no scheme', 'abc.def.ghi'],
    ['the wrong scheme', 'Basic abc.def.ghi'],
    ['a lowercase scheme', 'bearer abc.def.ghi'],
    ['more than two parts', 'Bearer abc def'],
  ])('refuses %s as "no token provided"', async (_label, header) => {
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(header), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'No authentication token provided'
    );
  });

  it('refuses a token whose signature does not verify, naming it invalid', async () => {
    const tampered = `${tokenFor(['user']).slice(0, -4)}AAAA`;
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(`Bearer ${tampered}`), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.code).toBe('UNAUTHORIZED');
    expect(errorBody(captured).error.message).toBe(
      'Invalid authentication token'
    );
  });

  it('refuses an expired token with a message distinct from an invalid one', async () => {
    const expired = signToken(
      {
        sub: gate.id,
        username: gate.username,
        email: gate.email,
        roles: ['user'],
      },
      { expiresIn: '-1s' }
    );
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(`Bearer ${expired}`), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'Authentication token expired'
    );
  });

  it('refuses a token signed with a foreign secret', async () => {
    const foreign = signToken(
      {
        sub: 'attacker',
        username: 'attacker',
        email: 'attacker@example.com',
        roles: ['admin'],
      },
      { secret: 'not-the-server-secret' }
    );
    const captured: Captured = {};
    const next = vi.fn();
    const req = makeReq(`Bearer ${foreign}`);

    await run(authenticate, req, captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(req.user).toBeUndefined();
  });

  it('refuses a refresh token presented as a bearer token', async () => {
    const refresh = signRefreshToken({
      sub: gate.id,
      username: gate.username,
      email: gate.email,
      roles: ['user'],
    });
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(`Bearer ${refresh}`), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'Invalid authentication token'
    );
  });

  it('refuses a correctly signed token for a subject the store does not know', async () => {
    const orphan = signToken({
      sub: 'user_0_gone',
      username: 'gone',
      email: 'gone@example.com',
      roles: ['user'],
    });
    const captured: Captured = {};
    const next = vi.fn();

    await run(authenticate, makeReq(`Bearer ${orphan}`), captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'Invalid authentication token'
    );
  });

  it('leaks no token material and no internals in the refusal body', async () => {
    const token = tokenFor(['user']);
    const tampered = `${token.slice(0, -4)}AAAA`;
    const captured: Captured = {};

    await run(authenticate, makeReq(`Bearer ${tampered}`), captured, vi.fn());

    const serialized = JSON.stringify(captured.body);
    expect(serialized).not.toContain(tampered);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toMatch(/at .*\.ts:\d+/);
    expect(serialized).not.toContain('secret');
    // The wire body, not the in-memory object: `details: undefined` is a key
    // on the object but is absent from the JSON the client receives.
    // A closed set of members: the problem document (RFC 9457) and the PCL
    // fields, nothing the token or the verifier could have put there.
    const onTheWire = JSON.parse(serialized) as Record<string, unknown> & {
      error: Record<string, unknown>;
    };
    expect(Object.keys(onTheWire).sort()).toEqual([
      'detail',
      'error',
      'instance',
      'status',
      'success',
      'title',
      'type',
    ]);
    expect(Object.keys(onTheWire.error).sort()).toEqual([
      'code',
      'detail',
      'instance',
      'message',
      'status',
      'timestamp',
      'title',
      'type',
    ]);
  });
});

describe('requireRole', () => {
  const payload = (roles: string[]): JWTPayload => ({
    sub: 'user_gate',
    username: 'gate',
    email: 'gate@example.com',
    roles,
  });

  it('admits a user holding any one of the listed roles', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireRole('admin', 'operator')(
      makeReq(undefined, payload(['user', 'operator'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
  });

  it('refuses an authenticated user holding none of them with 403', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireRole('admin')(
      makeReq(undefined, payload(['user'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(403);
    expect(errorBody(captured).error.code).toBe('FORBIDDEN');
    expect(errorBody(captured).error.message).toBe('Insufficient permissions');
  });

  it('refuses an unauthenticated request with 401, not 403', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireRole('admin')(
      makeReq(),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.code).toBe('UNAUTHORIZED');
    expect(errorBody(captured).error.message).toBe('Authentication required');
  });

  it('refuses everyone when the role list is empty — fails closed', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireRole()(
      makeReq(undefined, payload(['user', 'admin'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(403);
  });

  it('does not treat a role as a prefix or substring match', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireRole('admin')(
      makeReq(undefined, payload(['administrator-readonly'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(403);
  });
});

describe('optionalAuthenticate', () => {
  it('continues with no user when no token is present', async () => {
    const req = makeReq();
    const captured: Captured = {};
    const next = vi.fn();

    await run(optionalAuthenticate, req, captured, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
    expect(req.user).toBeUndefined();
  });

  it('populates req.user when the token verifies', async () => {
    const req = makeReq(`Bearer ${tokenFor(['user'])}`);
    const next = vi.fn();

    await run(optionalAuthenticate, req, {}, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.sub).toBe(gate.id);
  });

  it('refuses a presented token that does not verify — never continues as the claimed user, nor silently as anonymous', async () => {
    const forged = signToken(
      {
        sub: 'attacker',
        username: 'attacker',
        email: 'attacker@example.com',
        roles: ['admin'],
      },
      { secret: 'not-the-server-secret' }
    );
    const req = makeReq(`Bearer ${forged}`);
    const captured: Captured = {};
    const next = vi.fn();

    await run(optionalAuthenticate, req, captured, next);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'Invalid authentication token'
    );
    expect(req.user).toBeUndefined();
  });
});
