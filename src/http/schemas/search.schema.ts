/**
 * Search schemas
 */

import { z } from 'zod';
import { MAX_QUERY_LENGTH } from '../../registry/search/lexical.js';
import { ArtifactResponseSchema } from './artifact.schema.js';

/**
 * Search query schema
 *
 * Strict: a parameter the search does not define — `published=false`,
 * `readableBy=…` — is refused, never ignored. Search covers published
 * artifacts only, and only the server sets that filter (ADR-056, ADR-074).
 * The word count and the other refusals of a query are the registry's
 * (`searchTerms`), answered as 400 with its message.
 */
export const SearchQuerySchema = z
  .object({
    q: z
      .string()
      .min(1, 'Query is required')
      .max(
        MAX_QUERY_LENGTH,
        `Query must be at most ${MAX_QUERY_LENGTH} characters`
      ),
    type: z.enum(['persona', 'skill', 'workflow', 'team']).optional(),
    // `true` or `false` only: a misspelt flag is refused, never read as false.
    fuzzy: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => val === 'true'),
    highlight: z
      .enum(['true', 'false'])
      .default('true')
      .transform((val) => val === 'true'),
    /**
     * Include artifacts whose current version is yanked (ADR-065). Refused
     * unless `true` or `false`: a misspelt flag must not change what a
     * listing shows.
     */
    includeYanked: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => (val === undefined ? undefined : val === 'true')),
    // Checked before conversion: `parseInt` would read '20abc' as 20.
    limit: z
      .string()
      .default('20')
      .refine((val) => /^\d+$/.test(val), 'Limit must be a whole number')
      .transform((val) => parseInt(val, 10))
      .pipe(z.number().int().min(1).max(50)),
    offset: z
      .string()
      .default('0')
      .refine((val) => /^\d+$/.test(val), 'Offset must be a whole number')
      .transform((val) => parseInt(val, 10))
      .pipe(z.number().int().min(0)),
  })
  .strict();

export type SearchQuery = z.infer<typeof SearchQuerySchema>;

/**
 * Search highlight schema
 */
export const SearchHighlightSchema = z.record(z.string(), z.array(z.string()));

export type SearchHighlight = z.infer<typeof SearchHighlightSchema>;

/**
 * Search result schema
 */
export const SearchResultSchema = z.object({
  artifact: ArtifactResponseSchema,
  /** In ]0, 1], relative to the best result of the same page. */
  score: z.number().min(0).max(1),
  /** The engine that ranked it: comparable only within one answer. */
  scoreKind: z.enum([
    'bm25',
    'ts_rank_cd',
    'textScore',
    'elasticsearch',
    'opensearch',
    'meilisearch',
  ]),
  /** Per field, HTML-escaped, matched words in <mark>. */
  highlights: SearchHighlightSchema.optional(),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;

/**
 * Search response schema
 */
export const SearchResponseSchema = z.object({
  results: z.array(SearchResultSchema),
  total: z.number().int().min(0),
  query: z.string(),
  took: z.number().min(0), // milliseconds
  pagination: z.object({
    offset: z.number().int().min(0),
    limit: z.number().int().min(1),
    hasMore: z.boolean(),
  }),
});

export type SearchResponse = z.infer<typeof SearchResponseSchema>;

/**
 * Search suggestions schema
 */
export const SearchSuggestionsSchema = z.object({
  suggestions: z.array(z.string()),
  query: z.string(),
});

export type SearchSuggestions = z.infer<typeof SearchSuggestionsSchema>;
