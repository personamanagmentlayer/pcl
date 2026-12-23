/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - search engine over an aliased Lucene index (ADR-061, ADR-074)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The one implementation of the registry's `ISearchEngine` on a cluster that
 * speaks the Elasticsearch index and query DSL: Elasticsearch itself and
 * OpenSearch, its Apache-2.0 fork. Each engine supplies only a port — how its
 * official client is loaded and how a request is put on the wire — so the
 * mapping, the access clause, the query, the alias protocol and every refusal
 * are written once and cannot drift apart between the two.
 *
 * The index is a copy, never the authority.
 *
 * **Mapping v3.** The index is created with the mapping below, stamped
 * `_meta.pcl_mapping_version: 3`. Before its first read or write, the engine
 * reads the mapping of an existing index and refuses to use one on another
 * version: there is no in-place migration — `pcl registry reindex` builds a
 * fresh index and switches the alias (ADR-061, ADR-074).
 *
 * **Files (ADR-067 D12).** An artefact's `files` travel inside `artifact`,
 * the copy each hit returns, which the mapping declares `enabled: false`:
 * stored, never indexed, so no search matches a table's text.
 *
 * **Built marker (ADR-074 D2).** An index the engine created is empty while
 * the registry may not be, so a search there would answer "nothing" for
 * artefacts that exist. `rebuild()` indexes every artefact and stamps
 * `_meta.pcl_index_built`; until an index carries that stamp, `search`
 * refuses with `SEARCH_INDEX_NOT_BUILT`.
 *
 * **Query (ADR-074).** Read by `searchTerms`, as every engine reads it: every
 * word must match, the last as a prefix (`bool_prefix`, `operator: and`), on
 * the same fields with the same weights as the native backends. Highlights
 * are HTML-encoded by the cluster (`encoder: html`), matches in `<mark>`.
 *
 * Every operation answers with a `Result`; nothing rejects and nothing is
 * logged. A missing client package is `OPTIONAL_DEPENDENCY_MISSING`.
 */

import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import type {
  Artifact,
  ISearchEngine,
  QueryFilter,
  QuerySort,
  ScoreKind,
  SearchCriteria,
  SearchResult,
} from '../interfaces';
import { OptionalDependencyError } from '../optional-dependency';
import {
  DEFAULT_SEARCH_FIELDS,
  FIELD_WEIGHTS,
  isSearchable,
  searchTerms,
  type SearchField,
} from './lexical';

/**
 * The mapping version this engine writes and the only one it reads. 3 adds
 * `keywords` (ADR-074); an index on 2 is replaced by `pcl registry reindex`.
 */
const MAPPING_VERSION = 3;

/**
 * The `index.max_result_window` default of both clusters: `from + size`
 * beyond it is refused by the cluster, so it is refused here first, with a
 * reason.
 */
const MAX_RESULT_WINDOW = 10_000;

/** Artefacts per bulk request of a rebuild: bounded, whatever the registry. */
const REBUILD_BATCH = 500;

/** The indexed field a search field is matched on, boosted as everywhere. */
const QUERY_FIELDS: Readonly<Record<SearchField, string>> = {
  name: `name^${FIELD_WEIGHTS.name}`,
  description: `description^${FIELD_WEIGHTS.description}`,
  tags: `tags.text^${FIELD_WEIGHTS.tags}`,
  skills: `skills.text^${FIELD_WEIGHTS.skills}`,
  keywords: `keywords.text^${FIELD_WEIGHTS.keywords}`,
  source: `source^${FIELD_WEIGHTS.source}`,
};

/** The indexed field a highlight comes back under, per search field. */
const HIGHLIGHT_FIELDS: Readonly<Record<SearchField, string>> = {
  name: 'name',
  description: 'description',
  tags: 'tags.text',
  skills: 'skills.text',
  keywords: 'keywords.text',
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

/** The index definition (ADR-061, mapping v3 of ADR-074). */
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
      keywords: keywordWithText,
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

/** What is indexed for one artefact. */
export interface IndexedDocument {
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
  keywords: string[];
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

/** An index's mapping, as both clusters return it per concrete index. */
export interface IndexMapping {
  mappings?: { _meta?: unknown };
}

export type AliasAction =
  | { add: { index: string; alias: string } }
  | { remove: { index: string; alias: string } };

/** One item of a bulk response, as both clusters shape it. */
export interface BulkItem {
  index?: { _id?: string | null; error?: unknown };
}

export interface BulkResponse {
  errors?: boolean;
  items?: readonly BulkItem[];
}

export interface SearchHit {
  _id?: string | null;
  _score?: number | null;
  _source?: unknown;
  highlight?: Record<string, string[]>;
}

export interface SearchResponse {
  hits: {
    total?: number | { value: number; relation?: string };
    hits: readonly SearchHit[];
  };
}

/**
 * What an engine's official client must do for the shared engine. Every
 * method throws on a cluster refusal; an error carrying
 * `meta.statusCode: 404` is read as "absent" where absence is an answer.
 */
export interface AliasedIndexPort {
  indexExists(index: string): Promise<boolean>;
  /** The concrete indices behind alias `name`, keyed by index name. */
  getAlias(name: string): Promise<Record<string, unknown> | undefined>;
  createIndex(
    index: string,
    settings: Record<string, unknown>,
    mappings: Record<string, unknown>
  ): Promise<void>;
  updateAliases(actions: AliasAction[]): Promise<void>;
  getMapping(
    index: string
  ): Promise<Record<string, IndexMapping | undefined> | undefined>;
  putMeta(index: string, meta: Record<string, unknown>): Promise<void>;
  deleteIndex(index: string | string[]): Promise<void>;
  indexDocument(
    index: string,
    id: string,
    document: IndexedDocument
  ): Promise<void>;
  /** `operations`: the bulk body, action line then document, waited for. */
  bulk(operations: unknown[]): Promise<BulkResponse>;
  search(index: string, body: Record<string, unknown>): Promise<SearchResponse>;
  deleteDocument(index: string, id: string): Promise<void>;
  deleteAll(index: string): Promise<void>;
  close(): Promise<void>;
}

/** Strips `user:password@` from any URL a driver message may quote. */
function redact(text: string): string {
  return text.replace(/(\/\/)[^/\s@]+@/g, '$1***@');
}

/** Whether an index's mapping carries the built stamp `rebuild` writes. */
function isBuilt(definition: IndexMapping | undefined): boolean {
  const meta = definition?.mappings?._meta as
    | { pcl_index_built?: unknown }
    | undefined;
  return (
    typeof meta?.pcl_index_built === 'object' && meta.pcl_index_built !== null
  );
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
    keywords: [...(metadata.keywords ?? [])],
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

/** An artefact as stored in an index copy, with its dates revived. */
export function reviveArtifact(stored: unknown): Artifact {
  const raw = stored as Artifact & {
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
function filterClauses(
  filter: QueryFilter | undefined,
  label: string
): Result<Clause[]> {
  if (!filter) return Ok([]);
  if (filter.custom !== undefined && Object.keys(filter.custom).length > 0) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `The ${label} search cannot filter on custom fields: the index does not carry them.`,
    });
  }
  // A yank lives on a version record the index does not copy (ADR-065):
  // ignoring the filter would answer with the yanked heads it was asked to
  // leave out, and dropping them after the search would shorten the page.
  if (filter.yanked !== undefined) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `The ${label} search cannot filter on yanked versions: the index does not carry them. Search the backend (no search engine) for that filter.`,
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

/** Who the shared engine is, for its messages and its results. */
export interface AliasedIndexIdentity {
  /** The cluster's product name, as messages name it. */
  readonly label: string;
  readonly scoreKind: Extract<ScoreKind, 'elasticsearch' | 'opensearch'>;
  readonly indexName: string;
  readonly shards: number;
  readonly replicas: number;
}

/**
 * The registry's search engine on an aliased index. `initialize()` is
 * optional: a host calls it to learn at startup that the index is usable;
 * otherwise the first operation checks, once.
 */
export abstract class AliasedIndexEngine implements ISearchEngine {
  private port: AliasedIndexPort | null = null;
  private loading: Promise<AliasedIndexPort> | null = null;
  private checked: Promise<Result<AliasedIndexPort>> | null = null;
  /** Whether the index carries `_meta.pcl_index_built` (ADR-074 D2). */
  private built = false;
  private readonly label: string;
  private readonly scoreKind: AliasedIndexIdentity['scoreKind'];
  private readonly indexName: string;
  private readonly shards: number;
  private readonly replicas: number;

  protected constructor(identity: AliasedIndexIdentity) {
    this.label = identity.label;
    this.scoreKind = identity.scoreKind;
    this.indexName = identity.indexName;
    this.shards = identity.shards;
    this.replicas = identity.replicas;
  }

  /**
   * Loads the engine's client — an optional peer dependency, through
   * `loadOptionalDependency` — and wraps it in a port. Called once per
   * client; a rejection is not remembered.
   */
  protected abstract connect(): Promise<AliasedIndexPort>;

  private failure(operation: string, cause: unknown): PCLError {
    if (cause instanceof OptionalDependencyError) {
      return { code: cause.code, message: cause.message, cause };
    }
    const reason = cause instanceof Error ? cause.message : String(cause);
    return {
      code: ErrorCode.REGISTRY_ERROR,
      message: `${this.label} ${operation} failed: ${redact(reason)}`,
      cause: cause instanceof Error ? cause : undefined,
    };
  }

  /** Loads the driver and creates the client, on first use. */
  private loadPort(): Promise<AliasedIndexPort> {
    if (this.port !== null) return Promise.resolve(this.port);
    this.loading ??= this.connect().then(
      (port) => {
        this.port = port;
        return port;
      },
      (error: unknown) => {
        this.loading = null;
        throw error;
      }
    );
    return this.loading;
  }

  /**
   * The port, once the index is known to be on the current mapping —
   * created with it when absent, refused when it carries any other. A
   * failure is not remembered: the next call checks again.
   */
  private ready(): Promise<Result<AliasedIndexPort>> {
    this.checked ??= this.checkIndex().then((result) => {
      if (!result.ok) this.checked = null;
      return result;
    });
    return this.checked;
  }

  /** The concrete indices the configured name is an alias of; null if it is not one. */
  private async aliasTargets(port: AliasedIndexPort): Promise<string[] | null> {
    try {
      const aliases = await port.getAlias(this.indexName);
      return Object.keys(aliases ?? {});
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  /** A fresh concrete index on the current mapping, not yet aliased. */
  private async createConcrete(port: AliasedIndexPort): Promise<string> {
    const concrete = `${this.indexName}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    await port.createIndex(
      concrete,
      {
        ...INDEX_DEFINITION.settings,
        number_of_shards: this.shards,
        number_of_replicas: this.replicas,
      },
      INDEX_DEFINITION.mappings as unknown as Record<string, unknown>
    );
    return concrete;
  }

  private notAnAlias(): PCLError {
    return {
      code: ErrorCode.REGISTRY_ERROR,
      message:
        `"${this.indexName}" is an ${this.label} index, not the alias this ` +
        `engine creates, so it cannot be rebuilt in place. Delete it, then ` +
        `run pcl registry reindex.`,
      details: { index: this.indexName },
    };
  }

  /**
   * Checks the configured name. Absent: a concrete index is created on the
   * current mapping, behind an alias of that name, not yet built. Present:
   * it must be such an alias, on the current mapping; anything else is
   * refused, never migrated in place (ADR-061) — `pcl registry reindex`
   * builds a fresh index and swaps the alias.
   */
  private async checkIndex(): Promise<Result<AliasedIndexPort>> {
    let port: AliasedIndexPort;
    try {
      port = await this.loadPort();
    } catch (error) {
      return Err(this.failure('client creation', error));
    }

    try {
      const exists = await port.indexExists(this.indexName);
      if (!exists) {
        const concrete = await this.createConcrete(port);
        await port.updateAliases([
          { add: { index: concrete, alias: this.indexName } },
        ]);
        this.built = false;
        return Ok(port);
      }

      const targets = await this.aliasTargets(port);
      if (targets === null) return Err(this.notAnAlias());

      const mappings = await port.getMapping(this.indexName);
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
            `The ${this.label} index "${this.indexName}" is not on registry ` +
            `mapping v${MAPPING_VERSION}` +
            (stale.length > 0 ? ` (${stale.join(', ')})` : '') +
            `, and this engine does not migrate an index in place. Run ` +
            `pcl registry reindex: it builds a new index on mapping ` +
            `v${MAPPING_VERSION} and switches "${this.indexName}" to it.`,
          details: { index: this.indexName, expected: MAPPING_VERSION },
        });
      }
      this.built = indices.every(([, definition]) => isBuilt(definition));
      return Ok(port);
    } catch (error) {
      return Err(this.failure(`check of index "${this.indexName}"`, error));
    }
  }

  /** Re-reads the built stamp: another process may have rebuilt the index. */
  private async builtNow(port: AliasedIndexPort): Promise<Result<boolean>> {
    try {
      const mappings = await port.getMapping(this.indexName);
      const indices = Object.values(mappings ?? {});
      this.built = indices.length > 0 && indices.every(isBuilt);
      return Ok(this.built);
    } catch (error) {
      return Err(this.failure(`check of index "${this.indexName}"`, error));
    }
  }

  /**
   * Builds a new index from `all` — its published, live artefacts — and
   * switches the alias to it atomically, then deletes the indices it
   * replaced (ADR-074 D2, security review).
   *
   * A new index, never a delete-by-query: a deleted Lucene document stays in
   * the term statistics until a segment merge, so a draft indexed before
   * would keep weighing on public scores. Until the switch the previous index
   * serves searches, and it stays untouched if any batch is refused.
   *
   * Writes the registry commits while the bulk runs go to the previous index
   * and are not in the new one: rebuild when writes are quiet, or run it again.
   */
  async rebuild(all: readonly Artifact[]): Promise<Result<number>> {
    let port: AliasedIndexPort;
    try {
      port = await this.loadPort();
    } catch (error) {
      return Err(this.failure('client creation', error));
    }

    let previous: string[];
    let concrete: string;
    try {
      const exists = await port.indexExists(this.indexName);
      const targets = exists ? await this.aliasTargets(port) : [];
      if (targets === null) return Err(this.notAnAlias());
      previous = targets;
      concrete = await this.createConcrete(port);
    } catch (error) {
      return Err(this.failure(`rebuild of index "${this.indexName}"`, error));
    }

    const artifacts = all.filter(isSearchable);
    const discard = async (): Promise<void> => {
      try {
        await port.deleteIndex(concrete);
      } catch {
        // The new index is unaliased and unused; the next rebuild ignores it.
      }
    };
    for (let start = 0; start < artifacts.length; start += REBUILD_BATCH) {
      const batch = await this.bulkInto(
        port,
        concrete,
        artifacts.slice(start, start + REBUILD_BATCH)
      );
      if (!batch.ok) {
        await discard();
        return batch;
      }
    }

    try {
      await port.putMeta(concrete, {
        pcl_mapping_version: MAPPING_VERSION,
        pcl_index_built: {
          at: new Date().toISOString(),
          count: artifacts.length,
        },
      });
      await port.updateAliases([
        ...previous.map((index) => ({
          remove: { index, alias: this.indexName },
        })),
        { add: { index: concrete, alias: this.indexName } },
      ]);
    } catch (error) {
      await discard();
      return Err(this.failure(`switch of index "${this.indexName}"`, error));
    }

    this.built = true;
    this.checked = null;
    if (previous.length > 0) {
      try {
        await port.deleteIndex(previous);
      } catch (error) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message:
            `The index "${this.indexName}" was rebuilt and switched, but the ` +
            `indices it replaced (${previous.join(', ')}) could not be ` +
            `deleted: delete them.`,
          cause: error instanceof Error ? error : undefined,
          details: { committed: true, replaced: previous },
        });
      }
    }
    return Ok(artifacts.length);
  }

  /**
   * Withdraws the built stamp, so every process refuses to search the index
   * until `pcl registry reindex`. What the manager does when a write it
   * committed could not reach the index: answering from an index out of step
   * would count, rank and show what the registry no longer holds.
   */
  async markStale(): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.putMeta(this.indexName, {
        pcl_mapping_version: MAPPING_VERSION,
        pcl_index_built: null,
      });
      this.built = false;
      return Ok(undefined);
    } catch (error) {
      return Err(
        this.failure(`stale mark of index "${this.indexName}"`, error)
      );
    }
  }

  /** Creates the index, or checks the existing one (see `checkIndex`). */
  async initialize(): Promise<Result<void>> {
    const ready = await this.ready();
    return ready.ok ? Ok(undefined) : Err(ready.error);
  }

  /**
   * Indexes a published, live artefact; removes any other from the index.
   * Drafts and deleted artefacts never enter it, nor its statistics
   * (`searchCorpusFilter`).
   */
  async index(artifact: Artifact): Promise<Result<void>> {
    if (!isSearchable(artifact)) return this.remove(artifact.id);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.indexDocument(
        this.indexName,
        artifact.id,
        toDocument(artifact)
      );
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure(`indexing of artifact "${artifact.id}"`, error));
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
  async indexBulk(all: Artifact[]): Promise<Result<number>> {
    const artifacts = all.filter(isSearchable);
    if (artifacts.length === 0) return Ok(0);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    return this.bulkInto(ready.value, this.indexName, artifacts);
  }

  private async bulkInto(
    port: AliasedIndexPort,
    index: string,
    artifacts: readonly Artifact[]
  ): Promise<Result<number>> {
    if (artifacts.length === 0) return Ok(0);
    try {
      const response = await port.bulk(
        artifacts.flatMap((artifact) => [
          { index: { _index: index, _id: artifact.id } },
          toDocument(artifact),
        ])
      );
      const refused = (response.items ?? []).filter(
        (item) => item.index?.error !== undefined && item.index?.error !== null
      );
      if (response.errors || refused.length > 0) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `${this.label} refused ${refused.length} of ${artifacts.length} artifact(s) in a bulk index.`,
          details: {
            refused: refused.map((item) => item.index?._id),
          },
        });
      }
      return Ok(artifacts.length);
    } catch (error) {
      return Err(this.failure('bulk indexing', error));
    }
  }

  /** Removes an artefact; one the index never held is already removed. */
  async remove(id: string): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.deleteDocument(this.indexName, id);
      return Ok(undefined);
    } catch (error) {
      if (statusOf(error) === 404) return Ok(undefined);
      return Err(this.failure(`removal of artifact "${id}"`, error));
    }
  }

  async clear(): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await ready.value.deleteAll(this.indexName);
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure('clear', error));
    }
  }

  /**
   * How many artefacts `search` would match, whatever the page: the same
   * query and filters, `size: 0`, the exact total (`track_total_hits`).
   */
  async count(criteria: SearchCriteria): Promise<Result<number>> {
    const filters = filterClauses(criteria.filter, this.label);
    if (!filters.ok) return Err(filters.error);
    const terms = searchTerms(criteria.query);
    if (!terms.ok) return Err(terms.error);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    const built = await this.builtNow(ready.value);
    if (!built.ok) return Err(built.error);
    if (!built.value) return Err(this.notBuilt());

    const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    try {
      const response = await ready.value.search(this.indexName, {
        query: {
          bool: {
            must: [this.matchClause(terms.value, fields, criteria.fuzzy)],
            filter: filters.value,
          },
        },
        size: 0,
        track_total_hits: true,
      });
      const total = response.hits.total;
      return Ok(typeof total === 'number' ? total : (total?.value ?? 0));
    } catch (error) {
      return Err(this.failure('count', error));
    }
  }

  private notBuilt(): PCLError {
    return {
      code: ErrorCode.SEARCH_INDEX_NOT_BUILT,
      message:
        `The ${this.label} index "${this.indexName}" has never been built ` +
        `from the registry, so a search there would miss every artifact ` +
        `written before it existed. Run pcl registry reindex.`,
      details: { index: this.indexName },
    };
  }

  private matchClause(
    terms: readonly string[],
    fields: readonly SearchField[],
    fuzzy: boolean | undefined
  ): Clause {
    return {
      multi_match: {
        query: terms.join(' '),
        type: 'bool_prefix',
        fields: fields.map((field) => QUERY_FIELDS[field]),
        operator: 'and',
        ...(fuzzy ? { fuzziness: 'AUTO', prefix_length: 1 } : {}),
      },
    };
  }

  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
    const filters = filterClauses(criteria.filter, this.label);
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
        message: `An ${this.label} search reads at most ${MAX_RESULT_WINDOW} results (offset + limit), as non-negative integers; got offset ${from}, limit ${size}.`,
      });
    }

    const terms = searchTerms(criteria.query);
    if (!terms.ok) return Err(terms.error);

    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    const built = await this.builtNow(ready.value);
    if (!built.ok) return Err(built.error);
    if (!built.value) return Err(this.notBuilt());

    const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    const must: Clause[] = [
      this.matchClause(terms.value, fields, criteria.fuzzy),
    ];

    const sort: Clause[] = criteria.sort
      ? [{ [SORT_FIELDS[criteria.sort.field]]: criteria.sort.order }]
      : [{ _score: 'desc' }];
    sort.push({ id: 'asc' });

    const body: Record<string, unknown> = {
      query: { bool: { must, filter: filters.value } },
      sort,
      from,
      size,
      track_total_hits: true,
    };
    if (criteria.highlight) {
      body.highlight = {
        encoder: 'html',
        pre_tags: ['<mark>'],
        post_tags: ['</mark>'],
        fields: Object.fromEntries(
          fields.map((field) => [HIGHLIGHT_FIELDS[field], {}])
        ),
      };
    }

    let response: SearchResponse;
    try {
      response = await ready.value.search(this.indexName, body);
    } catch (error) {
      return Err(this.failure('search', error));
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
          message: `${this.label} returned hit "${String(hit._id)}" without its document: the index does not store _source.`,
        });
      }
      const highlights = criteria.highlight
        ? highlightsOf(hit.highlight, fields)
        : undefined;
      results.push({
        id: document.id,
        artifact: reviveArtifact(document.artifact),
        score: hit._score ?? 0,
        scoreKind: this.scoreKind,
        ...(highlights ? { highlights } : {}),
      });
    }
    return Ok(results);
  }

  /** Closes the client, if one was created. */
  async close(): Promise<Result<void>> {
    if (this.port === null) return Ok(undefined);
    try {
      await this.port.close();
      this.port = null;
      this.loading = null;
      this.checked = null;
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure('close', error));
    }
  }
}
