/**
 * Report controller
 *
 * Built over the report service of one server: the service, not the
 * controller, holds the registry and decides per object.
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  FileReportSchema,
  ListReportsQuerySchema,
} from '../schemas/report.schema.js';
import type { ReportService } from '../services/report.service.js';
import {
  sendSuccess,
  sendUnauthorized,
  sendValidationError,
} from '../utils/response.js';
import { getStringParam } from '../utils/params.js';

type Handler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<void>;

export interface ReportController {
  readonly file: Handler;
  readonly list: Handler;
}

/** A body or query that failed its schema is a 400 naming each field. */
function validationOr(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    sendValidationError(
      res,
      error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      }))
    );
    return;
  }
  next(error);
}

export function createReportController(
  service: ReportService
): ReportController {
  return {
    /** POST /artifacts/:id/reports */
    async file(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        const input = FileReportSchema.parse(req.body);
        const report = await service.fileReport(
          getStringParam(req.params.id),
          req.user.sub,
          input
        );
        sendSuccess(res, report, 201);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    /** GET /reports */
    async list(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        const query = ListReportsQuerySchema.parse(req.query);
        sendSuccess(res, await service.listReports(req.user.sub, query), 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },
  };
}
