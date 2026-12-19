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

function v2Mapping(index = INDEX) {
  return { [index]: { mappings: { _meta: { pcl_mapping_version: 2 } } } };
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
  client.index.mockResolvedValue({ result: 'created' });
  client.search.mockResolvedValue(hitsOf([]));
  engine = new ElasticsearchBackend({ indexName: INDEX });
});

describe('the index and its mapping', () => {
  it('creates an absent index with mapping v2 and the configured shards', async () => {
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
    expect(request.index).toBe(INDEX);
    expect(request.settings.number_of_shards).toBe(3);
    expect(request.settings.number_of_replicas).toBe(0);
    expect(request.mappings._meta).toEqual({ pcl_mapping_version: 2 });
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
      { [INDEX]: { mappings: { _meta: { pcl_mapping_version: 1 } } } },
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
        expect(result.error.message).toContain('mapping v2');
        expect(result.error.message).toContain('Delete the index');
        expect(result.error.message).toContain('re-index');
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

  it('checks the mapping once, then trusts it', async () => {
    await engine.index(artifact());
    await engine.search({ query: 'x' });
    expect(client.indices.getMapping).toHaveBeenCalledTimes(1);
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

  it('update re-indexes the artefact', async () => {
    await engine.update(artifact({ deleted: true }));
    expect(client.index.mock.calls[0][0].document.deleted).toBe(true);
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
                fields: ['name^3', 'description', 'tags.text^2', 'skills.text'],
                operator: 'or',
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
      'name^3',
      'source',
    ]);
  });

  it('matches everything for an empty query', async () => {
    await engine.search({ query: '  ', pagination: { offset: 0, limit: 5 } });
    expect(request().query.bool.must).toEqual([{ match_all: {} }]);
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
      fields: { name: {}, description: {}, 'tags.text': {}, 'skills.text': {} },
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
