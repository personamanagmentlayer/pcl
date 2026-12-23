/**
 * ElasticsearchBackend against a real cluster, when PCL_TEST_ELASTICSEARCH_URL
 * names one (e.g. http://localhost:9200). Skipped otherwise: nothing in the
 * default suite reaches a cluster.
 */

import { ElasticsearchBackend } from '../../../src/registry/search/elasticsearch';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

const url = process.env.PCL_TEST_ELASTICSEARCH_URL;
const suite = url ? describe : describe.skip;

function artifact(id: string, overrides: Partial<Artifact> = {}): Artifact {
  return {
    id,
    type: ArtifactType.PERSONA,
    metadata: { name: `Auditor ${id}`, version: '1.0.0', tags: ['review'] },
    source: 'persona Auditor { intent: "review" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    createdAt: new Date(),
    updatedAt: new Date(),
    published: true,
    deleted: false,
    access: { owner: 'ana', editors: [], viewers: [] },
    ...overrides,
  };
}

suite('ElasticsearchBackend on a live cluster', () => {
  const indexName = `pcl-test-${process.pid}-${Date.now()}`;
  const engine = new ElasticsearchBackend({
    nodes: url,
    indexName,
    replicas: 0,
  });

  afterAll(async () => {
    const { Client } = await import('@elastic/elasticsearch');
    const raw = new Client({ node: url! });
    // The name is an alias: its concrete indices are deleted by name.
    const aliases = await raw.indices
      .getAlias({ name: indexName })
      .catch(() => ({}));
    const concrete = Object.keys(aliases);
    if (concrete.length > 0) await raw.indices.delete({ index: concrete });
    await raw.close();
    await engine.close();
  });

  it('creates the index on mapping v3 behind an alias, indexes, and filters what a principal may read', async () => {
    expect((await engine.initialize()).ok).toBe(true);
    const unbuilt = await engine.search({
      query: 'auditor',
      pagination: { offset: 0, limit: 10 },
    });
    expect(!unbuilt.ok && unbuilt.error.code).toBe('SEARCH_INDEX_NOT_BUILT');

    const indexed = await engine.rebuild([
      artifact('pub'),
      artifact('draft', { published: false }),
      artifact('gone', { deleted: true }),
    ]);
    // Only what is published and live enters the index (ADR-074).
    expect(indexed).toEqual({ ok: true, value: 1 });

    for (const reader of ['cy', 'ana']) {
      const found = await engine.search({
        query: 'auditor',
        filter: { readableBy: reader },
        pagination: { offset: 0, limit: 10 },
      });
      expect(found.ok && found.value.map((hit) => hit.id)).toEqual(['pub']);
    }
  });

  it('refuses an index that is not on mapping v2', async () => {
    const { Client } = await import('@elastic/elasticsearch');
    const raw = new Client({ node: url! });
    const legacy = `${indexName}-legacy`;
    await raw.indices.create({
      index: legacy,
      mappings: { properties: { kind: { type: 'keyword' } } },
    });
    try {
      const result = await new ElasticsearchBackend({
        nodes: url,
        indexName: legacy,
      }).initialize();
      expect(result.ok).toBe(false);
    } finally {
      await raw.indices.delete({ index: legacy });
      await raw.close();
    }
  });
});
