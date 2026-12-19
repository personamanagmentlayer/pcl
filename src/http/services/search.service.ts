/**
 * Search Service
 */

import type {
  SearchQuery,
  SearchResponse,
  SearchSuggestions,
} from '../schemas/search.schema.js';
import type { ArtifactService } from './artifact.service.js';

export interface SearchService {
  searchArtifacts(query: SearchQuery): Promise<SearchResponse>;
  getSearchSuggestions(query: string): Promise<SearchSuggestions>;
}

/**
 * The search service of one server (ADR-056): it searches the published
 * artifacts of the registry the artifact service serves, and nothing else —
 * search never shows an unpublished artifact, even to its owner.
 */
export function createSearchService(artifacts: ArtifactService): SearchService {
  return {
    searchArtifacts: (query) => searchArtifacts(artifacts, query),
    getSearchSuggestions: (query) => getSearchSuggestions(artifacts, query),
  };
}

/**
 * How many published artifacts the full-text search scores in one pass.
 *
 * Bounded on purpose: the corpus is read into memory, and an unbounded read
 * would make a large registry a slow request rather than a reported limit.
 */
const SEARCH_CORPUS_LIMIT = 1000;

/** How many published artifacts contribute to the suggestion vocabulary. */
const SUGGESTION_CORPUS_LIMIT = 100;

/**
 * Calculate fuzzy match score (Levenshtein-based similarity)
 */
function calculateSimilarity(str1: string, str2: string): number {
  const s1 = str1.toLowerCase();
  const s2 = str2.toLowerCase();

  // Exact match
  if (s1 === s2) return 1.0;

  // Contains match
  if (s1.includes(s2) || s2.includes(s1)) return 0.8;

  // Levenshtein distance
  const len1 = s1.length;
  const len2 = s2.length;
  const matrix: number[][] = [];

  for (let i = 0; i <= len1; i++) {
    matrix[i] = [i];
  }

  for (let j = 0; j <= len2; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= len1; i++) {
    for (let j = 1; j <= len2; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1, // deletion
        matrix[i][j - 1] + 1, // insertion
        matrix[i - 1][j - 1] + cost // substitution
      );
    }
  }

  const distance = matrix[len1][len2];
  const maxLen = Math.max(len1, len2);
  return 1 - distance / maxLen;
}

/**
 * Escape HTML special characters to prevent XSS
 */
function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Highlight matches in text
 */
function highlightText(text: string, query: string): string {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const index = lowerText.indexOf(lowerQuery);

  if (index === -1) return escapeHtml(text);

  const before = escapeHtml(text.substring(0, index));
  const match = escapeHtml(text.substring(index, index + query.length));
  const after = escapeHtml(text.substring(index + query.length));

  return `${before}<em>${match}</em>${after}`;
}

/**
 * Search artifacts with full-text search
 */
async function searchArtifacts(
  service: ArtifactService,
  query: SearchQuery
): Promise<SearchResponse> {
  const startTime = Date.now();

  // Get all published artifacts
  // Typed, not cast: these were `'true' as any` and `'1000' as any`, and the
  // store compares `a.published === query.published` — so `true === 'true'`
  // was false for every artifact and full-text search could never return a
  // single result. Measured on 2026-10-01: searchArtifacts total was always 0.
  const { artifacts } = await service.listArtifacts({
    published: true,
    includeYanked: query.includeYanked,
    limit: SEARCH_CORPUS_LIMIT,
    offset: 0,
    // Explicit: the corpus order must be deterministic so that equal scores
    // break ties the same way on every run.
    sort: 'createdAt:desc',
  });

  const searchTerms = query.q
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const fuzzyThreshold = 0.7;

  // Score and filter artifacts
  const scoredResults = artifacts
    .map((artifact) => {
      let score = 0;
      const highlights: Record<string, string[]> = {};

      // Search in name (highest weight)
      const nameScore = searchTerms.reduce((acc, term) => {
        const similarity = calculateSimilarity(artifact.metadata.name, term);
        if (
          !query.fuzzy &&
          artifact.metadata.name.toLowerCase().includes(term)
        ) {
          return acc + 0.5;
        } else if (query.fuzzy && similarity >= fuzzyThreshold) {
          return acc + 0.5 * similarity;
        }
        return acc;
      }, 0);

      if (nameScore > 0) {
        score += nameScore * 3;
        if (query.highlight) {
          highlights.name = [highlightText(artifact.metadata.name, query.q)];
        }
      }

      // Search in description (medium weight)
      const descScore = searchTerms.reduce((acc, term) => {
        const similarity = calculateSimilarity(
          artifact.metadata.description,
          term
        );
        if (
          !query.fuzzy &&
          artifact.metadata.description.toLowerCase().includes(term)
        ) {
          return acc + 0.3;
        } else if (query.fuzzy && similarity >= fuzzyThreshold) {
          return acc + 0.3 * similarity;
        }
        return acc;
      }, 0);

      if (descScore > 0) {
        score += descScore * 2;
        if (query.highlight) {
          highlights.description = [
            highlightText(artifact.metadata.description, query.q),
          ];
        }
      }

      // Search in tags (medium weight)
      const tagMatches = artifact.metadata.tags.filter((tag) =>
        searchTerms.some((term) => {
          if (!query.fuzzy) {
            return tag.toLowerCase().includes(term);
          } else {
            return calculateSimilarity(tag, term) >= fuzzyThreshold;
          }
        })
      );

      if (tagMatches.length > 0) {
        score += tagMatches.length * 0.4;
        if (query.highlight) {
          highlights.tags = tagMatches.map((tag) =>
            highlightText(tag, query.q)
          );
        }
      }

      // Search in keywords (low weight)
      if (artifact.metadata.keywords) {
        const keywordMatches = artifact.metadata.keywords.filter((keyword) =>
          searchTerms.some((term) => {
            if (!query.fuzzy) {
              return keyword.toLowerCase().includes(term);
            } else {
              return calculateSimilarity(keyword, term) >= fuzzyThreshold;
            }
          })
        );

        if (keywordMatches.length > 0) {
          score += keywordMatches.length * 0.2;
        }
      }

      // Type filter
      if (query.type && artifact.type !== query.type) {
        score = 0;
      }

      // Normalize score
      const normalizedScore = Math.min(score / 5, 1);

      return {
        artifact,
        score: normalizedScore,
        highlights: Object.keys(highlights).length > 0 ? highlights : undefined,
      };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score);

  // Paginate
  // `SearchQuery` leaves these numeric with their own defaults applied, so
  // there is nothing to parse. `query.limit ? … : 20` also sent `limit: 0` to
  // the default instead of returning an empty page.
  const { limit, offset } = query;
  const total = scoredResults.length;
  const paginatedResults = scoredResults.slice(offset, offset + limit);

  const took = Date.now() - startTime;

  return {
    results: paginatedResults,
    total,
    query: query.q,
    took,
    pagination: {
      offset,
      limit,
      hasMore: offset + paginatedResults.length < total,
    },
  };
}

/**
 * Get search suggestions based on existing artifacts
 */
async function getSearchSuggestions(
  service: ArtifactService,
  query: string
): Promise<SearchSuggestions> {
  // Typed for the same reason as the search corpus above: `'true' as any`
  // made the published filter match nothing, so suggestions were always empty.
  const { artifacts } = await service.listArtifacts({
    published: true,
    limit: SUGGESTION_CORPUS_LIMIT,
    offset: 0,
    // Explicit: the corpus order must be deterministic so that equal scores
    // break ties the same way on every run.
    sort: 'createdAt:desc',
  });

  const lowerQuery = query.toLowerCase();
  const suggestions = new Set<string>();

  // Collect suggestions from artifact names
  artifacts.forEach((artifact) => {
    const name = artifact.metadata.name;
    if (name.toLowerCase().includes(lowerQuery)) {
      suggestions.add(name);
    }

    // Add tags as suggestions
    artifact.metadata.tags.forEach((tag) => {
      if (tag.toLowerCase().includes(lowerQuery)) {
        suggestions.add(tag);
      }
    });

    // Add keywords as suggestions
    artifact.metadata.keywords?.forEach((keyword) => {
      if (keyword.toLowerCase().includes(lowerQuery)) {
        suggestions.add(keyword);
      }
    });
  });

  return {
    suggestions: Array.from(suggestions).slice(0, 10),
    query,
  };
}
