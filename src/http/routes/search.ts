/**
 * Search routes
 */

import { Router } from 'express';
import type { SearchController } from '../controllers/search.controller.js';
import { searchLimiter } from '../middleware/rate-limit.js';

/** The search routes over one server's search controller (ADR-056). */
export function createSearchRoutes(controller: SearchController): Router {
  const router = Router();

  /**
   * GET /search
   * The registry's full-text search (ADR-074) over published artifacts only.
   *
   * Rate limit: 30 requests per minute
   *
   * Query parameters (strict: any other is refused with 400):
   * - q: search query (required, at most 256 characters and 16 words)
   * - type: persona | skill | workflow | team
   * - fuzzy: true | false (match within one edit; 400 where unsupported)
   * - highlight: true | false (default: true)
   * - includeYanked: true | false (default: false)
   * - limit: whole number (default: 20, max: 50)
   * - offset: whole number (default: 0)
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "results": [
   *       {
   *         "artifact": { ... },
   *         "score": 0.95,
   *         "scoreKind": "bm25",
   *         "highlights": {
   *           "name": ["Expert <mark>Python</mark> Developer"],
   *           "tags": ["<mark>python</mark>"]
   *         }
   *       }
   *     ],
   *     "total": 42,
   *     "query": "python",
   *     "took": 15,
   *     "pagination": {
   *       "offset": 0,
   *       "limit": 20,
   *       "hasMore": true
   *     }
   *   }
   * }
   */
  router.get('/', searchLimiter, controller.search);

  /**
   * GET /search/suggestions
   * Get search suggestions/autocomplete
   *
   * Rate limit: 30 requests per minute
   *
   * Query parameters:
   * - q: partial query string
   *
   * Response: 200
   * {
   *   "success": true,
   *   "data": {
   *     "suggestions": ["Python Expert", "Python Developer", "python"],
   *     "query": "pyth"
   *   }
   * }
   */
  router.get('/suggestions', searchLimiter, controller.suggestions);

  return router;
}
