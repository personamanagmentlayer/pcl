/**
 * MeilisearchBackend against a real server, when PCL_TEST_MEILISEARCH_URL
 * names one (e.g. http://localhost:7700, with PCL_TEST_MEILISEARCH_API_KEY
 * when it has a master key). Skipped otherwise: nothing in the default suite
 * reaches a server. Needs `meilisearch` installed.
 */

import { MeilisearchBackend } from '../../../src/registry/search/meilisearch';
import { ArtifactType, type Artifact } from '../../../src/registry/interfaces';

const url = process.env.PCL_TEST_MEILISEARCH_URL;
const apiKey = process.env.PCL_TEST_MEILISEARCH_API_KEY;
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

suite('MeilisearchBackend on a live server', () => {
  const indexName = `pcl-test-${process.pid}-${Date.now()}`;
  const engine = new MeilisearchBackend({
    host: url,
    indexName,
    ...(apiKey !== undefined ? { apiKey } : {}),
  });

  afterAll(async () => {
    const { Meilisearch } = await import(
      // @ts-expect-error - optional peer dependency, resolved at runtime
      'meilisearch'
    );
    const raw = new Meilisearch({
      host: url!,
      ...(apiKey !== undefined ? { apiKey } : {}),
    });
    for (const uid of [indexName, `${indexName}__pcl_state`]) {
      await raw.deleteIndex(uid).catch(() => undefined);
    }
    await engine.close();
  });

  it('creates the index and its state, refuses to search it unbuilt, rebuilds by swap, and filters what a principal may read', async () => {
    expect((await engine.initialize()).ok).toBe(true);
    const unbuilt = await engine.search({
      query: 'auditor',
      pagination: { offset: 0, limit: 10 },
    });
    expect(!unbuilt.ok && unbuilt.error.code).toBe('SEARCH_INDEX_NOT_BUILT');

    const indexed = await engine.rebuild([
      artifact('pub'),
      artifact('org/odd id'),
      artifact('draft', { published: false }),
      artifact('gone', { deleted: true }),
    ]);
    expect(indexed).toEqual({ ok: true, value: 2 });

    for (const reader of ['cy', 'ana']) {
      const found = await engine.search({
        query: 'audit',
        filter: { readableBy: reader },
        pagination: { offset: 0, limit: 10 },
      });
      expect(found.ok && found.value.map((hit) => hit.id)).toEqual([
        'org/odd id',
        'pub',
      ]);
      expect(found.ok && found.value[0].scoreKind).toBe('meilisearch');
    }
    expect(await engine.count({ query: 'auditor' })).toEqual({
      ok: true,
      value: 2,
    });
  });

  it('matches exactly without fuzzy, and refuses fuzzy', async () => {
    const typo = await engine.search({
      query: 'audtor',
      pagination: { offset: 0, limit: 10 },
    });
    expect(typo).toEqual({ ok: true, value: [] });
    const fuzzy = await engine.search({
      query: 'audtor',
      fuzzy: true,
      pagination: { offset: 0, limit: 10 },
    });
    expect(!fuzzy.ok && fuzzy.error.code).toBe('VALIDATION_ERROR');
  });

  it('indexes and removes one artefact, waiting for each task', async () => {
    expect((await engine.index(artifact('second'))).ok).toBe(true);
    const found = await engine.search({
      query: 'auditor second',
      pagination: { offset: 0, limit: 10 },
    });
    expect(found.ok && found.value.map((hit) => hit.id)).toEqual(['second']);
    expect((await engine.remove('second')).ok).toBe(true);
    expect((await engine.remove('never-there')).ok).toBe(true);
  });

  it('marks the index stale, after which search refuses', async () => {
    expect((await engine.markStale()).ok).toBe(true);
    const searched = await engine.search({
      query: 'auditor',
      pagination: { offset: 0, limit: 10 },
    });
    expect(!searched.ok && searched.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });
});
