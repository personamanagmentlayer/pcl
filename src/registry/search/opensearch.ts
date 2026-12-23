/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - OpenSearch search engine (ADR-074)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry's `ISearchEngine` on an OpenSearch cluster — the Apache-2.0
 * fork of Elasticsearch 7.10, whose index and query DSL the shared engine
 * (`./aliased-index.ts`) speaks: same mapping v3, same alias protocol, same
 * access clause, same refusals as `ElasticsearchBackend`.
 *
 * This file only loads `@opensearch-project/opensearch` and puts each request
 * on the wire in that client's shape: the request payload in `body`, every
 * response wrapped as `{ body, statusCode }`, a cluster refusal thrown as a
 * `ResponseError` carrying `meta.statusCode`.
 *
 * Credentials: HTTP basic (the OpenSearch security plugin's internal users).
 * OpenSearch has no Elasticsearch API keys, and AWS SigV4 signing (Amazon
 * OpenSearch Service) needs a signer and AWS credentials this engine does
 * not take.
 *
 * A missing `@opensearch-project/opensearch` is `OPTIONAL_DEPENDENCY_MISSING`.
 */

import { loadOptionalDependency } from '../optional-dependency';
import {
  AliasedIndexEngine,
  type AliasAction,
  type AliasedIndexPort,
  type BulkResponse,
  type IndexMapping,
  type SearchResponse,
} from './aliased-index';

const FEATURE = 'The OpenSearch registry search (OpenSearchBackend)';

export interface OpenSearchConfig {
  /** OpenSearch node URL(s) */
  nodes?: string | string[];
  /** HTTP basic credentials */
  auth?: { username: string; password: string };
  /** Index name for artifacts (an alias the engine creates) */
  indexName?: string;
  /** Number of shards of an index this engine creates */
  shards?: number;
  /** Number of replicas of an index this engine creates */
  replicas?: number;
}

/** `@opensearch-project/opensearch`'s response envelope. */
interface Envelope<T> {
  body: T;
}

type Refresh = 'wait_for' | boolean;

/**
 * The part of `@opensearch-project/opensearch`'s `Client` this engine calls.
 * Written here because the package is an optional peer dependency, absent
 * from a plain install, so its declarations cannot be imported.
 */
interface OpenSearchClient {
  indices: {
    exists(params: { index: string }): Promise<Envelope<boolean>>;
    getAlias(params: {
      name: string;
    }): Promise<Envelope<Record<string, unknown>>>;
    create(params: {
      index: string;
      body: {
        settings: Record<string, unknown>;
        mappings: Record<string, unknown>;
      };
    }): Promise<Envelope<unknown>>;
    updateAliases(params: {
      body: { actions: AliasAction[] };
    }): Promise<Envelope<unknown>>;
    getMapping(params: {
      index: string;
    }): Promise<Envelope<Record<string, IndexMapping | undefined>>>;
    putMapping(params: {
      index: string;
      body: { _meta: Record<string, unknown> };
    }): Promise<Envelope<unknown>>;
    delete(params: { index: string | string[] }): Promise<Envelope<unknown>>;
  };
  index(params: {
    index: string;
    id: string;
    body: unknown;
    refresh: Refresh;
  }): Promise<Envelope<unknown>>;
  bulk(params: {
    refresh: Refresh;
    body: unknown[];
  }): Promise<Envelope<BulkResponse>>;
  search(params: {
    index: string;
    body: Record<string, unknown>;
  }): Promise<Envelope<SearchResponse>>;
  delete(params: {
    index: string;
    id: string;
    refresh: Refresh;
  }): Promise<Envelope<unknown>>;
  deleteByQuery(params: {
    index: string;
    body: { query: Record<string, unknown> };
    refresh: boolean;
  }): Promise<Envelope<unknown>>;
  close(): Promise<void>;
}

interface OpenSearchClientOptions {
  node: string | string[];
  auth?: { username: string; password: string };
}

type OpenSearchClientClass = new (
  options: OpenSearchClientOptions
) => OpenSearchClient;

interface OpenSearchModule {
  Client?: OpenSearchClientClass;
  default?: { Client?: OpenSearchClientClass };
}

/** The shared engine's requests, in `@opensearch-project/opensearch`'s shape. */
function openSearchPort(client: OpenSearchClient): AliasedIndexPort {
  return {
    indexExists: async (index) =>
      (await client.indices.exists({ index })).body === true,
    getAlias: async (name) => (await client.indices.getAlias({ name })).body,
    async createIndex(index, settings, mappings) {
      await client.indices.create({ index, body: { settings, mappings } });
    },
    async updateAliases(actions) {
      await client.indices.updateAliases({ body: { actions } });
    },
    getMapping: async (index) =>
      (await client.indices.getMapping({ index })).body,
    async putMeta(index, meta) {
      await client.indices.putMapping({ index, body: { _meta: meta } });
    },
    async deleteIndex(index) {
      await client.indices.delete({ index });
    },
    async indexDocument(index, id, document) {
      await client.index({ index, id, body: document, refresh: 'wait_for' });
    },
    bulk: async (operations) =>
      (await client.bulk({ refresh: 'wait_for', body: operations })).body,
    search: async (index, body) => (await client.search({ index, body })).body,
    async deleteDocument(index, id) {
      await client.delete({ index, id, refresh: 'wait_for' });
    },
    async deleteAll(index) {
      await client.deleteByQuery({
        index,
        body: { query: { match_all: {} } },
        refresh: true,
      });
    },
    close: () => client.close(),
  };
}

/**
 * OpenSearch-based search engine for the registry (ADR-074).
 *
 * `initialize()` is optional: a host calls it to learn at startup that the
 * index is usable; otherwise the first operation checks, once.
 */
export class OpenSearchBackend extends AliasedIndexEngine {
  private readonly clientConfig: OpenSearchClientOptions;

  constructor(config: OpenSearchConfig = {}) {
    super({
      label: 'OpenSearch',
      scoreKind: 'opensearch',
      indexName: config.indexName || 'pcl-artifacts',
      shards: config.shards || 1,
      replicas: config.replicas ?? 1,
    });
    this.clientConfig = {
      node: config.nodes || 'http://localhost:9200',
      ...(config.auth
        ? {
            auth: {
              username: config.auth.username,
              password: config.auth.password,
            },
          }
        : {}),
    };
  }

  protected async connect(): Promise<AliasedIndexPort> {
    const Client = await loadOptionalDependency(
      '@opensearch-project/opensearch',
      FEATURE,
      async () => {
        const module = (await import(
          // @ts-expect-error - optional peer dependency, resolved at runtime
          '@opensearch-project/opensearch'
        )) as OpenSearchModule;
        // A CommonJS package: its named exports may only be on `default`.
        const found = module.Client ?? module.default?.Client;
        if (typeof found !== 'function') {
          throw new Error(
            "'@opensearch-project/opensearch' does not export a Client class"
          );
        }
        return found;
      }
    );
    return openSearchPort(new Client(this.clientConfig));
  }
}
