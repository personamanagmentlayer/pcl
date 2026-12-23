/**
 * Artifact controller
 *
 * Built over the artifact service of one server (ADR-056): the service, not
 * the controller, holds the registry and decides per object.
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  CreateArtifactSchema,
  ListArtifactsQuerySchema,
  UpdateArtifactSchema,
} from '../schemas/artifact.schema.js';
import type { ArtifactService } from '../services/artifact.service.js';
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

export interface ArtifactController {
  readonly create: Handler;
  readonly getById: Handler;
  readonly update: Handler;
  readonly deleteById: Handler;
  readonly list: Handler;
  readonly star: Handler;
  readonly unstar: Handler;
  readonly download: Handler;
}

function validationFailed(res: Response, error: ZodError): void {
  sendValidationError(
    res,
    error.issues.map((err) => ({
      field: err.path.join('.'),
      message: err.message,
    }))
  );
}

function authenticationRequired(res: Response): void {
  sendUnauthorized(res, 'Authentication required');
}

export function createArtifactController(
  service: ArtifactService
): ArtifactController {
  return {
    /** POST /artifacts */
    async create(req, res, next) {
      try {
        if (!req.user) return authenticationRequired(res);
        const input = CreateArtifactSchema.parse(req.body);
        const artifact = await service.createArtifact(
          input,
          req.user.sub,
          req.user.username
        );
        sendSuccess(res, artifact, 201);
      } catch (error) {
        if (error instanceof ZodError) return validationFailed(res, error);
        next(error);
      }
    },

    /** GET /artifacts/:id — published, or readable by the caller */
    async getById(req, res, next) {
      try {
        const artifact = await service.getArtifactById(
          getStringParam(req.params.id),
          req.user?.sub
        );
        sendSuccess(res, artifact, 200);
      } catch (error) {
        next(error);
      }
    },

    /** PUT /artifacts/:id */
    async update(req, res, next) {
      try {
        if (!req.user) return authenticationRequired(res);
        const input = UpdateArtifactSchema.parse(req.body);
        const artifact = await service.updateArtifact(
          getStringParam(req.params.id),
          input,
          req.user.sub
        );
        sendSuccess(res, artifact, 200);
      } catch (error) {
        if (error instanceof ZodError) return validationFailed(res, error);
        next(error);
      }
    },

    /** DELETE /artifacts/:id */
    async deleteById(req, res, next) {
      try {
        if (!req.user) return authenticationRequired(res);
        await service.deleteArtifact(
          getStringParam(req.params.id),
          req.user.sub
        );
        sendSuccess(res, { message: 'Artifact deleted successfully' }, 200);
      } catch (error) {
        next(error);
      }
    },

    /** GET /artifacts — what the caller may read */
    async list(req, res, next) {
      try {
        const query = ListArtifactsQuerySchema.parse(req.query);
        const result = await service.listArtifacts(query, req.user?.sub);
        sendSuccess(res, result, 200);
      } catch (error) {
        if (error instanceof ZodError) return validationFailed(res, error);
        next(error);
      }
    },

    /** POST /artifacts/:id/star */
    async star(req, res, next) {
      try {
        if (!req.user) return authenticationRequired(res);
        const result = await service.starArtifact(
          getStringParam(req.params.id),
          req.user.sub
        );
        sendSuccess(res, result, 200);
      } catch (error) {
        next(error);
      }
    },

    /** DELETE /artifacts/:id/star */
    async unstar(req, res, next) {
      try {
        if (!req.user) return authenticationRequired(res);
        const result = await service.unstarArtifact(
          getStringParam(req.params.id),
          req.user.sub
        );
        sendSuccess(res, result, 200);
      } catch (error) {
        next(error);
      }
    },

    /** POST /artifacts/:id/download */
    async download(req, res, next) {
      try {
        await service.trackDownload(
          getStringParam(req.params.id),
          req.user?.sub
        );
        sendSuccess(res, { message: 'Download tracked' }, 200);
      } catch (error) {
        next(error);
      }
    },
  };
}
