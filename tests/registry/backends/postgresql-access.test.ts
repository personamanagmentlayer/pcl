/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PostgreSQL backend: object access (ADR-059) and error causes
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Against a mock pool: what is checked is the SQL text, the bound parameters
 * and the row mapping. None of it has run against a PostgreSQL server — `pg`
 * is not installed on the development host and no server is reachable.
 */

import { vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import {
  ArtifactType,
  type ArtifactAccess,
} from '../../../src/registry/interfaces';

const mockQuery = vi.fn();
const mockRelease = vi.fn();
const mockEnd = vi.fn();

const mockPool = {
  query: mockQuery,
  connect: vi.fn(() =>
    Promise.resolve({ query: mockQuery, release: mockRelease })
  ),
  end: mockEnd,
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
    name: 'Test',
    slug: 'test',
    description: null,
    version: '1.0.0',
    author: null,
    author_email: null,
    organization: null,
    license: null,
    repository: null,
    homepage: null,
    custom: {},
    source: 'persona Test {}',
    downloads: 0,
    stars: 0,
    views: 0,
    last_accessed: null,
    created_at: new Date(),
    updated_at: new Date(),
    published: false,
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

/** Answers the schema read, the artefact SELECT with `stored`, and empty rows otherwise. */
function answer(stored: Record<string, unknown> | null): void {
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('pcl_schema_version')) {
      // The schema migration 007 records (ADR-065).
      return { rows: [{ version: 19 }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT a.*')) {
      return stored
        ? { rows: [stored], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO artifacts')) {
      return { rows: [row()], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

const calls = (fragment: string) =>
  mockQuery.mock.calls.filter(([sql]) => String(sql).includes(fragment));

describe('PostgreSQLBackend object access (ADR-059)', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    mockQuery.mockReset();
    vi.clearAllMocks();
    answer(row());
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

  const input = (access?: ArtifactAccess) => ({
    type: ArtifactType.PERSONA,
    metadata: { name: 'Test', slug: 'test', version: '1.0.0', tags: [] },
    source: 'persona Test {}',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...(access === undefined ? {} : { access }),
  });

  it('binds the owner as a column and the grants as bound arrays, in order', async () => {
    const created = await backend.create(
      input({ owner: 'alice', editors: ['bob', 'carol'], viewers: ['dan'] })
    );
    if (!created.ok) throw new Error(created.error.message);

    const [insert] = calls('INSERT INTO artifacts');
    expect(squash(insert![0])).toContain(
      'published, deleted, access_owner, files, manifest )'
    );
    expect((insert![1] as unknown[])[19]).toBe('alice');

    const id = (insert![1] as unknown[])[0];
    const grants = calls('INSERT INTO access_grants');
    expect(grants.map(([, params]) => params)).toEqual([
      [id, ['bob', 'carol'], 'editor'],
      [id, ['dan'], 'viewer'],
    ]);
    for (const [sql] of grants) {
      expect(String(sql)).not.toContain('alice');
      expect(String(sql)).not.toContain('bob');
    }

    expect(created.value.access).toEqual({
      owner: 'alice',
      editors: ['bob', 'carol'],
      viewers: ['dan'],
    });
  });

  it('writes no owner and no grant for an artefact created without access', async () => {
    const created = await backend.create(input());
    if (!created.ok) throw new Error(created.error.message);
    expect((calls('INSERT INTO artifacts')[0]![1] as unknown[])[19]).toBe(null);
    expect(calls('INSERT INTO access_grants')).toEqual([]);
    expect(created.value.access).toBeUndefined();
  });

  it('refuses an access list it could not enforce, before any SQL runs', async () => {
    for (const access of [
      { owner: '', editors: [], viewers: [] },
      { owner: 'alice', editors: ['alice'], viewers: [] },
      { owner: 'alice', editors: ['bob'], viewers: ['bob'] },
    ]) {
      const created = await backend.create(input(access));
      expect(created.ok).toBe(false);
      if (!created.ok) expect(created.error.code).toBe('VALIDATION_ERROR');
    }
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('replaces the owner and the grants in the update transaction', async () => {
    const updated = await backend.update(ID, {
      access: { owner: 'bob', editors: [], viewers: ['alice'] },
    });
    if (!updated.ok) throw new Error(updated.error.message);

    const sent = mockQuery.mock.calls.map(([sql]) => squash(sql));
    const begin = sent.indexOf('BEGIN');
    const commit = sent.indexOf('COMMIT');
    expect(sent.slice(begin, commit + 1)).toEqual([
      'BEGIN',
      'UPDATE artifacts SET access_owner = $1, updated_at = NOW() WHERE id = $2',
      'DELETE FROM access_grants WHERE artifact_id = $1',
      expect.stringContaining('INSERT INTO access_grants'),
      expect.stringContaining('UPDATE artifacts a SET search_document'),
      'COMMIT',
    ]);
    expect(calls('INSERT INTO access_grants')[0]![1]).toEqual([
      ID,
      ['alice'],
      'viewer',
    ]);
  });

  it('restores a soft-deleted artefact through update({ deleted: false })', async () => {
    const updated = await backend.update(ID, { deleted: false });
    if (!updated.ok) throw new Error(updated.error.message);
    const [update] = calls('UPDATE artifacts SET');
    expect(squash(update![0])).toBe(
      'UPDATE artifacts SET deleted = $1, updated_at = NOW() WHERE id = $2'
    );
    expect(update![1]).toEqual([false, ID]);
  });

  it('maps the owner and the grants of a row it reads', async () => {
    answer(
      row({ access_owner: 'alice', editors: ['bob'], viewers: ['c', 'd'] })
    );
    const read = await backend.read(ID);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.value?.access).toEqual({
      owner: 'alice',
      editors: ['bob'],
      viewers: ['c', 'd'],
    });
  });

  it('refuses grants that have no owner instead of guessing one', async () => {
    answer(row({ access_owner: null, editors: ['bob'] }));
    const read = await backend.read(ID);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.code).toBe('REGISTRY_ERROR');
      expect(read.error.message).toContain('no owner');
      expect(read.error.cause).toBeInstanceOf(Error);
    }
  });

  it('filters readableBy in SQL, before LIMIT, with the principal bound', async () => {
    await backend.find({
      filter: { readableBy: "x' OR '1'='1", deleted: false },
      pagination: { offset: 5, limit: 10 },
    });
    const [sql, params] = mockQuery.mock.calls.at(-1)!;
    expect(squash(sql)).toContain(
      'WHERE a.deleted = $1 AND ((a.published = TRUE AND a.deleted = FALSE) OR a.access_owner = $2 OR ' +
        'EXISTS (SELECT 1 FROM access_grants fg WHERE fg.artifact_id = a.id AND fg.principal = $2)) ' +
        'GROUP BY a.id'
    );
    expect(squash(sql)).toMatch(/LIMIT \$3 OFFSET \$4$/);
    expect(params).toEqual([false, "x' OR '1'='1", 10, 5]);
    expect(String(sql)).not.toContain("'1'='1");
  });

  it('counts with the same readableBy predicate', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ n: '2' }], rowCount: 1 });
    const counted = await backend.count({ filter: { readableBy: 'alice' } });
    expect(counted.ok && counted.value).toBe(2);
    const [sql, params] = mockQuery.mock.calls.at(-1)!;
    expect(squash(sql)).toBe(
      'SELECT COUNT(*) AS n FROM artifacts a WHERE ((a.published = TRUE AND a.deleted = FALSE) OR a.access_owner = $1 OR ' +
        'EXISTS (SELECT 1 FROM access_grants fg WHERE fg.artifact_id = a.id AND fg.principal = $1))'
    );
    expect(params).toEqual(['alice']);
  });

  it('carries the driver error as the cause of every failure it reports', async () => {
    const driver = Object.assign(new Error('deadlock detected'), {
      code: '40P01',
    });
    mockQuery.mockRejectedValue(driver);

    for (const result of [
      await backend.read(ID),
      await backend.find({}),
      await backend.count({}),
      await backend.delete(ID),
      await backend.purge(ID),
      await backend.listVersions(ID),
      await backend.getVersion(ID, '1.0.0'),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
        expect(result.error.cause).toBe(driver);
      }
    }
  });

  it('binds an imported id, and names a primary-key violation as an id duplicate', async () => {
    const violation = Object.assign(new Error('duplicate key value'), {
      code: '23505',
      constraint: 'artifacts_pkey',
    });
    let boundId: unknown;
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO artifacts')) {
        boundId = params?.[0];
        throw violation;
      }
      return { rows: [], rowCount: 0 };
    });
    const created = await backend.create({ ...input(), id: 'imported-1' });
    expect(boundId).toBe('imported-1');
    expect(created.ok).toBe(false);
    if (!created.ok) {
      expect(created.error.code).toBe('DUPLICATE');
      expect(created.error.message).toContain('ID "imported-1"');
    }
  });

  it('carries the unique violation as the cause of DUPLICATE', async () => {
    const violation = Object.assign(new Error('duplicate key value'), {
      code: '23505',
    });
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO artifacts')) throw violation;
      return { rows: [], rowCount: 0 };
    });
    const created = await backend.create(input());
    expect(created.ok).toBe(false);
    if (!created.ok) {
      expect(created.error.code).toBe('DUPLICATE');
      expect(created.error.cause).toBe(violation);
    }
  });
});
