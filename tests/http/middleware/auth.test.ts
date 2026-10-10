/**
 * Authentication and authorization middleware
 *
 * These are the gates in front of every mutating route, so each test names the
 * exact status, the exact error code and the actionable part of the message —
 * a test that passes on the wrong refusal proves nothing.
 */

import type { NextFunction, Request, Response } from 'express';
import {
  authenticate,
  optionalAuthenticate,
  requireAllRoles,
  requireRole,
} from '../../../src/http/middleware/auth';
import { signToken } from '../../../src/http/utils/jwt';
import type { JWTPayload } from '../../../src/http/utils/jwt';

interface Captured {
  status?: number;
  body?: unknown;
}

function makeRes(captured: Captured): Response {
  const res = {
    status(code: number) {
      captured.status = code;
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      return res;
    },
  } as unknown as Response;
  return res;
}

function makeReq(authorization?: string, user?: JWTPayload): Request {
  return {
    headers: authorization === undefined ? {} : { authorization },
    user,
  } as unknown as Request;
}

function tokenFor(roles: string[]): string {
  return signToken({
    sub: 'user_gate',
    username: 'gate',
    email: 'gate@example.com',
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
  it('admits a request carrying a valid Bearer token and populates req.user', () => {
    const req = makeReq(`Bearer ${tokenFor(['user'])}`);
    const captured: Captured = {};
    const next = vi.fn();

    authenticate(req, makeRes(captured), next as unknown as NextFunction);

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
    expect(req.user?.sub).toBe('user_gate');
    expect(req.user?.roles).toEqual(['user']);
  });

  it('refuses a request with no Authorization header', () => {
    const captured: Captured = {};
    const next = vi.fn();

    authenticate(makeReq(), makeRes(captured), next as unknown as NextFunction);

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
  ])('refuses %s as "no token provided"', (_label, header) => {
    const captured: Captured = {};
    const next = vi.fn();

    authenticate(
      makeReq(header),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'No authentication token provided'
    );
  });

  it('refuses a token whose signature does not verify, naming it invalid', () => {
    const tampered = `${tokenFor(['user']).slice(0, -4)}AAAA`;
    const captured: Captured = {};
    const next = vi.fn();

    authenticate(
      makeReq(`Bearer ${tampered}`),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.code).toBe('UNAUTHORIZED');
    expect(errorBody(captured).error.message).toBe(
      'Invalid authentication token'
    );
  });

  it('refuses an expired token with a message distinct from an invalid one', () => {
    const expired = signToken(
      {
        sub: 'user_gate',
        username: 'gate',
        email: 'gate@example.com',
        roles: ['user'],
      },
      { expiresIn: '-1s' }
    );
    const captured: Captured = {};
    const next = vi.fn();

    authenticate(
      makeReq(`Bearer ${expired}`),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(errorBody(captured).error.message).toBe(
      'Authentication token expired'
    );
  });

  it('refuses a token signed with a foreign secret', () => {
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

    authenticate(req, makeRes(captured), next as unknown as NextFunction);

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(401);
    expect(req.user).toBeUndefined();
  });

  it('leaks no token material and no internals in the refusal body', () => {
    const token = tokenFor(['user']);
    const tampered = `${token.slice(0, -4)}AAAA`;
    const captured: Captured = {};

    authenticate(
      makeReq(`Bearer ${tampered}`),
      makeRes(captured),
      vi.fn() as unknown as NextFunction
    );

    const serialized = JSON.stringify(captured.body);
    expect(serialized).not.toContain(tampered);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toMatch(/at .*\.ts:\d+/);
    expect(serialized).not.toContain('secret');
    // The wire body, not the in-memory object: `details: undefined` is a key
    // on the object but is absent from the JSON the client receives.
    const onTheWire = JSON.parse(serialized) as {
      error: Record<string, unknown>;
    };
    expect(Object.keys(onTheWire.error).sort()).toEqual([
      'code',
      'message',
      'timestamp',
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

describe('requireAllRoles', () => {
  const payload = (roles: string[]): JWTPayload => ({
    sub: 'user_gate',
    username: 'gate',
    email: 'gate@example.com',
    roles,
  });

  it('admits a user holding every listed role', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireAllRoles('admin', 'operator')(
      makeReq(undefined, payload(['operator', 'admin', 'user'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).toHaveBeenCalledTimes(1);
  });

  it('refuses a user holding only some of them with 403', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireAllRoles('admin', 'operator')(
      makeReq(undefined, payload(['admin'])),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(captured.status).toBe(403);
    expect(errorBody(captured).error.code).toBe('FORBIDDEN');
  });

  it('refuses an unauthenticated request with 401', () => {
    const captured: Captured = {};
    const next = vi.fn();

    requireAllRoles('admin')(
      makeReq(),
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(captured.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('optionalAuthenticate', () => {
  it('continues with no user when no token is present', () => {
    const req = makeReq();
    const captured: Captured = {};
    const next = vi.fn();

    optionalAuthenticate(
      req,
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
    expect(req.user).toBeUndefined();
  });

  it('populates req.user when the token verifies', () => {
    const req = makeReq(`Bearer ${tokenFor(['user'])}`);
    const next = vi.fn();

    optionalAuthenticate(req, makeRes({}), next as unknown as NextFunction);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.sub).toBe('user_gate');
  });

  it('continues without a user — never with the claimed one — on a bad token', () => {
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

    optionalAuthenticate(
      req,
      makeRes(captured),
      next as unknown as NextFunction
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(captured.status).toBeUndefined();
    expect(req.user).toBeUndefined();
  });
});
