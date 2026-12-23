/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry List Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The listing is the data and goes to stdout; every status line goes to
 * stderr, so `--format json|yaml` output parses as it is.
 */

import { createRegistry } from '../../config/registry';
import {
  formatOutput,
  formatError,
  type CliOutputFormat,
} from '../../utils/output';
import type {
  ArtifactType,
  Query,
  QuerySort,
} from '../../../registry/interfaces';

export interface ListOptions {
  backend?: string;
  type?: ArtifactType;
  sort?: QuerySort['field'];
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  format?: CliOutputFormat;
  published?: boolean;
  /** List soft-deleted artefacts too, marked as such. */
  includeDeleted?: boolean;
  /** List artefacts whose current version is yanked too (ADR-065). */
  includeYanked?: boolean;
}

/**
 * List all artifacts in the registry
 */
export async function listCommand(options: ListOptions = {}): Promise<void> {
  const {
    backend,
    type,
    sort = 'createdAt',
    order = 'desc',
    limit = 20,
    offset = 0,
    format = 'table',
    published,
    includeDeleted = false,
    includeYanked = false,
  } = options;

  try {
    const registry = await createRegistry(backend);

    const query: Query = {
      pagination: { limit, offset },
      sort: { field: sort, order },
      filter: {
        ...(includeDeleted ? {} : { deleted: false }),
        // A yanked current version leaves the listing unless asked for.
        ...(includeYanked ? {} : { yanked: false }),
        ...(type ? { type } : {}),
        ...(published !== undefined ? { published } : {}),
      },
    };

    const result = await registry.find(query);
    if (!result.ok) {
      console.error(formatError('Failed to list artifacts'));
      console.error(result.error.message);
      process.exit(1);
    }

    const artifacts = result.value;
    const structured = format === 'json' || format === 'yaml';

    if (artifacts.length === 0 && !structured) {
      console.error('No artifacts found');
      return;
    }

    if (!structured) {
      console.error(`Found ${artifacts.length} artifact(s):`);
    }
    console.log(formatOutput(artifacts, format));

    if (!structured && artifacts.length === limit) {
      console.error(
        `Showing ${offset + 1}-${offset + artifacts.length}. Use --offset to see more.`
      );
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
