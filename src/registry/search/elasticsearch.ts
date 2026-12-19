/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Elasticsearch search engine (ADR-061)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The `ISearchEngine` `RegistryManager` keeps in step with every committed
 * write and answers `search()` from. The index is a copy, never the authority.
 *
 * **Mapping v2.** The index is created with the mapping below, stamped
 * `_meta.pcl_mapping_version: 2`. Before its first read or write, the engine
 * reads the mapping of an existing index and refuses to use one that is not
 * stamped v2: an index on the earlier mapping lacks `published`, `deleted`
 * and the access list, so it could neither filter what a principal may read
 * nor hide what was deleted. There is no in-place migration — delete the
 * index and re-index (ADR-061).
 *
 * **Files (ADR-067 D12).** An artefact's `files` travel inside `artifact`,
 * the copy each hit returns, which the mapping declares `enabled: false`:
 * stored, never indexed, so no search matches a table's text. No top-level
 * field is added for them — the strict v2 mapping would refuse every document
 * carrying one, and a field there would be searched — so the mapping stays v2
 * and no existing index needs re-indexing.
 *
 * Every operation answers with a `Result`; nothing rejects and nothing is
 * logged. A missing `@elastic/elasticsearch` is `OPTIONAL_DEPENDENCY_MISSING`.
 */

import type { Client } from '@elastic/elasticsearch';
import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import type {
  Artifact,
  ISearchEngine,
  QueryFilter,
  QuerySort,
  SearchCriteria,
  SearchResult,
} from '../interfaces';
import {
  OptionalDependencyError,
  loadOptionalDependency,
} from '../optional-dependency';

// Derived from the constructor rather than imported: @elastic/elasticsearch
// exports ClientOptions from its CommonJS entry point but not from its ESM one,
// and this project resolves modules as a bundler would, so the named import
// fails. A type only: the package is an optional peer dependency, loaded on
// first use, never at module load.
type ClientOptions = ConstructorParameters<typeof Client>[0];

const FEATURE = 'The Elasticsearch registry search (ElasticsearchBackend)';

/** The mapping version this engine writes and the only one it reads. */
const MAPPING_VERSION = 2;

/**
 * Elasticsearch's `index.max_result_window` default: `from + size` beyond it
 * is refused by the cluster, so it is refused here first, with a reason.
 */
const MAX_RESULT_WINDOW = 10_000;

type SearchField = NonNullable<SearchCriteria['fields']>[number];

/** What a search without `fields` matches — everything but the source. */
const DEFAULT_SEARCH_FIELDS: readonly SearchField[] = [
  'name',
  'description',
  'tags',
  'skills',
];

/** The indexed field a search field is matched on, and its boost. */
const QUERY_FIELDS: Readonly<Record<SearchField, string>> = {
  name: 'name^3',
  description: 'description',
  tags: 'tags.text^2',
  skills: 'skills.text',
  source: 'source',
};

/** The indexed field a highlight comes back under, per search field. */
const HIGHLIGHT_FIELDS: Readonly<Record<SearchField, string>> = {
  name: 'name',
  description: 'description',
  tags: 'tags.text',
  skills: 'skills.text',
  source: 'source',
};

const SORT_FIELDS: Readonly<Record<QuerySort['field'], string>> = {
  name: 'name.keyword',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  downloads: 'downloads',
  stars: 'stars',
  views: 'views',
};

const keywordWithText = {
  type: 'keyword',
  fields: {
    text: {
      type: 'text',
      analyzer: 'pcl_analyzer',
      search_analyzer: 'pcl_search',
    },
  },
} as const;

/** The v2 index definition (ADR-061). */
const INDEX_DEFINITION = {
  settings: {
    analysis: {
      analyzer: {
        pcl_analyzer: {
          type: 'custom',
          tokenizer: 'standard',
          filter: ['lowercase', 'asciifolding', 'pcl_edge_ngram'],
        },
        pcl_search: {
          type: 'custom',
          tokenizer: 'standard',
          filter: ['lowercase', 'asciifolding'],
        },
      },
      filter: {
        pcl_edge_ngram: { type: 'edge_ngram', min_gram: 2, max_gram: 20 },
      },
    },
  },
  mappings: {
    dynamic: 'strict',
    _meta: { pcl_mapping_version: MAPPING_VERSION },
    properties: {
      id: { type: 'keyword' },
      type: { type: 'keyword' },
      name: {
        type: 'text',
        analyzer: 'pcl_analyzer',
        search_analyzer: 'pcl_search',
        fields: { keyword: { type: 'keyword' } },
      },
      slug: { type: 'keyword' },
      description: { type: 'text', analyzer: 'standard' },
      version: { type: 'keyword' },
      author: { type: 'keyword' },
      organization: { type: 'keyword' },
      tags: keywordWithText,
      skills: keywordWithText,
      source: { type: 'text', analyzer: 'standard' },
      published: { type: 'boolean' },
      deleted: { type: 'boolean' },
      access: {
        properties: {
          owner: { type: 'keyword' },
          editors: { type: 'keyword' },
          viewers: { type: 'keyword' },
        },
      },
      downloads: { type: 'long' },
      stars: { type: 'long' },
      views: { type: 'long' },
      createdAt: { type: 'date' },
      updatedAt: { type: 'date' },
      artifact: { type: 'object', enabled: false },
    },
  },
} as const;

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

/** What is indexed for one artefact (mapping v2). */
interface IndexedDocument {
  id: string;
  type: string;
  name: string;
  slug?: string;
  description?: string;
  version: string;
  author?: string;
  organization?: string;
  tags: string[];
  skills: string[];
  source: string;
  published: boolean;
  deleted: boolean;
  access?: { owner: string; editors: string[]; viewers: string[] };
  downloads: number;
  stars: number;
  views: number;
  createdAt: string;
  updatedAt: string;
  /** The artefact as written, returned with each hit. */
  artifact: Record<string, unknown>;
}

/** Strips `user:password@` from any URL a driver message may quote. */
function redact(text: string): string {
  return text.replace(/(\/\/)[^/\s@]+@/g, '$1***@');
}

function failure(operation: string, cause: unknown): PCLError {
  if (cause instanceof OptionalDependencyError) {
    return { code: cause.code, message: cause.message, cause };
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  return {
    code: ErrorCode.REGISTRY_ERROR,
    message: `Elasticsearch ${operation} failed: ${redact(reason)}`,
    cause: cause instanceof Error ? cause : undefined,
  };
}

function statusOf(error: unknown): number | undefined {
  const meta = (error as { meta?: { statusCode?: unknown } } | null)?.meta;
  return typeof meta?.statusCode === 'number' ? meta.statusCode : undefined;
}

function toDocument(artifact: Artifact): IndexedDocument {
  const { metadata, stats } = artifact;
  return {
    id: artifact.id,
    type: artifact.type,
    name: metadata.name,
    ...(metadata.slug !== undefined ? { slug: metadata.slug } : {}),
    ...(metadata.description !== undefined
      ? { description: metadata.description }
      : {}),
    version: metadata.version,
    ...(metadata.author !== undefined ? { author: metadata.author } : {}),
    ...(metadata.organization !== undefined
      ? { organization: metadata.organization }
      : {}),
    tags: [...metadata.tags],
    skills: [...(metadata.skills ?? [])],
    source: artifact.source,
    published: artifact.published,
    deleted: artifact.deleted,
    ...(artifact.access
      ? {
          access: {
            owner: artifact.access.owner,
            editors: [...artifact.access.editors],
            viewers: [...artifact.access.viewers],
          },
        }
      : {}),
    downloads: stats.downloads,
    stars: stats.stars,
    views: stats.views,
    createdAt: new Date(artifact.createdAt).toISOString(),
    updatedAt: new Date(artifact.updatedAt).toISOString(),
    artifact: JSON.parse(JSON.stringify(artifact)) as Record<string, unknown>,
  };
}

/** The artefact a hit carries, with its dates revived. */
function fromDocument(document: IndexedDocument): Artifact {
  const raw = document.artifact as unknown as Artifact & {
    stats: Artifact['stats'] & { lastAccessed?: string | Date };
    approvals?: readonly (NonNullable<Artifact['approvals']>[number] & {
      approvedAt: string | Date;
    })[];
  };
  return {
    ...raw,
    createdAt: new Date(raw.createdAt),
    updatedAt: new Date(raw.updatedAt),
    stats: {
      ...raw.stats,
      ...(raw.stats.lastAccessed !== undefined
        ? { lastAccessed: new Date(raw.stats.lastAccessed) }
        : {}),
    },
    ...(raw.approvals
      ? {
          approvals: raw.approvals.map((approval) => ({
            ...approval,
            approvedAt: new Date(approval.approvedAt),
          })),
        }
      : {}),
  };
}

type Clause = Record<string, unknown>;

/**
 * The filter clauses of `filter`, or a refusal. `custom` is refused: the
 * mapping is strict and carries no custom fields, so ignoring it would answer
 * as though every artefact matched.
 */
function filterClauses(filter: QueryFilter | undefined): Result<Clause[]> {
  if (!filter) return Ok([]);
  if (filter.custom !== undefined && Object.keys(filter.custom).length > 0) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'The Elasticsearch search cannot filter on custom fields: the index does not carry them.',
    });
  }
  // A yank lives on a version record the index does not copy (ADR-065):
  // ignoring the filter would answer with the yanked heads it was asked to
  // leave out, and dropping them after the search would shorten the page.
  if (filter.yanked !== undefined) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'The Elasticsearch search cannot filter on yanked versions: the index does not carry them. Search the backend (no search engine) for that filter.',
    });
  }

  const clauses: Clause[] = [];
  if (filter.type !== undefined) {
    const types = Array.isArray(filter.type) ? filter.type : [filter.type];
    clauses.push({ terms: { type: types } });
  }
  if (filter.tags && filter.tags.length > 0) {
    clauses.push({ terms: { tags: filter.tags } });
  }
  if (filter.skills && filter.skills.length > 0) {
    clauses.push({ terms: { skills: filter.skills } });
  }
  if (filter.author !== undefined) {
    clauses.push({ term: { author: filter.author } });
  }
  if (filter.organization !== undefined) {
    clauses.push({ term: { organization: filter.organization } });
  }
  if (filter.published !== undefined) {
    clauses.push({ term: { published: filter.published } });
  }
  if (filter.deleted !== undefined) {
    clauses.push({ term: { deleted: filter.deleted } });
  }
  if (filter.readableBy !== undefined) {
    const id = filter.readableBy;
    clauses.push({
      bool: {
        should: [
          {
            bool: {
              filter: [
                { term: { published: true } },
                { term: { deleted: false } },
              ],
            },
          },
          { term: { 'access.owner': id } },
          { term: { 'access.editors': id } },
          { term: { 'access.viewers': id } },
        ],
        minimum_should_match: 1,
      },
    });
  }
  return Ok(clauses);
}

/**
 * Elasticsearch-based search engine for the registry (ADR-061).
 *
 * `initialize()` is optional: a host calls it to learn at startup that the
 * index is usable; otherwise the first operation checks, once.
 */
export class ElasticsearchBackend implements ISearchEngine {
  private client: Client | null = null;
  private loading: Promise<Client> | null = null;
  private checked: Promise<Result<Client>> | null = null;
  private readonly clientConfig: ClientOptions;
  private readonly indexName: string;
  private readonly shards: number;
  private readonly replicas: number;

  constructor(config: ElasticsearchConfig = {}) {
    this.indexName = config.indexName || 'pcl-artifacts';
    this.shards = config.shards || 1;
    this.replicas = config.replicas ?? 1;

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

  /** Loads the driver and creates the client, on first use. */
  private loadClient(): Promise<Client> {
    if (this.client !== null) return Promise.resolve(this.client);
    this.loading ??= loadOptionalDependency(
      '@elastic/elasticsearch',
      FEATURE,
      () => import('@elastic/elasticsearch')
    ).then(
      (elastic) => {
        this.client = new elastic.Client(this.clientConfig);
        return this.client;
      },
      (error: unknown) => {
        this.loading = null;
        throw error;
      }
    );
    return this.loading;
  }

  /**
   * The client, once the index is known to be on mapping v2 — created with it
   * when absent, refused when it carries any other. A failure is not
   * remembered: the next call checks again.
   */
  private ready(): Promise<Result<Client>> {
    this.checked ??= this.checkIndex().then((result) => {
      if (!result.ok) this.checked = null;
      return result;
    });
    return this.checked;
  }

  private async checkIndex(): Promise<Result<Client>> {
    let client: Client;
    try {
      client = await this.loadClient();
    } catch (error) {
      return Err(failure('client creation', error));
    }

    try {
      const exists = await client.indices.exists({ index: this.indexName });
      if (!exists) {
        await client.indices.create({
          index: this.indexName,
          settings: {
            ...INDEX_DEFINITION.settings,
            number_of_shards: this.shards,
            number_of_replicas: this.replicas,
          },
          mappings: INDEX_DEFINITION.mappings,
        } as unknown as Parameters<Client['indices']['create']>[0]);
        return Ok(client);
      }

      const mappings = await client.indices.getMapping({
        index: this.indexName,
      });
      const indices = Object.entries(mappings ?? {});
      const stale = indices
        .filter(
          ([, definition]) =>
            (definition?.mappings?._meta as { pcl_mapping_version?: unknown })
              ?.pcl_mapping_version !== MAPPING_VERSION
        )
        .map(([name]) => name);
      if (indices.length === 0 || stale.length > 0) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message:
            `The Elasticsearch index "${this.indexName}" is not on registry ` +
            `mapping v${MAPPING_VERSION}` +
            (stale.length > 0 ? ` (${stale.join(', ')})` : '') +
            `, and this engine does not migrate an index in place. Delete ` +
            `the index, then re-index every artifact: the engine recreates ` +
            `it with mapping v${MAPPING_VERSION} on its next operation.`,
          details: { index: this.indexName, expected: MAPPING_VERSION },
        });
      }
      return Ok(client);
    } catch (error) {
      return Err(failure(`check of index "${this.indexName}"`, error));
    }
  }

  /** Creates the index, or checks the existing one is on mapping v2. */
  async initialize(): Promise<Result<void>> {
    const ready = await this.ready();
    return ready.ok ? Ok(undefined) : Err(ready.error);
  }

  async index(artifact: Artifact): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.index({
        index: this.indexName,
        id: artifact.id,
        document: toDocument(artifact),
        refresh: 'wait_for',
      });
      return Ok(undefined);
    } catch (error) {
      return Err(failure(`indexing of artifact "${artifact.id}"`, error));
    }
  }

  async update(artifact: Artifact): Promise<Result<void>> {
    return this.index(artifact);
  }

  /**
   * Indexes `artifacts` in one bulk request. Any item the cluster refused
   * fails the whole call, naming how many: a partial bulk reported as done
   * would leave those artefacts unsearchable without anyone knowing.
   */
  async indexBulk(artifacts: Artifact[]): Promise<Result<number>> {
    if (artifacts.length === 0) return Ok(0);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      const response = await ready.value.bulk({
        refresh: 'wait_for',
        operations: artifacts.flatMap((artifact) => [
          { index: { _index: this.indexName, _id: artifact.id } },
          toDocument(artifact),
        ]),
      });
      const refused = (response.items ?? []).filter(
        (item) => item.index?.error !== undefined && item.index?.error !== null
      );
      if (response.errors || refused.length > 0) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `Elasticsearch refused ${refused.length} of ${artifacts.length} artifact(s) in a bulk index.`,
          details: {
            refused: refused.map((item) => item.index?._id),
          },
        });
      }
      return Ok(artifacts.length);
    } catch (error) {
      return Err(failure('bulk indexing', error));
    }
  }

  /** Removes an artefact; one the index never held is already removed. */
  async remove(id: string): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.delete({
        index: this.indexName,
        id,
        refresh: 'wait_for',
      });
      return Ok(undefined);
    } catch (error) {
      if (statusOf(error) === 404) return Ok(undefined);
      return Err(failure(`removal of artifact "${id}"`, error));
    }
  }

  async clear(): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.deleteByQuery({
        index: this.indexName,
        query: { match_all: {} },
        refresh: true,
      });
      return Ok(undefined);
    } catch (error) {
      return Err(failure('clear', error));
    }
  }

  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const filters = filterClauses(criteria.filter);
    if (!filters.ok) return Err(filters.error);

    const from = criteria.pagination?.offset ?? 0;
    const size = criteria.pagination?.limit ?? MAX_RESULT_WINDOW - from;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(size) ||
      from < 0 ||
      size < 0 ||
      from + size > MAX_RESULT_WINDOW
    ) {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message: `An Elasticsearch search reads at most ${MAX_RESULT_WINDOW} results (offset + limit), as non-negative integers; got offset ${from}, limit ${size}.`,
      });
    }

    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);

    const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    const text = criteria.query.trim();
    const must: Clause[] =
      text === ''
        ? [{ match_all: {} }]
        : [
            {
              multi_match: {
                query: text,
                fields: fields.map((field) => QUERY_FIELDS[field]),
                operator: 'or',
                ...(criteria.fuzzy
                  ? { fuzziness: 'AUTO', prefix_length: 1 }
                  : {}),
              },
            },
          ];

    const sort: Clause[] = criteria.sort
      ? [{ [SORT_FIELDS[criteria.sort.field]]: criteria.sort.order }]
      : [{ _score: 'desc' }];
    sort.push({ id: 'asc' });

    const request: Record<string, unknown> = {
      index: this.indexName,
      query: { bool: { must, filter: filters.value } },
      sort,
      from,
      size,
      track_total_hits: true,
    };
    if (criteria.highlight) {
      request.highlight = {
        fields: Object.fromEntries(
          fields.map((field) => [HIGHLIGHT_FIELDS[field], {}])
        ),
      };
    }

    let response: Awaited<ReturnType<Client['search']>>;
    try {
      response = await ready.value.search<IndexedDocument>(
        request as Parameters<Client['search']>[0]
      );
    } catch (error) {
      return Err(failure('search', error));
    }

    const hits = response.hits.hits;
    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : response.hits.total?.value;
    if (
      criteria.pagination === undefined &&
      total !== undefined &&
      total > hits.length
    ) {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message: `The search matched ${total} artifacts and an unpaginated search returns at most ${MAX_RESULT_WINDOW}: paginate it.`,
      });
    }

    const results: SearchResult[] = [];
    for (const hit of hits) {
      const document = hit._source as IndexedDocument | undefined;
      if (!document) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `Elasticsearch returned hit "${String(hit._id)}" without its document: the index does not store _source.`,
        });
      }
      const highlights = criteria.highlight
        ? highlightsOf(hit.highlight, fields)
        : undefined;
      results.push({
        id: document.id,
        artifact: fromDocument(document),
        score: hit._score ?? 0,
        ...(highlights ? { highlights } : {}),
      });
    }
    return Ok(results);
  }

  /** Closes the client, if one was created. */
  async close(): Promise<Result<void>> {
    if (this.client === null) return Ok(undefined);
    try {
      await this.client.close();
      this.client = null;
      this.loading = null;
      this.checked = null;
      return Ok(undefined);
    } catch (error) {
      return Err(failure('close', error));
    }
  }
}

function highlightsOf(
  highlight: Record<string, string[]> | undefined,
  fields: readonly SearchField[]
): Record<string, string[]> | undefined {
  if (!highlight) return undefined;
  const found: Record<string, string[]> = {};
  for (const field of fields) {
    const fragments = highlight[HIGHLIGHT_FIELDS[field]];
    if (fragments && fragments.length > 0) found[field] = fragments;
  }
  return Object.keys(found).length > 0 ? found : undefined;
}
