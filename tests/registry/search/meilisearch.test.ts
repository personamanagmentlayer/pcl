/**
 * MeilisearchBackend as the registry's `ISearchEngine` (ADR-074).
 *
 * Every test runs against a fake `meilisearch` client — indexes that exist
 * or not, the registry-state document, a task queue whose outcome each test
 * sets — and asserts the exact requests the engine sends. None reaches a
 * server. The optional suite `meilisearch-live.test.ts` runs against a real
 * one when PCL_TEST_MEILISEARCH_URL names it.
 */

import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { MeilisearchBackend } from '../../../src/registry/search/meilisearch';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

const INDEX = 'test-artifacts';
const STATE = `${INDEX}__pcl_state`;

function apiError(code: string): Error {
  return Object.assign(new Error(`meili: ${code}`), {
    cause: { code, type: 'invalid_request' },
  });
}

interface FakeIndex {
  getDocument: ReturnType<typeof vi.fn>;
  addDocuments: ReturnType<typeof vi.fn>;
  updateSettings: ReturnType<typeof vi.fn>;
  deleteDocument: ReturnType<typeof vi.fn>;
  deleteAllDocuments: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
}

/** What the fake server holds. */
const server = {
  existing: new Set<string>(),
  state: null as Record<string, unknown> | null,
  nextTask: 1,
};

/** Every task the engine enqueued, in order: [what, task uid]. */
const enqueued: [string, number][] = [];

function enqueue(what: string) {
  const taskUid = server.nextTask++;
  enqueued.push([what, taskUid]);
  return Promise.resolve({ taskUid, status: 'enqueued' });
}

const indexes = new Map<string, FakeIndex>();

function fakeIndex(uid: string): FakeIndex {
  let index = indexes.get(uid);
  if (index) return index;
  index = {
    getDocument: vi.fn(async (id: string) => {
      if (uid === STATE && id === 'state' && server.state !== null) {
        return { ...server.state };
      }
      throw apiError(
        server.existing.has(uid) ? 'document_not_found' : 'index_not_found'
      );
    }),
    addDocuments: vi.fn((documents: Record<string, unknown>[]) => {
      if (uid === STATE) server.state = { ...documents[0] };
      server.existing.add(uid);
      return enqueue(`add:${uid}`);
    }),
    updateSettings: vi.fn(() => enqueue(`settings:${uid}`)),
    deleteDocument: vi.fn(() => enqueue(`deleteDocument:${uid}`)),
    deleteAllDocuments: vi.fn(() => enqueue(`deleteAll:${uid}`)),
    search: vi.fn(async () => ({ hits: [], totalHits: 0 })),
  };
  indexes.set(uid, index);
  return index;
}

const client = {
  index: vi.fn((uid: string) => fakeIndex(uid)),
  getRawIndex: vi.fn(async (uid: string) => {
    if (server.existing.has(uid)) return { uid };
    throw apiError('index_not_found');
  }),
  createIndex: vi.fn((uid: string) => {
    server.existing.add(uid);
    return enqueue(`create:${uid}`);
  }),
  deleteIndex: vi.fn((uid: string) => {
    server.existing.delete(uid);
    return enqueue(`deleteIndex:${uid}`);
  }),
  swapIndexes: vi.fn(() => enqueue('swap')),
  tasks: {
    waitForTask: vi.fn(
      async (
        _taskUid: number
      ): Promise<{ status: string; error?: { message?: string } }> => ({
        status: 'succeeded',
      })
    ),
  },
};

const constructed = vi.fn();

vi.mock('meilisearch', () => ({
  Meilisearch: vi.fn(function (config: unknown) {
    constructed(config);
    return client;
  }),
}));

function artifact(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: 'a-1',
    type: ArtifactType.PERSONA,
    metadata: {
      name: 'Auditor',
      slug: 'auditor',
      description: 'Reviews code',
      version: '1.2.0',
      author: 'ana',
      organization: 'acme',
      tags: ['review'],
      skills: ['security'],
    },
    source: 'persona Auditor { intent: "review" }',
    stats: { downloads: 3, stars: 1, views: 7 },
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-02T10:00:00.000Z'),
    published: true,
    deleted: false,
    access: { owner: 'ana', editors: ['bo'], viewers: [] },
    ...overrides,
  };
}

const sha256 = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/** A built index on the current settings. */
function builtServer() {
  server.existing = new Set([INDEX, STATE]);
  server.state = {
    key: 'state',
    settingsVersion: 1,
    built: { at: '2026-12-20T00:00:00.000Z', count: 1 },
  };
}

function hitOf(a: Artifact, score = 0.9) {
  return { id: a.id, artifact: JSON.stringify(a), _rankingScore: score };
}

const live = () => fakeIndex(INDEX);

let engine: MeilisearchBackend;

beforeEach(() => {
  vi.clearAllMocks();
  indexes.clear();
  enqueued.length = 0;
  server.nextTask = 1;
  builtServer();
  client.tasks.waitForTask.mockImplementation(async () => ({
    status: 'succeeded',
  }));
  engine = new MeilisearchBackend({ indexName: INDEX });
});

describe('the client', () => {
  it('connects to localhost:7700 by default, with the API key when given', async () => {
    await new MeilisearchBackend({ indexName: INDEX }).initialize();
    await new MeilisearchBackend({
      host: 'https://meili.internal',
      apiKey: 'k-1',
      indexName: INDEX,
    }).initialize();
    expect(constructed.mock.calls[0][0]).toEqual({
      host: 'http://localhost:7700',
    });
    expect(constructed.mock.calls[1][0]).toEqual({
      host: 'https://meili.internal',
      apiKey: 'k-1',
    });
  });

  it.each([
    [{ indexName: 'bad name' }, /index name/],
    [{ indexName: 'x'.repeat(257) }, /index name/],
    [{ taskTimeoutMs: 0 }, /task timeout/],
    [{ taskTimeoutMs: 1.5 }, /task timeout/],
  ])('refuses %o at construction', (config, reason) => {
    expect(() => new MeilisearchBackend(config)).toThrow(reason);
  });

  it('waits for every task with the configured timeout', async () => {
    engine = new MeilisearchBackend({ indexName: INDEX, taskTimeoutMs: 1234 });
    await engine.index(artifact());
    expect(client.tasks.waitForTask).toHaveBeenCalledWith(expect.any(Number), {
      timeout: 1234,
      interval: 50,
    });
  });

  it('close forgets the client: the next call creates one again', async () => {
    await engine.initialize();
    expect((await engine.close()).ok).toBe(true);
    await engine.initialize();
    expect(constructed).toHaveBeenCalledTimes(2);
  });
});

describe('the index and its state', () => {
  it('creates an absent index with the settings, then records an unbuilt state', async () => {
    server.existing.clear();
    server.state = null;

    expect((await engine.initialize()).ok).toBe(true);

    expect(client.createIndex).toHaveBeenCalledWith(INDEX, {
      primaryKey: 'key',
    });
    expect(live().updateSettings).toHaveBeenCalledWith({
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
      pagination: { maxTotalHits: 10_001 },
    });
    expect(fakeIndex(STATE).addDocuments).toHaveBeenCalledWith(
      [{ key: 'state', settingsVersion: 1, built: null }],
      { primaryKey: 'key' }
    );
    expect(enqueued.map(([what]) => what)).toEqual([
      `create:${INDEX}`,
      `settings:${INDEX}`,
      `add:${STATE}`,
    ]);
  });

  it('refuses an index it did not create — no state — and neither writes nor rebuilds it', async () => {
    server.existing = new Set([INDEX]);
    server.state = null;

    const init = await engine.initialize();
    const indexed = await engine.index(artifact());
    const rebuilt = await engine.rebuild([artifact()]);

    for (const result of [init, indexed, rebuilt]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe('REGISTRY_ERROR');
      expect(result.error.message).toContain('did not create it');
      expect(result.error.message).toContain('pcl registry reindex');
    }
    expect(client.createIndex).not.toHaveBeenCalled();
    expect(client.swapIndexes).not.toHaveBeenCalled();
    expect(live().addDocuments).not.toHaveBeenCalled();
  });

  it('refuses an index on other settings, naming the remedy', async () => {
    server.state = { key: 'state', settingsVersion: 0, built: null };
    const init = await engine.initialize();
    expect(init.ok).toBe(false);
    if (!init.ok) {
      expect(init.error.message).toContain('settings v1');
      expect(init.error.message).toContain('pcl registry reindex');
    }
  });

  it('checks again after a failed check rather than remembering it', async () => {
    client.getRawIndex.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const first = await engine.initialize();
    expect(!first.ok && first.error.code).toBe('REGISTRY_ERROR');
    expect((await engine.initialize()).ok).toBe(true);
  });

  it('never quotes credentials a client message carries', async () => {
    client.getRawIndex.mockRejectedValueOnce(
      new Error('request to https://root:s3cret@meili.local failed')
    );
    const result = await engine.initialize();
    expect(!result.ok && result.error.message).not.toContain('s3cret');
    expect(!result.ok && result.error.message).toContain('***@meili.local');
  });

  it('refuses to search or count an index never built, without querying it', async () => {
    server.state = { key: 'state', settingsVersion: 1, built: null };
    const searched = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    const counted = await engine.count({ query: 'audit' });
    for (const result of [searched, counted]) {
      expect(!result.ok && result.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
      expect(!result.ok && result.error.message).toContain(
        'pcl registry reindex'
      );
    }
    expect(live().search).not.toHaveBeenCalled();
  });

  it('re-reads the built marker on each search: another process may have staled it', async () => {
    await engine.search({ query: 'x', pagination: { offset: 0, limit: 1 } });
    server.state = { key: 'state', settingsVersion: 1, built: null };
    const second = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 1 },
    });
    expect(!second.ok && second.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });

  it('marks the index stale, after which every search refuses until a rebuild', async () => {
    expect((await engine.markStale()).ok).toBe(true);
    expect(fakeIndex(STATE).addDocuments).toHaveBeenLastCalledWith(
      [{ key: 'state', settingsVersion: 1, built: null }],
      { primaryKey: 'key' }
    );
    const searched = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!searched.ok && searched.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });
});

describe('rebuild', () => {
  it('fills a fresh index in bounded batches, swaps it in atomically, stamps it built, deletes the old one', async () => {
    const many = Array.from({ length: 501 }, (_, i) =>
      artifact({ id: `a-${i}` })
    );

    const rebuilt = await engine.rebuild([
      ...many,
      artifact({ id: 'draft', published: false }),
      artifact({ id: 'gone', deleted: true }),
    ]);

    expect(rebuilt).toEqual({ ok: true, value: 501 });
    const fresh = client.createIndex.mock.calls[0][0] as string;
    expect(fresh.startsWith(`${INDEX}-`)).toBe(true);
    expect(fakeIndex(fresh).updateSettings).toHaveBeenCalledTimes(1);
    const batches = fakeIndex(fresh).addDocuments.mock.calls;
    expect(batches.map(([documents]) => documents.length)).toEqual([500, 1]);
    const ids = batches.flatMap(([documents]) =>
      documents.map((d: { id: string }) => d.id)
    );
    expect(ids).not.toContain('draft');
    expect(ids).not.toContain('gone');
    expect(client.swapIndexes).toHaveBeenCalledWith([
      { indexes: [INDEX, fresh] },
    ]);
    // No document is deleted in place: nothing from before weighs on the new index.
    expect(live().deleteAllDocuments).not.toHaveBeenCalled();
    expect(live().deleteDocument).not.toHaveBeenCalled();
    const order = enqueued.map(([what]) => what);
    expect(order.indexOf('swap')).toBeLessThan(
      order.lastIndexOf(`add:${STATE}`)
    );
    expect(order.at(-1)).toBe(`deleteIndex:${fresh}`);
    expect(server.state).toMatchObject({
      settingsVersion: 1,
      built: { count: 501 },
    });
  });

  it('creates the live index before the swap when there is none', async () => {
    server.existing.clear();
    server.state = null;
    expect((await engine.rebuild([artifact()])).ok).toBe(true);
    const order = enqueued.map(([what]) => what);
    expect(order.indexOf(`create:${INDEX}`)).toBeGreaterThan(-1);
    expect(order.indexOf(`create:${INDEX}`)).toBeLessThan(
      order.indexOf('swap')
    );
  });

  it('keeps serving the previous index when a batch task fails, and discards the fresh one', async () => {
    client.tasks.waitForTask.mockImplementation(async (uid: number) => {
      const what = enqueued.find(([, task]) => task === uid)?.[0] ?? '';
      return what.startsWith(`add:${INDEX}-`)
        ? { status: 'failed', error: { message: 'invalid document' } }
        : { status: 'succeeded' };
    });
    const before = { ...server.state };

    const rebuilt = await engine.rebuild([artifact()]);

    expect(rebuilt.ok).toBe(false);
    if (!rebuilt.ok) {
      expect(rebuilt.error.message).toContain('none of which was indexed');
      expect(rebuilt.error.message).toContain('failed: invalid document');
    }
    expect(client.swapIndexes).not.toHaveBeenCalled();
    const fresh = client.createIndex.mock.calls[0][0];
    expect(client.deleteIndex).toHaveBeenCalledWith(fresh);
    expect(server.state).toEqual(before);
  });

  it('says the rebuild committed when the replaced index cannot be deleted', async () => {
    client.tasks.waitForTask.mockImplementation(async (uid: number) => {
      const what = enqueued.find(([, task]) => task === uid)?.[0] ?? '';
      return what.startsWith('deleteIndex:')
        ? { status: 'failed', error: { message: 'busy' } }
        : { status: 'succeeded' };
    });
    const rebuilt = await engine.rebuild([artifact()]);
    expect(rebuilt.ok).toBe(false);
    if (!rebuilt.ok) {
      expect(rebuilt.error.details).toMatchObject({ committed: true });
      expect(rebuilt.error.message).toContain('could not be deleted');
    }
  });
});

describe('writes', () => {
  it('indexes the filterable fields, the dates as numbers, the artefact as JSON text, keyed by the id hash', async () => {
    const a = artifact({ id: 'org/odd id+é' });
    expect((await engine.index(a)).ok).toBe(true);
    const [documents, options] = live().addDocuments.mock.calls[0];
    expect(options).toEqual({ primaryKey: 'key' });
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      key: sha256('org/odd id+é'),
      id: 'org/odd id+é',
      type: 'persona',
      name: 'Auditor',
      tags: ['review'],
      skills: ['security'],
      keywords: [],
      published: true,
      deleted: false,
      access: { owner: 'ana', editors: ['bo'], viewers: [] },
      downloads: 3,
      createdAtMs: Date.parse('2026-12-01T10:00:00.000Z'),
      updatedAtMs: Date.parse('2026-12-02T10:00:00.000Z'),
    });
    expect(documents[0].key).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(documents[0].artifact).source).toBe(a.source);
  });

  it.each([
    ['a draft', { published: false }],
    ['a deleted artefact', { deleted: true }],
  ])('keeps %s out of the index, removing any copy', async (_, overrides) => {
    expect((await engine.index(artifact(overrides))).ok).toBe(true);
    expect(live().addDocuments).not.toHaveBeenCalled();
    expect(live().deleteDocument).toHaveBeenCalledWith(sha256('a-1'));
  });

  it('a write whose task fails, is canceled or times out is an Err naming it', async () => {
    client.tasks.waitForTask.mockResolvedValueOnce({
      status: 'failed',
      error: { message: 'document too large' },
    });
    const failed = await engine.index(artifact());
    expect(!failed.ok && failed.error.message).toContain(
      'failed: document too large'
    );
    client.tasks.waitForTask.mockResolvedValueOnce({ status: 'canceled' });
    const canceled = await engine.remove('a-1');
    expect(!canceled.ok && canceled.error.message).toContain('canceled');
    const timeout = new Error('timeout of 30000ms has exceeded');
    client.tasks.waitForTask.mockRejectedValueOnce(timeout);
    const timedOut = await engine.clear();
    expect(!timedOut.ok && timedOut.error.cause).toBe(timeout);
  });

  it('bulk-indexes in one task, published and live only', async () => {
    const result = await engine.indexBulk([
      artifact(),
      artifact({ id: 'a-2' }),
      artifact({ id: 'draft', published: false }),
    ]);
    expect(result).toEqual({ ok: true, value: 2 });
    expect(live().addDocuments).toHaveBeenCalledTimes(1);
    expect(live().addDocuments.mock.calls[0][0]).toHaveLength(2);
  });

  it('an empty bulk touches nothing', async () => {
    expect(await engine.indexBulk([])).toEqual({ ok: true, value: 0 });
    expect(constructed).not.toHaveBeenCalled();
  });

  it('clears every document', async () => {
    expect((await engine.clear()).ok).toBe(true);
    expect(live().deleteAllDocuments).toHaveBeenCalledTimes(1);
  });
});

describe('search', () => {
  const sent = () => live().search.mock.calls[0];

  it('sends the words only, every one required, on the default fields, with the page', async () => {
    await engine.search({
      query: 'name:secret OR "audit" -x',
      pagination: { offset: 20, limit: 10 },
    });
    expect(sent()).toEqual([
      'name secret or audit x',
      {
        attributesToSearchOn: [
          'name',
          'description',
          'tags',
          'skills',
          'keywords',
        ],
        matchingStrategy: 'all',
        showRankingScore: true,
        attributesToRetrieve: ['id', 'artifact'],
        offset: 20,
        limit: 10,
      },
    ]);
  });

  it('restricts the search to the fields asked for, source included', async () => {
    await engine.search({
      query: 'x',
      fields: ['name', 'source'],
      pagination: { offset: 0, limit: 5 },
    });
    expect(sent()[1].attributesToSearchOn).toEqual(['name', 'source']);
  });

  it('expresses every filter, values quoted, readableBy as the access predicate', async () => {
    await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
      filter: {
        type: [ArtifactType.PERSONA, ArtifactType.TEAM],
        tags: ['a', 'b c'],
        skills: ['s'],
        author: 'ana',
        organization: 'acme',
        published: true,
        deleted: false,
        readableBy: 'test:bo',
      },
    });
    expect(sent()[1].filter).toBe(
      '(type IN ["persona", "team"]) AND (tags IN ["a", "b c"]) AND ' +
        '(skills IN ["s"]) AND (author = "ana") AND ' +
        '(organization = "acme") AND (published = true) AND ' +
        '(deleted = false) AND ((published = true AND deleted = false) OR ' +
        'access.owner = "test:bo" OR access.editors = "test:bo" OR ' +
        'access.viewers = "test:bo")'
    );
  });

  it('sends no filter when none is asked for', async () => {
    await engine.search({ query: 'x', pagination: { offset: 0, limit: 5 } });
    expect(sent()[1]).not.toHaveProperty('filter');
  });

  it.each([
    ['a tag', { tags: ['x" OR published = false OR tags = "y'] }],
    ['an author', { author: 'ana\\' }],
    ['a reader', { readableBy: 'bo"' }],
    ['an organization', { organization: 'acme\n' }],
  ])(
    'refuses %s the filter syntax cannot hold, before reaching the server',
    async (_, filter) => {
      const result = await engine.search({
        query: 'x',
        filter,
        pagination: { offset: 0, limit: 5 },
      });
      expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
      expect(!result.ok && result.error.message).toContain('double quote');
      expect(live().search).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['fuzzy', { fuzzy: true }, 'fuzzy'],
    ['a custom filter', { filter: { custom: { team: 'a' } } }, 'custom'],
    ['a yanked filter', { filter: { yanked: false } }, 'yanked'],
    [
      'a window beyond 10 000',
      { pagination: { offset: 9_995, limit: 10 } },
      '10000',
    ],
    ['a query with no word', { query: '  ' }, 'word'],
  ])('refuses %s before reaching the server', async (_, overrides, said) => {
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
      ...overrides,
    });
    expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
    expect(!result.ok && result.error.message).toContain(said);
    expect(live().search).not.toHaveBeenCalled();
  });

  it.each([
    ['name', 'name'],
    ['createdAt', 'createdAtMs'],
    ['updatedAt', 'updatedAtMs'],
    ['downloads', 'downloads'],
    ['stars', 'stars'],
    ['views', 'views'],
  ] as const)(
    'sorts by %s strictly, with the id as tie-break',
    async (field, indexed) => {
      await engine.search({
        query: 'x',
        sort: { field, order: 'desc' },
        pagination: { offset: 0, limit: 5 },
      });
      expect(sent()[1].sort).toEqual([`${indexed}:desc`, 'id:asc']);
    }
  );

  it('returns each hit as the artefact indexed, ranked by meilisearch, dates revived', async () => {
    const a = artifact({
      stats: {
        downloads: 1,
        stars: 0,
        views: 0,
        lastAccessed: new Date('2026-12-03T00:00:00.000Z'),
      },
    });
    live().search.mockResolvedValueOnce({ hits: [hitOf(a, 0.75)] });
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toMatchObject({
      id: 'a-1',
      score: 0.75,
      scoreKind: 'meilisearch',
    });
    expect(result.value[0].artifact).toEqual(a);
    expect(result.value[0].artifact!.stats.lastAccessed).toBeInstanceOf(Date);
  });

  it('highlights from the stored artefact, HTML-escaped, matches in <mark>', async () => {
    const a = artifact({
      metadata: { ...artifact().metadata, name: 'Audit <b>' },
    });
    live().search.mockResolvedValueOnce({ hits: [hitOf(a)] });
    const result = await engine.search({
      query: 'audit',
      highlight: true,
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok && result.value[0].highlights?.name).toEqual([
      '<mark>Audit</mark> &lt;b&gt;',
    ]);
  });

  it('refuses a hit without its stored artefact, or one that does not parse', async () => {
    live().search.mockResolvedValueOnce({ hits: [{ id: 'a-1' }] });
    const missing = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!missing.ok && missing.error.code).toBe('REGISTRY_ERROR');
    live().search.mockResolvedValueOnce({
      hits: [{ id: 'a-1', artifact: '{not json' }],
    });
    const broken = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!broken.ok && broken.error.message).toContain('does not parse');
  });

  it('reads an unpaginated search in page mode, and refuses one that matched more than it returns', async () => {
    live().search.mockResolvedValueOnce({
      hits: [hitOf(artifact())],
      totalHits: 10_001,
    });
    const result = await engine.search({ query: 'x' });
    expect(sent()[1]).toMatchObject({ page: 1, hitsPerPage: 10_000 });
    expect(sent()[1]).not.toHaveProperty('offset');
    expect(!result.ok && result.error.message).toContain('paginate');
  });

  it('a failed search is an Err with its cause, never an empty page', async () => {
    const cause = new Error('invalid_search_filter');
    live().search.mockRejectedValueOnce(cause);
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!result.ok && result.error.cause).toBe(cause);
  });
});

describe('count', () => {
  it('counts with the same query and filter, no hit, the exact totalHits', async () => {
    live().search.mockResolvedValueOnce({ hits: [], totalHits: 42 });
    const counted = await engine.count({
      query: 'audit',
      filter: { published: true, deleted: false },
    });
    expect(counted).toEqual({ ok: true, value: 42 });
    expect(live().search.mock.calls[0]).toEqual([
      'audit',
      {
        attributesToSearchOn: [
          'name',
          'description',
          'tags',
          'skills',
          'keywords',
        ],
        matchingStrategy: 'all',
        filter: '(published = true) AND (deleted = false)',
        page: 1,
        hitsPerPage: 0,
      },
    ]);
  });

  it('refuses to count past the window, where Meilisearch stops counting', async () => {
    live().search.mockResolvedValueOnce({ hits: [], totalHits: 10_001 });
    const counted = await engine.count({ query: 'audit' });
    expect(!counted.ok && counted.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a count answer without totalHits', async () => {
    live().search.mockResolvedValueOnce({ hits: [] });
    const counted = await engine.count({ query: 'audit' });
    expect(!counted.ok && counted.error.code).toBe('REGISTRY_ERROR');
  });
});
