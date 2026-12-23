/**
 * Report routes (`src/registry/reports.ts`).
 *
 * `GET /reports` lists what the caller may see: the reports it filed, and,
 * with `?artifactId=`, the reports on an artifact it owns or edits — without
 * the reporter. Filing is `POST /artifacts/:id/reports` (`./artifacts.ts`).
 * No route resolves a report: that is an administrator's, at the CLI
 * (`pcl registry report resolve`).
 */

import { Router } from 'express';
import type { AuthMiddleware } from '../middleware/auth.js';
import type { ReportController } from '../controllers/report.controller.js';

export function createReportRoutes(
  controller: ReportController,
  auth: AuthMiddleware
): Router {
  const router = Router();

  /**
   * GET /reports
   * Query: artifactId, status (open | resolved), offset, limit (1 to 100,
   * default 20). Requires a token.
   *
   * Response: 200
   * { "success": true, "data": { "reports": [...], "offset": 0, "limit": 20 } }
   */
  router.get('/', auth.authenticate, controller.list);

  return router;
}
