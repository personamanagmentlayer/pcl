/**
 * Elasticsearch wired by the registry configuration (ADR-074 D2).
 *
 * `ElasticsearchBackend` was exported and constructed by nothing: no CLI
 * command and no server could reach it. `openRegistry` — the one
 * construction path of the CLI and of `pcl serve http` — now builds it from
 * `registry.search`, and refuses rather than falls back when it cannot.
 *
 * The client is mocked: no cluster is reachable from this host.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { MemoryBackend } from '../../../src/registry/backends/memory';

const client = {
  indices: {
    exists: vi.fn(),
    create: vi.fn(),
    getMapping: vi.fn(),
    putMapping: vi.fn(),
    getAlias: vi.fn(),
    updateAliases: vi.fn(),
  },
  search: vi.fn(),
  bulk: vi.fn(),
  deleteByQuery: vi.fn(),
  index: vi.fn(),
  close: vi.fn(),
};
const constructed = vi.fn();

vi.mock('@elastic/elasticsearch', () => ({
  Client: vi.fn(function (options: unknown) {
    constructed(options);
    return client;
  }),
}));

/** The OpenSearch and Meilisearch clients, mocked: neither package is installed here. */
const openSearch = {
  indices: {
    exists: vi.fn(),
    create: vi.fn(),
    updateAliases: vi.fn(),
  },
};
const openSearchConstructed = vi.fn();
vi.mock('@opensearch-project/opensearch', () => ({
  Client: vi.fn(function (options: unknown) {
    openSearchConstructed(options);
    return openSearch;
  }),
}));

const meili = {
  index: vi.fn(() => ({
    getDocument: vi.fn(async () => ({
      key: 'state',
      settingsVersion: 1,
      built: null,
    })),
  })),
  getRawIndex: vi.fn(async () => ({ uid: 'pcl-artifacts' })),
  tasks: { waitForTask: vi.fn(async () => ({ status: 'succeeded' })) },
};
const meiliConstructed = vi.fn();
vi.mock('meilisearch', () => ({
  Meilisearch: vi.fn(function (config: unknown) {
    meiliConstructed(config);
    return meili;
  }),
}));

const {
  configuredSearchEngine,
  MEILISEARCH_API_KEY_ENV,
  OPENSEARCH_PASSWORD_ENV,
  OPENSEARCH_USERNAME_ENV,
  openRegistry,
  SEARCH_API_KEY_ENV,
  SEARCH_PASSWORD_ENV,
  SEARCH_USERNAME_ENV,
} = await import('../../../src/cli/config/registry');

/** The concrete index the configured name `pcl-artifacts` is an alias of. */
const CONCRETE = 'pcl-artifacts-k1';
const built = {
  [CONCRETE]: {
    mappings: {
      _meta: {
        pcl_mapping_version: 3,
        pcl_index_built: { at: '2026-12-19T00:00:00.000Z', count: 0 },
      },
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  client.indices.exists.mockResolvedValue(true);
  client.indices.getAlias.mockResolvedValue({
    [CONCRETE]: { aliases: { 'pcl-artifacts': {} } },
  });
  client.indices.getMapping.mockResolvedValue(built);
});

describe('configuredSearchEngine', () => {
  it('builds nothing when the configuration names no engine', async () => {
    expect(await configuredSearchEngine(undefined, {})).toBeNull();
    expect(constructed).not.toHaveBeenCalled();
  });

  it('builds the engine, checks its index, and reads credentials from the environment', async () => {
    const engine = await configuredSearchEngine(
      { type: 'elasticsearch', node: 'https://search.internal:9200' },
      { [SEARCH_API_KEY_ENV]: 'k-123' }
    );
    expect(engine).not.toBeNull();
    expect(constructed).toHaveBeenCalledWith({
      node: 'https://search.internal:9200/',
      auth: { apiKey: 'k-123' },
    });
    expect(client.indices.getMapping).toHaveBeenCalled();
  });

  it.each([
    [
      { type: 'solr', node: 'https://x' },
      /search engines are "elasticsearch", "opensearch" and "meilisearch"/,
    ],
    [
      { type: 'elasticsearch', node: 'https://x', apiKey: 'leak' },
      /credential \("apiKey"\)/,
    ],
    [
      { type: 'elasticsearch', node: 'https://x', password: 'leak' },
      /credential \("password"\)/,
    ],
    [
      { type: 'elasticsearch', node: 'https://ana:leak@search.internal' },
      /carries credentials/,
    ],
    [{ type: 'elasticsearch', node: 'http://search.internal:9200' }, /https/],
    [{ type: 'elasticsearch', node: 'not a url' }, /not a URL/],
  ])('refuses %o', async (search, reason) => {
    await expect(configuredSearchEngine(search as never, {})).rejects.toThrow(
      reason
    );
    expect(constructed).not.toHaveBeenCalled();
  });

  it('accepts plain http to a loopback host only', async () => {
    const engine = await configuredSearchEngine(
      { type: 'elasticsearch', node: 'http://localhost:9200' },
      {}
    );
    expect(engine).not.toBeNull();
  });

  it('refuses a username without its password', async () => {
    await expect(
      configuredSearchEngine(
        { type: 'elasticsearch', node: 'https://x' },
        { [SEARCH_USERNAME_ENV]: 'ana' }
      )
    ).rejects.toThrow(SEARCH_PASSWORD_ENV);
  });

  it('refuses an index on the previous mapping instead of falling back, naming the remedy', async () => {
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 2 } } },
    });
    await expect(
      configuredSearchEngine({ type: 'elasticsearch', node: 'https://x' }, {})
    ).rejects.toThrow(
      /search engine is unusable.*mapping v3.*pcl registry reindex/s
    );
  });

  it('refuses a concrete index under the configured name: it cannot be rebuilt in place', async () => {
    client.indices.getAlias.mockRejectedValue(
      Object.assign(new Error('alias missing'), { meta: { statusCode: 404 } })
    );
    await expect(
      configuredSearchEngine({ type: 'elasticsearch', node: 'https://x' }, {})
    ).rejects.toThrow(/not the alias this engine creates/);
    expect(client.indices.getMapping).not.toHaveBeenCalled();
  });
});

describe('configuredSearchEngine for OpenSearch and Meilisearch', () => {
  beforeEach(() => {
    openSearch.indices.exists.mockResolvedValue({ body: false });
    openSearch.indices.create.mockResolvedValue({ body: {} });
    openSearch.indices.updateAliases.mockResolvedValue({ body: {} });
  });

  it('builds OpenSearch with its own basic credentials, never the Elasticsearch ones', async () => {
    const engine = await configuredSearchEngine(
      { type: 'opensearch', node: 'https://os.internal:9200', index: 'reg' },
      {
        [OPENSEARCH_USERNAME_ENV]: 'ana',
        [OPENSEARCH_PASSWORD_ENV]: 'pw',
        [SEARCH_API_KEY_ENV]: 'es-key',
      }
    );
    expect(engine?.constructor.name).toBe('OpenSearchBackend');
    expect(openSearchConstructed).toHaveBeenCalledWith({
      node: 'https://os.internal:9200/',
      auth: { username: 'ana', password: 'pw' },
    });
    expect(openSearch.indices.create.mock.calls[0][0].index).toMatch(/^reg-/);
    expect(constructed).not.toHaveBeenCalled();
  });

  it('refuses an OpenSearch username without its password', async () => {
    await expect(
      configuredSearchEngine(
        { type: 'opensearch', node: 'https://x' },
        { [OPENSEARCH_USERNAME_ENV]: 'ana' }
      )
    ).rejects.toThrow(OPENSEARCH_PASSWORD_ENV);
    expect(openSearchConstructed).not.toHaveBeenCalled();
  });

  it('builds Meilisearch with its API key from its own variable, never the Elasticsearch one', async () => {
    const engine = await configuredSearchEngine(
      { type: 'meilisearch', node: 'https://meili.internal' },
      { [MEILISEARCH_API_KEY_ENV]: 'm-key', [SEARCH_API_KEY_ENV]: 'es-key' }
    );
    expect(engine?.constructor.name).toBe('MeilisearchBackend');
    expect(meiliConstructed).toHaveBeenCalledWith({
      host: 'https://meili.internal/',
      apiKey: 'm-key',
    });
    expect(meili.getRawIndex).toHaveBeenCalledWith('pcl-artifacts');
  });

  it.each([
    [
      { type: 'meilisearch', node: 'https://x', masterKey: 'leak' },
      /credential \("masterKey"\).*PCL_REGISTRY_MEILISEARCH_API_KEY/,
    ],
    [
      { type: 'opensearch', node: 'https://x', password: 'leak' },
      /credential \("password"\).*PCL_REGISTRY_OPENSEARCH_USERNAME/,
    ],
    [
      { type: 'meilisearch', node: 'https://key:leak@meili.internal' },
      /carries credentials/,
    ],
    [{ type: 'meilisearch', node: 'http://meili.internal:7700' }, /https/],
    [{ type: 'opensearch', node: 'http://os.internal:9200' }, /https/],
    [
      { type: 'meilisearch', node: 'https://x', index: 'bad name' },
      /letters, digits/,
    ],
  ])('refuses %o', async (search, reason) => {
    await expect(configuredSearchEngine(search as never, {})).rejects.toThrow(
      reason
    );
    expect(openSearchConstructed).not.toHaveBeenCalled();
    expect(meiliConstructed).not.toHaveBeenCalled();
  });
});

describe('openRegistry with a configured engine', () => {
  let project: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-search-config-'));
    mkdirSync(join(project, '.pcl'));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(project, { recursive: true, force: true });
  });

  it('answers search from Elasticsearch, never from the backend', async () => {
    writeFileSync(
      join(project, '.pcl', 'config.json'),
      JSON.stringify({
        registry: {
          default: 'mem',
          backends: { mem: { type: 'memory' } },
          search: { type: 'elasticsearch', node: 'https://search.internal' },
        },
      })
    );
    const backend = new MemoryBackend();
    const nativeSearch = vi.fn();
    Object.assign(backend, { search: nativeSearch });
    const { registry } = await openRegistry(backend, {
      id: 'test:admin',
      admin: true,
    });
    client.search.mockResolvedValue({
      hits: { total: { value: 0, relation: 'eq' }, hits: [] },
    });

    const result = await registry.search({
      query: 'auditor',
      pagination: { offset: 0, limit: 5 },
    });

    expect(result.ok).toBe(true);
    expect(client.search).toHaveBeenCalledTimes(1);
    expect(nativeSearch).not.toHaveBeenCalled();
  });

  it('refuses to open the registry when the configured engine is unusable', async () => {
    writeFileSync(
      join(project, '.pcl', 'config.json'),
      JSON.stringify({
        registry: {
          backends: { mem: { type: 'memory' } },
          search: { type: 'elasticsearch', node: 'http://search.internal' },
        },
      })
    );
    await expect(
      openRegistry(new MemoryBackend(), { id: 'test:admin', admin: true })
    ).rejects.toThrow(/https/);
  });
});
