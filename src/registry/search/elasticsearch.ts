/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Elasticsearch search engine (ADR-061, ADR-074)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry's `ISearchEngine` on an Elasticsearch cluster. The mapping,
 * the query, the access clause, the alias protocol and every refusal are the
 * shared engine's (`./aliased-index.ts`, also OpenSearch's); this file only
 * loads `@elastic/elasticsearch` and puts each request on the wire in that
 * client's shape (top-level request fields, plain response bodies).
 *
 * A missing `@elastic/elasticsearch` is `OPTIONAL_DEPENDENCY_MISSING`.
 */

import type { Client } from '@elastic/elasticsearch';
import { loadOptionalDependency } from '../optional-dependency';
import {
  AliasedIndexEngine,
  type AliasedIndexPort,
  type IndexMapping,
  type SearchResponse,
} from './aliased-index';

// Derived from the constructor rather than imported: @elastic/elasticsearch
// exports ClientOptions from its CommonJS entry point but not from its ESM one,
// and this project resolves modules as a bundler would, so the named import
// fails. A type only: the package is an optional peer dependency, loaded on
// first use, never at module load.
type ClientOptions = ConstructorParameters<typeof Client>[0];

const FEATURE = 'The Elasticsearch registry search (ElasticsearchBackend)';

export interface ElasticsearchConfig {
  /** Elasticsearch node URL(s) */
  nodes?: string | string[];
  /** Authentication credentials */
  auth?:
    | {
        username: string;
        password: string;
      }
    | {
        apiKey: string;
      };
  /** Index name for artifacts */
  indexName?: string;
  /** Number of shards of an index this engine creates */
  shards?: number;
  /** Number of replicas of an index this engine creates */
  replicas?: number;
}

/** The shared engine's requests, in `@elastic/elasticsearch`'s shape. */
function elasticPort(client: Client): AliasedIndexPort {
  return {
    indexExists: (index) => client.indices.exists({ index }),
    getAlias: (name) => client.indices.getAlias({ name }),
    async createIndex(index, settings, mappings) {
      await client.indices.create({
        index,
        settings,
        mappings,
      } as unknown as Parameters<Client['indices']['create']>[0]);
    },
    async updateAliases(actions) {
      await client.indices.updateAliases({ actions });
    },
    getMapping: async (index) =>
      (await client.indices.getMapping({ index })) as Record<
        string,
        IndexMapping | undefined
      >,
    async putMeta(index, meta) {
      await client.indices.putMapping({
        index,
        _meta: meta,
      } as unknown as Parameters<Client['indices']['putMapping']>[0]);
    },
    async deleteIndex(index) {
      await client.indices.delete({ index });
    },
    async indexDocument(index, id, document) {
      await client.index({ index, id, document, refresh: 'wait_for' });
    },
    bulk: (operations) => client.bulk({ refresh: 'wait_for', operations }),
    search: async (index, body) =>
      (await client.search({
        index,
        ...body,
      } as Parameters<Client['search']>[0])) as unknown as SearchResponse,
    async deleteDocument(index, id) {
      await client.delete({ index, id, refresh: 'wait_for' });
    },
    async deleteAll(index) {
      await client.deleteByQuery({
        index,
        query: { match_all: {} },
        refresh: true,
      });
    },
    close: () => client.close(),
  };
}

/**
 * Elasticsearch-based search engine for the registry (ADR-061).
 *
 * `initialize()` is optional: a host calls it to learn at startup that the
 * index is usable; otherwise the first operation checks, once.
 */
export class ElasticsearchBackend extends AliasedIndexEngine {
  private readonly clientConfig: ClientOptions;

  constructor(config: ElasticsearchConfig = {}) {
    super({
      label: 'Elasticsearch',
      scoreKind: 'elasticsearch',
      indexName: config.indexName || 'pcl-artifacts',
      shards: config.shards || 1,
      replicas: config.replicas ?? 1,
    });

    const clientConfig: ClientOptions = {
      node: config.nodes || 'http://localhost:9200',
    };
    if (config.auth) {
      clientConfig.auth =
        'apiKey' in config.auth
          ? { apiKey: config.auth.apiKey }
          : {
              username: config.auth.username,
              password: config.auth.password,
            };
    }
    this.clientConfig = clientConfig;
  }

  protected async connect(): Promise<AliasedIndexPort> {
    const elastic = await loadOptionalDependency(
      '@elastic/elasticsearch',
      FEATURE,
      () => import('@elastic/elasticsearch')
    );
    return elasticPort(new elastic.Client(this.clientConfig));
  }
}
