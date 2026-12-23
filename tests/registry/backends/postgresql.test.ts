/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * PostgreSQL Backend Test Suite
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Comprehensive tests for the PostgreSQL registry backend.
 * Tests connection pooling, prepared statements, transactions, and SQL queries.
 *
 * @packageDocumentation
 */

import { vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { ArtifactType } from '../../../src/registry/interfaces';

// Mock pg module
const mockRelease = vi.fn();
const mockQuery = vi.fn();
const mockConnect = vi.fn();
const mockEnd = vi.fn();

const mockConnection = {
  query: mockQuery,
  release: mockRelease,
};

const mockPool = {
  query: mockQuery,
  connect: vi.fn(() => Promise.resolve(mockConnection)),
  end: mockEnd,
};

vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return mockPool;
  }),
}));

/**
 * Canonical UUIDs. The schema's ids are UUID columns, and the backend answers
 * "none" for a string that cannot name a row instead of sending it — so a test
 * that means to reach the database uses one of these.
 */
const ID = '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69';
const OTHER = '0f9a7d6e-2c3b-4d1a-8e5f-6a7b8c9d0e1f';

/** An artefact row as `pg` returns it from the aggregate SELECT. */
function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    type: ArtifactType.PERSONA,
    name: 'Test',
    slug: null,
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
    ...overrides,
  };
}

/** The SQL text of every query sent since the last clear, in order. */
const statements = (): unknown[] => mockQuery.mock.calls.map(([sql]) => sql);

/** SQL text with its whitespace collapsed, for comparison. */
const squash = (sql: unknown): string =>
  String(sql).replace(/\s+/g, ' ').trim();

/** The row `pcl_schema_version` holds on a database migration 009 reached. */
const SCHEMA_ROW = { rows: [{ version: 19 }], rowCount: 1 };

/**
 * Every statement answers no rows, except the schema-version read
 * `connect()` sends, which answers the version this backend runs on.
 */
function answerEmpty(): void {
  mockQuery.mockImplementation(async (sql: string) =>
    String(sql).includes('pcl_schema_version')
      ? SCHEMA_ROW
      : { rows: [], rowCount: 0 }
  );
}

describe('PostgreSQLBackend', () => {
  let backend: PostgreSQLBackend;

  beforeEach(() => {
    vi.clearAllMocks();
    // Answers queued by a test and never consumed are dropped too: the next
    // test's `connect()` would read one as the schema version.
    mockQuery.mockReset();
    answerEmpty();

    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'test_db',
      user: 'test_user',
      password: 'test_password',
    });
  });

  afterEach(async () => {
    if (backend.isConnected()) {
      await backend.disconnect();
    }
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CONNECTION MANAGEMENT
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Connection Management', () => {
    it('should connect successfully', async () => {
      const result = await backend.connect();
      expect(result.ok).toBe(true);
      expect(backend.isConnected()).toBe(true);
    });

    it('tests the connection by reading the schema version', async () => {
      await backend.connect();
      expect(statements()).toEqual(['SELECT version FROM pcl_schema_version']);
    });

    it('refuses a database migration 003 never reached, naming it, and closes the pool', async () => {
      mockQuery.mockRejectedValueOnce(
        Object.assign(
          new Error('relation "pcl_schema_version" does not exist'),
          {
            code: '42P01',
          }
        )
      );

      const result = await backend.connect();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
        expect(result.error.message).toContain('003_object_access.sql');
        expect(result.error.cause).toBeInstanceOf(Error);
      }
      expect(backend.isConnected()).toBe(false);
      expect(mockEnd).toHaveBeenCalledTimes(1);
    });

    it.each([
      [{ rows: [{ version: 2 }], rowCount: 1 }, 'at version 2'],
      [
        { rows: [{ version: 3 }], rowCount: 1 },
        'at version 3; this backend runs on version 19 only. Apply scripts/migrations/postgresql/005_artifact_stars.sql, then 007_accounts_and_yank.sql, 009_artifact_files.sql, 011_audit_trail.sql, 013_organizations.sql, 015_full_text.sql, 017_package_manifest.sql and 019_artifact_reports.sql,',
      ],
      [{ rows: [{ version: 4 }], rowCount: 1 }, 'at version 4'],
      [
        { rows: [{ version: 5 }], rowCount: 1 },
        'at version 5; this backend runs on version 19 only. Apply scripts/migrations/postgresql/007_accounts_and_yank.sql, then 009_artifact_files.sql, 011_audit_trail.sql, 013_organizations.sql, 015_full_text.sql, 017_package_manifest.sql and 019_artifact_reports.sql, to this database.',
      ],
      [{ rows: [{ version: 6 }], rowCount: 1 }, 'at version 6'],
      [
        { rows: [{ version: 7 }], rowCount: 1 },
        'at version 7; this backend runs on version 19 only. Apply scripts/migrations/postgresql/009_artifact_files.sql, then 011_audit_trail.sql, 013_organizations.sql, 015_full_text.sql, 017_package_manifest.sql and 019_artifact_reports.sql, to this database.',
      ],
      [{ rows: [{ version: 8 }], rowCount: 1 }, 'at version 8'],
      [
        { rows: [{ version: 9 }], rowCount: 1 },
        'at version 9; this backend runs on version 19 only. Apply scripts/migrations/postgresql/011_audit_trail.sql, then 013_organizations.sql, 015_full_text.sql, 017_package_manifest.sql and 019_artifact_reports.sql, to this database.',
      ],
      [{ rows: [{ version: 10 }], rowCount: 1 }, 'at version 10'],
      [
        { rows: [{ version: 11 }], rowCount: 1 },
        'at version 11; this backend runs on version 19 only. Apply scripts/migrations/postgresql/013_organizations.sql, then 015_full_text.sql, 017_package_manifest.sql and 019_artifact_reports.sql, to this database.',
      ],
      [{ rows: [{ version: 12 }], rowCount: 1 }, 'at version 12'],
      [{ rows: [{ version: 14 }], rowCount: 1 }, 'at version 14'],
      [
        { rows: [{ version: 13 }], rowCount: 1 },
        'at version 13; this backend runs on version 19 only. Apply scripts/migrations/postgresql/015_full_text.sql, then 017_package_manifest.sql and 019_artifact_reports.sql, to this database.',
      ],
      [{ rows: [{ version: 16 }], rowCount: 1 }, 'at version 16'],
      [
        { rows: [{ version: 15 }], rowCount: 1 },
        'at version 15; this backend runs on version 19 only. Apply scripts/migrations/postgresql/017_package_manifest.sql, then 019_artifact_reports.sql, to this database.',
      ],
      [
        { rows: [{ version: 17 }], rowCount: 1 },
        'at version 17; this backend runs on version 19 only. Apply scripts/migrations/postgresql/019_artifact_reports.sql to this database.',
      ],
      [{ rows: [{ version: 18 }], rowCount: 1 }, 'at version 18'],
      [{ rows: [{ version: 20 }], rowCount: 1 }, 'at version 20'],
      [{ rows: [], rowCount: 0 }, 'holds 0 rows'],
      [
        { rows: [{ version: 19 }, { version: 19 }], rowCount: 2 },
        'holds 2 rows',
      ],
    ])(
      'refuses a schema version it does not run on (%j)',
      async (rows, said) => {
        mockQuery.mockResolvedValueOnce(rows);

        const result = await backend.connect();
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe('CONNECTION_ERROR');
          expect(result.error.message).toContain(said);
        }
        expect(backend.isConnected()).toBe(false);
      }
    );

    it('should configure connection pool', async () => {
      const Pool = (await import('pg')).Pool;
      await backend.connect();

      expect(Pool).toHaveBeenCalledWith({
        host: 'localhost',
        port: 5432,
        database: 'test_db',
        user: 'test_user',
        password: 'test_password',
        max: 20,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        ssl: undefined,
      });
    });

    it('should support custom pool configuration', async () => {
      const customBackend = new PostgreSQLBackend({
        host: 'localhost',
        port: 5432,
        database: 'test_db',
        user: 'test_user',
        password: 'test_password',
        max: 50,
        connectionTimeoutMillis: 10000,
        idleTimeoutMillis: 60000,
        ssl: { rejectUnauthorized: false },
      });

      const Pool = (await import('pg')).Pool;
      await customBackend.connect();

      expect(Pool).toHaveBeenCalledWith({
        host: 'localhost',
        port: 5432,
        database: 'test_db',
        user: 'test_user',
        password: 'test_password',
        max: 50,
        connectionTimeoutMillis: 10000,
        idleTimeoutMillis: 60000,
        ssl: { rejectUnauthorized: false },
      });

      await customBackend.disconnect();
    });

    it('should be idempotent when connecting multiple times', async () => {
      answerEmpty();

      await backend.connect();
      const result = await backend.connect();

      expect(result.ok).toBe(true);
    });

    it('should disconnect successfully', async () => {
      answerEmpty();

      await backend.connect();
      const result = await backend.disconnect();

      expect(result.ok).toBe(true);
      expect(backend.isConnected()).toBe(false);
      expect(mockEnd).toHaveBeenCalled();
    });

    it('should handle connection errors, carrying the driver error as cause', async () => {
      const refused = new Error('Connection failed');
      mockQuery.mockRejectedValueOnce(refused);

      const result = await backend.connect();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
        expect(result.error.cause).toBe(refused);
      }
      expect(backend.isConnected()).toBe(false);
    });

    it('should handle disconnect when not connected', async () => {
      const result = await backend.disconnect();
      expect(result.ok).toBe(true);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CREATE OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Create Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
      vi.clearAllMocks();
      // The artefact insert answers its RETURNING row; everything else
      // (BEGIN, label inserts, COMMIT) answers an empty result.
      mockQuery.mockImplementation(async (sql: string) =>
        sql.includes('INSERT INTO artifacts')
          ? { rows: [row()], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      );
    });

    const input = (metadata: Record<string, unknown> = {}) => ({
      type: ArtifactType.PERSONA,
      metadata: {
        name: 'Test Persona',
        slug: 'test-persona',
        version: '1.0.0',
        tags: [] as string[],
        ...metadata,
      },
      source: 'persona Test {}',
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });

    it('should create artifact inside one transaction on one client', async () => {
      const result = await backend.create(input());

      expect(result.ok).toBe(true);
      expect(mockPool.connect).toHaveBeenCalledTimes(1);
      expect(statements()).toEqual([
        'BEGIN',
        expect.stringContaining('INSERT INTO artifacts'),
        expect.stringContaining('UPDATE artifacts a SET search_document'),
        'COMMIT',
      ]);
      expect(mockRelease).toHaveBeenCalledWith(undefined);
    });

    it.each([
      ['tags', 'tag'],
      ['skills', 'skill'],
      ['keywords', 'keyword'],
    ])('binds %s as one array parameter', async (table, column) => {
      const result = await backend.create(
        input({ [table]: ['one', 'two', 'one'] })
      );

      expect(result.ok).toBe(true);
      const insert = mockQuery.mock.calls.find(([sql]) =>
        String(sql).startsWith(`INSERT INTO ${table}`)
      );
      expect(insert?.[0]).toBe(
        `INSERT INTO ${table} (artifact_id, ${column}) SELECT $1::uuid, UNNEST($2::text[])`
      );
      // Repeats collapsed: the label tables are keyed by (artifact, label).
      expect(insert?.[1]).toEqual([expect.any(String), ['one', 'two']]);
    });

    it('never splices a label into SQL text', async () => {
      const hostile = "x'); DROP TABLE artifacts; --";
      const result = await backend.create(input({ tags: [hostile] }));

      expect(result.ok).toBe(true);
      for (const [sql] of mockQuery.mock.calls) {
        expect(String(sql)).not.toContain('DROP TABLE');
      }
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO tags'),
        [expect.any(String), [hostile]]
      );
    });

    it('returns labels in the shape read() gives them', async () => {
      const result = await backend.create(input({ tags: ['a'] }));
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.metadata.tags).toEqual(['a']);
      expect(result.value.metadata.skills).toBeUndefined();
      expect(result.value.metadata.keywords).toBeUndefined();
    });

    it('should map a unique violation to DUPLICATE and roll back', async () => {
      const error: any = new Error('Duplicate key');
      error.code = '23505';
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO artifacts')) throw error;
        return { rows: [], rowCount: 0 };
      });

      const result = await backend.create(input({ slug: 'duplicate' }));

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('DUPLICATE');
        expect(result.error.message).toContain('duplicate');
      }
      expect(statements()).toContain('ROLLBACK');
      expect(statements()).not.toContain('COMMIT');
      expect(mockRelease).toHaveBeenCalledWith(undefined);
    });

    it('should roll back the artefact when a label insert fails', async () => {
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO artifacts')) {
          return { rows: [row()], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tags')) throw new Error('Database error');
        return { rows: [], rowCount: 0 };
      });

      const result = await backend.create(input({ tags: ['a'] }));

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
      expect(statements()).toContain('ROLLBACK');
      expect(statements()).not.toContain('COMMIT');
    });

    it('destroys a client whose ROLLBACK also failed', async () => {
      const broken = new Error('connection lost');
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO artifacts')) throw new Error('boom');
        if (sql === 'ROLLBACK') throw broken;
        return { rows: [], rowCount: 0 };
      });

      const result = await backend.create(input());

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain('boom');
      expect(mockRelease).toHaveBeenCalledWith(broken);
    });

    it('should report a client that cannot be acquired as REGISTRY_ERROR', async () => {
      mockPool.connect.mockRejectedValueOnce(new Error('pool exhausted'));
      const result = await backend.create(input());
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('should fail when not connected', async () => {
      await backend.disconnect();

      const result = await backend.create(input());

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              READ OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Read Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
    });

    it('should read existing artifact', async () => {
      const mockRow = {
        id: ID,
        type: ArtifactType.PERSONA,
        name: 'Test',
        slug: 'test',
        description: 'Test description',
        version: '1.0.0',
        author: 'Author',
        author_email: 'author@test.com',
        organization: 'Org',
        license: 'MIT',
        repository: 'https://github.com/test',
        homepage: 'https://test.com',
        custom: { key: 'value' },
        source: 'persona Test {}',
        downloads: 10,
        stars: 5,
        views: 20,
        last_accessed: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
        published: true,
        deleted: false,
        tags: ['tag1', 'tag2'],
        skills: ['skill1'],
        keywords: ['keyword1'],
      };

      mockQuery.mockResolvedValueOnce({ rows: [mockRow], rowCount: 1 });

      const result = await backend.read(ID);
      expect(result.ok).toBe(true);
      if (!result.ok || !result.value) throw new Error('nothing read');
      {
        expect(result.value.id).toBe(ID);
        expect(result.value.metadata.name).toBe('Test');
        expect(result.value.metadata.tags).toEqual(['tag1', 'tag2']);
        expect(result.value.metadata.skills).toEqual(['skill1']);
        expect(result.value.published).toBe(true);
      }
    });

    it('should use aggregate queries for related data', async () => {
      const mockRow = {
        id: ID,
        type: ArtifactType.PERSONA,
        name: 'Test',
        slug: null,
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
      };

      mockQuery.mockResolvedValueOnce({ rows: [mockRow], rowCount: 1 });

      await backend.read(ID);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('ARRAY_AGG'),
        [ID]
      );
    });

    it('should return null for non-existent artifact', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const result = await backend.read('non-existent');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBeNull();
      }
    });

    it('should handle read errors', async () => {
      mockQuery.mockRejectedValueOnce(new Error('Read error'));

      const result = await backend.read(ID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
      }
    });

    it('should filter null values from arrays', async () => {
      const mockRow = {
        id: ID,
        type: ArtifactType.PERSONA,
        name: 'Test',
        slug: null,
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
        tags: [null],
        skills: [null],
        keywords: [null],
      };

      mockQuery.mockResolvedValueOnce({ rows: [mockRow], rowCount: 1 });

      const result = await backend.read(ID);
      expect(result.ok).toBe(true);
      if (result.ok && result.value) {
        expect(result.value.metadata.tags).toEqual([]);
        // Skills array is empty array when only null values
        expect(result.value.metadata.skills).toEqual([]);
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              UPDATE OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Update Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
      vi.clearAllMocks();
      // Reads answer the stored row; writes answer an empty result.
      mockQuery.mockImplementation(async (sql: string) =>
        sql.startsWith('SELECT a.*')
          ? { rows: [row()], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      );
    });

    const updateStatement = () =>
      mockQuery.mock.calls.find(([sql]) =>
        String(sql).startsWith('UPDATE artifacts SET')
      );

    it('should update artifact inside one transaction', async () => {
      const result = await backend.update(ID, {
        metadata: { name: 'Updated' },
      });

      expect(result.ok).toBe(true);
      expect(statements()).toEqual([
        expect.stringContaining('SELECT a.*'),
        'BEGIN',
        'UPDATE artifacts SET name = $1, updated_at = NOW() WHERE id = $2',
        expect.stringContaining('UPDATE artifacts a SET search_document'),
        'COMMIT',
        expect.stringContaining('SELECT a.*'),
      ]);
      expect(updateStatement()?.[1]).toEqual(['Updated', ID]);
    });

    it('should fail for non-existent artifact', async () => {
      mockQuery.mockImplementation(async () => ({ rows: [], rowCount: 0 }));

      const result = await backend.update(ID, {
        metadata: { name: 'Updated' },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_FOUND');
      }
    });

    it('writes every field an update names, each one bound', async () => {
      const seen = new Date('2026-06-01T12:00:00.000Z');
      await backend.update(ID, {
        type: ArtifactType.TEAM,
        metadata: {
          name: 'N',
          slug: 's',
          description: 'd',
          version: '2.0.0',
          author: 'a',
          authorEmail: 'e',
          organization: 'o',
          license: 'l',
          repository: 'r',
          homepage: 'h',
          custom: { tier: 'gold' },
        },
        source: 'src',
        published: true,
        deleted: false,
        stats: { downloads: 1, stars: 2, views: 3, lastAccessed: seen },
      });

      const [sql, params] = updateStatement() ?? [];
      expect(sql).toBe(
        'UPDATE artifacts SET type = $1, name = $2, slug = $3, description = $4, ' +
          'version = $5, author = $6, author_email = $7, organization = $8, ' +
          'license = $9, repository = $10, homepage = $11, custom = $12, ' +
          'source = $13, published = $14, deleted = $15, downloads = $16, ' +
          'stars = $17, views = $18, last_accessed = $19, updated_at = NOW() ' +
          'WHERE id = $20'
      );
      expect(params).toEqual([
        ArtifactType.TEAM,
        'N',
        's',
        'd',
        '2.0.0',
        'a',
        'e',
        'o',
        'l',
        'r',
        'h',
        '{"tier":"gold"}',
        'src',
        true,
        false,
        1,
        2,
        3,
        seen,
        ID,
      ]);
    });

    it('replaces only the labels an update names', async () => {
      await backend.update(ID, { metadata: { tags: ['x', 'x', 'y'] } });

      expect(mockQuery).toHaveBeenCalledWith(
        'DELETE FROM tags WHERE artifact_id = $1',
        [ID]
      );
      expect(mockQuery).toHaveBeenCalledWith(
        'INSERT INTO tags (artifact_id, tag) SELECT $1::uuid, UNNEST($2::text[])',
        [ID, ['x', 'y']]
      );
      expect(statements()).not.toContain(
        'DELETE FROM skills WHERE artifact_id = $1'
      );
      expect(statements()).not.toContain(
        'DELETE FROM keywords WHERE artifact_id = $1'
      );
    });

    it('clears a label table the update names as empty', async () => {
      await backend.update(ID, { metadata: { skills: [] } });

      expect(mockQuery).toHaveBeenCalledWith(
        'DELETE FROM skills WHERE artifact_id = $1',
        [ID]
      );
      expect(
        statements().some((sql) => String(sql).startsWith('INSERT INTO skills'))
      ).toBe(false);
    });

    it('refuses provenance rather than dropping it', async () => {
      const result = await backend.update(ID, {
        signature: { algorithm: 'ed25519' } as never,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_IMPLEMENTED');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('maps a slug conflict to DUPLICATE', async () => {
      const conflict: any = new Error('duplicate key');
      conflict.code = '23505';
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT a.*')) return { rows: [row()], rowCount: 1 };
        if (sql.startsWith('UPDATE artifacts')) throw conflict;
        return { rows: [], rowCount: 0 };
      });

      const result = await backend.update(ID, { metadata: { slug: 'taken' } });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('DUPLICATE');
        expect(result.error.message).toContain('taken');
      }
      expect(statements()).toContain('ROLLBACK');
    });

    it('should handle update errors and roll back', async () => {
      mockQuery.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT a.*')) return { rows: [row()], rowCount: 1 };
        if (sql.startsWith('UPDATE artifacts')) throw new Error('Update error');
        return { rows: [], rowCount: 0 };
      });

      const result = await backend.update(ID, {
        metadata: { name: 'Updated' },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
      }
      expect(statements()).toContain('ROLLBACK');
      expect(statements()).not.toContain('COMMIT');
    });

    it('propagates a read failure instead of calling it NOT_FOUND', async () => {
      mockQuery.mockImplementation(async () => {
        throw new Error('Read error');
      });
      const result = await backend.update(ID, { published: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              DELETE OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Delete Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
    });

    it('should soft delete artifact', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      const result = await backend.delete(ID);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBe(true);
      }
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE artifacts SET deleted = TRUE'),
        [ID]
      );
    });

    it('should return false when deleting non-existent artifact', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const result = await backend.delete('non-existent');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBe(false);
      }
    });

    it('should hard delete (purge) artifact', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      const result = await backend.purge(ID);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBe(true);
      }
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM artifacts'),
        [ID]
      );
    });

    it('should handle delete errors', async () => {
      mockQuery.mockRejectedValueOnce(new Error('Delete error'));

      const result = await backend.delete(ID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              QUERY OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  // `pg` is not installed and no PostgreSQL server is reachable from this host,
  // so these tests check the SQL the backend builds, the parameters it binds and
  // how it reads rows back — not that PostgreSQL accepts that SQL. The same
  // query layer on SQLite runs on a real engine in contract.test.ts.
  describe('Query Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
      vi.clearAllMocks();
      answerEmpty();
    });

    const lastCall = () => mockQuery.mock.calls.at(-1) ?? [];

    it('orders an unsorted query by creation, then id', async () => {
      const result = await backend.find({});
      expect(result.ok).toBe(true);

      const [sql, params] = lastCall();
      expect(squash(sql)).toMatch(
        /FROM artifacts a LEFT JOIN .* GROUP BY a\.id ORDER BY a\.created_at ASC, a\.id ASC$/
      );
      expect(params).toEqual([]);
    });

    it('binds every filter, in order, and interpolates none', async () => {
      await backend.find({
        filter: {
          type: [ArtifactType.PERSONA, ArtifactType.TEAM],
          tags: ['data'],
          skills: ['statistics'],
          author: 'ada',
          organization: 'acme',
          published: true,
          deleted: false,
        },
      });

      const [sql, params] = lastCall();
      expect(squash(sql)).toContain(
        'WHERE a.type::text = ANY($1::text[]) ' +
          'AND EXISTS (SELECT 1 FROM tags ft WHERE ft.artifact_id = a.id AND ft.tag = ANY($2::text[])) ' +
          'AND EXISTS (SELECT 1 FROM skills fs WHERE fs.artifact_id = a.id AND fs.skill = ANY($3::text[])) ' +
          'AND a.author = $4 AND a.organization = $5 AND a.published = $6 AND a.deleted = $7 ' +
          'GROUP BY a.id'
      );
      expect(params).toEqual([
        [ArtifactType.PERSONA, ArtifactType.TEAM],
        ['data'],
        ['statistics'],
        'ada',
        'acme',
        true,
        false,
      ]);
    });

    it('binds a single type as a one-element list', async () => {
      await backend.find({ filter: { type: ArtifactType.SKILL } });
      expect(lastCall()[1]).toEqual([[ArtifactType.SKILL]]);
    });

    it('matches nothing for an empty type union', async () => {
      await backend.find({ filter: { type: [] } });
      const [sql, params] = lastCall();
      expect(squash(sql)).toContain('WHERE FALSE');
      expect(params).toEqual([]);
    });

    it('ignores empty tag and skill lists, as the other backends do', async () => {
      await backend.find({ filter: { tags: [], skills: [] } });
      // The only WHEREs left are the aggregates' FILTER clauses.
      expect(squash(lastCall()[0])).not.toMatch(/artifact_id WHERE/);
    });

    it('keeps hostile values out of the SQL text', async () => {
      const hostile = "x'; DROP TABLE artifacts; --";
      await backend.find({
        filter: { tags: [hostile], author: hostile, type: hostile as never },
      });
      const [sql, params] = lastCall();
      expect(String(sql)).not.toContain('DROP TABLE');
      expect(params).toEqual([[hostile], [hostile], hostile]);
    });

    it.each([
      ['name', 'asc', 'a.name COLLATE "C" ASC'],
      ['name', 'desc', 'a.name COLLATE "C" DESC'],
      ['createdAt', 'desc', 'a.created_at DESC'],
      ['updatedAt', 'asc', 'a.updated_at ASC'],
      ['downloads', 'desc', 'a.downloads DESC'],
      ['stars', 'asc', 'a.stars ASC'],
      ['views', 'desc', 'a.views DESC'],
    ] as const)(
      'sorts by %s %s with the tie-break after it',
      async (field, order, clause) => {
        await backend.find({ sort: { field, order } });
        expect(squash(lastCall()[0])).toMatch(
          new RegExp(
            `ORDER BY ${clause.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, a\\.created_at ASC, a\\.id ASC$`
          )
        );
      }
    );

    it('paginates with bound LIMIT and OFFSET after the filter parameters', async () => {
      await backend.find({
        filter: { author: 'ada' },
        pagination: { offset: 20, limit: 10 },
      });
      const [sql, params] = lastCall();
      expect(squash(sql)).toMatch(/LIMIT \$2 OFFSET \$3$/);
      expect(params).toEqual(['ada', 10, 20]);
    });

    it('maps the rows it reads, labels included', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          row({ id: ID, tags: ['a'], skills: null, keywords: ['k'] }),
          row({ id: OTHER, tags: null, downloads: '12' }),
        ],
        rowCount: 2,
      });

      const result = await backend.find({});
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.map((a) => a.id)).toEqual([ID, OTHER]);
      expect(result.value[0].metadata.tags).toEqual(['a']);
      expect(result.value[0].metadata.skills).toBeUndefined();
      expect(result.value[0].metadata.keywords).toEqual(['k']);
      expect(result.value[1].metadata.tags).toEqual([]);
      // BIGINT columns arrive as strings from `pg`.
      expect(result.value[1].stats.downloads).toBe(12);
    });

    it.each([
      [{ offset: -1, limit: 10 }],
      [{ offset: 0, limit: -1 }],
      [{ offset: 1.5, limit: 1 }],
    ])('refuses pagination %o before any SQL runs', async (pagination) => {
      const result = await backend.find({ pagination });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('refuses a sort outside the contract before any SQL runs', async () => {
      const field = await backend.find({
        sort: { field: 'id; DROP TABLE artifacts', order: 'asc' } as never,
      });
      const order = await backend.find({
        sort: { field: 'name', order: 'ASC; --' } as never,
      });
      for (const result of [field, order]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('refuses a custom filter instead of ignoring it', async () => {
      for (const result of [
        await backend.find({ filter: { custom: { tier: 'gold' } } }),
        await backend.count({ filter: { custom: { tier: 'gold' } } }),
        await backend.findOne({ filter: { custom: { tier: 'gold' } } }),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe('NOT_IMPLEMENTED');
          expect(result.error.message).toContain('PostgreSQL');
        }
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reports a driver failure in find() as REGISTRY_ERROR, not an empty page', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connection reset'));
      const result = await backend.find({});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('REGISTRY_ERROR');
        expect(result.error.message).toContain('connection reset');
      }
    });

    it('counts with the same filter and no ordering or pagination', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ n: '3' }], rowCount: 1 });

      const result = await backend.count({
        filter: { author: 'ada' },
        sort: { field: 'name', order: 'asc' },
        pagination: { offset: 0, limit: 1 },
      });

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toBe(3);
      const [sql, params] = lastCall();
      expect(squash(sql)).toBe(
        'SELECT COUNT(*) AS n FROM artifacts a WHERE a.author = $1'
      );
      expect(params).toEqual(['ada']);
    });

    it('refuses a count it cannot read rather than answering zero', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      const result = await backend.count({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('reports a driver failure in count() as REGISTRY_ERROR', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connection reset'));
      const result = await backend.count({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('findOne asks for one row of the same ordering, and answers null on none', async () => {
      const result = await backend.findOne({
        sort: { field: 'name', order: 'asc' },
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toBeNull();

      const [sql, params] = lastCall();
      expect(squash(sql)).toMatch(
        /ORDER BY a\.name COLLATE "C" ASC, a\.created_at ASC, a\.id ASC LIMIT \$1 OFFSET \$2$/
      );
      expect(params).toEqual([1, 0]);
    });

    it('findOne propagates a failure instead of answering null', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connection reset'));
      const result = await backend.findOne({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('refuses every query when not connected', async () => {
      await backend.disconnect();
      for (const result of [
        await backend.find({}),
        await backend.count({}),
        await backend.findOne({}),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              VERSION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Version Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
      vi.clearAllMocks();
      answerEmpty();
    });

    const versionRow = (overrides: Record<string, unknown> = {}) => ({
      artifact_id: ID,
      version: '1.0.0',
      source: 'persona Test {}',
      changelog: null,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      published: true,
      ...overrides,
    });

    const version = {
      artifactId: ID,
      version: '1.0.0',
      source: 'persona Test {}',
      published: true,
    };

    it('checks the artefact, inserts with bound values and returns the stored row', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [versionRow()], rowCount: 1 });

      const result = await backend.createVersion(version);

      if (!result.ok) throw new Error(result.error.message);
      expect(result.value).toEqual({
        artifactId: ID,
        version: '1.0.0',
        source: 'persona Test {}',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        published: true,
        yanked: false,
      });
      expect(mockQuery).toHaveBeenNthCalledWith(
        1,
        'SELECT 1 FROM artifacts WHERE id = $1',
        [ID]
      );
      expect(mockQuery).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('INSERT INTO versions'),
        [
          ID,
          '1.0.0',
          'persona Test {}',
          null,
          true,
          false,
          null,
          null,
          null,
          null,
        ]
      );
    });

    it('round-trips a changelog', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
        .mockResolvedValueOnce({
          rows: [versionRow({ changelog: 'first' })],
          rowCount: 1,
        });

      const result = await backend.createVersion({
        ...version,
        changelog: 'first',
      });
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.changelog).toBe('first');
      expect(mockQuery.mock.calls[1][1]).toEqual([
        ID,
        '1.0.0',
        'persona Test {}',
        'first',
        true,
        false,
        null,
        null,
        null,
        null,
      ]);
    });

    it('refuses a version of an artefact that does not exist', async () => {
      const result = await backend.createVersion(version);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('refuses a version for an id that cannot name a row, without a query', async () => {
      const result = await backend.createVersion({
        ...version,
        artifactId: 'not-a-uuid',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('maps the version unique violation to DUPLICATE', async () => {
      const conflict: any = new Error('duplicate key');
      conflict.code = '23505';
      mockQuery
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
        .mockRejectedValueOnce(conflict);

      const result = await backend.createVersion(version);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('DUPLICATE');
        expect(result.error.message).toContain('1.0.0');
      }
    });

    it('maps a foreign-key violation (artefact purged mid-write) to NOT_FOUND', async () => {
      const gone: any = new Error('foreign key');
      gone.code = '23503';
      mockQuery
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
        .mockRejectedValueOnce(gone);

      const result = await backend.createVersion(version);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
    });

    it('refuses to report a version the insert did not return', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ '?column?': 1 }],
        rowCount: 1,
      });
      const result = await backend.createVersion(version);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('lists versions by descending semantic-version precedence', async () => {
      // Rows arrive in creation order; the answer is neither that order nor
      // its reverse.
      mockQuery.mockResolvedValueOnce({
        rows: ['1.0.0', '9.0.0', '2.10.0', '10.0.0', '2.2.0', '1.0.0-rc.1'].map(
          (v) => versionRow({ version: v })
        ),
        rowCount: 6,
      });

      const result = await backend.listVersions(ID);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.map((v) => v.version)).toEqual([
        '10.0.0',
        '9.0.0',
        '2.10.0',
        '2.2.0',
        '1.0.0',
        '1.0.0-rc.1',
      ]);
      expect(squash(mockQuery.mock.calls[0][0])).toContain(
        'FROM versions WHERE artifact_id = $1 ORDER BY created_at ASC, id ASC'
      );
      expect(mockQuery.mock.calls[0][1]).toEqual([ID]);
    });

    it('answers an empty history for an id that cannot name a row, without a query', async () => {
      const result = await backend.listVersions('any');
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toEqual([]);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reports a driver failure in listVersions() as REGISTRY_ERROR, not an empty history', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connection reset'));
      const result = await backend.listVersions(ID);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('reads one version back with bound values, or null', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [versionRow()], rowCount: 1 });
      const found = await backend.getVersion(ID, '1.0.0');
      if (!found.ok || !found.value) throw new Error('nothing read');
      expect(found.value.version).toBe('1.0.0');
      expect(found.value.published).toBe(true);
      expect(mockQuery.mock.calls[0][1]).toEqual([ID, '1.0.0']);

      const missing = await backend.getVersion(ID, '9.9.9');
      expect(missing.ok).toBe(true);
      if (missing.ok) expect(missing.value).toBeNull();

      const malformed = await backend.getVersion('any', '1.0.0');
      expect(malformed.ok).toBe(true);
      if (malformed.ok) expect(malformed.value).toBeNull();
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    it('reports a driver failure in getVersion() as REGISTRY_ERROR, not null', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connection reset'));
      const result = await backend.getVersion(ID, '1.0.0');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
    });

    it('refuses every version operation when not connected', async () => {
      await backend.disconnect();
      for (const result of [
        await backend.createVersion(version),
        await backend.listVersions(ID),
        await backend.getVersion(ID, '1.0.0'),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              TRANSACTION OPERATIONS
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Transaction Operations', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
    });

    it('should begin transaction', async () => {
      const result = await backend.beginTransaction();
      expect(result.ok).toBe(true);
      expect(mockPool.connect).toHaveBeenCalled();
      expect(mockQuery).toHaveBeenCalledWith('BEGIN');
    });

    it('should commit transaction', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        const commitResult = await txResult.value.commit();
        expect(commitResult.ok).toBe(true);
        expect(mockQuery).toHaveBeenCalledWith('COMMIT');
        expect(mockRelease).toHaveBeenCalled();
      }
    });

    it('should rollback transaction', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        const rollbackResult = await txResult.value.rollback();
        expect(rollbackResult.ok).toBe(true);
        expect(mockQuery).toHaveBeenCalledWith('ROLLBACK');
        expect(mockRelease).toHaveBeenCalled();
      }
    });

    it('should prevent double commit', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await txResult.value.commit();
        const secondCommit = await txResult.value.commit();

        expect(secondCommit.ok).toBe(false);
        if (!secondCommit.ok) {
          expect(secondCommit.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should prevent double rollback', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await txResult.value.rollback();
        const secondRollback = await txResult.value.rollback();

        expect(secondRollback.ok).toBe(false);
        if (!secondRollback.ok) {
          expect(secondRollback.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should prevent commit after rollback', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await txResult.value.rollback();
        const commitResult = await txResult.value.commit();

        expect(commitResult.ok).toBe(false);
        if (!commitResult.ok) {
          expect(commitResult.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should prevent rollback after commit', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        await txResult.value.commit();
        const rollbackResult = await txResult.value.rollback();

        expect(rollbackResult.ok).toBe(false);
        if (!rollbackResult.ok) {
          expect(rollbackResult.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should handle transaction errors', async () => {
      mockPool.connect.mockRejectedValueOnce(new Error('Transaction error'));

      const result = await backend.beginTransaction();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TRANSACTION_ERROR');
      }
    });

    it('should handle commit errors', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        mockQuery.mockRejectedValueOnce(new Error('Commit failed'));

        const commitResult = await txResult.value.commit();
        expect(commitResult.ok).toBe(false);
        if (!commitResult.ok) {
          expect(commitResult.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should handle rollback errors', async () => {
      const txResult = await backend.beginTransaction();
      expect(txResult.ok).toBe(true);

      if (txResult.ok) {
        mockQuery.mockRejectedValueOnce(new Error('Rollback failed'));

        const rollbackResult = await txResult.value.rollback();
        expect(rollbackResult.ok).toBe(false);
        if (!rollbackResult.ok) {
          expect(rollbackResult.error.code).toBe('TRANSACTION_ERROR');
        }
      }
    });

    it('should fail when not connected', async () => {
      await backend.disconnect();
      const result = await backend.beginTransaction();

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              SQL INJECTION PROTECTION
  // ═════════════════════════════════════════════════════════════════════════════

  describe('SQL Injection Protection', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
      vi.clearAllMocks();
      answerEmpty();
    });

    it('should use parameterized queries for create', async () => {
      mockQuery.mockImplementation(async (sql: string) =>
        sql.includes('INSERT INTO artifacts')
          ? { rows: [row()], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      );

      await backend.create({
        type: ArtifactType.PERSONA,
        metadata: {
          name: "'; DROP TABLE artifacts; --",
          version: '1.0.0',
          tags: ["'); DROP TABLE tags; --"],
        },
        source: 'persona Test {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: false,
        deleted: false,
      });

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('$1'),
        expect.any(Array)
      );
      for (const [sql] of mockQuery.mock.calls) {
        expect(String(sql)).not.toContain('DROP TABLE');
      }
    });

    it('answers null for a read id that is not a UUID, without sending it', async () => {
      const result = await backend.read("' OR '1'='1");

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toBeNull();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('should use parameterized queries for read', async () => {
      await backend.read(ID);

      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('$1'), [
        ID,
      ]);
    });

    it('answers false for a delete id that is not a UUID, without sending it', async () => {
      const deleted = await backend.delete("'; DROP TABLE artifacts; --");
      const purged = await backend.purge("'; DROP TABLE artifacts; --");

      expect(deleted.ok && deleted.value).toBe(false);
      expect(purged.ok && purged.value).toBe(false);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('should use parameterized queries for delete', async () => {
      await backend.delete(ID);

      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('$1'), [
        ID,
      ]);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  //                              CONNECTION POOL BEHAVIOR
  // ═════════════════════════════════════════════════════════════════════════════

  describe('Connection Pool Behavior', () => {
    beforeEach(async () => {
      answerEmpty();
      await backend.connect();
    });

    it('should acquire connection from pool for transactions', async () => {
      await backend.beginTransaction();
      expect(mockPool.connect).toHaveBeenCalled();
    });

    it('should release connection after commit', async () => {
      const txResult = await backend.beginTransaction();

      if (txResult.ok) {
        await txResult.value.commit();
        expect(mockRelease).toHaveBeenCalled();
      }
    });

    it('should release connection after rollback', async () => {
      const txResult = await backend.beginTransaction();

      if (txResult.ok) {
        await txResult.value.rollback();
        expect(mockRelease).toHaveBeenCalled();
      }
    });

    it('should use pool query for non-transaction operations', async () => {
      const mockRow = {
        id: ID,
        type: ArtifactType.PERSONA,
        name: 'Test',
        slug: null,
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
        tags: [],
        skills: [],
        keywords: [],
      };

      mockQuery.mockResolvedValueOnce({ rows: [mockRow], rowCount: 1 });

      await backend.read(ID);
      expect(mockQuery).toHaveBeenCalled();
    });
  });
});
