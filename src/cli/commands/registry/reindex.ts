/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Reindex Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Rebuilds the configured search engine's index from the registry (ADR-074
 * D2). An index created empty beside an existing registry refuses to search
 * (`SEARCH_INDEX_NOT_BUILT`) until this has run once.
 *
 * Storage-level, like `export`: it reads every artefact, whoever owns it —
 * the index filters what each principal may read at query time — so it runs
 * from the CLI that holds the storage, never through `IRegistry`.
 */

import {
  configuredSearchEngine,
  createBackend,
  redactedDriverMessage,
} from '../../config/registry';
import { reindexRegistry } from '../../../registry/reindex';
import { formatError, formatSuccess } from '../../utils/output';

export interface ReindexOptions {
  backend?: string;
}

export async function reindexCommand(
  options: ReindexOptions = {}
): Promise<void> {
  try {
    const engine = await configuredSearchEngine();
    if (engine === null) {
      console.error(
        formatError(
          'No search engine is configured: the registry searches its own full-text index, which every write keeps up to date. Set registry.search in the configuration to use Elasticsearch, OpenSearch or Meilisearch.'
        )
      );
      process.exit(1);
    }

    const backend = await createBackend(options.backend);
    const connected = await backend.connect();
    if (!connected.ok) {
      console.error(
        formatError(redactedDriverMessage(connected.error.message))
      );
      process.exit(1);
    }
    try {
      console.error('Rebuilding the search index...');
      const rebuilt = await reindexRegistry(backend, engine);
      if (!rebuilt.ok) {
        console.error(formatError('Failed to rebuild the search index'));
        console.error(rebuilt.error.message);
        process.exit(1);
      }
      console.log(
        formatSuccess(
          `Search index rebuilt: ${rebuilt.value.indexed} published artifact(s)` +
            (rebuilt.value.cleared.length > 0
              ? `; cleared ${rebuilt.value.cleared.join(', ')}`
              : '')
        )
      );
    } finally {
      await backend.disconnect();
      await engine.close();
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
