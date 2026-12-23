/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Meilisearch search engine (ADR-074)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry's `ISearchEngine` on a Meilisearch server, through its
 * official client `meilisearch`. The index is a copy, never the authority:
 * the manager re-reads every hit from the backend before returning it.
 *
 * Meilisearch has no query DSL, no index metadata and no aliases, so the
 * guarantees of the Elasticsearch-family engine are rebuilt from what it has:
 *
 * - **Every write is a task.** A write is done when its task `succeeded`;
 *   a task that `failed`, was `canceled` or did not finish within
 *   `taskTimeoutMs` is an `Err` naming it. A document addition is one task,
 *   applied whole or not at all, so a bulk is never half-reported.
 * - **State index.** Beside the artefact index `<index>`, a one-document
 *   index `<index>__pcl_state` records the settings version the artefact
 *   index was built with and the built marker (ADR-074 D2). An artefact
 *   index with no state is not this engine's: it is refused, never adopted
 *   or overwritten. Until the marker is set, `search` and `count` refuse
 *   with `SEARCH_INDEX_NOT_BUILT`.
 * - **Rebuild by swap.** `rebuild` fills a fresh index and exchanges it with
 *   the live one in a single `swapIndexes` task — atomic, so searches see
 *   the old index or the new one, never a mix — then deletes the old one.
 *   No document is deleted in place: nothing from before weighs on the new
 *   index.
 * - **Query.** Read by `searchTerms`, as every engine reads it: the words
 *   joined by spaces (no `"` and no `-` can reach Meilisearch's query
 *   syntax), `matchingStrategy: 'all'` so every word must match, the last
 *   one as a prefix (Meilisearch's default). `fields` becomes
 *   `attributesToSearchOn`.
 * - **Filters** are built by the code, from the closed list of
 *   `QueryFilter` fields, every value double-quoted. A value Meilisearch's
 *   filter syntax cannot hold without an escape — a `"`, a `\` or a
 *   control character — is refused, never escaped on a guess.
 * - **`fuzzy` is refused.** Typo tolerance is an index setting in
 *   Meilisearch, not a per-query one; it is disabled so that a search
 *   without `fuzzy` matches exactly as on every other engine.
 * - **Ranking.** `searchableAttributes` in the order of the shared weights
 *   (name, description, tags, skills, keywords, source) feeds the
 *   `attribute` rule — an order, not the weights themselves. The raw score
 *   is `_rankingScore` in [0, 1]. The custom rule `id:asc` breaks ties, so
 *   two identical searches on one state answer in one order.
 * - **Highlights** are computed from the stored artefact by the shared
 *   highlighter (`highlightsFor`): HTML-escaped, matches in `<mark>`, as the
 *   contract requires; Meilisearch's own `_formatted` text is not escaped.
 *
 * Every operation answers with a `Result`; nothing rejects and nothing is
 * logged. A missing `meilisearch` is `OPTIONAL_DEPENDENCY_MISSING`.
 */

import { createHash } from 'node:crypto';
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
import { reviveArtifact } from './aliased-index';
import {
  DEFAULT_SEARCH_FIELDS,
  highlightsFor,
  isSearchable,
  searchTerms,
  type SearchField,
} from './lexical';

const FEATURE = 'The Meilisearch registry search (MeilisearchBackend)';

/**
 * The settings version this engine writes and the only one it reads. An
 * index built with another is replaced by `pcl registry reindex`.
 */
const SETTINGS_VERSION = 1;

/** The most results one search reads (offset + limit), as on the other engines. */
const MAX_RESULT_WINDOW = 10_000;

/**
 * `pagination.maxTotalHits`: one more than the window, so an exact
 * `totalHits` tells "exactly 10 000" from "more than 10 000".
 */
const MAX_TOTAL_HITS = MAX_RESULT_WINDOW + 1;

/** Artefacts per document addition of a rebuild: bounded, whatever the registry. */
const REBUILD_BATCH = 500;

/** How long a write waits for its task by default. */
const DEFAULT_TASK_TIMEOUT_MS = 30_000;

/** How often a pending task is polled. */
const TASK_POLL_INTERVAL_MS = 50;

const PRIMARY_KEY = 'key';
const STATE_KEY = 'state';

/** A Meilisearch index uid: letters, digits, `-` and `_`. */
const INDEX_UID = /^[A-Za-z0-9_-]{1,256}$/;

const SORT_FIELDS: Readonly<Record<QuerySort['field'], string>> = {
  name: 'name',
  createdAt: 'createdAtMs',
  updatedAt: 'updatedAtMs',
  downloads: 'downloads',
  stars: 'stars',
  views: 'views',
};

/** The artefact index's settings, version {@link SETTINGS_VERSION}. */
const INDEX_SETTINGS = {
  searchableAttributes: [
    'name',
    'description',
    'tags',
    'skills',
    'keywords',
    'source',
  ],
  filterableAttributes: [
    'id',
    'type',
    'tags',
    'skills',
    'author',
    'organization',
    'published',
    'deleted',
    'access.owner',
    'access.editors',
    'access.viewers',
  ],
  sortableAttributes: [
    'id',
    'name',
    'createdAtMs',
    'updatedAtMs',
    'downloads',
    'stars',
    'views',
  ],
  // `sort` first: an explicit sort orders strictly by its field, then id,
  // as on the other engines. Without one, the rule is inert and relevance
  // decides, `id:asc` last.
  rankingRules: [
    'sort',
    'words',
    'typo',
    'proximity',
    'attribute',
    'exactness',
    'id:asc',
  ],
  typoTolerance: { enabled: false },
  pagination: { maxTotalHits: MAX_TOTAL_HITS },
} as const;

export interface MeilisearchConfig {
  /** Meilisearch URL (default `http://localhost:7700`) */
  host?: string;
  /** API key with the index, document, settings, search and task actions */
  apiKey?: string;
  /** Artefact index uid (default `pcl-artifacts`) */
  indexName?: string;
  /** How long a write waits for its task, in milliseconds (default 30 000) */
  taskTimeoutMs?: number;
}

/** What is indexed for one artefact. */
interface MeiliDocument {
  /** SHA-256 of the artefact id: a valid document id whatever the artefact id. */
  key: string;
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
  createdAtMs: number;
  updatedAtMs: number;
  /**
   * The artefact as written, as JSON text: one stored attribute, never
   * searched, never flattened into fields of its own.
   */
  artifact: string;
}

interface StateDocument {
  key: typeof STATE_KEY;
  settingsVersion: number;
  built: { at: string; count: number } | null;
}

// ─── The part of the `meilisearch` client this engine calls ───────────────────
// Written here because the package is an optional peer dependency, absent from
// a plain install, so its declarations cannot be imported.

interface EnqueuedTask {
  taskUid: number;
}

interface MeiliTask {
  status: string;
  error?: { message?: string; code?: string } | null;
}

interface MeiliHit {
  id?: unknown;
  artifact?: unknown;
  _rankingScore?: number;
}

interface MeiliSearchResponse {
  hits: MeiliHit[];
  totalHits?: number;
}

interface MeiliIndex {
  getDocument(documentId: string): Promise<Record<string, unknown>>;
  addDocuments(
    documents: readonly object[],
    options: { primaryKey: string }
  ): PromiseLike<EnqueuedTask>;
  updateSettings(settings: object): PromiseLike<EnqueuedTask>;
  deleteDocument(documentId: string): PromiseLike<EnqueuedTask>;
  deleteAllDocuments(): PromiseLike<EnqueuedTask>;
  search(
    query: string,
    params: Record<string, unknown>
  ): Promise<MeiliSearchResponse>;
}

interface MeiliClient {
  index(uid: string): MeiliIndex;
  getRawIndex(uid: string): Promise<{ uid: string }>;
  createIndex(
    uid: string,
    options: { primaryKey: string }
  ): PromiseLike<EnqueuedTask>;
  deleteIndex(uid: string): PromiseLike<EnqueuedTask>;
  swapIndexes(
    swaps: readonly { indexes: [string, string] }[]
  ): PromiseLike<EnqueuedTask>;
  tasks: {
    waitForTask(
      taskUid: number,
      options: { timeout: number; interval: number }
    ): Promise<MeiliTask>;
  };
}

type MeiliClientClass = new (config: {
  host: string;
  apiKey?: string;
}) => MeiliClient;

interface MeiliModule {
  Meilisearch?: MeiliClientClass;
  /** The class's name before the client renamed it. */
  MeiliSearch?: MeiliClientClass;
}

// ─────────────────────────────────────────────────────────────────────────────

/** Strips `user:password@` from any URL a client message may quote. */
function redact(text: string): string {
  return text.replace(/(\/\/)[^/\s@]+@/g, '$1***@');
}

/** The Meilisearch error code an API error carries, if any. */
function apiCode(error: unknown): string | undefined {
  const value = error as { cause?: { code?: unknown }; code?: unknown } | null;
  const code = value?.cause?.code ?? value?.code;
  return typeof code === 'string' ? code : undefined;
}

function documentKey(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex');
}

function toDocument(artifact: Artifact): MeiliDocument {
  const { metadata, stats } = artifact;
  return {
    key: documentKey(artifact.id),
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
    createdAtMs: new Date(artifact.createdAt).getTime(),
    updatedAtMs: new Date(artifact.updatedAt).getTime(),
    artifact: JSON.stringify(artifact),
  };
}

/** A value inside double quotes, or null when the filter syntax cannot hold it. */
function quoted(value: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/["\\\u0000-\u001f\u007f]/.test(value)) return null;
  return `"${value}"`;
}

/**
 * The filter expression of `filter`, or a refusal; undefined when it filters
 * nothing. `custom` and `yanked` are refused for the reasons the other
 * engines refuse them: the index does not carry those fields.
 */
function filterExpression(
  filter: QueryFilter | undefined
): Result<string | undefined> {
  if (!filter) return Ok(undefined);
  if (filter.custom !== undefined && Object.keys(filter.custom).length > 0) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'The Meilisearch search cannot filter on custom fields: the index does not carry them.',
    });
  }
  if (filter.yanked !== undefined) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'The Meilisearch search cannot filter on yanked versions: the index does not carry them. Search the backend (no search engine) for that filter.',
    });
  }

  const clauses: string[] = [];
  let unquotable: string | null = null;
  const list = (field: string, values: readonly string[]): void => {
    const items = values.map(quoted);
    if (items.some((item) => item === null)) unquotable ??= field;
    else clauses.push(`${field} IN [${items.join(', ')}]`);
  };
  const equals = (field: string, value: string): void => {
    const item = quoted(value);
    if (item === null) unquotable ??= field;
    else clauses.push(`${field} = ${item}`);
  };

  if (filter.type !== undefined) {
    list('type', Array.isArray(filter.type) ? filter.type : [filter.type]);
  }
  if (filter.tags && filter.tags.length > 0) list('tags', filter.tags);
  if (filter.skills && filter.skills.length > 0) list('skills', filter.skills);
  if (filter.author !== undefined) equals('author', filter.author);
  if (filter.organization !== undefined) {
    equals('organization', filter.organization);
  }
  if (filter.published !== undefined) {
    clauses.push(`published = ${filter.published ? 'true' : 'false'}`);
  }
  if (filter.deleted !== undefined) {
    clauses.push(`deleted = ${filter.deleted ? 'true' : 'false'}`);
  }
  if (filter.readableBy !== undefined) {
    const id = quoted(filter.readableBy);
    if (id === null) unquotable ??= 'readableBy';
    else {
      clauses.push(
        `(published = true AND deleted = false) OR access.owner = ${id} OR access.editors = ${id} OR access.viewers = ${id}`
      );
    }
  }

  if (unquotable !== null) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `The Meilisearch search cannot filter ${unquotable} on a value holding a double quote, a backslash or a control character.`,
    });
  }
  if (clauses.length === 0) return Ok(undefined);
  return Ok(clauses.map((clause) => `(${clause})`).join(' AND '));
}

/**
 * Meilisearch-based search engine for the registry (ADR-074).
 *
 * `initialize()` is optional: a host calls it to learn at startup that the
 * index is usable; otherwise the first operation checks, once.
 */
export class MeilisearchBackend implements ISearchEngine {
  private client: MeiliClient | null = null;
  private loading: Promise<MeiliClient> | null = null;
  private checked: Promise<Result<MeiliClient>> | null = null;
  private readonly host: string;
  private readonly apiKey: string | undefined;
  private readonly indexName: string;
  private readonly stateIndex: string;
  private readonly taskTimeoutMs: number;

  constructor(config: MeilisearchConfig = {}) {
    const indexName = config.indexName || 'pcl-artifacts';
    if (!INDEX_UID.test(indexName)) {
      throw new Error(
        'A Meilisearch index name holds 1 to 256 letters, digits, "-" or "_"'
      );
    }
    const timeout = config.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    if (!Number.isInteger(timeout) || timeout <= 0) {
      throw new Error(
        'The Meilisearch task timeout is a positive whole number of milliseconds'
      );
    }
    this.host = config.host || 'http://localhost:7700';
    this.apiKey = config.apiKey;
    this.indexName = indexName;
    this.stateIndex = `${indexName}__pcl_state`;
    this.taskTimeoutMs = timeout;
  }

  private failure(operation: string, cause: unknown): PCLError {
    if (cause instanceof OptionalDependencyError) {
      return { code: cause.code, message: cause.message, cause };
    }
    const reason = cause instanceof Error ? cause.message : String(cause);
    return {
      code: ErrorCode.REGISTRY_ERROR,
      message: `Meilisearch ${operation} failed: ${redact(reason)}`,
      cause: cause instanceof Error ? cause : undefined,
    };
  }

  /** Loads the client package and creates the client, on first use. */
  private loadClient(): Promise<MeiliClient> {
    if (this.client !== null) return Promise.resolve(this.client);
    this.loading ??= loadOptionalDependency(
      'meilisearch',
      FEATURE,
      async () => {
        const module = (await import(
          // @ts-expect-error - optional peer dependency, resolved at runtime
          'meilisearch'
        )) as MeiliModule;
        const found = module.Meilisearch ?? module.MeiliSearch;
        if (typeof found !== 'function') {
          throw new Error("'meilisearch' does not export a Meilisearch class");
        }
        return found;
      }
    ).then(
      (Client) => {
        this.client = new Client({
          host: this.host,
          ...(this.apiKey !== undefined ? { apiKey: this.apiKey } : {}),
        });
        return this.client;
      },
      (error: unknown) => {
        this.loading = null;
        throw error;
      }
    );
    return this.loading;
  }

  /** Waits for a task; anything but `succeeded` throws, naming it. */
  private async settle(
    client: MeiliClient,
    enqueued: PromiseLike<EnqueuedTask>
  ): Promise<void> {
    const { taskUid } = await enqueued;
    const task = await client.tasks.waitForTask(taskUid, {
      timeout: this.taskTimeoutMs,
      interval: TASK_POLL_INTERVAL_MS,
    });
    if (task.status !== 'succeeded') {
      throw new Error(
        `task ${taskUid} ${task.status}` +
          (task.error?.message ? `: ${task.error.message}` : '')
      );
    }
  }

  private async indexExists(
    client: MeiliClient,
    uid: string
  ): Promise<boolean> {
    try {
      await client.getRawIndex(uid);
      return true;
    } catch (error) {
      if (apiCode(error) === 'index_not_found') return false;
      throw error;
    }
  }

  /** The state document, or null when there is none. */
  private async readState(client: MeiliClient): Promise<StateDocument | null> {
    let raw: Record<string, unknown>;
    try {
      raw = await client.index(this.stateIndex).getDocument(STATE_KEY);
    } catch (error) {
      const code = apiCode(error);
      if (code === 'index_not_found' || code === 'document_not_found') {
        return null;
      }
      throw error;
    }
    const built = raw.built as { at?: unknown; count?: unknown } | null;
    return {
      key: STATE_KEY,
      settingsVersion:
        typeof raw.settingsVersion === 'number' ? raw.settingsVersion : -1,
      built:
        built !== null &&
        typeof built === 'object' &&
        typeof built.at === 'string' &&
        typeof built.count === 'number'
          ? { at: built.at, count: built.count }
          : null,
    };
  }

  private async writeState(
    client: MeiliClient,
    built: StateDocument['built']
  ): Promise<void> {
    const state: StateDocument = {
      key: STATE_KEY,
      settingsVersion: SETTINGS_VERSION,
      built,
    };
    await this.settle(
      client,
      client
        .index(this.stateIndex)
        .addDocuments([state], { primaryKey: PRIMARY_KEY })
    );
  }

  /** Creates index `uid` with the current settings. */
  private async createWithSettings(
    client: MeiliClient,
    uid: string
  ): Promise<void> {
    await this.settle(
      client,
      client.createIndex(uid, { primaryKey: PRIMARY_KEY })
    );
    await this.settle(client, client.index(uid).updateSettings(INDEX_SETTINGS));
  }

  private notOurs(): PCLError {
    return {
      code: ErrorCode.REGISTRY_ERROR,
      message:
        `The Meilisearch index "${this.indexName}" has no registry state ` +
        `("${this.stateIndex}"): this engine did not create it, so it ` +
        `neither uses nor replaces it. Delete it, then run pcl registry reindex.`,
      details: { index: this.indexName },
    };
  }

  /**
   * The client, once the index is known to be this engine's, on the current
   * settings — created with them when absent, refused otherwise. A failure is
   * not remembered: the next call checks again.
   */
  private ready(): Promise<Result<MeiliClient>> {
    this.checked ??= this.checkIndex().then((result) => {
      if (!result.ok) this.checked = null;
      return result;
    });
    return this.checked;
  }

  private async checkIndex(): Promise<Result<MeiliClient>> {
    let client: MeiliClient;
    try {
      client = await this.loadClient();
    } catch (error) {
      return Err(this.failure('client creation', error));
    }
    try {
      if (!(await this.indexExists(client, this.indexName))) {
        await this.createWithSettings(client, this.indexName);
        await this.writeState(client, null);
        return Ok(client);
      }
      const state = await this.readState(client);
      if (state === null) return Err(this.notOurs());
      if (state.settingsVersion !== SETTINGS_VERSION) {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message:
            `The Meilisearch index "${this.indexName}" is not on registry ` +
            `settings v${SETTINGS_VERSION}, and this engine does not migrate ` +
            `an index in place. Run pcl registry reindex: it builds a new ` +
            `index on settings v${SETTINGS_VERSION} and swaps it in.`,
          details: { index: this.indexName, expected: SETTINGS_VERSION },
        });
      }
      return Ok(client);
    } catch (error) {
      return Err(this.failure(`check of index "${this.indexName}"`, error));
    }
  }

  /** Whether the index is built now: another process may have rebuilt or staled it. */
  private async builtNow(client: MeiliClient): Promise<Result<boolean>> {
    try {
      const state = await this.readState(client);
      return Ok(
        state !== null &&
          state.settingsVersion === SETTINGS_VERSION &&
          state.built !== null
      );
    } catch (error) {
      return Err(this.failure(`check of index "${this.indexName}"`, error));
    }
  }

  private notBuilt(): PCLError {
    return {
      code: ErrorCode.SEARCH_INDEX_NOT_BUILT,
      message:
        `The Meilisearch index "${this.indexName}" has never been built ` +
        `from the registry, so a search there would miss every artifact ` +
        `written before it existed. Run pcl registry reindex.`,
      details: { index: this.indexName },
    };
  }

  /** Creates the index, or checks the existing one (see `checkIndex`). */
  async initialize(): Promise<Result<void>> {
    const ready = await this.ready();
    return ready.ok ? Ok(undefined) : Err(ready.error);
  }

  /**
   * Builds a fresh index from `all` — its published, live artefacts — and
   * swaps it with the live one in one task, then deletes the index it
   * replaced. Until the swap the previous index serves searches, and it
   * stays untouched if any batch is refused.
   *
   * Writes the registry commits while the batches run go to the previous
   * index and are not in the new one: rebuild when writes are quiet, or run
   * it again.
   */
  async rebuild(all: readonly Artifact[]): Promise<Result<number>> {
    let client: MeiliClient;
    try {
      client = await this.loadClient();
    } catch (error) {
      return Err(this.failure('client creation', error));
    }

    const fresh = `${this.indexName}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    let liveExists: boolean;
    try {
      liveExists = await this.indexExists(client, this.indexName);
      if (liveExists && (await this.readState(client)) === null) {
        return Err(this.notOurs());
      }
      await this.createWithSettings(client, fresh);
    } catch (error) {
      return Err(this.failure(`rebuild of index "${this.indexName}"`, error));
    }

    const discard = async (): Promise<void> => {
      try {
        await this.settle(client, client.deleteIndex(fresh));
      } catch {
        // The fresh index is unused; deleting it is housekeeping.
      }
    };
    const artifacts = all.filter(isSearchable);
    for (let start = 0; start < artifacts.length; start += REBUILD_BATCH) {
      const batch = await this.addInto(
        client,
        fresh,
        artifacts.slice(start, start + REBUILD_BATCH)
      );
      if (!batch.ok) {
        await discard();
        return batch;
      }
    }

    try {
      if (!liveExists) {
        await this.settle(
          client,
          client.createIndex(this.indexName, { primaryKey: PRIMARY_KEY })
        );
      }
      await this.settle(
        client,
        client.swapIndexes([{ indexes: [this.indexName, fresh] }])
      );
    } catch (error) {
      await discard();
      return Err(this.failure(`swap of index "${this.indexName}"`, error));
    }

    // After the swap, `fresh` holds the replaced content.
    try {
      await this.writeState(client, {
        at: new Date().toISOString(),
        count: artifacts.length,
      });
    } catch (error) {
      return Err({
        code: ErrorCode.REGISTRY_ERROR,
        message:
          `The index "${this.indexName}" was rebuilt and swapped, but its ` +
          `built marker could not be written, so searches keep refusing: run ` +
          `pcl registry reindex again. The replaced index "${fresh}" is left ` +
          `in place.`,
        cause: error instanceof Error ? error : undefined,
        details: { committed: true, replaced: [fresh] },
      });
    }
    this.checked = null;
    try {
      await this.settle(client, client.deleteIndex(fresh));
    } catch (error) {
      return Err({
        code: ErrorCode.REGISTRY_ERROR,
        message:
          `The index "${this.indexName}" was rebuilt and swapped, but the ` +
          `index it replaced (${fresh}) could not be deleted: delete it.`,
        cause: error instanceof Error ? error : undefined,
        details: { committed: true, replaced: [fresh] },
      });
    }
    return Ok(artifacts.length);
  }

  /**
   * Withdraws the built marker, so every process refuses to search the index
   * until `pcl registry reindex`.
   */
  async markStale(): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await this.writeState(ready.value, null);
      return Ok(undefined);
    } catch (error) {
      return Err(
        this.failure(`stale mark of index "${this.indexName}"`, error)
      );
    }
  }

  /** Indexes a published, live artefact; removes any other from the index. */
  async index(artifact: Artifact): Promise<Result<void>> {
    if (!isSearchable(artifact)) return this.remove(artifact.id);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await this.settle(
        ready.value,
        ready.value
          .index(this.indexName)
          .addDocuments([toDocument(artifact)], { primaryKey: PRIMARY_KEY })
      );
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure(`indexing of artifact "${artifact.id}"`, error));
    }
  }

  async update(artifact: Artifact): Promise<Result<void>> {
    return this.index(artifact);
  }

  /** Indexes `artifacts` in one task, applied whole or refused whole. */
  async indexBulk(all: Artifact[]): Promise<Result<number>> {
    const artifacts = all.filter(isSearchable);
    if (artifacts.length === 0) return Ok(0);
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    return this.addInto(ready.value, this.indexName, artifacts);
  }

  private async addInto(
    client: MeiliClient,
    uid: string,
    artifacts: readonly Artifact[]
  ): Promise<Result<number>> {
    if (artifacts.length === 0) return Ok(0);
    try {
      await this.settle(
        client,
        client
          .index(uid)
          .addDocuments(artifacts.map(toDocument), { primaryKey: PRIMARY_KEY })
      );
      return Ok(artifacts.length);
    } catch (error) {
      const failed = this.failure('bulk indexing', error);
      return Err({
        ...failed,
        message: `Meilisearch refused a bulk index of ${artifacts.length} artifact(s), none of which was indexed: ${failed.message}`,
      });
    }
  }

  /** Removes an artefact; one the index never held is already removed. */
  async remove(id: string): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await this.settle(
        ready.value,
        ready.value.index(this.indexName).deleteDocument(documentKey(id))
      );
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure(`removal of artifact "${id}"`, error));
    }
  }

  async clear(): Promise<Result<void>> {
    const ready = await this.ready();
    if (!ready.ok) return Err(ready.error);
    try {
      await this.settle(
        ready.value,
        ready.value.index(this.indexName).deleteAllDocuments()
      );
      return Ok(undefined);
    } catch (error) {
      return Err(this.failure('clear', error));
    }
  }

  /** The search parameters both `search` and `count` send, or a refusal. */
  private queryOf(
    criteria: SearchCriteria
  ): Result<{ q: string; params: Record<string, unknown> }> {
    if (criteria.fuzzy === true) {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message:
          'The Meilisearch search cannot honour fuzzy: typo tolerance is an index setting there, kept off so that every search matches exactly. Search without fuzzy.',
      });
    }
    const filter = filterExpression(criteria.filter);
    if (!filter.ok) return Err(filter.error);
    const terms = searchTerms(criteria.query);
    if (!terms.ok) return Err(terms.error);
    const fields: readonly SearchField[] =
      criteria.fields ?? DEFAULT_SEARCH_FIELDS;
    return Ok({
      q: terms.value.join(' '),
      params: {
        attributesToSearchOn: [...fields],
        matchingStrategy: 'all',
        ...(filter.value !== undefined ? { filter: filter.value } : {}),
      },
    });
  }

  /** The client, once the index is checked and built; a refusal otherwise. */
  private async searchable(): Promise<Result<MeiliClient>> {
    const ready = await this.ready();
    if (!ready.ok) return ready;
    const built = await this.builtNow(ready.value);
    if (!built.ok) return Err(built.error);
    if (!built.value) return Err(this.notBuilt());
    return ready;
  }

  /**
   * How many artefacts `search` would match, whatever the page: the same
   * query and filter, no hit returned, the exact `totalHits` — refused past
   * the window, where Meilisearch stops counting.
   */
  async count(criteria: SearchCriteria): Promise<Result<number>> {
    const query = this.queryOf(criteria);
    if (!query.ok) return Err(query.error);
    const ready = await this.searchable();
    if (!ready.ok) return Err(ready.error);
    const index = ready.value.index(this.indexName);
    const params = { ...query.value.params, page: 1, hitsPerPage: 0 };
    let response: MeiliSearchResponse;
    try {
      response = await index.search(query.value.q, params);
    } catch (error) {
      return Err(this.failure('count', error));
    }
    const total = response.totalHits;
    if (typeof total !== 'number') {
      return Err({
        code: ErrorCode.REGISTRY_ERROR,
        message: 'Meilisearch answered a count without its totalHits.',
      });
    }
    if (total > MAX_RESULT_WINDOW) {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message: `The search matched more than ${MAX_RESULT_WINDOW} artifacts, beyond what Meilisearch counts exactly: narrow it.`,
      });
    }
    return Ok(total);
  }

  async search(criteria: SearchCriteria): Promise<Result<SearchResult[]>> {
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
        message: `A Meilisearch search reads at most ${MAX_RESULT_WINDOW} results (offset + limit), as non-negative integers; got offset ${from}, limit ${size}.`,
      });
    }
    const query = this.queryOf(criteria);
    if (!query.ok) return Err(query.error);
    const ready = await this.searchable();
    if (!ready.ok) return Err(ready.error);

    const params: Record<string, unknown> = {
      ...query.value.params,
      showRankingScore: true,
      attributesToRetrieve: ['id', 'artifact'],
      ...(criteria.sort
        ? {
            sort: [
              `${SORT_FIELDS[criteria.sort.field]}:${criteria.sort.order}`,
              'id:asc',
            ],
          }
        : {}),
      // Unpaginated: page mode, whose totalHits is exact, so a match beyond
      // the window is refused rather than cut.
      ...(criteria.pagination === undefined
        ? { page: 1, hitsPerPage: MAX_RESULT_WINDOW }
        : { offset: from, limit: size }),
    };

    let response: MeiliSearchResponse;
    try {
      response = await ready.value
        .index(this.indexName)
        .search(query.value.q, params);
    } catch (error) {
      return Err(this.failure('search', error));
    }

    if (
      criteria.pagination === undefined &&
      typeof response.totalHits === 'number' &&
      response.totalHits > response.hits.length
    ) {
      return Err({
        code: ErrorCode.VALIDATION_ERROR,
        message: `The search matched more than ${response.hits.length} artifacts and an unpaginated search returns at most ${MAX_RESULT_WINDOW}: paginate it.`,
      });
    }

    const results: SearchResult[] = [];
    for (const hit of response.hits) {
      if (typeof hit.id !== 'string' || typeof hit.artifact !== 'string') {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `Meilisearch returned a hit without its stored artifact.`,
        });
      }
      let artifact: Artifact;
      try {
        artifact = reviveArtifact(JSON.parse(hit.artifact));
      } catch {
        return Err({
          code: ErrorCode.REGISTRY_ERROR,
          message: `Meilisearch returned hit "${hit.id}" with a stored artifact that does not parse.`,
        });
      }
      let highlights: Record<string, string[]> | undefined;
      if (criteria.highlight) {
        const marked = highlightsFor(artifact, criteria);
        if (marked.ok && Object.keys(marked.value).length > 0) {
          highlights = marked.value;
        }
      }
      results.push({
        id: hit.id,
        artifact,
        score: hit._rankingScore ?? 0,
        scoreKind: 'meilisearch',
        ...(highlights ? { highlights } : {}),
      });
    }
    return Ok(results);
  }

  /**
   * Forgets the client. The `meilisearch` client holds no connection of its
   * own (one HTTP request per call), so there is nothing to shut.
   */
  async close(): Promise<Result<void>> {
    this.client = null;
    this.loading = null;
    this.checked = null;
    return Ok(undefined);
  }
}
