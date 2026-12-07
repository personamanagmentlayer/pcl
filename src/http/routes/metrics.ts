/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Metrics Route
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Prometheus metrics endpoint
 *
 * @packageDocumentation
 * @module @pcl/http/routes/metrics
 * @version 1.0.0
 */

import { Router, Request, Response } from 'express';
import {
  getPrometheusExporter,
  metricsExporterStatus,
} from '../../observability/telemetry.js';
import { sendOperationalFailure } from '../utils/route-error.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              ROUTE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create metrics route for Prometheus scraping
 */
export function createMetricsRoute(): Router {
  const router = Router();

  /**
   * GET /metrics
   * Prometheus metrics endpoint
   *
   * Returns metrics in Prometheus text format
   */
  router.get('/', async (req: Request, res: Response): Promise<void> => {
    try {
      const exporter = getPrometheusExporter();
      const status = await metricsExporterStatus();

      // Metrics were asked for and the exporter could not bind: not the same
      // answer as "off". Anonymous route, so the fix (a port) stays in the log.
      if (!exporter && status.state === 'unavailable') {
        res.status(503).json({
          success: false,
          error: {
            message:
              'The metrics exporter could not start; the server log says why.',
            code: 'METRICS_UNAVAILABLE',
          },
        });
        return;
      }

      if (!exporter) {
        res.status(503).json({
          success: false,
          error: {
            message:
              'Metrics exporter not initialized. Enable telemetry with metrics support.',
            code: 'METRICS_NOT_ENABLED',
          },
        });
        return;
      }

      // The PrometheusExporter serves metrics directly via its own server
      // This endpoint is for integration with the main HTTP server. The
      // address is the one the exporter bound, from its status — it was read
      // from a private field and always said `localhost`.
      const where =
        status.state === 'listening'
          ? `http://${status.host.includes(':') ? `[${status.host}]` : status.host}:${status.port}${status.endpoint}`
          : `http://127.0.0.1:${(exporter as unknown as { _port?: number })._port ?? 9464}/metrics`;
      res.status(200).json({
        success: true,
        data: {
          message: 'Metrics are served by the Prometheus exporter',
          exporterUrl: where,
        },
      });
    } catch (error) {
      sendOperationalFailure(
        res,
        500,
        'METRICS_ERROR',
        'Could not read the metrics exporter state',
        error
      );
    }
  });

  return router;
}
