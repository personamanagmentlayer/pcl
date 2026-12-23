/**
 * Authentication routes
 */

import { Router, type RequestHandler } from 'express';
import type { AuthController } from '../controllers/auth.controller.js';
import type { AuthMiddleware } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rate-limit.js';

/**
 * The authentication routes of one server, over its account controller
 * (ADR-065), behind `limiter` on every route that checks a password.
 *
 * `limiter` is given so a server whose execution route is mounted (ADR-049)
 * can use one that no environment relaxes: the executor's password is what
 * this limiter protects from guessing.
 */
export function createAuthRoutes(deps: {
  readonly controller: AuthController;
  readonly auth: AuthMiddleware;
  readonly limiter?: RequestHandler;
}): Router {
  const router = Router();
  const { controller, auth } = deps;
  const limiter = deps.limiter ?? authLimiter;

  /**
   * POST /auth/register
   * Register a new user
   *
   * Rate limit: 5 requests per 15 minutes
   *
   * Body:
   * {
   *   "username": "johndoe",
   *   "email": "john@example.com",
   *   "password": "SecurePass123",
   *   "fullName": "John Doe" (optional)
   * }
   *
   * Response: 201
   * {
   *   "success": true,
   *   "data": {
   *     "user": { ... },
   *     "token": "...",
   *     "refreshToken": "...",
   *     "expiresIn": 3600
   *   }
   * }
   */
  router.post('/register', limiter, controller.register);

  /**
   * POST /auth/login
   * Login user
   *
   * Rate limit: 5 requests per 15 minutes
   *
   * Body:
   * {
   *   "username": "johndoe",  // or email
   *   "password": "SecurePass123"
   * }
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "user": { ... },
   *     "token": "...",
   *     "refreshToken": "...",
   *     "expiresIn": 3600
   *   }
   * }
   */
  router.post('/login', limiter, controller.login);

  /**
   * POST /auth/refresh
   * Refresh access token
   *
   * Rate limit: 5 requests per 15 minutes
   *
   * Body:
   * {
   *   "refreshToken": "..."
   * }
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "user": { ... },
   *     "token": "...",
   *     "refreshToken": "...",
   *     "expiresIn": 3600
   *   }
   * }
   */
  router.post('/refresh', limiter, controller.refresh);

  /**
   * POST /auth/logout
   * Logout user (requires authentication)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "message": "Logged out successfully"
   *   }
   * }
   */
  router.post('/logout', auth.authenticate, controller.logout);

  /**
   * GET /auth/me
   * Get current user profile (requires authentication)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "id": "user_...",
   *     "username": "johndoe",
   *     "email": "john@example.com",
   *     "fullName": "John Doe",
   *     "roles": ["user"],
   *     "createdAt": "2026-01-23T...",
   *     "updatedAt": "2026-01-23T..."
   *   }
   * }
   */
  router.get('/me', auth.authenticate, controller.me);

  /**
   * DELETE /auth/me
   * Erase the caller's account and every refresh session of it (RGPD art.
   * 17, ADR-065). Requires the password as well as the token. The artifacts
   * the account owns stay, owned by an id no one can sign in as any more;
   * an administrator reassigns or purges them. The abuse reports it filed
   * stay, with their reporter set to null.
   *
   * Rate limit: as sign-in — it checks a password.
   *
   * Body (strict): { "password": "SecurePass123" }
   *
   * Response: 200 { "success": true, "data": { "message": "Account deleted" } }
   */
  router.delete('/me', limiter, auth.authenticate, controller.deleteMe);

  return router;
}
