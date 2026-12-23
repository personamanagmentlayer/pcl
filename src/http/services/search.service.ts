/**
 * Search Service
 *
 * `GET /search` is the registry's full-text search (ADR-074), not a search of
 * its own: the query, the ranking, the highlights and the count are
 * `RegistryManager.search` and `searchCount`, the ones `pcl registry search`
 * uses. This service only states the filter and maps the answer.
 *
 * Search covers published, live artifacts only, for every caller — the owner
 * of a draft included (ADR-056; security review: a search returns snippets
 * over many objects, so drafts stay reachable only by id). The registry
 * enforces that corpus itself; the filter below says it too, and every result
 * is checked again before it is sent.
 */

import type {
  Artifact,
  ArtifactType,
  QueryFilter,
  SearchResult,
} from '../../registry/interfaces.js';
import { APIException } from '../middleware/error-handler.js';
import type {
  SearchQuery,
  SearchResponse,
  SearchSuggestions,
} from '../schemas/search.schema.js';
import {
  settled,
  toArtifactResponse,
  type ArtifactService,
} from './artifact.service.js';

export interface SearchService {
  searchArtifacts(query: SearchQuery): Promise<SearchResponse>;
  getSearchSuggestions(query: string): Promise<SearchSuggestions>;
}

/**
 * The search service of one server (ADR-056), over the registry the artifact
 * service serves.
 */
export function createSearchService(artifacts: ArtifactService): SearchService {
  return {
    searchArtifacts: (query) => searchArtifacts(artifacts, query),
    getSearchSuggestions: (query) => getSearchSuggestions(artifacts, query),
  };
}

/** How many published artifacts contribute to the suggestion vocabulary. */
const SUGGESTION_CORPUS_LIMIT = 100;

const REGISTRY_ERROR = (): APIException =>
  new APIException(
    500,
    'REGISTRY_ERROR',
    'The registry could not complete the operation'
  );

/**
 * A result the HTTP answer may carry: its artifact re-read, published and
 * live, and its engine named — as the registry contract says every result is.
 */
function sendable(result: SearchResult): result is SearchResult & {
  artifact: Artifact;
  scoreKind: NonNullable<SearchResult['scoreKind']>;
} {
  const artifact = result.artifact;
  return (
    artifact !== undefined &&
    artifact.published === true &&
    !artifact.deleted &&
    result.scoreKind !== undefined
  );
}

/**
 * Search artifacts with full-text search
 */
async function searchArtifacts(
  service: ArtifactService,
  query: SearchQuery
): Promise<SearchResponse> {
  const startTime = Date.now();
  // The same answer for every caller: search never widens with a token.
  const registry = service.registryFor(undefined);

  const filter: QueryFilter = {
    published: true,
    deleted: false,
    ...(query.type !== undefined && {
      type: query.type as ArtifactType,
    }),
    // A yanked head leaves the results unless asked for (ADR-065).
    ...(query.includeYanked !== true && { yanked: false }),
  };
  const criteria = {
    query: query.q,
    filter,
    fuzzy: query.fuzzy,
    highlight: query.highlight,
  };
  const { limit, offset } = query;

  const results = settled(
    await registry.search({ ...criteria, pagination: { offset, limit } })
  );
  const total = settled(await registry.searchCount(criteria));

  // Fail closed: a result the corpus excludes is a registry fault, never an
  // answer — it would carry a draft's text into a snippet.
  const sendableResults = results.filter(sendable);
  if (sendableResults.length !== results.length) {
    // A signal, no alert: nothing in this repository consumes it (ADR-056
    // D11). It means a search engine broke the corpus rule — a security
    // fault in the registry, refused here, to be investigated.
    console.error(
      '[registry] search returned an artifact outside its corpus; refusing the answer'
    );
    throw REGISTRY_ERROR();
  }

  return {
    results: sendableResults.map((result) => ({
      artifact: toArtifactResponse(result.artifact, false),
      score: result.score,
      scoreKind: result.scoreKind,
      ...(query.highlight &&
        result.highlights !== undefined && { highlights: result.highlights }),
    })),
    total,
    query: query.q,
    took: Date.now() - startTime,
    pagination: {
      offset,
      limit,
      hasMore: offset + results.length < total,
    },
  };
}

/**
 * Get search suggestions based on existing artifacts
 *
 * Not the registry search (outside ADR-074): a vocabulary of the names, tags
 * and keywords of the most recent published artifacts, read through the same
 * published-only listing.
 */
async function getSearchSuggestions(
  service: ArtifactService,
  query: string
): Promise<SearchSuggestions> {
  // Typed for the same reason as before: `'true' as any` made the published
  // filter match nothing, so suggestions were always empty.
  const { artifacts } = await service.listArtifacts({
    published: true,
    limit: SUGGESTION_CORPUS_LIMIT,
    offset: 0,
    // Explicit: the corpus order must be deterministic.
    sort: 'createdAt:desc',
  });

  const lowerQuery = query.toLowerCase();
  const suggestions = new Set<string>();

  artifacts.forEach((artifact) => {
    const name = artifact.metadata.name;
    if (name.toLowerCase().includes(lowerQuery)) {
      suggestions.add(name);
    }
    artifact.metadata.tags.forEach((tag) => {
      if (tag.toLowerCase().includes(lowerQuery)) {
        suggestions.add(tag);
      }
    });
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
