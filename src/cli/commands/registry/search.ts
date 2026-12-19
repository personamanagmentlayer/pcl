/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Search Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The results are the data and go to stdout; status lines go to stderr, so
 * `--format json|yaml` output parses as it is.
 */

import { createRegistry } from '../../config/registry';
import {
  formatOutput,
  formatError,
  type CliOutputFormat,
} from '../../utils/output';
import type {
  ArtifactType,
  SearchCriteria,
  QueryFilter,
} from '../../../registry/interfaces';

export interface SearchOptions {
  backend?: string;
  type?: ArtifactType;
  tags?: string;
  author?: string;
  published?: boolean;
  limit?: number;
  offset?: number;
  format?: CliOutputFormat;
  /** The fields the query is matched against (`--field`, repeatable); every one by default. */
  fields?: SearchCriteria['fields'];
  /** Find artefacts whose current version is yanked too (ADR-065). */
  includeYanked?: boolean;
}

/**
 * Search for artifacts in the registry
 */
export async function searchCommand(
  query: string,
  options: SearchOptions = {}
): Promise<void> {
  const {
    backend,
    type,
    tags,
    author,
    published,
    limit = 10,
    offset = 0,
    format = 'table',
    fields,
    includeYanked = false,
  } = options;

  try {
    const registry = await createRegistry(backend);

    // A deleted artefact is not a search result.
    const filter: QueryFilter = {
      deleted: false,
      // Nor is one whose current version is yanked, unless asked for.
      ...(includeYanked ? {} : { yanked: false }),
    };
    if (type) filter.type = type;
    if (tags) filter.tags = tags.split(',').map((t) => t.trim());
    if (author) filter.author = author;
    if (published !== undefined) filter.published = published;

    const searchCriteria: SearchCriteria = {
      query: query || '',
      filter,
      pagination: { limit, offset },
      ...(fields ? { fields } : {}),
    };

    const structured = format === 'json' || format === 'yaml';
    if (!structured) {
      console.error(`Searching registry: "${query || '(all)'}"`);
    }
    const result = await registry.search(searchCriteria);

    if (!result.ok) {
      console.error(formatError('Search failed'));
      console.error(result.error.message);
      process.exit(1);
    }

    const searchResults = result.value;
    if (searchResults.length === 0 && !structured) {
      console.error('No artifacts found');
      return;
    }

    if (!structured) {
      console.error(`Found ${searchResults.length} artifact(s):`);
    }
    console.log(
      formatOutput(
        searchResults.map((r) => r.artifact),
        format
      )
    );

    if (format === 'table' && query) {
      console.log('\nRelevance scores:');
      searchResults.forEach((r, i) => {
        if (r.artifact) {
          console.log(
            `  ${i + 1}. ${r.artifact.metadata.name}: ${(r.score * 100).toFixed(1)}%`
          );
        }
      });
    }
  } catch (error) {
    console.error(
      formatError(
        `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
