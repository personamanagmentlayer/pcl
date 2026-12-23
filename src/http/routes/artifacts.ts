/**
 * Artifact routes
 */

import { Router } from 'express';
import type { AuthMiddleware } from '../middleware/auth.js';
import type { ArtifactController } from '../controllers/artifact.controller.js';
import type { ReportController } from '../controllers/report.controller.js';
import type { VersionController } from '../controllers/version.controller.js';
import { createVersionRoutes } from './versions.js';
import { createLimiter, downloadLimiter } from '../middleware/rate-limit.js';

/**
 * The artifact routes over one server's controllers (ADR-056). The registry
 * and every per-object decision sit behind the controllers, in the services.
 */
export function createArtifactRoutes(controllers: {
  readonly artifacts: ArtifactController;
  readonly versions: VersionController;
  readonly reports: ReportController;
  readonly auth: AuthMiddleware;
}): Router {
  const router = Router();
  const controller = controllers.artifacts;
  const { authenticate, optionalAuthenticate } = controllers.auth;

  // Read routes take an optional token: an anonymous caller sees what is
  // published, an owner also sees their own unpublished artifacts. A token that
  // is presented and does not verify is refused (401), not read as anonymous.

  // Mount version routes under /:artifactId/versions
  router.use(
    '/:artifactId/versions',
    createVersionRoutes(controllers.versions, controllers.auth)
  );

  /**
   * GET /artifacts
   * List/search the artifacts the caller may see: published ones, plus the
   * caller's own when a token is presented
   *
   * Query parameters:
   * - type: persona | skill | workflow | team
   * - tags: comma-separated tags
   * - author: username
   * - search: search query
   * - published: true | false
   * - includeYanked: true | false (default: false) — an artifact whose
   *   current version is yanked (ADR-065) is left out unless true
   * - limit: number (default: 20, max: 100)
   * - offset: number (default: 0)
   * - sort: createdAt:desc | downloads:desc | stars:desc | etc.
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "artifacts": [...],
   *     "pagination": {
   *       "total": 100,
   *       "offset": 0,
   *       "limit": 20,
   *       "hasMore": true
   *     }
   *   }
   * }
   */
  router.get('/', optionalAuthenticate, controller.list);

  /**
   * POST /artifacts
   * Create a new artifact (requires authentication)
   *
   * Rate limit: 10 creates per hour
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Body:
   * {
   *   "type": "persona",
   *   "metadata": {
   *     "name": "Python Expert",
   *     "description": "Expert Python developer persona",
   *     "version": "1.0.0",
   *     "tags": ["python", "coding"],
   *     "license": "MIT"
   *   },
   *   "source": "persona PythonExpert { ... }",
   *   "published": false
   * }
   *
   * Response: 201
   * {
   *   "success": true,
   *   "data": {
   *     "id": "artifact_...",
   *     "type": "persona",
   *     "metadata": { ... },
   *     "source": "...",
   *     "stats": { "downloads": 0, "stars": 0, "views": 0 },
   *     "published": false,
   *     "authorId": "user_...",
   *     "authorUsername": "johndoe",
   *     "createdAt": "2026-01-23T...",
   *     "updatedAt": "2026-01-23T..."
   *   }
   * }
   */
  router.post('/', authenticate, createLimiter, controller.create);

  /**
   * GET /artifacts/:id
   * Get artifact by ID. An unpublished artifact is 404 for anyone but its author.
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": { ... }
   * }
   */
  router.get('/:id', optionalAuthenticate, controller.getById);

  /**
   * PUT /artifacts/:id
   * Update artifact (requires authentication and ownership)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Body:
   * {
   *   "metadata": {
   *     "description": "Updated description"
   *   },
   *   "published": true
   * }
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": { ... }
   * }
   */
  router.put('/:id', authenticate, controller.update);

  /**
   * DELETE /artifacts/:id
   * Delete artifact (requires authentication and ownership)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "message": "Artifact deleted successfully"
   *   }
   * }
   */
  router.delete('/:id', authenticate, controller.deleteById);

  /**
   * POST /artifacts/:id/star
   * Star an artifact (requires authentication)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "starred": true,
   *     "totalStars": 42
   *   }
   * }
   */
  router.post('/:id/star', authenticate, controller.star);

  /**
   * DELETE /artifacts/:id/star
   * Unstar an artifact (requires authentication)
   *
   * Headers:
   * Authorization: Bearer <token>
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "starred": false,
   *     "totalStars": 41
   *   }
   * }
   */
  router.delete('/:id/star', authenticate, controller.unstar);

  /**
   * POST /artifacts/:id/reports
   * File an abuse report on an artifact the caller may read and holds no
   * write grant on (requires authentication). It changes nothing about the
   * artifact; an administrator reads and resolves it at the CLI.
   *
   * Body: { "reason": "10 to 2000 characters", "version": "1.0.0" (optional) }
   *
   * Response: 201 — the report, "status": "open", "reporterId": the caller.
   * 403 for the owner or an editor; 404 for what the caller may not read;
   * 409 REPORT_ALREADY_OPEN; 429 REPORT_QUOTA_EXCEEDED (20 in 24 hours).
   */
  router.post('/:id/reports', authenticate, controllers.reports.file);

  /**
   * POST /artifacts/:id/download
   * Track download for an artifact
   *
   * Rate limit: 50 downloads per hour
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "message": "Download tracked"
   *   }
   * }
   */
  router.post(
    '/:id/download',
    downloadLimiter,
    optionalAuthenticate,
    controller.download
  );

  return router;
}
