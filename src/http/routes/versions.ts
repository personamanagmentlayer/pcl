/**
 * Version routes
 *
 * A version is a registry snapshot, immutable once recorded (ADR-056,
 * ADR-059): these routes read versions and publish new ones. None changes or
 * removes a recorded version.
 */

import { Router } from 'express';
import type { AuthMiddleware } from '../middleware/auth.js';
import type { VersionController } from '../controllers/version.controller.js';
import { createLimiter } from '../middleware/rate-limit.js';

/**
 * The version routes over one server's version controller (ADR-056),
 * mounted under `/artifacts/:artifactId/versions`: `mergeParams` reads
 * `:artifactId` from the parent router.
 */
export function createVersionRoutes(
  controller: VersionController,
  auth: AuthMiddleware
): Router {
  const router = Router({ mergeParams: true });
  const { authenticate, optionalAuthenticate } = auth;

  /**
   * GET /artifacts/:artifactId/versions
   * The versions the caller may see, newest first: the published ones while
   * the artifact is not deleted, and every recorded one for a caller who may
   * read the artifact. An artifact the caller may not read and that has no
   * published version answers 404, as a missing one does.
   *
   * Query parameters:
   * - includeYanked: true | false (default: false). A yanked version
   *   (ADR-065) is left out unless true; it stays readable by its number.
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "versions": [
   *       {
   *         "id": "1.2.0",
   *         "artifactId": "3f0c…",
   *         "version": "1.2.0",
   *         "source": "...",
   *         "published": true,
   *         "yanked": false,
   *         "createdAt": "2026-01-23T..."
   *       }
   *     ],
   *     "total": 5
   *   }
   * }
   */
  router.get('/', optionalAuthenticate, controller.list);

  /**
   * POST /artifacts/:artifactId/versions
   * Publish the artifact at a new version, recording its snapshot. Requires
   * the update and publish grants (owner or editor).
   *
   * Rate limit: 10 creates per hour
   *
   * Body (strict):
   * {
   *   "version": "1.2.0",
   *   "source": "persona PythonExpert { ... }",
   *   "published": true
   * }
   *
   * Response: 201 — the recorded version
   */
  router.post('/', authenticate, createLimiter, controller.create);

  /**
   * GET /artifacts/:artifactId/versions/latest
   * The newest version that is not yanked (ADR-065).
   *
   * Query parameters:
   * - published: true | false (default: true). `false` also considers the
   *   unpublished records the registry shows this caller.
   */
  router.get('/latest', optionalAuthenticate, controller.latest);

  /**
   * GET /artifacts/:artifactId/versions/:version
   * One version, by semver (or "latest").
   */
  router.get('/:version', optionalAuthenticate, controller.getByVersion);

  /**
   * PUT /artifacts/:artifactId/versions/:version/yank
   * Withdraw a published version from new installs (ADR-065): its source
   * stays readable at its number and a lock file pinning it still installs
   * it; it leaves default listings and `latest`. Owner or editor. Idempotent:
   * yanking again replaces the reason and keeps when it was first yanked.
   *
   * Body (strict, optional): { "reason": "leaks a credential" } — at most
   * 500 characters, no control characters.
   *
   * Response: 200 — the version, with "yanked": true, "yankedAt", "yankReason"
   */
  router.put('/:version/yank', authenticate, controller.yank);

  /**
   * DELETE /artifacts/:artifactId/versions/:version/yank
   * Withdraw the yank (ADR-065). Owner or editor. Idempotent.
   *
   * Response: 200 — the version, with "yanked": false
   */
  router.delete('/:version/yank', authenticate, controller.unyank);

  return router;
}
