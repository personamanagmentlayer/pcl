/**
 * Authentication middleware
 */

import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from 'express';
import type { AccountService } from '../services/auth.service.js';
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

/** The two credential middlewares of one server, over its accounts (ADR-065). */
export interface AuthMiddleware {
  /** Requires a valid access token naming an account the store knows. */
  readonly authenticate: RequestHandler;
  /**
   * Identifies the caller when a token is presented, without requiring one.
   *
   * For the read routes, where an anonymous caller sees what is published
   * and an owner also sees their own unpublished work. A token that **is**
   * presented and does not verify is refused with 401 rather than read as
   * anonymous: the client believes it is signed in, and silently showing it
   * less — an owner receiving 404 for their own artifact — would be a
   * failure it cannot diagnose.
   */
  readonly optionalAuthenticate: RequestHandler;
}

/**
 * The credential middlewares of one server.
 *
 * The token proves who signed in; the account store says who that is today.
 * Roles, username and email are taken from the store and the server's
 * designations, so a token signed before a role changed authorizes nothing
 * it no longer should, and a token naming an erased account is refused.
 */
export function createAuthMiddleware(accounts: AccountService): AuthMiddleware {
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

    const account = await accounts.findAuthenticatedUser(payload.sub);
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

  /** `required`: no token is a 401; otherwise it is an anonymous caller. */
  const middleware =
    (required: boolean): RequestHandler =>
    (req, res, next) => {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        if (required) {
          sendUnauthorized(res, 'No authentication token provided');
          return;
        }
        next();
        return;
      }
      // A store failure while resolving is an error for the handler, never
      // an anonymous caller.
      resolve(token).then((resolved) => {
        if (typeof resolved === 'string') {
          sendUnauthorized(res, resolved);
          return;
        }
        req.user = resolved;
        next();
      }, next);
    };

  return {
    authenticate: middleware(true),
    optionalAuthenticate: middleware(false),
  };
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
