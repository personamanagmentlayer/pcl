/**
 * Search service over the registry's full-text search (ADR-056, ADR-074).
 *
 * The HTTP search states a filter and maps the answer; the ranking, the
 * highlights, the count and the refusals are `RegistryManager.search` and
 * `searchCount`. These cases run on a memory registry (BM25), the engine the
 * HTTP suites serve; the other engines are the registry suites' to prove.
 */

import { APIException } from '../../../src/http/middleware/error-handler';
import type { CreateArtifactInput } from '../../../src/http/schemas/artifact.schema';
import {
  SearchQuerySchema,
  type SearchQuery,
} from '../../../src/http/schemas/search.schema';
import { createArtifactService } from '../../../src/http/services/artifact.service';
import { createSearchService } from '../../../src/http/services/search.service';
import { RegistryManager } from '../../../src/registry/manager';
import { memoryStore, type MemoryStore } from '../helpers/registry';

const OWNER = 'user_search_owner';

let store: MemoryStore;
let artifacts: ReturnType<typeof createArtifactService>;
let search: ReturnType<typeof createSearchService>;
let counter = 0;

function query(params: Record<string, string>): SearchQuery {
  return SearchQuerySchema.parse(params);
}

async function create(
  overrides: Partial<CreateArtifactInput['metadata']> & {
    published?: boolean;
    type?: CreateArtifactInput['type'];
  } = {}
): Promise<string> {
  counter += 1;
  const { published = true, type = 'persona', ...metadata } = overrides;
  const created = await artifacts.createArtifact(
    {
      type,
      metadata: {
        name: `Plain Artifact ${counter}`,
        slug: `plain-artifact-${counter}`,
        description: 'An artifact with nothing remarkable in it',
        version: '1.0.0',
        tags: [],
        ...metadata,
      },
      source: `persona Plain${counter} { name: "p" }`,
      published,
    },
    OWNER,
    'owner'
  );
  return created.id;
}

beforeEach(async () => {
  store = await memoryStore();
  artifacts = createArtifactService(store.registry);
  search = createSearchService(artifacts);
});

describe('searchArtifacts: the registry ranks, the service maps', () => {
  it('finds by name, description, tag and keyword, the name ranked first', async () => {
    const byName = await create({ name: 'Quokka Expert' });
    const byDescription = await create({
      description: 'Knows a great deal about the quokka',
    });
    const byTag = await create({ tags: ['quokka'] });
    const byKeyword = await create({ keywords: ['quokka'] });
    await create({ name: 'Unrelated' });

    const found = await search.searchArtifacts(query({ q: 'quokka' }));

    expect(new Set(found.results.map((r) => r.artifact.id))).toEqual(
      new Set([byName, byDescription, byTag, byKeyword])
    );
    expect(found.results[0].artifact.id).toBe(byName);
    expect(found.total).toBe(4);
  });

  it('scores in ]0, 1], the best result at 1, and names the engine', async () => {
    await create({ name: 'Wombat Wombat' });
    await create({ description: 'Mentions a wombat once in passing' });

    const found = await search.searchArtifacts(query({ q: 'wombat' }));

    expect(found.results[0].score).toBe(1);
    for (const result of found.results) {
      expect(result.score).toBeGreaterThan(0);
      expect(result.score).toBeLessThanOrEqual(1);
      expect(result.scoreKind).toBe('bm25');
    }
  });

  it('highlights matches in <mark>, HTML-escaped, and omits them when asked', async () => {
    await create({
      name: 'Escaped Numbat',
      description: 'A numbat <img src=x onerror=alert(1)> in the description',
    });

    const highlighted = await search.searchArtifacts(query({ q: 'numbat' }));
    const plain = await search.searchArtifacts(
      query({ q: 'numbat', highlight: 'false' })
    );

    const description = highlighted.results[0].highlights?.description?.[0];
    expect(description).toContain('<mark>numbat</mark>');
    expect(description).toContain('&lt;img');
    expect(description).not.toContain('<img');
    expect(plain.results[0].highlights).toBeUndefined();
  });

  it('filters by type', async () => {
    const skill = await create({ name: 'Bilby Skill', type: 'skill' });
    await create({ name: 'Bilby Persona', type: 'persona' });

    const found = await search.searchArtifacts(
      query({ q: 'bilby', type: 'skill' })
    );

    expect(found.results.map((r) => r.artifact.id)).toEqual([skill]);
    expect(found.total).toBe(1);
  });

  it('pages, and counts every match whatever the page', async () => {
    for (let i = 0; i < 5; i++) await create({ tags: ['dingo'] });

    const first = await search.searchArtifacts(
      query({ q: 'dingo', limit: '2', offset: '0' })
    );
    const last = await search.searchArtifacts(
      query({ q: 'dingo', limit: '2', offset: '4' })
    );

    expect(first.results).toHaveLength(2);
    expect(first.total).toBe(5);
    expect(first.pagination.hasMore).toBe(true);
    expect(last.results).toHaveLength(1);
    expect(last.pagination.hasMore).toBe(false);
  });

  it('leaves a yanked head out unless includeYanked=true (ADR-065)', async () => {
    const id = await create({ name: 'Yanked Echidna' });
    const yanked = await store.admin.yank(id, '1.0.0', 'test');
    if (!yanked.ok) throw new Error(yanked.error.message);

    const hidden = await search.searchArtifacts(query({ q: 'echidna' }));
    const shown = await search.searchArtifacts(
      query({ q: 'echidna', includeYanked: 'true' })
    );

    expect(hidden.total).toBe(0);
    expect(shown.results.map((r) => r.artifact.id)).toEqual([id]);
  });

  it('matches within one edit when fuzzy=true, and only then', async () => {
    await create({ name: 'Platypus Expert' });

    const exact = await search.searchArtifacts(query({ q: 'platipus' }));
    const fuzzy = await search.searchArtifacts(
      query({ q: 'platipus', fuzzy: 'true' })
    );

    expect(exact.total).toBe(0);
    expect(fuzzy.total).toBe(1);
  });
});

describe('the corpus is published artifacts only (ADR-056)', () => {
  it('never returns or counts a draft, and finds it once published', async () => {
    const draft = await create({ name: 'Zqxsecret Draft', published: false });

    const before = await search.searchArtifacts(query({ q: 'zqxsecret' }));
    expect(before.results).toEqual([]);
    expect(before.total).toBe(0);

    await artifacts.updateArtifact(draft, { published: true }, OWNER);
    const after = await search.searchArtifacts(query({ q: 'zqxsecret' }));
    expect(after.results.map((r) => r.artifact.id)).toEqual([draft]);
  });

  it('leaves the scores of public results unchanged when a draft holds the same rare term', async () => {
    await create({ name: 'Rarewordium Public' });
    await create({ description: 'Mentions rarewordium in passing' });
    const scores = async () =>
      (await search.searchArtifacts(query({ q: 'rarewordium' }))).results.map(
        (r) => [r.artifact.id, r.score]
      );

    const before = await scores();
    await create({
      name: 'Rarewordium Rarewordium Draft',
      tags: ['rarewordium'],
      published: false,
    });
    const after = await scores();

    expect(after).toEqual(before);
  });

  it('forgets a purged artifact', async () => {
    const id = await create({ name: 'Purged Quoll' });
    await artifacts.deleteArtifact(id, OWNER);

    expect((await search.searchArtifacts(query({ q: 'quoll' }))).total).toBe(0);
  });

  it('refuses an answer carrying an unpublished artifact rather than sending it', async () => {
    const draft = await create({ name: 'Leaked Draft', published: false });
    const stored = await store.admin.read(draft);
    if (!stored.ok || stored.value === null) throw new Error('no draft');
    const leaky = vi
      .spyOn(RegistryManager.prototype, 'search')
      .mockResolvedValue({
        ok: true,
        value: [
          { id: draft, artifact: stored.value, score: 1, scoreKind: 'bm25' },
        ],
      });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        search.searchArtifacts(query({ q: 'leaked' }))
      ).rejects.toMatchObject({ statusCode: 500, code: 'REGISTRY_ERROR' });
    } finally {
      leaky.mockRestore();
      errors.mockRestore();
    }
  });
});

describe('refusals', () => {
  it.each([
    ['no word at all', '!!! ???'],
    [
      'more than sixteen words',
      Array.from({ length: 17 }, (_, i) => `w${i}`).join(' '),
    ],
  ])(
    'answers 400 VALIDATION_ERROR for %s, with the registry message',
    async (_label, q) => {
      await expect(search.searchArtifacts(query({ q }))).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
    }
  );

  it('answers 503 SEARCH_INDEX_NOT_BUILT with a fixed message', async () => {
    const notBuilt = vi
      .spyOn(RegistryManager.prototype, 'search')
      .mockResolvedValue({
        ok: false,
        error: {
          code: 'SEARCH_INDEX_NOT_BUILT',
          message: 'index pcl-artifacts-v3 on es.internal:9200 was never built',
        },
      });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const refused = await search
        .searchArtifacts(query({ q: 'anything' }))
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(APIException);
      expect(refused).toMatchObject({
        statusCode: 503,
        code: 'SEARCH_INDEX_NOT_BUILT',
      });
      expect((refused as APIException).message).not.toContain('es.internal');
    } finally {
      notBuilt.mockRestore();
      errors.mockRestore();
    }
  });
});

describe('SearchQuerySchema', () => {
  it.each([
    ['published', 'false'],
    ['readableBy', 'user_x'],
    ['sort', 'name'],
  ])('refuses the parameter %s rather than ignoring it', (name, value) => {
    expect(SearchQuerySchema.safeParse({ q: 'x', [name]: value }).success).toBe(
      false
    );
  });

  it.each([
    ['fuzzy', 'yes'],
    ['highlight', 'flase'],
    ['limit', '20abc'],
    ['offset', '1.5'],
    ['includeYanked', 'TRUE'],
  ])('refuses %s=%s rather than reading it loosely', (name, value) => {
    expect(SearchQuerySchema.safeParse({ q: 'x', [name]: value }).success).toBe(
      false
    );
  });

  it('bounds the query by the registry limit', () => {
    expect(SearchQuerySchema.safeParse({ q: 'a'.repeat(256) }).success).toBe(
      true
    );
    expect(SearchQuerySchema.safeParse({ q: 'a'.repeat(257) }).success).toBe(
      false
    );
  });
});

describe('getSearchSuggestions', () => {
  it('suggests names, tags and keywords of published artifacts containing the prefix', async () => {
    await create({
      name: 'Kookaburra Expert',
      tags: ['kookaburra-tag'],
      keywords: ['kookaburra-keyword'],
    });
    await create({ name: 'Kookaburra Draft', published: false });

    const suggested = await search.getSearchSuggestions('kookab');

    expect(suggested.suggestions).toEqual(
      expect.arrayContaining([
        'Kookaburra Expert',
        'kookaburra-tag',
        'kookaburra-keyword',
      ])
    );
    expect(suggested.suggestions).not.toContain('Kookaburra Draft');
  });

  it('suggests at most ten entries', async () => {
    for (let i = 0; i < 12; i++) await create({ name: `Galah Number ${i}` });

    expect(
      (await search.getSearchSuggestions('galah')).suggestions
    ).toHaveLength(10);
  });
});
