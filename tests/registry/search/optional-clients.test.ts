/**
 * The OpenSearch and Meilisearch engines with their client package really
 * absent — not mocked: no `vi.mock` in this file, so `import()` reaches
 * Node's resolution. Each case runs only where the package is not installed
 * (this repository's own install does not carry either) and is skipped
 * where it is.
 *
 * The configured path is included: an operator who names the engine and
 * lacks its package gets a refusal naming the package — never the native
 * search instead (ADR-074 D2).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { OpenSearchBackend } from '../../../src/registry/search/opensearch';
import { MeilisearchBackend } from '../../../src/registry/search/meilisearch';
import { configuredSearchEngine } from '../../../src/cli/config/registry';

function installed(name: string): boolean {
  return existsSync(join(process.cwd(), 'node_modules', name, 'package.json'));
}

describe.each([
  {
    name: '@opensearch-project/opensearch',
    engine: () => new OpenSearchBackend(),
    type: 'opensearch' as const,
    node: 'http://localhost:9200',
  },
  {
    name: 'meilisearch',
    engine: () => new MeilisearchBackend(),
    type: 'meilisearch' as const,
    node: 'http://localhost:7700',
  },
])('$name not installed', ({ name, engine, type, node }) => {
  it.skipIf(installed(name))(
    'answers OPTIONAL_DEPENDENCY_MISSING naming the package, on every operation',
    async () => {
      const search = engine();
      for (const result of [
        await search.initialize(),
        await search.rebuild([]),
        await search.search({
          query: 'audit',
          pagination: { offset: 0, limit: 5 },
        }),
      ]) {
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.error.code).toBe('OPTIONAL_DEPENDENCY_MISSING');
        expect(result.error.message).toContain(`npm install ${name}`);
      }
    }
  );

  it.skipIf(installed(name))(
    'refuses to open the configured engine rather than fall back',
    async () => {
      await expect(configuredSearchEngine({ type, node }, {})).rejects.toThrow(
        `search engine is unusable: The ${
          type === 'opensearch' ? 'OpenSearch' : 'Meilisearch'
        } registry search`
      );
    }
  );
});
