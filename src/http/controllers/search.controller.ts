/**
 * Search controller
 *
 * Built over the search service of one server (ADR-056).
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { SearchQuerySchema } from '../schemas/search.schema.js';
import type { SearchService } from '../services/search.service.js';
import { sendSuccess, sendValidationError } from '../utils/response.js';

type Handler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<void>;

export interface SearchController {
  readonly search: Handler;
  readonly suggestions: Handler;
}

export function createSearchController(
  service: SearchService
): SearchController {
  return {
    /** GET /search */
    async search(req, res, next) {
      try {
        const query = SearchQuerySchema.parse(req.query);
        sendSuccess(res, await service.searchArtifacts(query), 200);
      } catch (error) {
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
    },

    /** GET /search/suggestions */
    async suggestions(req, res, next) {
      try {
        const query = req.query.q;
        if (typeof query !== 'string' || query.length === 0) {
          sendSuccess(res, { suggestions: [], query: '' }, 200);
          return;
        }
        sendSuccess(res, await service.getSearchSuggestions(query), 200);
      } catch (error) {
        next(error);
      }
    },
  };
}
