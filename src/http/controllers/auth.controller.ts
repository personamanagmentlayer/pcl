/**
 * Authentication controller
 *
 * Built over the account service of one server (ADR-065).
 */

import type { Request, Response, NextFunction } from 'express';
import {
  DeleteAccountSchema,
  RegisterSchema,
  LoginSchema,
  RefreshTokenSchema,
} from '../schemas/auth.schema.js';
import type { AccountService } from '../services/auth.service.js';
import {
  sendSuccess,
  sendUnauthorized,
  sendValidationError,
} from '../utils/response.js';
import { ZodError } from 'zod';

type Handler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<void>;

export interface AuthController {
  /** POST /auth/register */
  readonly register: Handler;
  /** POST /auth/login */
  readonly login: Handler;
  /** POST /auth/refresh */
  readonly refresh: Handler;
  /** POST /auth/logout */
  readonly logout: Handler;
  /** GET /auth/me */
  readonly me: Handler;
  /** DELETE /auth/me */
  readonly deleteMe: Handler;
}

/** A body that failed its schema is a 400 naming each field; anything else goes on. */
function validationOr(
  error: unknown,
  res: Response,
  next: NextFunction
): void {
  if (error instanceof ZodError) {
    sendValidationError(
      res,
      error.issues.map((err) => ({
        field: err.path.join('.'),
        message: err.message,
      }))
    );
    return;
  }
  next(error);
}

export function createAuthController(
  accounts: AccountService
): AuthController {
  return {
    async register(req, res, next) {
      try {
        const input = RegisterSchema.parse(req.body);
        sendSuccess(res, await accounts.registerUser(input), 201);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    async login(req, res, next) {
      try {
        const input = LoginSchema.parse(req.body);
        sendSuccess(res, await accounts.loginUser(input), 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    async refresh(req, res, next) {
      try {
        const { refreshToken } = RefreshTokenSchema.parse(req.body);
        sendSuccess(res, await accounts.refreshAccessToken(refreshToken), 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    async logout(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        // Every refresh session of the account is revoked.
        await accounts.logoutUser(req.user.sub);
        sendSuccess(res, { message: 'Logged out successfully' }, 200);
      } catch (error) {
        next(error);
      }
    },

    async me(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        sendSuccess(res, await accounts.getUserById(req.user.sub), 200);
      } catch (error) {
        next(error);
      }
    },

    async deleteMe(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        // The password again: a stolen access token alone must not erase
        // an account.
        const { password } = DeleteAccountSchema.parse(req.body);
        await accounts.deleteUser(req.user.sub, password);
        sendSuccess(res, { message: 'Account deleted' }, 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },
  };
}
