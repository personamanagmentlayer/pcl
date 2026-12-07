/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * SLO Routes
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * SLO and error budget monitoring endpoints
 *
 * @packageDocumentation
 * @module @pcl/http/routes/slo
 * @version 1.0.0
 */

import { Request, Response, Router } from 'express';
import {
  CommonSLOs,
  getSLORegistry,
  type SLOConfig,
} from '../../observability/slo.js';
import { sendOperationalFailure } from '../utils/route-error.js';
import { getStringParam } from '../utils/params.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              ROUTE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create SLO monitoring routes
 */
export function createSLORoute(): Router {
  const router = Router();
  const registry = getSLORegistry();

  /**
   * GET /slo
   * Get all SLO statuses
   */
  router.get('/', (req: Request, res: Response) => {
    try {
      const statuses = registry.getAllStatuses();

      res.status(200).json({
        success: true,
        data: {
          slos: statuses,
          overallHealthy: registry.isHealthy(),
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  /**
   * GET /slo/:name
   * Get specific SLO status
   */
  router.get('/:name', (req: Request, res: Response): void => {
    try {
      const { name } = req.params;
      const sloName = getStringParam(name);
      const tracker = registry.get(sloName);

      if (!tracker) {
        res.status(404).json({
          success: false,
          error: {
            message: `SLO '${name}' not found`,
            code: 'SLO_NOT_FOUND',
          },
        });
        return;
      }

      const status = tracker.getStatus();

      res.status(200).json({
        success: true,
        data: status,
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  /**
   * POST /slo
   * Register a new SLO
   */
  router.post('/', (req: Request, res: Response): void => {
    try {
      // Express leaves `req.body` undefined when no parser matched the
      // request (no body, or a content type the server does not parse).
      // Reading through it must not become a 500.
      const config = (req.body ?? {}) as Partial<SLOConfig>;

      // Validate config
      if (!config.name || !config.target || !config.windowSeconds) {
        res.status(400).json({
          success: false,
          error: {
            message: 'Missing required fields: name, target, windowSeconds',
            code: 'VALIDATION_ERROR',
          },
        });
        return;
      }

      if (config.target < 0 || config.target > 1) {
        res.status(400).json({
          success: false,
          error: {
            message: 'Target must be between 0 and 1',
            code: 'VALIDATION_ERROR',
          },
        });
        return;
      }

      const tracker = registry.register(config as SLOConfig);
      const status = tracker.getStatus();

      res.status(201).json({
        success: true,
        data: {
          message: 'SLO registered successfully',
          slo: status,
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  /**
   * DELETE /slo/:name
   * Unregister an SLO
   */
  router.delete('/:name', (req: Request, res: Response): void => {
    try {
      const { name } = req.params;
      const sloName = getStringParam(name);
      const deleted = registry.unregister(sloName);

      if (!deleted) {
        res.status(404).json({
          success: false,
          error: {
            message: `SLO '${name}' not found`,
            code: 'SLO_NOT_FOUND',
          },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: {
          message: 'SLO unregistered successfully',
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  /**
   * POST /slo/:name/record
   * Record a request result for an SLO
   */
  router.post('/:name/record', (req: Request, res: Response): void => {
    try {
      const { name } = req.params;
      const sloName = getStringParam(name);
      const { success } = (req.body ?? {}) as { success?: unknown };

      if (typeof success !== 'boolean') {
        res.status(400).json({
          success: false,
          error: {
            message: 'Missing or invalid "success" field (must be boolean)',
            code: 'VALIDATION_ERROR',
          },
        });
        return;
      }

      const tracker = registry.get(sloName);

      if (!tracker) {
        res.status(404).json({
          success: false,
          error: {
            message: `SLO '${sloName}' not found`,
            code: 'SLO_NOT_FOUND',
          },
        });
        return;
      }

      tracker.record(success);
      const status = tracker.getStatus();

      res.status(200).json({
        success: true,
        data: {
          message: 'Request recorded',
          slo: status,
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  /**
   * GET /slo/presets/common
   * Get common SLO presets
   */
  router.get('/presets/common', (req: Request, res: Response) => {
    try {
      res.status(200).json({
        success: true,
        data: {
          presets: CommonSLOs,
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'SLO_ERROR',
        'The SLO operation could not be completed',
        error
      );
    }
  });

  return router;
}
