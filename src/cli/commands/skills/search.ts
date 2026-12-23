/**
 * Skill Search CLI Command
 *
 * Search for skills in the registry with advanced filters
 */

import { openRegistryOrExit } from '../../config/registry.js';
import { createSkillRegistry } from '../../../registry/skill-registry.js';
import type {
  SkillSearchFilters,
  SkillCategory,
  SkillComplexity,
} from '../../../registry/skill-metadata.js';
import {
  formatOutput,
  formatError,
  type CliOutputFormat,
} from '../../utils/output.js';

export interface SkillSearchOptions {
  backend?: string;
  category?: SkillCategory;
  tools?: string;
  complexity?: SkillComplexity;
  tags?: string;
  limit?: number;
  offset?: number;
  format?: CliOutputFormat;
}

/**
 * Search for skills in the registry.
 *
 * Two options this command used to offer are gone, and so are the filter fields
 * behind them. `--trending-only` set `trendingOnly`, which nothing read.
 * `--min-rating` set `minRating`, which was read — against `metadata.rating`, a
 * field no code path in this repository writes — so every skill scored 0, every
 * skill was dropped, and the user got an empty page indistinguishable from
 * "nothing matches your query". A flag a user can type is a promise; one that
 * can only hide results is worse than no flag.
 */
export async function skillSearchCommand(
  query: string,
  options: SkillSearchOptions = {}
): Promise<void> {
  const {
    backend,
    category,
    tools,
    complexity,
    tags,
    limit = 20,
    offset = 0,
    format = 'table',
  } = options;

  try {
    // Connect to registry
    const registry = await openRegistryOrExit(backend, 'search for skills');
    const skillRegistry = createSkillRegistry(registry);

    // Build filters
    const filters: SkillSearchFilters = {};

    if (category) {
      filters.category = category;
    }

    if (tools) {
      filters.tools = tools.split(',').map((t) => t.trim());
    }

    if (complexity) {
      filters.complexity = complexity;
    }

    if (tags) {
      filters.tags = tags.split(',').map((t) => t.trim());
    }

    // Execute search
    console.log(
      query.trim() === ''
        ? 'Listing published skills by name'
        : `Searching for skills: "${query}"`
    );
    if (Object.keys(filters).length > 0) {
      console.log('Filters:', JSON.stringify(filters, null, 2));
    }

    const result = await skillRegistry.searchSkills(query, filters, {
      limit,
      offset,
    });

    if (!result.ok) {
      console.error(formatError('Search failed'));
      console.error(result.error.message);
      process.exit(1);
    }

    const results = result.value;

    // Display results
    if (results.length === 0) {
      console.log('No skills found');
    } else {
      console.log(`\nFound ${results.length} skill(s):\n`);

      // Format results for display
      const displayData = results.map((r) => ({
        name: r.metadata.name,
        category: r.metadata.category,
        complexity: r.metadata.complexity,
        tools:
          r.metadata.tools.slice(0, 3).join(', ') +
          (r.metadata.tools.length > 3 ? '...' : ''),
        ...(r.relevance === undefined
          ? {}
          : { relevance: `${(r.relevance * 100).toFixed(0)}%` }),
      }));

      console.log(formatOutput(displayData, format));

      // Show detailed info for top result in table format
      if (format === 'table' && results.length > 0) {
        const top = results[0];
        console.log('\nTop Result Details:');
        console.log(`  Name: ${top.metadata.name}`);
        console.log(`  Description: ${top.metadata.description || 'N/A'}`);
        console.log(`  Category: ${top.metadata.category}`);
        console.log(`  Complexity: ${top.metadata.complexity}`);
        console.log(`  Tools: ${top.metadata.tools.join(', ')}`);
        console.log(`  Tokens: ${top.metadata.tokenCount || 'N/A'}`);
        console.log(`  Examples: ${top.metadata.exampleCount || 0}`);
      }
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
