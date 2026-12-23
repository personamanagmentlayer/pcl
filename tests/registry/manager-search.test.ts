/**
 * RegistryManager.search and searchCount (ADR-074), with the conditions of
 * the security review of 2026-12-19.
 *
 * Before: without a search engine the manager kept every artefact containing
 * the query as a substring and scored each 1.0 — drafts included for whoever
 * could read them — and nothing could count matches.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import type {
  Artifact,
  ISearchEngine,
  Principal,
  SearchCriteria,
  SearchResult,
} from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import type { Result } from '../../src/types';
import { Err, Ok } from '../../src/types';

const ADMIN: Principal = { id: 'ops:root', admin: true };
const ADA: Principal = { id: 'user:ada' };
const EVE: Principal = { id: 'user:eve' };

function draft(
  name: string,
  metadata: Partial<Artifact['metadata']> = {}
): Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [], ...metadata },
    source: `persona P {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

/** An engine double: answers with `results`, fails index or remove on demand. */
class Engine implements ISearchEngine {
  results: SearchResult[] = [];
  failIndex = false;
  failRemove = false;
  stale = 0;
  removed: string[] = [];
  private refuse(): Result<never> {
    return Err({ code: 'REGISTRY_ERROR', message: 'cluster unreachable' });
  }
  /** Like Elasticsearch: a non-searchable artefact is removed, not indexed. */
  async index(a: Artifact): Promise<Result<void>> {
    if (!a.published || a.deleted) return this.remove(a.id);
    return this.failIndex ? this.refuse() : Ok(undefined);
  }
  async update(a: Artifact): Promise<Result<void>> {
    return this.index(a);
  }
  async indexBulk(a: Artifact[]): Promise<Result<number>> {
    return Ok(a.length);
  }
  async remove(id: string): Promise<Result<void>> {
    if (this.failRemove) return this.refuse();
    this.removed.push(id);
    return Ok(undefined);
  }
  async search(_: SearchCriteria): Promise<Result<SearchResult[]>> {
    return Ok(this.results);
  }
  async count(): Promise<Result<number>> {
    return Ok(this.results.length);
  }
  async clear(): Promise<Result<void>> {
    return Ok(undefined);
  }
  async rebuild(a: readonly Artifact[]): Promise<Result<number>> {
    return Ok(a.length);
  }
  async markStale(): Promise<Result<void>> {
    this.stale++;
    return this.failRemove ? this.refuse() : Ok(undefined);
  }
}

let backend: MemoryBackend;

beforeEach(async () => {
  backend = new MemoryBackend();
  await backend.connect();
});

async function published(
  manager: RegistryManager,
  name: string,
  metadata: Partial<Artifact['metadata']> = {}
): Promise<Artifact> {
  const created = await manager.create({
    ...draft(name, metadata),
    published: true,
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.value;
}

describe('native search (no engine configured)', () => {
  it('ranks, scores relative to the best of the page, and never scores everything 1.0', async () => {
    const manager = new RegistryManager({ backend, principal: ADMIN });
    await published(manager, 'Data Analyst', { description: 'reads data' });
    await published(manager, 'Report Writer', {
      description: 'for the analyst',
    });
    await published(manager, 'Gardener');

    const found = await manager.search({ query: 'analyst' });
    if (!found.ok) throw new Error(found.error.message);
    expect(found.value.map((r) => r.artifact!.metadata.name)).toEqual([
      'Data Analyst',
      'Report Writer',
    ]);
    expect(found.value[0]!.score).toBe(1);
    expect(found.value[1]!.score).toBeGreaterThan(0);
    expect(found.value[1]!.score).toBeLessThan(1);
    expect(found.value.every((r) => r.scoreKind === 'bm25')).toBe(true);
  });

  it('counts the matches whatever the page, with the same criteria', async () => {
    const manager = new RegistryManager({ backend, principal: ADMIN });
    for (const n of ['One', 'Two', 'Three']) {
      await published(manager, `Agent ${n}`);
    }
    await manager.create(draft('Agent Draft'));
    const page = await manager.search({
      query: 'agent',
      pagination: { offset: 0, limit: 1 },
    });
    expect(page.ok && page.value).toHaveLength(1);
    const total = await manager.searchCount({
      query: 'agent',
      pagination: { offset: 0, limit: 1 },
    });
    expect(total).toEqual({ ok: true, value: 3 });
  });

  it('refuses to search drafts or deleted artefacts, even for an administrator', async () => {
    const manager = new RegistryManager({ backend, principal: ADMIN });
    for (const filter of [{ published: false }, { deleted: true }]) {
      const refused = await manager.search({ query: 'x', filter });
      expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
      const counted = await manager.searchCount({ query: 'x', filter });
      expect(!counted.ok && counted.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('gives the owner of a draft nothing for its unique word: no hit, no count, no snippet', async () => {
    const asAda = new RegistryManager({ backend, principal: ADA });
    await asAda.create(draft('Secret', { description: 'zyxquux plan' }));
    const found = await asAda.search({ query: 'zyxquux', highlight: true });
    expect(found).toEqual({ ok: true, value: [] });
    expect(await asAda.searchCount({ query: 'zyxquux' })).toEqual({
      ok: true,
      value: 0,
    });
  });

  it('leaves public scores byte for byte unchanged when a draft with a rare word comes and goes', async () => {
    const asAda = new RegistryManager({ backend, principal: ADA });
    await published(asAda, 'Quasar Analyst', { description: 'quasar data' });
    await published(asAda, 'Plain Analyst', {
      description: 'data quasar data',
    });
    const before = await asAda.search({ query: 'quasar' });

    const secret = await asAda.create(
      draft('Hidden', { description: 'quasar quasar quasar quasar' })
    );
    if (!secret.ok) throw new Error(secret.error.message);
    const during = await asAda.search({ query: 'quasar' });
    await asAda.purge(secret.value.id);
    const after = await asAda.search({ query: 'quasar' });

    expect(during).toEqual(before);
    expect(after).toEqual(before);
  });

  it('highlights from the stored text, escaped', async () => {
    const manager = new RegistryManager({ backend, principal: ADMIN });
    await published(manager, 'Analyst', {
      description: '<script>analyst</script>',
    });
    const found = await manager.search({ query: 'analyst', highlight: true });
    if (!found.ok) throw new Error(found.error.message);
    expect(found.value[0]!.highlights).toEqual({
      name: ['<mark>Analyst</mark>'],
      description: ['&lt;script&gt;<mark>analyst</mark>&lt;/script&gt;'],
    });
  });

  it('refuses a query with no word before any engine runs', async () => {
    const manager = new RegistryManager({ backend, principal: ADMIN });
    const refused = await manager.search({ query: '--- !!' });
    expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('with a search engine', () => {
  it('answers with the stored artefact, recomputed highlights, and drops what is no longer searchable', async () => {
    const engine = new Engine();
    const manager = new RegistryManager({
      backend,
      principal: ADMIN,
      searchEngine: engine,
    });
    const live = await published(manager, 'Auditor');
    const unpublished = await published(manager, 'Auditor Two');
    await backend.update(unpublished.id, { published: false });
    engine.results = [
      { id: live.id, score: 4, highlights: { name: ['<b>stale</b>'] } },
      { id: unpublished.id, score: 8 },
      { id: 'never-stored', score: 9 },
    ];

    const found = await manager.search({ query: 'auditor', highlight: true });
    if (!found.ok) throw new Error(found.error.message);
    expect(found.value.map((r) => r.id)).toEqual([live.id]);
    expect(found.value[0]!.score).toBe(1);
    expect(found.value[0]!.artifact!.metadata.name).toBe('Auditor');
    expect(found.value[0]!.highlights).toEqual({
      name: ['<mark>Auditor</mark>'],
    });
  });

  it('a removal the cluster refused stops every registry on the backend from searching, without naming anything', async () => {
    const engine = new Engine();
    const asAda = new RegistryManager({
      backend,
      principal: ADA,
      searchEngine: engine,
    });
    const artifact = await published(asAda, 'Auditor');
    engine.failRemove = true;

    const unpublished = await asAda.update(artifact.id, { published: false });
    expect(unpublished.ok).toBe(false);
    if (!unpublished.ok) {
      expect(unpublished.error.details).toMatchObject({
        committed: true,
        searchIndex: 'search_index_stale',
      });
    }

    // Another process: a second manager over the same store.
    const second = new RegistryManager({
      backend,
      principal: { id: 'anonymous' },
      searchEngine: new Engine(),
    });
    for (const result of [
      await second.search({ query: 'auditor' }),
      await second.searchCount({ query: 'auditor' }),
    ]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
      expect(result.error.message).not.toContain(artifact.id);
      expect(result.error.message).not.toContain('remove_failed');
    }
    expect(engine.stale).toBeGreaterThan(0);
  });

  it('an artefact the cluster rejects at publication is only missing: search stays up for everyone', async () => {
    const engine = new Engine();
    const manager = new RegistryManager({
      backend,
      principal: ADMIN,
      searchEngine: engine,
    });
    const other = await published(manager, 'Other');
    engine.failIndex = true;
    engine.removed = [];

    const crafted = await manager.create({
      ...draft('Crafted'),
      published: true,
    });
    expect(crafted.ok).toBe(false);
    if (crafted.ok) return;
    expect(crafted.error.details).toMatchObject({
      committed: true,
      searchIndex: 'search_index_missing',
    });
    const craftedId = (crafted.error.details as { artifactId: string })
      .artifactId;
    // "Missing" is only true if the engine really dropped whatever copy it
    // may hold; claiming it without the removal would serve a stale copy.
    expect(engine.removed).toEqual([craftedId]);
    engine.failIndex = false;
    engine.results = [{ id: other.id, score: 1 }];
    const found = await manager.search({ query: 'other' });
    expect(found.ok && found.value.map((r) => r.id)).toEqual([other.id]);

    const missing = await backend.readRegistryState('search_index_missing');
    if (!missing.ok || missing.value === null)
      throw new Error('missing not recorded');
    expect(JSON.parse(missing.value.value).artifactIds).toEqual([craftedId]);
  });

  it('an index failure whose removal also fails is stale', async () => {
    const engine = new Engine();
    const manager = new RegistryManager({
      backend,
      principal: ADMIN,
      searchEngine: engine,
    });
    const artifact = await published(manager, 'Auditor');
    engine.failIndex = true;
    engine.failRemove = true;
    const changed = await manager.update(artifact.id, {
      source: 'persona Q {}',
      metadata: { version: '1.1.0' },
    });
    expect(!changed.ok && changed.error.details?.searchIndex).toBe(
      'search_index_stale'
    );
    const refused = await manager.search({ query: 'auditor' });
    expect(!refused.ok && refused.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });

  it('refuses to search when the state cannot be read or does not validate', async () => {
    const engine = new Engine();
    const manager = new RegistryManager({
      backend,
      principal: ADMIN,
      searchEngine: engine,
    });
    await backend.writeRegistryState(
      'search_index_stale',
      '{"since":"never"}',
      null
    );
    const invalid = await manager.search({ query: 'x' });
    expect(!invalid.ok && invalid.error.code).toBe('SEARCH_INDEX_NOT_BUILT');

    const unreadable = new RegistryManager({
      backend: Object.assign(Object.create(backend), {
        readRegistryState: async () =>
          Err({ code: 'CONNECTION_ERROR', message: 'down' }),
      }),
      principal: ADMIN,
      searchEngine: engine,
    });
    const refused = await unreadable.searchCount({ query: 'x' });
    expect(!refused.ok && refused.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });

  it('when even the backend cannot record it, this process refuses and says others are not protected', async () => {
    const engine = new Engine();
    const failingState = Object.assign(Object.create(backend), {
      writeRegistryState: async () =>
        Err({ code: 'CONNECTION_ERROR', message: 'down' }),
    }) as MemoryBackend;
    const manager = new RegistryManager({
      backend: failingState,
      principal: ADMIN,
      searchEngine: engine,
    });
    const artifact = await published(manager, 'Auditor');
    engine.failRemove = true;
    const deleted = await manager.delete(artifact.id);
    expect(deleted.ok).toBe(false);
    if (!deleted.ok)
      expect(deleted.error.message).toContain(
        'other processes are not protected'
      );
    const refused = await manager.search({ query: 'auditor' });
    expect(!refused.ok && refused.error.code).toBe('SEARCH_INDEX_NOT_BUILT');
  });
});
