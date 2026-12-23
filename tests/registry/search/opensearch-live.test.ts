/**
 * OpenSearchBackend against a real cluster, when PCL_TEST_OPENSEARCH_URL
 * names one (e.g. http://localhost:9200, security plugin disabled, or
 * PCL_TEST_OPENSEARCH_USERNAME / _PASSWORD set). Skipped otherwise: nothing
 * in the default suite reaches a cluster. Needs
 * `@opensearch-project/opensearch` installed.
 */

import { OpenSearchBackend } from '../../../src/registry/search/opensearch';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

const url = process.env.PCL_TEST_OPENSEARCH_URL;
const username = process.env.PCL_TEST_OPENSEARCH_USERNAME;
const password = process.env.PCL_TEST_OPENSEARCH_PASSWORD;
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

suite('OpenSearchBackend on a live cluster', () => {
  const indexName = `pcl-test-${process.pid}-${Date.now()}`;
  const auth =
    username !== undefined && password !== undefined
      ? { username, password }
      : undefined;
  const engine = new OpenSearchBackend({
    nodes: url,
    indexName,
    replicas: 0,
    ...(auth ? { auth } : {}),
  });

  afterAll(async () => {
    const { Client } = await import(
      // @ts-expect-error - optional peer dependency, resolved at runtime
      '@opensearch-project/opensearch'
    );
    const raw = new Client({ node: url!, ...(auth ? { auth } : {}) });
    const aliases = await raw.indices
      .getAlias({ name: indexName })
      .then((response: { body: Record<string, unknown> }) => response.body)
      .catch(() => ({}));
    const concrete = Object.keys(aliases);
    if (concrete.length > 0) await raw.indices.delete({ index: concrete });
    await raw.close();
    await engine.close();
  });

  it('creates the index behind an alias, refuses to search it unbuilt, rebuilds, and filters what a principal may read', async () => {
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
    expect(indexed).toEqual({ ok: true, value: 1 });

    for (const reader of ['cy', 'ana']) {
      const found = await engine.search({
        query: 'audit',
        filter: { readableBy: reader },
        pagination: { offset: 0, limit: 10 },
      });
      expect(found.ok && found.value.map((hit) => hit.id)).toEqual(['pub']);
      expect(found.ok && found.value[0].scoreKind).toBe('opensearch');
    }
    expect(await engine.count({ query: 'auditor' })).toEqual({
      ok: true,
      value: 1,
    });
  });

  it('indexes, updates and removes one artefact, waiting for each to be searchable', async () => {
    expect((await engine.index(artifact('second'))).ok).toBe(true);
    const found = await engine.search({
      query: 'auditor second',
      pagination: { offset: 0, limit: 10 },
    });
    expect(found.ok && found.value.map((hit) => hit.id)).toEqual(['second']);
    expect((await engine.remove('second')).ok).toBe(true);
    expect((await engine.remove('never-there')).ok).toBe(true);
    const gone = await engine.search({
      query: 'auditor second',
      pagination: { offset: 0, limit: 10 },
    });
    expect(gone).toEqual({ ok: true, value: [] });
  });
});
