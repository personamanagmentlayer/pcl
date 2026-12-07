/**
 * Authentication middleware
 */

import type { NextFunction, Request, Response } from 'express';
import { findAuthenticatedUser } from '../services/auth.service.js';
import { verifyToken, type JWTPayload } from '../utils/jwt.js';
import { sendForbidden, sendUnauthorized } from '../utils/response.js';

/**
 * Extend Express Request to include user payload
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JWTPayload;
    }
  }
}

/**
 * Extract Bearer token from Authorization header
 */
function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) {
    return null;
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return null;
  }

  return parts[1];
}

/** Why a presented credential was refused, in the words the client sees. */
type Refusal = string;

/**
 * Resolve a presented access token to the account it names, now.
 *
 * The token proves who signed in; the store says who that is today. Roles,
 * username and email are taken from the store, so a token signed before a role
 * changed — or before a restart emptied the store — authorizes nothing it no
 * longer should.
 */
async function resolve(token: string): Promise<JWTPayload | Refusal> {
  let payload: JWTPayload;
  try {
    payload = verifyToken(token, 'access');
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'Token expired') {
        return 'Authentication token expired';
      }
      if (error.message === 'Invalid token') {
        return 'Invalid authentication token';
      }
    }
    return 'Authentication failed';
  }

  const account = await findAuthenticatedUser(payload.sub);
  if (account === null) {
    return 'Invalid authentication token';
  }

  return {
    ...payload,
    username: account.username,
    email: account.email,
    roles: [...account.roles],
  };
}

/**
 * Middleware to authenticate requests using JWT
 */
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    sendUnauthorized(res, 'No authentication token provided');
    return;
  }

  const resolved = await resolve(token);
  if (typeof resolved === 'string') {
    sendUnauthorized(res, resolved);
    return;
  }

  req.user = resolved;
  next();
}

/**
 * Middleware to check if user has required role(s)
 *
 * Mounted after `authenticate`, which reads the roles from the store.
 */
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      sendUnauthorized(res, 'Authentication required');
      return;
    }

    const hasRole = roles.some((role) => req.user!.roles.includes(role));
    if (!hasRole) {
      sendForbidden(res, 'Insufficient permissions');
      return;
    }

    next();
  };
}

/**
 * Identify the caller when a token is presented, without requiring one.
 *
 * For the read routes, where an anonymous caller sees what is published and
 * an owner also sees their own unpublished work. A token that **is** presented
 * and does not verify is refused with 401 rather than read as anonymous: the
 * client believes it is signed in, and silently showing it less — an owner
 * receiving 404 for their own artifact — would be a failure it cannot
 * diagnose.
 */
export async function optionalAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    next();
    return;
  }

  const resolved = await resolve(token);
  if (typeof resolved === 'string') {
    sendUnauthorized(res, resolved);
    return;
  }

  req.user = resolved;
  next();
}
