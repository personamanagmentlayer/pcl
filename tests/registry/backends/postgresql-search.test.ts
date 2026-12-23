/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PostgreSQL backend: full-text search and registry state (ADR-074 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Against a mock pool: what is checked is the SQL text, the bound parameters,
 * the statement order inside transactions and the row mapping. None of it has
 * run against a PostgreSQL server — `pg` is not installed on the development
 * host and no server is reachable — so neither migration 015/016 nor the
 * ranking itself (`ts_rank_cd`, `to_tsquery`, `pg_trgm`) is verified here.
 */

import { vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { ArtifactType } from '../../../src/registry/interfaces';

const mockQuery = vi.fn();
const mockRelease = vi.fn();

const mockPool = {
  query: mockQuery,
  connect: vi.fn(() =>
    Promise.resolve({ query: mockQuery, release: mockRelease })
  ),
  end: vi.fn(),
};

vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return mockPool;
  }),
}));

const ID = '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    type: ArtifactType.PERSONA,
    name: 'Auditor',
    slug: 'auditor',
    description: 'Reviews code',
    version: '1.0.0',
    author: null,
    author_email: null,
    organization: null,
    license: null,
    repository: null,
    homepage: null,
    custom: {},
    source: 'persona Auditor {}',
    downloads: 0,
    stars: 0,
    views: 0,
    last_accessed: null,
    created_at: new Date('2026-12-19T00:00:00Z'),
    updated_at: new Date('2026-12-19T00:00:00Z'),
    published: true,
    deleted: false,
    tags: null,
    skills: null,
    keywords: null,
    access_owner: null,
    editors: null,
    viewers: null,
    ...overrides,
  };
}

const squash = (sql: unknown): string =>
  String(sql).replace(/\s+/g, ' ').trim();

const calls = (fragment: string) =>
  mockQuery.mock.calls.filter(([sql]) => String(sql).includes(fragment));

/** Routes each statement to an answer; unlisted ones answer no rows. */
let route: (sql: string, params: unknown[]) => unknown = () => undefined;

const CORPUS = { published: true, deleted: false };

describe('PostgreSQLBackend full-text search (ADR-074)', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    mockQuery.mockReset();
    vi.clearAllMocks();
    route = () => undefined;
    mockQuery.mockImplementation(
      async (sql: string, params: unknown[] = []) => {
        if (sql.includes('pcl_schema_version')) {
          return { rows: [{ version: 19 }], rowCount: 1 };
        }
        const answered = route(sql, params);
        return answered ?? { rows: [], rowCount: 0 };
      }
    );
    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'registry',
      user: 'registry',
      password: 'unused',
    });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    mockQuery.mockClear();
  });

  afterEach(async () => {
    await backend.disconnect();
  });

  describe('search', () => {
    it('builds one tsquery from bound words, the last as a prefix, and ranks with ts_rank_cd', async () => {
      route = (sql) =>
        sql.includes('search_score')
          ? { rows: [{ ...row(), search_score: '0.42' }], rowCount: 1 }
          : undefined;

      const result = await backend.search({
        query: 'Security aud',
        filter: CORPUS,
        pagination: { offset: 20, limit: 10 },
      });

      if (!result.ok) throw new Error(result.error.message);
      expect(result.value).toHaveLength(1);
      expect(result.value[0]).toMatchObject({
        id: ID,
        score: 0.42,
        scoreKind: 'ts_rank_cd',
      });
      expect(result.value[0]!.artifact!.metadata.name).toBe('Auditor');

      const [sql, params] = calls('search_score')[0]!;
      const text = squash(sql);
      // Filters first, bound; then the tsquery; then the page.
      expect(params).toEqual([true, false, 'security & aud:*', 10, 20]);
      expect(text).toContain(
        "ts_rank_cd('{0.1,0.2,0.3,1}', ts_filter(a.search_document, '{a,b,c}'), to_tsquery('simple', $3)) AS search_score"
      );
      expect(text).toContain(
        "WHERE a.published = $1 AND a.deleted = $2 AND a.search_document IS NOT NULL AND a.deleted = FALSE AND (a.search_document @@ to_tsquery('simple', $3) AND ts_filter(a.search_document, '{a,b,c}') @@ to_tsquery('simple', $3))"
      );
      expect(text).toMatch(
        /GROUP BY a\.id ORDER BY search_score DESC, a\.id ASC LIMIT \$4 OFFSET \$5$/
      );
    });

    it('applies readableBy and every filter in the query, before LIMIT', async () => {
      await backend.search({
        query: 'auditor',
        filter: {
          ...CORPUS,
          type: ArtifactType.SKILL,
          tags: ['review'],
          readableBy: 'ana',
          yanked: false,
        },
        pagination: { offset: 0, limit: 5 },
      });
      const [sql, params] = calls('search_score')[0]!;
      const text = squash(sql);
      const limit = text.indexOf('LIMIT');
      for (const fragment of [
        'a.type::text = ANY($1::text[])',
        'ft.tag = ANY($2::text[])',
        'a.access_owner = $5',
        'fv.yanked = TRUE',
        'a.search_document @@',
      ]) {
        const at = text.indexOf(fragment);
        expect(at, fragment).toBeGreaterThan(-1);
        expect(at, fragment).toBeLessThan(limit);
      }
      expect(params).toEqual([
        ['skill'],
        ['review'],
        true,
        false,
        'ana',
        'auditor:*',
        5,
        0,
      ]);
    });

    it('orders by sort first, then score, then id', async () => {
      await backend.search({
        query: 'x',
        filter: CORPUS,
        sort: { field: 'downloads', order: 'desc' },
        pagination: { offset: 0, limit: 5 },
      });
      expect(squash(calls('search_score')[0]![0])).toContain(
        'ORDER BY a.downloads DESC, search_score DESC, a.id ASC'
      );
    });

    it('uses the stored vector whole when every field is asked for', async () => {
      await backend.search({
        query: 'x',
        filter: CORPUS,
        fields: ['name', 'description', 'tags', 'skills', 'keywords', 'source'],
        pagination: { offset: 0, limit: 5 },
      });
      expect(squash(calls('search_score')[0]![0])).toContain(
        "AND a.search_document @@ to_tsquery('simple', $3))"
      );
    });

    it('filters the stored vector by weight when the fields are whole weights', async () => {
      await backend.search({
        query: 'x',
        filter: CORPUS,
        fields: ['name', 'source'],
        pagination: { offset: 0, limit: 5 },
      });
      expect(squash(calls('search_score')[0]![0])).toContain(
        "ts_filter(a.search_document, '{a,d}') @@ to_tsquery('simple', $3)"
      );
    });

    it('rebuilds the vector from the row when a weight is only partly asked for', async () => {
      await backend.search({
        query: 'x',
        filter: CORPUS,
        fields: ['tags'],
        pagination: { offset: 0, limit: 5 },
      });
      const text = squash(calls('search_score')[0]![0]);
      expect(text).toContain(
        "(setweight(to_tsvector('simple', COALESCE((SELECT string_agg(vt.tag, ' ') FROM tags vt WHERE vt.artifact_id = a.id), '')), 'C')) @@ to_tsquery('simple', $3)"
      );
      // The index still narrows the rows first.
      expect(text).toContain("a.search_document @@ to_tsquery('simple', $3)");
    });

    it.each([
      'NEAR(a b)',
      'name:secret',
      '"quoted"',
      'star*',
      '-minus',
      'a OR b',
      '$where',
      "x' ; DROP TABLE artifacts; --",
    ])(
      'sends %j only as bound words, never as SQL or query syntax',
      async (query) => {
        await backend.search({
          query,
          filter: CORPUS,
          pagination: { offset: 0, limit: 5 },
        });
        const [sql, params] = calls('search_score')[0]!;
        const text = String(sql);
        expect(text).not.toContain('DROP');
        expect(text).not.toContain('NEAR');
        expect(text).not.toContain('secret');
        const tsquery = (params as unknown[])[2] as string;
        expect(tsquery).toMatch(
          /^[\p{L}\p{N}]+(:\*)?( & [\p{L}\p{N}]+(:\*)?)*$/u
        );
      }
    );

    it('refuses a query with no word, before any SQL', async () => {
      const result = await backend.search({
        query: '  !!! ',
        filter: CORPUS,
        pagination: { offset: 0, limit: 5 },
      });
      expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('refuses a custom filter, as find does', async () => {
      const result = await backend.search({
        query: 'x',
        filter: { ...CORPUS, custom: { tier: 'gold' } },
      });
      expect(!result.ok && result.error.code).toBe('NOT_IMPLEMENTED');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('adds trigram typo tolerance on name and description with fuzzy', async () => {
      await backend.search({
        query: 'audtor revew',
        filter: CORPUS,
        fuzzy: true,
        pagination: { offset: 0, limit: 5 },
      });
      const [sql, params] = calls('search_score')[0]!;
      const text = squash(sql);
      expect(text).toContain(
        '((a.name % $4 OR a.description % $4) AND (a.name % $5 OR a.description % $5))'
      );
      expect(text).toContain(
        "GREATEST(similarity(COALESCE(a.name, ''), $6), similarity(COALESCE(a.description, ''), $6))"
      );
      expect(params).toEqual([
        true,
        false,
        'audtor & revew:*',
        'audtor',
        'revew',
        'audtor revew',
        5,
        0,
      ]);
    });

    it('refuses fuzzy on fields that have no trigram index', async () => {
      const result = await backend.search({
        query: 'x',
        filter: CORPUS,
        fuzzy: true,
        fields: ['tags', 'source'],
      });
      expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('counts with the same WHERE as search, without a page', async () => {
      route = (sql) =>
        sql.startsWith('SELECT COUNT(*)')
          ? { rows: [{ n: '7' }], rowCount: 1 }
          : undefined;
      const counted = await backend.searchCount({
        query: 'auditor',
        filter: { ...CORPUS, readableBy: 'ana' },
        pagination: { offset: 0, limit: 1 },
      });
      expect(counted).toEqual({ ok: true, value: 7 });
      const [sql, params] = calls('SELECT COUNT(*)')[0]!;
      const text = squash(sql);
      expect(text).not.toContain('LIMIT');
      expect(text).toContain('a.access_owner = $3');
      expect(text).toContain("a.search_document @@ to_tsquery('simple', $4)");
      expect(params).toEqual([true, false, 'ana', 'auditor:*']);
    });

    it('reports a driver failure as REGISTRY_ERROR with its cause, never an empty page', async () => {
      const cause = new Error('connection reset');
      route = (sql) => {
        if (sql.includes('search_score')) throw cause;
        return undefined;
      };
      const result = await backend.search({
        query: 'x',
        filter: CORPUS,
        pagination: { offset: 0, limit: 5 },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
        expect(result.error.cause).toBe(cause);
      }
    });
  });

  describe('the search document follows every write, in its transaction', () => {
    const between = () => {
      const sent = mockQuery.mock.calls.map(([sql]) => squash(sql));
      return sent.slice(sent.indexOf('BEGIN'), sent.indexOf('COMMIT') + 1);
    };

    it('recomputes it after the insert and the labels of a create', async () => {
      route = (sql) =>
        sql.includes('INSERT INTO artifacts')
          ? { rows: [row()], rowCount: 1 }
          : undefined;
      const created = await backend.create({
        type: ArtifactType.PERSONA,
        metadata: { name: 'Auditor', version: '1.0.0', tags: ['review'] },
        source: 'persona Auditor {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      });
      if (!created.ok) throw new Error(created.error.message);
      const statements = between();
      expect(statements[0]).toBe('BEGIN');
      expect(statements.at(-1)).toBe('COMMIT');
      expect(statements.at(-2)).toMatch(
        /^UPDATE artifacts a SET search_document = CASE WHEN a\.published AND NOT a\.deleted THEN .* ELSE NULL END WHERE a\.id = \$1$/
      );
      expect(statements.indexOf(statements.at(-2)!)).toBeGreaterThan(
        statements.findIndex((s) => s.startsWith('INSERT INTO tags'))
      );
    });

    it('weights name A, description B, the three label tables C and source D, in the simple configuration', async () => {
      route = (sql) =>
        sql.includes('INSERT INTO artifacts')
          ? { rows: [row()], rowCount: 1 }
          : undefined;
      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: { name: 'A', version: '1.0.0', tags: [] },
        source: 'persona A {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });
      const refresh = squash(calls('SET search_document = CASE')[0]![0]);
      expect(refresh).toContain(
        "setweight(to_tsvector('simple', COALESCE(a.name, '')), 'A')"
      );
      expect(refresh).toContain(
        "setweight(to_tsvector('simple', COALESCE(a.description, '')), 'B')"
      );
      for (const table of ['tags vt', 'skills vs', 'keywords vk']) {
        expect(refresh).toContain(`FROM ${table} WHERE`);
      }
      expect(refresh).toContain(
        "setweight(to_tsvector('simple', COALESCE(a.source, '')), 'D')"
      );
      // A draft gets NULL: no document, so no index entry and no statistic.
      expect(refresh).toContain('ELSE NULL END');
    });

    it('recomputes it last in an update — publish, restore, relabel', async () => {
      route = (sql) =>
        sql.startsWith('SELECT a.*')
          ? { rows: [row({ published: false })], rowCount: 1 }
          : undefined;
      const updated = await backend.update(ID, {
        published: true,
        metadata: { tags: ['security'] },
      });
      if (!updated.ok) throw new Error(updated.error.message);
      const statements = between();
      expect(statements.at(-2)).toContain(
        'UPDATE artifacts a SET search_document = CASE'
      );
      expect(calls('SET search_document = CASE')[0]![1]).toEqual([ID]);
    });

    it('clears it in the same statement as a soft delete', async () => {
      route = (sql) =>
        sql.startsWith('UPDATE artifacts SET deleted')
          ? { rows: [], rowCount: 1 }
          : undefined;
      expect(await backend.delete(ID)).toEqual({ ok: true, value: true });
      expect(squash(calls('UPDATE artifacts SET deleted')[0]![0])).toBe(
        'UPDATE artifacts SET deleted = TRUE, search_document = NULL, updated_at = NOW() WHERE id = $1 AND deleted = FALSE'
      );
    });

    it('does not recompute it for a view counted or a star', async () => {
      route = (sql) =>
        sql.includes('RETURNING downloads')
          ? {
              rows: [{ downloads: 0, stars: 0, views: 1, last_accessed: null }],
              rowCount: 1,
            }
          : undefined;
      await backend.recordAccess(ID, 'view');
      expect(calls('search_document')).toHaveLength(0);
    });
  });

  describe('registry state (compare-and-set)', () => {
    const stored = {
      key: 'search_index_stale',
      value: '{"since":"2026-12-19T00:00:00.000Z"}',
      version: '3',
      updated_at: new Date('2026-12-19T00:00:00Z'),
    };

    it('reads an entry, the value as JSON text and the version as a number', async () => {
      route = (sql) =>
        sql.includes('FROM registry_state')
          ? { rows: [stored], rowCount: 1 }
          : undefined;
      const read = await backend.readRegistryState('search_index_stale');
      expect(read).toEqual({
        ok: true,
        value: {
          key: 'search_index_stale',
          value: stored.value,
          version: 3,
          updatedAt: stored.updated_at,
        },
      });
      const [sql, params] = calls('FROM registry_state')[0]!;
      expect(squash(sql)).toBe(
        'SELECT key, value::text AS value, version, updated_at FROM registry_state WHERE key = $1'
      );
      expect(params).toEqual(['search_index_stale']);
    });

    it('answers null for an absent entry', async () => {
      expect(await backend.readRegistryState('search_index_missing')).toEqual({
        ok: true,
        value: null,
      });
    });

    it('inserts only when absent, in one statement', async () => {
      route = (sql) =>
        sql.startsWith('INSERT INTO registry_state')
          ? { rows: [{ ...stored, version: '1' }], rowCount: 1 }
          : undefined;
      const written = await backend.writeRegistryState(
        'search_index_stale',
        stored.value,
        null
      );
      expect(written.ok && written.value?.version).toBe(1);
      const [sql, params] = calls('INSERT INTO registry_state')[0]!;
      expect(squash(sql)).toBe(
        'INSERT INTO registry_state (key, value, version, updated_at) VALUES ($1, $2::jsonb, 1, NOW()) ON CONFLICT (key) DO NOTHING RETURNING key, value::text AS value, version, updated_at'
      );
      expect(params).toEqual(['search_index_stale', stored.value]);
    });

    it('answers STATE_CONFLICT when the insert found the key taken', async () => {
      const written = await backend.writeRegistryState(
        'search_index_stale',
        stored.value,
        null
      );
      expect(!written.ok && written.error.code).toBe('STATE_CONFLICT');
    });

    it('updates only at the version read, and moves the version', async () => {
      route = (sql) =>
        sql.startsWith('UPDATE registry_state')
          ? { rows: [{ ...stored, version: '4' }], rowCount: 1 }
          : undefined;
      const written = await backend.writeRegistryState(
        'search_index_stale',
        stored.value,
        3
      );
      expect(written.ok && written.value?.version).toBe(4);
      const [sql, params] = calls('UPDATE registry_state')[0]!;
      expect(squash(sql)).toBe(
        'UPDATE registry_state SET value = $2::jsonb, version = version + 1, updated_at = NOW() WHERE key = $1 AND version = $3 RETURNING key, value::text AS value, version, updated_at'
      );
      expect(params).toEqual(['search_index_stale', stored.value, 3]);
    });

    it('answers STATE_CONFLICT when the version moved before the update', async () => {
      const written = await backend.writeRegistryState(
        'search_index_stale',
        stored.value,
        3
      );
      expect(!written.ok && written.error.code).toBe('STATE_CONFLICT');
    });

    it('deletes only at the version read', async () => {
      route = (sql) =>
        sql.startsWith('DELETE FROM registry_state')
          ? { rows: [], rowCount: 1 }
          : undefined;
      expect(
        await backend.writeRegistryState('search_index_stale', null, 3)
      ).toEqual({ ok: true, value: null });
      const [sql, params] = calls('DELETE FROM registry_state')[0]!;
      expect(squash(sql)).toBe(
        'DELETE FROM registry_state WHERE key = $1 AND version = $2'
      );
      expect(params).toEqual(['search_index_stale', 3]);
    });

    it('answers STATE_CONFLICT when the delete found another version', async () => {
      const deleted = await backend.writeRegistryState(
        'search_index_stale',
        null,
        3
      );
      expect(!deleted.ok && deleted.error.code).toBe('STATE_CONFLICT');
    });

    it('treats "delete if absent" as done when absent and as a conflict when present', async () => {
      expect(
        await backend.writeRegistryState('search_index_missing', null, null)
      ).toEqual({ ok: true, value: null });
      route = (sql) =>
        sql.includes('FROM registry_state')
          ? { rows: [{ '?column?': 1 }], rowCount: 1 }
          : undefined;
      const present = await backend.writeRegistryState(
        'search_index_missing',
        null,
        null
      );
      expect(!present.ok && present.error.code).toBe('STATE_CONFLICT');
    });

    it('refuses an unknown key, a value that is not JSON and a bad version, before any SQL', async () => {
      for (const attempt of [
        backend.readRegistryState('something_else' as never),
        backend.writeRegistryState('something_else' as never, '{}', null),
        backend.writeRegistryState('search_index_stale', '{not json', null),
        backend.writeRegistryState('search_index_stale', '{}', 0),
      ]) {
        const result = await attempt;
        expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });
});
