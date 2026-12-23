/**
 * ElasticsearchBackend as the registry's `ISearchEngine`, on mapping v2
 * (ADR-061).
 *
 * Every test runs against a mocked client and asserts the exact requests the
 * engine sends; no test here reaches a cluster. The optional suite at the end
 * runs against a real one when PCL_TEST_ELASTICSEARCH_URL names it.
 */

import { vi } from 'vitest';
import { ElasticsearchBackend } from '../../../src/registry/search/elasticsearch';
import { isReadableBy } from '../../../src/registry/access';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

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

vi.mock('@elastic/elasticsearch', () => ({
  Client: vi.fn(function (options: unknown) {
    constructed(options);
    return client;
  }),
}));

const INDEX = 'test-artifacts';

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

/** The concrete index behind the alias in these tests. */
const CONCRETE = `${INDEX}-k1`;

/** An index on the current mapping (v3) that `rebuild` stamped built (ADR-074 D2). */
function v2Mapping(index = CONCRETE) {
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
        _source: JSON.parse(
          JSON.stringify({
            id: a.id,
            artifact: a,
          })
        ),
      })),
    },
  };
}

let engine: ElasticsearchBackend;

beforeEach(() => {
  vi.clearAllMocks();
  client.indices.exists.mockResolvedValue(true);
  client.indices.getMapping.mockResolvedValue(v2Mapping());
  client.indices.getAlias.mockResolvedValue({
    [CONCRETE]: { aliases: { [INDEX]: {} } },
  });
  client.indices.updateAliases.mockResolvedValue({ acknowledged: true });
  client.indices.delete.mockResolvedValue({ acknowledged: true });
  client.indices.create.mockResolvedValue({ acknowledged: true });
  client.indices.putMapping.mockResolvedValue({ acknowledged: true });
  client.index.mockResolvedValue({ result: 'created' });
  client.search.mockResolvedValue(hitsOf([]));
  engine = new ElasticsearchBackend({ indexName: INDEX });
});

describe('the index and its mapping', () => {
  it('creates an absent index on mapping v3, behind an alias of the configured name', async () => {
    client.indices.exists.mockResolvedValue(false);
    client.indices.create.mockResolvedValue({ acknowledged: true });
    engine = new ElasticsearchBackend({
      indexName: INDEX,
      shards: 3,
      replicas: 0,
    });

    const result = await engine.initialize();

    expect(result.ok).toBe(true);
    const request = client.indices.create.mock.calls[0][0];
    expect(request.index.startsWith(`${INDEX}-`)).toBe(true);
    expect(client.indices.updateAliases).toHaveBeenCalledWith({
      actions: [{ add: { index: request.index, alias: INDEX } }],
    });
    expect(request.settings.number_of_shards).toBe(3);
    expect(request.settings.number_of_replicas).toBe(0);
    expect(request.mappings._meta).toEqual({ pcl_mapping_version: 3 });
    expect(request.mappings.properties.keywords.type).toBe('keyword');
    expect(request.mappings.dynamic).toBe('strict');
    const properties = request.mappings.properties;
    for (const field of ['published', 'deleted']) {
      expect(properties[field]).toEqual({ type: 'boolean' });
    }
    expect(properties.access.properties).toEqual({
      owner: { type: 'keyword' },
      editors: { type: 'keyword' },
      viewers: { type: 'keyword' },
    });
    for (const field of [
      'id',
      'type',
      'version',
      'author',
      'organization',
      'slug',
    ]) {
      expect(properties[field].type).toBe('keyword');
    }
    expect(properties.tags.type).toBe('keyword');
    expect(properties.skills.type).toBe('keyword');
    expect(properties.name.fields.keyword).toEqual({ type: 'keyword' });
    expect(properties.source.type).toBe('text');
    expect(properties.createdAt).toEqual({ type: 'date' });
    expect(properties.artifact).toEqual({ type: 'object', enabled: false });
    expect(client.indices.getMapping).not.toHaveBeenCalled();
  });

  it('uses an existing index stamped v2 without creating one', async () => {
    expect((await engine.initialize()).ok).toBe(true);
    expect(client.indices.create).not.toHaveBeenCalled();
    expect(client.indices.getMapping).toHaveBeenCalledWith({ index: INDEX });
  });

  it.each([
    [
      'the earlier mapping (no _meta)',
      { [INDEX]: { mappings: { properties: { kind: { type: 'keyword' } } } } },
    ],
    [
      'another version',
      { [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 2 } } } },
    ],
    ['no mapping at all', {}],
  ])(
    'refuses an index on %s, and neither reads nor writes it',
    async (_, mapping) => {
      client.indices.getMapping.mockResolvedValue(mapping);

      const init = await engine.initialize();
      const indexed = await engine.index(artifact());
      const searched = await engine.search({ query: 'audit' });

      for (const result of [init, indexed, searched]) {
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.error.code).toBe('REGISTRY_ERROR');
        expect(result.error.message).toContain('mapping v3');
        expect(result.error.message).toContain('pcl registry reindex');
      }
      expect(client.index).not.toHaveBeenCalled();
      expect(client.search).not.toHaveBeenCalled();
      expect(client.indices.create).not.toHaveBeenCalled();
    }
  );

  it('refuses when any index behind an alias is not v2', async () => {
    client.indices.getMapping.mockResolvedValue({
      ...v2Mapping('pcl-a'),
      'pcl-b': { mappings: {} },
    });
    const result = await engine.initialize();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('pcl-b');
  });

  it('refuses to search an index that was never built, and names the command', async () => {
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 3 } } },
    });
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
      expect(result.error.message).toContain('pcl registry reindex');
    }
    expect(client.search).not.toHaveBeenCalled();
  });

  it('refuses to search an index it has just created empty', async () => {
    client.indices.exists.mockResolvedValue(false);
    client.indices.create.mockResolvedValue({ acknowledged: true });
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 3 } } },
    });
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!result.ok && result.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });

  it('rebuilds in bounded batches, then stamps the index built', async () => {
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 3 } } },
    });
    client.deleteByQuery.mockResolvedValue({ deleted: 0 });
    client.bulk.mockResolvedValue({ errors: false, items: [] });
    client.indices.putMapping.mockResolvedValue({ acknowledged: true });
    const many = Array.from({ length: 1001 }, (_, i) =>
      artifact({ id: `a-${i}` })
    );

    const rebuilt = await engine.rebuild(many);

    expect(rebuilt).toEqual({ ok: true, value: 1001 });
    // A fresh index, never a delete-by-query: deleted documents stay in the
    // term statistics until a merge (security review, ADR-074).
    expect(client.deleteByQuery).not.toHaveBeenCalled();
    const created = client.indices.create.mock.calls[0][0].index;
    expect(created.startsWith(`${INDEX}-`)).toBe(true);
    expect(client.bulk).toHaveBeenCalledTimes(3);
    for (const call of client.bulk.mock.calls) {
      expect(call[0].operations[0].index._index).toBe(created);
    }
    const stamp = client.indices.putMapping.mock.calls[0][0];
    expect(stamp.index).toBe(created);
    expect(stamp._meta.pcl_mapping_version).toBe(3);
    expect(stamp._meta.pcl_index_built.count).toBe(1001);
    expect(client.indices.updateAliases).toHaveBeenCalledWith({
      actions: [
        { remove: { index: CONCRETE, alias: INDEX } },
        { add: { index: created, alias: INDEX } },
      ],
    });
    expect(client.indices.delete).toHaveBeenCalledWith({ index: [CONCRETE] });
    client.indices.getMapping.mockResolvedValue(v2Mapping(created));

    client.search.mockResolvedValue(hitsOf([]));
    const searched = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(searched.ok).toBe(true);
  });

  it('keeps serving the previous index when a batch is refused, and discards the new one', async () => {
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: { mappings: { _meta: { pcl_mapping_version: 3 } } },
    });
    client.deleteByQuery.mockResolvedValue({ deleted: 0 });
    client.bulk.mockResolvedValue({
      errors: true,
      items: [{ index: { _id: 'a-1', error: { type: 'mapper' } } }],
    });
    const rebuilt = await engine.rebuild([artifact()]);
    expect(rebuilt.ok).toBe(false);
    expect(client.indices.putMapping).not.toHaveBeenCalled();
    expect(client.indices.updateAliases).not.toHaveBeenCalled();
    const created = client.indices.create.mock.calls[0][0].index;
    expect(client.indices.delete).toHaveBeenCalledWith({ index: created });
  });

  it('refuses to rebuild over a concrete index of the configured name', async () => {
    client.indices.getAlias.mockRejectedValue(
      Object.assign(new Error('alias missing'), { meta: { statusCode: 404 } })
    );
    const rebuilt = await engine.rebuild([artifact()]);
    expect(rebuilt.ok).toBe(false);
    if (!rebuilt.ok) expect(rebuilt.error.message).toContain('not the alias');
    expect(client.indices.create).not.toHaveBeenCalled();
  });

  it('marks the index stale, after which every search refuses until a rebuild', async () => {
    expect((await engine.markStale()).ok).toBe(true);
    expect(client.indices.putMapping).toHaveBeenCalledWith({
      index: INDEX,
      _meta: { pcl_mapping_version: 3, pcl_index_built: null },
    });
    client.indices.getMapping.mockResolvedValue({
      [CONCRETE]: {
        mappings: { _meta: { pcl_mapping_version: 3, pcl_index_built: null } },
      },
    });
    const searched = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(!searched.ok && searched.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
    const counted = await engine.count({ query: 'audit' });
    expect(!counted.ok && counted.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });

  it('checks the mapping once, and re-reads only the built stamp on each search', async () => {
    await engine.index(artifact());
    await engine.index(artifact({ id: 'a-2' }));
    expect(client.indices.getMapping).toHaveBeenCalledTimes(1);
    expect(client.indices.getAlias).toHaveBeenCalledTimes(1);
    await engine.search({ query: 'x', pagination: { offset: 0, limit: 1 } });
    // Another process may have marked the index stale since.
    expect(client.indices.getMapping).toHaveBeenCalledTimes(2);
  });

  it('checks again after a failed check rather than remembering it', async () => {
    client.indices.exists.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED')
    );
    const first = await engine.initialize();
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.code).toBe('REGISTRY_ERROR');
      expect(first.error.cause).toBeInstanceOf(Error);
    }
    expect((await engine.initialize()).ok).toBe(true);
  });

  it('never quotes credentials a driver message carries', async () => {
    client.indices.exists.mockRejectedValueOnce(
      new Error('connect failed for https://elastic:s3cret@es.local:9200')
    );
    const result = await engine.initialize();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).not.toContain('s3cret');
      expect(result.error.message).toContain('https://***@es.local');
    }
  });

  it('passes basic or API-key credentials to the client', async () => {
    await new ElasticsearchBackend({
      nodes: ['http://a:9200'],
      auth: { username: 'u', password: 'p' },
    }).initialize();
    await new ElasticsearchBackend({ auth: { apiKey: 'k' } }).initialize();
    expect(constructed.mock.calls[0][0]).toEqual({
      node: ['http://a:9200'],
      auth: { username: 'u', password: 'p' },
    });
    expect(constructed.mock.calls[1][0]).toEqual({
      node: 'http://localhost:9200',
      auth: { apiKey: 'k' },
    });
  });
});

describe('writes', () => {
  it('indexes the filterable fields and the whole artefact', async () => {
    const a = artifact();
    expect((await engine.index(a)).ok).toBe(true);

    const request = client.index.mock.calls[0][0];
    expect(request).toMatchObject({
      index: INDEX,
      id: 'a-1',
      refresh: 'wait_for',
    });
    expect(request.document).toMatchObject({
      id: 'a-1',
      type: 'persona',
      name: 'Auditor',
      slug: 'auditor',
      version: '1.2.0',
      author: 'ana',
      organization: 'acme',
      tags: ['review'],
      skills: ['security'],
      published: true,
      deleted: false,
      access: { owner: 'ana', editors: ['bo'], viewers: [] },
      downloads: 3,
      stars: 1,
      views: 7,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
    });
    expect(request.document.artifact.source).toBe(a.source);
  });

  it('indexes an unowned artefact without an access field', async () => {
    await engine.index(artifact({ access: undefined }));
    expect(client.index.mock.calls[0][0].document).not.toHaveProperty('access');
  });

  it('update re-indexes a published, live artefact', async () => {
    await engine.update(
      artifact({ stats: { downloads: 9, stars: 0, views: 0 } })
    );
    expect(client.index.mock.calls[0][0].document.downloads).toBe(9);
  });

  it.each([
    ['a draft', { published: false }],
    ['a deleted artefact', { deleted: true }],
  ])(
    'keeps %s out of the index and its statistics, removing any earlier copy',
    async (_, overrides) => {
      client.delete.mockResolvedValue({ result: 'deleted' });
      expect((await engine.index(artifact(overrides))).ok).toBe(true);
      expect(client.index).not.toHaveBeenCalled();
      expect(client.delete).toHaveBeenCalledWith({
        index: INDEX,
        id: 'a-1',
        refresh: 'wait_for',
      });
    }
  );

  it('leaves drafts out of a bulk index and of a rebuild', async () => {
    client.bulk.mockResolvedValue({ errors: false, items: [] });
    client.deleteByQuery.mockResolvedValue({ deleted: 0 });
    client.indices.putMapping.mockResolvedValue({ acknowledged: true });
    const rebuilt = await engine.rebuild([
      artifact({ id: 'pub' }),
      artifact({ id: 'draft', published: false }),
      artifact({ id: 'gone', deleted: true }),
    ]);
    expect(rebuilt).toEqual({ ok: true, value: 1 });
    const ids = client.bulk.mock.calls[0][0].operations
      .filter((op: { index?: { _id: string } }) => op.index)
      .map((op: { index: { _id: string } }) => op.index._id);
    expect(ids).toEqual(['pub']);
  });

  it('a failed index is an Err with its cause, not a rejection', async () => {
    const cause = new Error('mapper_parsing_exception');
    client.index.mockRejectedValueOnce(cause);
    const result = await engine.index(artifact());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('REGISTRY_ERROR');
      expect(result.error.cause).toBe(cause);
    }
  });

  it('bulk-indexes every artefact in one request', async () => {
    client.bulk.mockResolvedValue({ errors: false, items: [] });
    const result = await engine.indexBulk([
      artifact(),
      artifact({ id: 'a-2' }),
    ]);
    expect(result).toEqual({ ok: true, value: 2 });
    const operations = client.bulk.mock.calls[0][0].operations;
    expect(operations[0]).toEqual({ index: { _index: INDEX, _id: 'a-1' } });
    expect(operations[2]).toEqual({ index: { _index: INDEX, _id: 'a-2' } });
  });

  it('fails a bulk any item of which was refused, naming it', async () => {
    client.bulk.mockResolvedValue({
      errors: true,
      items: [
        { index: { _id: 'a-1', status: 201 } },
        { index: { _id: 'a-2', status: 400, error: { type: 'x' } } },
      ],
    });
    const result = await engine.indexBulk([
      artifact(),
      artifact({ id: 'a-2' }),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain('1 of 2');
      expect(result.error.details).toEqual({ refused: ['a-2'] });
    }
  });

  it('an empty bulk touches nothing', async () => {
    expect(await engine.indexBulk([])).toEqual({ ok: true, value: 0 });
    expect(client.indices.exists).not.toHaveBeenCalled();
  });

  it('removes an artefact, and one the index never held is removed already', async () => {
    client.delete.mockResolvedValueOnce({ result: 'deleted' });
    expect((await engine.remove('a-1')).ok).toBe(true);
    expect(client.delete).toHaveBeenCalledWith({
      index: INDEX,
      id: 'a-1',
      refresh: 'wait_for',
    });

    client.delete.mockRejectedValueOnce(
      Object.assign(new Error('not_found'), { meta: { statusCode: 404 } })
    );
    expect((await engine.remove('gone')).ok).toBe(true);

    client.delete.mockRejectedValueOnce(
      Object.assign(new Error('unavailable'), { meta: { statusCode: 503 } })
    );
    expect((await engine.remove('a-1')).ok).toBe(false);
  });

  it('clears every document', async () => {
    client.deleteByQuery.mockResolvedValue({ deleted: 4 });
    expect((await engine.clear()).ok).toBe(true);
    expect(client.deleteByQuery).toHaveBeenCalledWith({
      index: INDEX,
      query: { match_all: {} },
      refresh: true,
    });
  });
});

describe('search', () => {
  const request = () => client.search.mock.calls[0][0];

  it('matches the default fields, never the source, and paginates', async () => {
    await engine.search({
      query: 'audit',
      pagination: { offset: 20, limit: 10 },
    });
    expect(request()).toEqual({
      index: INDEX,
      query: {
        bool: {
          must: [
            {
              multi_match: {
                query: 'audit',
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
    });
  });

  it('restricts the match to the fields asked for, source included', async () => {
    await engine.search({
      query: 'x',
      fields: ['name', 'source'],
      pagination: { offset: 0, limit: 5 },
    });
    expect(request().query.bool.must[0].multi_match.fields).toEqual([
      'name^10',
      'source^1',
    ]);
  });

  it('refuses a query with no word, before reaching the cluster', async () => {
    for (const query of ['  ', '!!!', 'x'.repeat(257)]) {
      const result = await engine.search({
        query,
        pagination: { offset: 0, limit: 5 },
      });
      expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
    }
    expect(client.search).not.toHaveBeenCalled();
  });

  it('sends query-language syntax as plain words', async () => {
    await engine.search({
      query: 'name:secret OR "x" -y',
      pagination: { offset: 0, limit: 5 },
    });
    expect(request().query.bool.must[0].multi_match.query).toBe(
      'name secret or x y'
    );
  });

  it('counts every match with the same query and filters, size 0', async () => {
    client.search.mockResolvedValue({
      hits: { total: { value: 42, relation: 'eq' }, hits: [] },
    });
    const counted = await engine.count({
      query: 'audit',
      filter: { published: true, deleted: false, type: ArtifactType.SKILL },
    });
    expect(counted).toEqual({ ok: true, value: 42 });
    const sent = client.search.mock.calls[0][0];
    expect(sent.size).toBe(0);
    expect(sent.track_total_hits).toBe(true);
    expect(sent.query.bool.must[0].multi_match.operator).toBe('and');
    expect(sent.query.bool.filter).toEqual([
      { terms: { type: ['skill'] } },
      { term: { published: true } },
      { term: { deleted: false } },
    ]);
  });

  it('marks each hit as ranked by elasticsearch', async () => {
    client.search.mockResolvedValue(hitsOf([artifact()]));
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok && result.value[0].scoreKind).toBe('elasticsearch');
  });

  it('asks for typo tolerance only when fuzzy', async () => {
    await engine.search({
      query: 'audt',
      fuzzy: true,
      pagination: { offset: 0, limit: 5 },
    });
    expect(request().query.bool.must[0].multi_match).toMatchObject({
      fuzziness: 'AUTO',
    });
  });

  it.each([
    ['name', 'name.keyword'],
    ['createdAt', 'createdAt'],
    ['updatedAt', 'updatedAt'],
    ['downloads', 'downloads'],
    ['stars', 'stars'],
    ['views', 'views'],
  ] as const)(
    'sorts by %s, with the id as tie-break',
    async (field, indexed) => {
      await engine.search({
        query: 'x',
        sort: { field, order: 'asc' },
        pagination: { offset: 0, limit: 5 },
      });
      expect(request().sort).toEqual([{ [indexed]: 'asc' }, { id: 'asc' }]);
    }
  );

  it('applies every filter', async () => {
    await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
      filter: {
        type: [ArtifactType.PERSONA, ArtifactType.TEAM],
        tags: ['a'],
        skills: ['s'],
        author: 'ana',
        organization: 'acme',
        published: true,
        deleted: false,
      },
    });
    expect(request().query.bool.filter).toEqual([
      { terms: { type: ['persona', 'team'] } },
      { terms: { tags: ['a'] } },
      { terms: { skills: ['s'] } },
      { term: { author: 'ana' } },
      { term: { organization: 'acme' } },
      { term: { published: true } },
      { term: { deleted: false } },
    ]);
  });

  it('expresses readableBy as the access predicate', async () => {
    await engine.search({
      query: 'x',
      filter: { readableBy: 'bo' },
      pagination: { offset: 0, limit: 5 },
    });
    expect(request().query.bool.filter).toEqual([
      {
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
      },
    ]);
  });

  it('the readableBy query agrees with isReadableBy on every case', () => {
    // The ES clause above, evaluated here by hand over the same cases the
    // access predicate decides, so the two cannot drift apart silently.
    const clause = (a: Artifact, id: string) =>
      (a.published && !a.deleted) ||
      a.access?.owner === id ||
      (a.access?.editors ?? []).includes(id) ||
      (a.access?.viewers ?? []).includes(id);
    const cases = [
      artifact(),
      artifact({ published: false }),
      artifact({ published: true, deleted: true }),
      artifact({ published: false, access: undefined }),
      artifact({
        published: false,
        access: { owner: 'x', editors: [], viewers: ['bo'] },
      }),
    ];
    for (const a of cases) {
      for (const id of ['ana', 'bo', 'cy']) {
        expect(clause(a, id)).toBe(isReadableBy(a, id));
      }
    }
  });

  it('refuses a custom filter rather than ignoring it', async () => {
    const result = await engine.search({
      query: 'x',
      filter: { custom: { team: 'a' } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(client.search).not.toHaveBeenCalled();
  });

  it('refuses a window beyond 10 000 results', async () => {
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 9_995, limit: 10 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses an unpaginated search that matched more than it can return', async () => {
    client.search.mockResolvedValue(hitsOf([artifact()], 20_000));
    const result = await engine.search({ query: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('paginate');
    expect(request().size).toBe(10_000);
  });

  it('returns each hit as the artefact indexed, dates revived', async () => {
    const a = artifact({
      stats: {
        downloads: 1,
        stars: 0,
        views: 0,
        lastAccessed: new Date('2026-12-03T00:00:00.000Z'),
      },
    });
    client.search.mockResolvedValue(hitsOf([a]));
    const result = await engine.search({
      query: 'audit',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    const [hit] = result.value;
    expect(hit.id).toBe('a-1');
    expect(hit.score).toBe(1);
    expect(hit.artifact).toEqual(a);
    expect(hit.artifact!.createdAt).toBeInstanceOf(Date);
    expect(hit.artifact!.stats.lastAccessed).toBeInstanceOf(Date);
  });

  it('highlights the fields searched, keyed by their search names', async () => {
    client.search.mockResolvedValue({
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [
          {
            _id: 'a-1',
            _score: 2,
            _source: JSON.parse(
              JSON.stringify({ id: 'a-1', artifact: artifact() })
            ),
            highlight: {
              name: ['<em>Audit</em>or'],
              'tags.text': ['<em>review</em>'],
            },
          },
        ],
      },
    });
    const result = await engine.search({
      query: 'audit',
      highlight: true,
      pagination: { offset: 0, limit: 5 },
    });
    expect(request().highlight).toEqual({
      encoder: 'html',
      pre_tags: ['<mark>'],
      post_tags: ['</mark>'],
      fields: {
        name: {},
        description: {},
        'tags.text': {},
        'skills.text': {},
        'keywords.text': {},
      },
    });
    expect(result.ok && result.value[0].highlights).toEqual({
      name: ['<em>Audit</em>or'],
      tags: ['<em>review</em>'],
    });
  });

  it('a failed search is an Err with its cause, never an empty page', async () => {
    const cause = new Error('search_phase_execution_exception');
    client.search.mockRejectedValueOnce(cause);
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.cause).toBe(cause);
  });

  it('refuses a hit without its stored document', async () => {
    client.search.mockResolvedValue({
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [{ _id: 'a-1', _score: 1 }],
      },
    });
    const result = await engine.search({
      query: 'x',
      pagination: { offset: 0, limit: 5 },
    });
    expect(result.ok).toBe(false);
  });
});

describe('close', () => {
  it('closes nothing when no client was created', async () => {
    expect((await new ElasticsearchBackend().close()).ok).toBe(true);
    expect(client.close).not.toHaveBeenCalled();
  });

  it('closes the client it created', async () => {
    await engine.initialize();
    client.close.mockResolvedValue(undefined);
    expect((await engine.close()).ok).toBe(true);
    expect(client.close).toHaveBeenCalledTimes(1);
  });
});
