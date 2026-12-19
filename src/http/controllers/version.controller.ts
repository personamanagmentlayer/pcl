/**
 * Version controller
 *
 * Built over the version service of one server (ADR-056).
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  CreateVersionSchema,
  IncludeYankedSchema,
  YankVersionSchema,
} from '../schemas/version.schema.js';
import type { VersionService } from '../services/version.service.js';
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

export interface VersionController {
  readonly create: Handler;
  readonly getByVersion: Handler;
  readonly list: Handler;
  readonly latest: Handler;
  readonly yank: Handler;
  readonly unyank: Handler;
}

/** A body or query that failed its schema is a 400 naming each field. */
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

export function createVersionController(
  service: VersionService
): VersionController {
  return {
    /** POST /artifacts/:artifactId/versions */
    async create(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        const input = CreateVersionSchema.parse(req.body);
        const version = await service.createVersion(
          getStringParam(req.params.artifactId),
          input,
          req.user.sub
        );
        sendSuccess(res, version, 201);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    /** GET /artifacts/:artifactId/versions/:version */
    async getByVersion(req, res, next) {
      try {
        const version = await service.getArtifactVersion(
          getStringParam(req.params.artifactId),
          getStringParam(req.params.version),
          req.user?.sub
        );
        sendSuccess(res, version, 200);
      } catch (error) {
        next(error);
      }
    },

    /** GET /artifacts/:artifactId/versions */
    async list(req, res, next) {
      try {
        const result = await service.listArtifactVersions(
          getStringParam(req.params.artifactId),
          req.user?.sub,
          IncludeYankedSchema.parse(req.query.includeYanked)
        );
        sendSuccess(res, result, 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    /** GET /artifacts/:artifactId/versions/latest */
    async latest(req, res, next) {
      try {
        const version = await service.getLatestVersion(
          getStringParam(req.params.artifactId),
          req.query.published !== 'false',
          req.user?.sub
        );
        sendSuccess(res, version, 200);
      } catch (error) {
        next(error);
      }
    },

    /** PUT /artifacts/:artifactId/versions/:version/yank */
    async yank(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        const input = YankVersionSchema.parse(req.body ?? {});
        const version = await service.yankVersion(
          getStringParam(req.params.artifactId),
          getStringParam(req.params.version),
          input,
          req.user.sub
        );
        sendSuccess(res, version, 200);
      } catch (error) {
        validationOr(error, res, next);
      }
    },

    /** DELETE /artifacts/:artifactId/versions/:version/yank */
    async unyank(req, res, next) {
      try {
        if (!req.user) {
          sendUnauthorized(res, 'Authentication required');
          return;
        }
        const version = await service.unyankVersion(
          getStringParam(req.params.artifactId),
          getStringParam(req.params.version),
          req.user.sub
        );
        sendSuccess(res, version, 200);
      } catch (error) {
        next(error);
      }
    },
  };
}
