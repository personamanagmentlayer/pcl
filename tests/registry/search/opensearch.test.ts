/**
 * OpenSearchBackend as the registry's `ISearchEngine` (ADR-074).
 *
 * The mapping, query, access clause and alias protocol are the shared
 * engine's, proved request by request in `elasticsearch.test.ts`. This suite
 * proves what OpenSearch changes — `@opensearch-project/opensearch` takes
 * every payload in `body` and wraps every response as `{ body, statusCode }`
 * — and runs the conformance cases again under this engine.
 *
 * Every test runs against a mocked client; none reaches a cluster. The
 * optional suite `opensearch-live.test.ts` runs against a real one when
 * PCL_TEST_OPENSEARCH_URL names it.
 */

import { vi } from 'vitest';
import { OpenSearchBackend } from '../../../src/registry/search/opensearch';
import { ElasticsearchBackend } from '../../../src/registry/search/elasticsearch';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

const envelope = <T>(body: T) => ({ body, statusCode: 200 });

const client = {
  indices: {
    exists: vi.fn(),
    create: vi.fn(),
    getMapping: vi.fn(),
    putMapping: vi.fn(),
    getAlias: vi.fn(),
    updateAliases: vi.fn(),
    delete: vi.fn(),
  },
  index: vi.fn(),
  bulk: vi.fn(),
  search: vi.fn(),
  delete: vi.fn(),
  deleteByQuery: vi.fn(),
  close: vi.fn(),
};

const constructed = vi.fn();

vi.mock('@opensearch-project/opensearch', () => ({
  Client: vi.fn(function (options: unknown) {
    constructed(options);
    return client;
  }),
}));

/** The Elasticsearch client, for comparing what the two engines create. */
const elastic = {
  indices: { exists: vi.fn(), create: vi.fn(), updateAliases: vi.fn() },
};

vi.mock('@elastic/elasticsearch', () => ({
  Client: vi.fn(function () {
    return elastic;
  }),
}));

const INDEX = 'test-artifacts';
const CONCRETE = `${INDEX}-k1`;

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

function builtMapping(index = CONCRETE) {
  return {
    [index]: {
      mappings: {
        _meta: {
          pcl_mapping_version: 3,
          pcl_index_built: { at: '2026-12-19T00:00:00.000Z', count: 1 },
        },
      },
    },
  };
}

function hitsOf(artifacts: Artifact[], total = artifacts.length) {
  return {
    hits: {
      total: { value: total, relation: 'eq' },
      hits: artifacts.map((a, i) => ({
        _id: a.id,
        _score: 1 - i / 10,
        _source: JSON.parse(JSON.stringify({ id: a.id, artifact: a })),
      })),
    },
  };
}

let engine: OpenSearchBackend;

beforeEach(() => {
  vi.clearAllMocks();
  client.indices.exists.mockResolvedValue(envelope(true));
  client.indices.getMapping.mockResolvedValue(envelope(builtMapping()));
  client.indices.getAlias.mockResolvedValue(
    envelope({ [CONCRETE]: { aliases: { [INDEX]: {} } } })
  );
  client.indices.updateAliases.mockResolvedValue(envelope({}));
  client.indices.delete.mockResolvedValue(envelope({}));
  client.indices.create.mockResolvedValue(envelope({}));
  client.indices.putMapping.mockResolvedValue(envelope({}));
  client.index.mockResolvedValue(envelope({ result: 'created' }));
  client.delete.mockResolvedValue(envelope({ result: 'deleted' }));
  client.deleteByQuery.mockResolvedValue(envelope({ deleted: 0 }));
  client.bulk.mockResolvedValue(envelope({ errors: false, items: [] }));
  client.search.mockResolvedValue(envelope(hitsOf([])));
  client.close.mockResolvedValue(undefined);
  engine = new OpenSearchBackend({ indexName: INDEX });
});

describe('the client', () => {
  it('connects to localhost:9200 by default, without credentials', async () => {
    await new OpenSearchBackend().initialize();
    expect(constructed).toHaveBeenCalledWith({ node: 'http://localhost:9200' });
  });

  it('passes HTTP basic credentials and the nodes to the client', async () => {
    await new OpenSearchBackend({
      nodes: ['https://a:9200', 'https://b:9200'],
      auth: { username: 'u', password: 'p' },
    }).initialize();
    expect(constructed).toHaveBeenCalledWith({
      node: ['https://a:9200', 'https://b:9200'],
      auth: { username: 'u', password: 'p' },
    });
  });

  it('closes nothing when no client was created, and the client it created', async () => {
    expect((await new OpenSearchBackend().close()).ok).toBe(true);
    expect(client.close).not.toHaveBeenCalled();
    await engine.initialize();
    expect((await engine.close()).ok).toBe(true);
    expect(client.close).toHaveBeenCalledTimes(1);
  });
});

describe('the index, in the OpenSearch request shape', () => {
  it('creates an absent index on mapping v3 in body, behind an alias of the configured name', async () => {
    client.indices.exists.mockResolvedValue(envelope(false));
    engine = new OpenSearchBackend({
      indexName: INDEX,
      shards: 2,
      replicas: 0,
    });

    expect((await engine.initialize()).ok).toBe(true);

    const request = client.indices.create.mock.calls[0][0];
    expect(request.index.startsWith(`${INDEX}-`)).toBe(true);
    expect(Object.keys(request).sort()).toEqual(['body', 'index']);
    expect(request.body.settings.number_of_shards).toBe(2);
    expect(request.body.settings.number_of_replicas).toBe(0);
    expect(request.body.settings.analysis.filter.pcl_edge_ngram.type).toBe(
      'edge_ngram'
    );
    expect(request.body.mappings._meta).toEqual({ pcl_mapping_version: 3 });
    expect(request.body.mappings.dynamic).toBe('strict');
    expect(request.body.mappings.properties.artifact).toEqual({
      type: 'object',
      enabled: false,
    });
    expect(client.indices.updateAliases).toHaveBeenCalledWith({
      body: { actions: [{ add: { index: request.index, alias: INDEX } }] },
    });
  });

  it('reads the existence answer from the envelope, not the envelope itself', async () => {
    // A truthy envelope around `false` must still mean "absent".
    client.indices.exists.mockResolvedValue(envelope(false));
    await engine.initialize();
    expect(client.indices.create).toHaveBeenCalledTimes(1);
    expect(client.indices.getMapping).not.toHaveBeenCalled();
  });

  it('builds the same mapping as Elasticsearch', async () => {
    client.indices.exists.mockResolvedValue(envelope(false));
    await engine.initialize();
    const sent = client.indices.create.mock.calls[0][0].body;

    elastic.indices.exists.mockResolvedValue(false);
    elastic.indices.create.mockResolvedValue({ acknowledged: true });
    elastic.indices.updateAliases.mockResolvedValue({ acknowledged: true });
    const es = new ElasticsearchBackend({ indexName: INDEX });
    expect((await es.initialize()).ok).toBe(true);
    const esRequest = elastic.indices.create.mock.calls[0][0];
    expect(sent.mappings).toEqual(esRequest.mappings);
    expect(sent.settings).toEqual(esRequest.settings);
  });

  it.each([
    [
      'another version',
      { [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 2 } } } },
    ],
    ['no mapping at all', {}],
  ])(
    'refuses an index on %s, naming OpenSearch and the remedy',
    async (_, mapping) => {
      client.indices.getMapping.mockResolvedValue(envelope(mapping));
      const init = await engine.initialize();
      const indexed = await engine.index(artifact());
      for (const result of [init, indexed]) {
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.error.code).toBe('REGISTRY_ERROR');
        expect(result.error.message).toContain('OpenSearch index');
        expect(result.error.message).toContain('mapping v3');
        expect(result.error.message).toContain('pcl registry reindex');
      }
      expect(client.index).not.toHaveBeenCalled();
    }
  );

  it('refuses a concrete index under the configured name (getAlias 404)', async () => {
    client.indices.getAlias.mockRejectedValue(
      Object.assign(new Error('alias missing'), {
        meta: { statusCode: 404 },
      })
    );
    const init = await engine.initialize();
    expect(!init.ok && init.error.message).toContain(
      'is an OpenSearch index, not the alias'
    );
    const rebuilt = await engine.rebuild([artifact()]);
    expect(rebuilt.ok).toBe(false);
    expect(client.indices.create).not.toHaveBeenCalled();
  });

  it('refuses to search an index never built, without querying it', async () => {
    client.indices.getMapping.mockResolvedValue(
      envelope({
        [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 3 } } },
      })
    );
    const searched = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    const counted = await engine.count({ query: 'audit' });
    for (const result of [searched, counted]) {
      expect(!result.ok && result.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
      expect(!result.ok && result.error.message).toContain('OpenSearch index');
    }
    expect(client.search).not.toHaveBeenCalled();
  });

  it('rebuilds into a fresh index, stamps it in body, and switches the alias atomically', async () => {
    const many = Array.from({ length: 501 }, (_, i) =>
      artifact({ id: `a-${i}` })
    );
    const rebuilt = await engine.rebuild([
      ...many,
      artifact({ id: 'draft', published: false }),
    ]);

    expect(rebuilt).toEqual({ ok: true, value: 501 });
    const created = client.indices.create.mock.calls[0][0].index;
    expect(client.bulk).toHaveBeenCalledTimes(2);
    for (const [request] of client.bulk.mock.calls) {
      expect(Object.keys(request).sort()).toEqual(['body', 'refresh']);
      expect(request.refresh).toBe('wait_for');
      expect(request.body[0].index._index).toBe(created);
    }
    const ids = client.bulk.mock.calls
      .flatMap(([request]) => request.body)
      .filter((op: { index?: unknown }) => op.index)
      .map((op: { index: { _id: string } }) => op.index._id);
    expect(ids).not.toContain('draft');
    const stamp = client.indices.putMapping.mock.calls[0][0];
    expect(stamp.index).toBe(created);
    expect(stamp.body._meta.pcl_mapping_version).toBe(3);
    expect(stamp.body._meta.pcl_index_built.count).toBe(501);
    expect(client.indices.updateAliases).toHaveBeenCalledWith({
      body: {
        actions: [
          { remove: { index: CONCRETE, alias: INDEX } },
          { add: { index: created, alias: INDEX } },
        ],
      },
    });
    expect(client.indices.delete).toHaveBeenCalledWith({ index: [CONCRETE] });
    expect(client.deleteByQuery).not.toHaveBeenCalled();
  });

  it('discards the fresh index and keeps the alias when a batch item is refused', async () => {
    client.bulk.mockResolvedValue(
      envelope({
        errors: true,
        items: [{ index: { _id: 'a-1', error: { type: 'mapper' } } }],
      })
    );
    const rebuilt = await engine.rebuild([artifact()]);
    expect(rebuilt.ok).toBe(false);
    if (!rebuilt.ok) {
      expect(rebuilt.error.message).toContain('OpenSearch refused 1 of 1');
    }
    expect(client.indices.updateAliases).not.toHaveBeenCalled();
    const created = client.indices.create.mock.calls[0][0].index;
    expect(client.indices.delete).toHaveBeenCalledWith({ index: created });
  });

  it('marks the index stale in body', async () => {
    expect((await engine.markStale()).ok).toBe(true);
    expect(client.indices.putMapping).toHaveBeenCalledWith({
      index: INDEX,
      body: { _meta: { pcl_mapping_version: 3, pcl_index_built: null } },
    });
  });

  it('never quotes credentials a driver message carries', async () => {
    client.indices.exists.mockRejectedValueOnce(
      new Error('connect failed for https://admin:s3cret@os.local:9200')
    );
    const result = await engine.initialize();
    expect(!result.ok && result.error.message).not.toContain('s3cret');
    expect(!result.ok && result.error.message).toContain(
      'OpenSearch check of index'
    );
  });
});

describe('writes, in the OpenSearch request shape', () => {
  it('indexes the document in body and waits for the refresh', async () => {
    expect((await engine.index(artifact())).ok).toBe(true);
    const request = client.index.mock.calls[0][0];
    expect(Object.keys(request).sort()).toEqual([
      'body',
      'id',
      'index',
      'refresh',
    ]);
    expect(request).toMatchObject({
      index: INDEX,
      id: 'a-1',
      refresh: 'wait_for',
    });
    expect(request.body).toMatchObject({
      id: 'a-1',
      published: true,
      deleted: false,
      access: { owner: 'ana', editors: ['bo'], viewers: [] },
      createdAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it.each([
    ['a draft', { published: false }],
    ['a deleted artefact', { deleted: true }],
  ])('keeps %s out of the index, removing any copy', async (_, overrides) => {
    expect((await engine.index(artifact(overrides))).ok).toBe(true);
    expect(client.index).not.toHaveBeenCalled();
    expect(client.delete).toHaveBeenCalledWith({
      index: INDEX,
      id: 'a-1',
      refresh: 'wait_for',
    });
  });

  it('removes an artefact, a 404 being already removed, any other failure an Err', async () => {
    expect((await engine.remove('a-1')).ok).toBe(true);
    client.delete.mockRejectedValueOnce(
      Object.assign(new Error('not_found'), { meta: { statusCode: 404 } })
    );
    expect((await engine.remove('gone')).ok).toBe(true);
    client.delete.mockRejectedValueOnce(
      Object.assign(new Error('unavailable'), { meta: { statusCode: 503 } })
    );
    expect((await engine.remove('a-1')).ok).toBe(false);
  });

  it('fails a bulk any item of which was refused, naming it', async () => {
    client.bulk.mockResolvedValue(
      envelope({
        errors: true,
        items: [
          { index: { _id: 'a-1', status: 201 } },
          { index: { _id: 'a-2', status: 400, error: { type: 'x' } } },
        ],
      })
    );
    const result = await engine.indexBulk([
      artifact(),
      artifact({ id: 'a-2' }),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.details).toEqual({ refused: ['a-2'] });
  });

  it('clears every document with a match_all in body', async () => {
    expect((await engine.clear()).ok).toBe(true);
    expect(client.deleteByQuery).toHaveBeenCalledWith({
      index: INDEX,
      body: { query: { match_all: {} } },
      refresh: true,
    });
  });
});

describe('search, in the OpenSearch request shape', () => {
  it('sends the query in body: every word, the last as a prefix, the default fields, id tie-break', async () => {
    await engine.search({
      query: 'name:secret OR "audit"',
      pagination: { offset: 20, limit: 10 },
    });
    expect(client.search).toHaveBeenCalledWith({
      index: INDEX,
      body: {
        query: {
          bool: {
            must: [
              {
                multi_match: {
                  query: 'name secret or audit',
                  type: 'bool_prefix',
                  fields: [
                    'name^10',
                    'description^3',
                    'tags.text^2',
                    'skills.text^2',
                    'keywords.text^2',
                  ],
                  operator: 'and',
                },
              },
            ],
            filter: [],
          },
        },
        sort: [{ _score: 'desc' }, { id: 'asc' }],
        from: 20,
        size: 10,
        track_total_hits: true,
      },
    });
  });

  it('expresses readableBy as the same access predicate', async () => {
    await engine.search({
      query: 'x',
      filter: { readableBy: 'bo', published: true, deleted: false },
      pagination: { offset: 0, limit: 5 },
    });
    const filter = client.search.mock.calls[0][0].body.query.bool.filter;
    expect(filter).toContainEqual({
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
          { term: { 'access.owner': 'bo' } },
          { term: { 'access.editors': 'bo' } },
          { term: { 'access.viewers': 'bo' } },
        ],
        minimum_should_match: 1,
      },
    });
  });

  it('marks each hit as ranked by opensearch and returns the artefact indexed', async () => {
    const a = artifact();
    client.search.mockResolvedValue(envelope(hitsOf([a])));
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]).toMatchObject({
      id: 'a-1',
      score: 1,
      scoreKind: 'opensearch',
    });
    expect(result.value[0].artifact).toEqual(a);
  });

  it('counts from the envelope, size 0, exact total', async () => {
    client.search.mockResolvedValue(
      envelope({ hits: { total: { value: 42, relation: 'eq' }, hits: [] } })
    );
    expect(await engine.count({ query: 'audit' })).toEqual({
      ok: true,
      value: 42,
    });
    const body = client.search.mock.calls[0][0].body;
    expect(body.size).toBe(0);
    expect(body.track_total_hits).toBe(true);
  });

  it.each([
    ['a custom filter', { filter: { custom: { team: 'a' } } }],
    ['a yanked filter', { filter: { yanked: false } }],
    ['a window beyond 10 000', { pagination: { offset: 9_995, limit: 10 } }],
    ['a query with no word', { query: '!!!' }],
  ])('refuses %s before reaching the cluster', async (_, overrides) => {
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
      ...overrides,
    });
    expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
    expect(client.search).not.toHaveBeenCalled();
  });

  it('refuses an unpaginated search that matched more than it can return', async () => {
    client.search.mockResolvedValue(envelope(hitsOf([artifact()], 20_000)));
    const result = await engine.search({ query: 'x' });
    expect(!result.ok && result.error.message).toContain('paginate');
  });

  it('a failed search is an Err with its cause, never an empty page', async () => {
    const cause = new Error('search_phase_execution_exception');
    client.search.mockRejectedValueOnce(cause);
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!result.ok && result.error.cause).toBe(cause);
  });
});
