/**
 * PostgreSQL backend — accounts, sessions and version yanks (ADR-065).
 *
 * Against a mock pool, like the rest of this backend's suites: these cases
 * check the SQL the backend builds, the values it binds and how it reads rows
 * back. None of it has run against a PostgreSQL server — `pg` is not installed
 * on the development host and no server is reachable from it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';

const mockRelease = vi.fn();
const mockQuery = vi.fn();
const mockEnd = vi.fn();

const mockConnection = { query: mockQuery, release: mockRelease };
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

const ID = '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69';
const DIGEST = `sha256:${'a'.repeat(64)}`;

const squash = (sql: unknown): string =>
  String(sql).replace(/\s+/g, ' ').trim();

/** Every statement sent, squashed, with its parameters. */
const sent = (): [string, unknown[] | undefined][] =>
  mockQuery.mock.calls.map(([sql, params]) => [squash(sql), params]);

type Answer = { rows: unknown[]; rowCount: number } | Error;

/**
 * Answers the schema read with version 11, then each statement whose text
 * contains a key of `answers` with that answer; anything else with no rows.
 */
function answer(answers: Record<string, Answer> = {}): void {
  mockQuery.mockImplementation(async (sql: string) => {
    const text = squash(sql);
    if (text.includes('pcl_schema_version')) {
      return { rows: [{ version: 19 }], rowCount: 1 };
    }
    for (const [fragment, reply] of Object.entries(answers)) {
      if (text.includes(fragment)) {
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }
    return { rows: [], rowCount: 0 };
  });
}

function sqlError(code: string, constraint?: string): Error {
  return Object.assign(new Error('driver error'), {
    code,
    ...(constraint !== undefined && { constraint }),
  });
}

const accountRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'user_1_aaaa',
  username: 'Ada',
  email: 'Ada@Example.test',
  password_hash: '$2b$12$hash',
  full_name: 'Ada Lovelace',
  roles: ['user'],
  created_at: new Date('2026-12-18T10:00:00.000Z'),
  updated_at: new Date('2026-12-18T10:00:00.000Z'),
  ...overrides,
});

const newAccount = {
  id: 'user_1_aaaa',
  username: 'Ada',
  email: 'Ada@Example.test',
  passwordHash: '$2b$12$hash',
  fullName: 'Ada Lovelace',
  roles: ['user'],
};

const versionRow = (overrides: Record<string, unknown> = {}) => ({
  artifact_id: ID,
  version: '1.0.0',
  source: 'persona A {}',
  changelog: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  published: true,
  yanked: false,
  yank_reason: null,
  yanked_at: null,
  ...overrides,
});

describe('PostgreSQLBackend — accounts, sessions and yanks (ADR-065)', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockQuery.mockReset();
    answer();
    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'test_db',
      user: 'u',
      password: 'p',
    });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    mockQuery.mockClear();
  });

  afterEach(async () => {
    if (backend.isConnected()) await backend.disconnect();
  });

  // ── Versions ───────────────────────────────────────────────────────────────

  describe('version yank', () => {
    it('binds an imported yank on a new version and maps the stored columns back', async () => {
      const at = new Date('2026-12-01T10:00:00.000Z');
      answer({
        'SELECT 1 FROM artifacts': { rows: [{ x: 1 }], rowCount: 1 },
        'INSERT INTO versions': {
          rows: [
            versionRow({
              yanked: true,
              yank_reason: 'leaks a key',
              yanked_at: at,
            }),
          ],
          rowCount: 1,
        },
      });
      const created = await backend.createVersion({
        artifactId: ID,
        version: '1.0.0',
        source: 'persona A {}',
        published: true,
        yanked: true,
        yankReason: 'leaks a key',
        yankedAt: at,
      });
      if (!created.ok) throw new Error(created.error.message);
      expect(created.value).toMatchObject({
        yanked: true,
        yankReason: 'leaks a key',
        yankedAt: at,
      });
      const [sql, params] = sent()[1];
      expect(sql).toContain(
        'INSERT INTO versions (artifact_id, version, source, changelog, published, yanked, yank_reason, yanked_at, files, manifest) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING artifact_id, version, source, changelog, created_at, published, yanked, yank_reason, yanked_at, files, manifest'
      );
      expect(params).toEqual([
        ID,
        '1.0.0',
        'persona A {}',
        null,
        true,
        true,
        'leaks a key',
        at,
        null,
        null,
      ]);
    });

    it('refuses an inconsistent yank on a new version before any SQL', async () => {
      const refused = await backend.createVersion({
        artifactId: ID,
        version: '1.0.0',
        source: 'persona A {}',
        published: true,
        yanked: true,
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reads a version written before 007 as not yanked', async () => {
      answer({
        'FROM versions WHERE artifact_id = $1 AND version = $2': {
          rows: [
            {
              ...versionRow(),
              yanked: undefined,
              yank_reason: undefined,
              yanked_at: undefined,
            },
          ],
          rowCount: 1,
        },
      });
      const read = await backend.getVersion(ID, '1.0.0');
      if (!read.ok || !read.value) throw new Error('nothing read');
      expect(read.value.yanked).toBe(false);
      expect(read.value).not.toHaveProperty('yankReason');
      expect(read.value).not.toHaveProperty('yankedAt');
      expect(sent()[0][0]).toContain(
        'SELECT artifact_id, version, source, changelog, created_at, published, yanked, yank_reason, yanked_at, files, manifest FROM versions'
      );
    });

    it('lists versions with their yank columns', async () => {
      const at = new Date('2026-12-02T00:00:00.000Z');
      answer({
        'FROM versions WHERE artifact_id = $1 ORDER BY': {
          rows: [versionRow({ yanked: true, yanked_at: at })],
          rowCount: 1,
        },
      });
      const listed = await backend.listVersions(ID);
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value[0]).toMatchObject({ yanked: true, yankedAt: at });
      expect(listed.value[0]).not.toHaveProperty('yankReason');
    });

    it('writes a yank in one bound UPDATE … RETURNING', async () => {
      const at = new Date('2026-12-02T08:30:00.000Z');
      answer({
        'UPDATE versions SET yanked': {
          rows: [
            versionRow({
              yanked: true,
              yank_reason: 'broken gate',
              yanked_at: at,
            }),
          ],
          rowCount: 1,
        },
      });
      const yanked = await backend.setVersionYank(ID, '1.0.0', {
        at,
        reason: 'broken gate',
      });
      if (!yanked.ok) throw new Error(yanked.error.message);
      expect(yanked.value).toMatchObject({
        version: '1.0.0',
        yanked: true,
        yankReason: 'broken gate',
        yankedAt: at,
      });
      expect(sent()).toEqual([
        [
          'UPDATE versions SET yanked = $3, yank_reason = $4, yanked_at = $5 WHERE artifact_id = $1 AND version = $2 RETURNING artifact_id, version, source, changelog, created_at, published, yanked, yank_reason, yanked_at, files, manifest',
          [ID, '1.0.0', true, 'broken gate', at],
        ],
      ]);
    });

    it('withdraws a yank by clearing all three columns', async () => {
      answer({
        'UPDATE versions SET yanked': { rows: [versionRow()], rowCount: 1 },
      });
      const withdrawn = await backend.setVersionYank(ID, '1.0.0', null);
      if (!withdrawn.ok) throw new Error(withdrawn.error.message);
      expect(withdrawn.value.yanked).toBe(false);
      expect(sent()[0][1]).toEqual([ID, '1.0.0', false, null, null]);
    });

    it('answers NOT_FOUND for a version that is not recorded, and for an id that names no row without a query', async () => {
      const missing = await backend.setVersionYank(ID, '9.9.9', {
        at: new Date(),
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
      mockQuery.mockClear();

      const malformed = await backend.setVersionYank(
        'not-a-uuid',
        '1.0.0',
        null
      );
      expect(malformed.ok).toBe(false);
      if (!malformed.ok) expect(malformed.error.code).toBe('NOT_FOUND');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('refuses a reason carrying a terminal escape before any SQL', async () => {
      const refused = await backend.setVersionYank(ID, '1.0.0', {
        at: new Date(),
        reason: 'ok\u001b[2J',
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reports a driver failure as REGISTRY_ERROR', async () => {
      answer({ 'UPDATE versions SET yanked': new Error('connection reset') });
      const failed = await backend.setVersionYank(ID, '1.0.0', null);
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.error.code).toBe('REGISTRY_ERROR');
    });
  });

  describe('QueryFilter.yanked', () => {
    const HEAD_YANKED =
      'EXISTS (SELECT 1 FROM versions fv WHERE fv.artifact_id = a.id AND fv.version = a.version AND fv.yanked = TRUE)';

    it('leaves out a yanked head in SQL, before LIMIT', async () => {
      await backend.find({
        filter: { deleted: false, yanked: false },
        pagination: { offset: 4, limit: 2 },
      });
      const [sql, params] = sent()[0];
      const where = sql.indexOf(`NOT ${HEAD_YANKED}`);
      expect(where).toBeGreaterThan(-1);
      expect(where).toBeLessThan(sql.indexOf('LIMIT'));
      expect(sql).toMatch(/LIMIT \$2 OFFSET \$3$/);
      expect(params).toEqual([false, 2, 4]);
    });

    it('selects only yanked heads, and counts with the same predicate', async () => {
      await backend.find({ filter: { yanked: true } });
      expect(sent()[0][0]).toContain(`WHERE ${HEAD_YANKED}`);
      expect(sent()[0][0]).not.toContain(`NOT ${HEAD_YANKED}`);

      answer({ 'SELECT COUNT(*)': { rows: [{ n: '3' }], rowCount: 1 } });
      const counted = await backend.count({ filter: { yanked: false } });
      expect(counted.ok && counted.value).toBe(3);
      expect(sent().at(-1)?.[0]).toBe(
        `SELECT COUNT(*) AS n FROM artifacts a WHERE NOT ${HEAD_YANKED}`
      );
    });
  });

  // ── Accounts ───────────────────────────────────────────────────────────────

  describe('accounts', () => {
    it('inserts an account with bound values and maps the row back', async () => {
      answer({ 'INSERT INTO accounts': { rows: [accountRow()], rowCount: 1 } });
      const created = await backend.createAccount(newAccount);
      if (!created.ok) throw new Error(created.error.message);
      expect(created.value).toEqual({
        id: 'user_1_aaaa',
        username: 'Ada',
        email: 'Ada@Example.test',
        passwordHash: '$2b$12$hash',
        fullName: 'Ada Lovelace',
        roles: ['user'],
        createdAt: new Date('2026-12-18T10:00:00.000Z'),
        updatedAt: new Date('2026-12-18T10:00:00.000Z'),
      });
      expect(sent()).toEqual([
        [
          'INSERT INTO accounts (id, username, email, password_hash, full_name, roles) VALUES ($1, $2, $3, $4, $5, $6::text[]) RETURNING id, username, email, password_hash, full_name, roles, created_at, updated_at',
          [
            'user_1_aaaa',
            'Ada',
            'Ada@Example.test',
            '$2b$12$hash',
            'Ada Lovelace',
            ['user'],
          ],
        ],
      ]);
    });

    it('reads an account with no full name as one without the field', async () => {
      answer({
        'FROM accounts WHERE id = $1': {
          rows: [accountRow({ full_name: null, roles: null })],
          rowCount: 1,
        },
      });
      const read = await backend.readAccount('user_1_aaaa');
      if (!read.ok || !read.value) throw new Error('nothing read');
      expect(read.value).not.toHaveProperty('fullName');
      expect(read.value.roles).toEqual([]);
    });

    it.each([
      ['accounts_pkey', 'id'],
      ['accounts_username_key', 'username'],
      ['accounts_email_key', 'email'],
    ])(
      'maps a unique violation on %s to DUPLICATE naming %s',
      async (constraint, field) => {
        answer({ 'INSERT INTO accounts': sqlError('23505', constraint) });
        const refused = await backend.createAccount(newAccount);
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(refused.error.code).toBe('DUPLICATE');
          expect(refused.error.details).toEqual({ field });
          expect(refused.error.cause).toBeInstanceOf(Error);
        }
      }
    );

    it('does not guess the field of a unique violation on an unknown constraint', async () => {
      answer({ 'INSERT INTO accounts': sqlError('23505', 'something_else') });
      const refused = await backend.createAccount(newAccount);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('REGISTRY_ERROR');
    });

    it('refuses an account it could not store before any SQL', async () => {
      const refused = await backend.createAccount({
        ...newAccount,
        passwordHash: '',
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('finds by username and by email on lower(column), the key lowercased and bound', async () => {
      await backend.findAccount({ username: 'aDA' });
      await backend.findAccount({ email: 'ADA@Example.TEST' });
      const none = await backend.readAccount('absent');
      expect(none.ok && none.value).toBeNull();
      expect(sent()).toEqual([
        [
          'SELECT id, username, email, password_hash, full_name, roles, created_at, updated_at FROM accounts WHERE lower(username) = $1',
          ['ada'],
        ],
        [
          'SELECT id, username, email, password_hash, full_name, roles, created_at, updated_at FROM accounts WHERE lower(email) = $1',
          ['ada@example.test'],
        ],
        [
          'SELECT id, username, email, password_hash, full_name, roles, created_at, updated_at FROM accounts WHERE id = $1',
          ['absent'],
        ],
      ]);
    });

    it('lists every account oldest first, ties by id in code-point order', async () => {
      answer({
        'FROM accounts ORDER BY': {
          rows: [
            accountRow({ id: 'user_a' }),
            accountRow({ id: 'user_b', full_name: null }),
          ],
          rowCount: 2,
        },
      });
      const listed = await backend.listAccounts();
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.value.map((a) => a.id)).toEqual(['user_a', 'user_b']);
      expect(listed.value[0]).toMatchObject({
        passwordHash: '$2b$12$hash',
        roles: ['user'],
      });
      expect(listed.value[1].fullName).toBeUndefined();
      expect(sent()).toEqual([
        [
          'SELECT id, username, email, password_hash, full_name, roles, created_at, updated_at FROM accounts ORDER BY created_at ASC, id COLLATE "C" ASC',
          [],
        ],
      ]);
    });

    it('reports a failed account listing as REGISTRY_ERROR, never as an empty list', async () => {
      answer({ 'FROM accounts ORDER BY': new Error('connection reset') });
      const listed = await backend.listAccounts();
      expect(listed.ok).toBe(false);
      if (!listed.ok) expect(listed.error.code).toBe('REGISTRY_ERROR');
    });

    it('updates a password hash, bound, and answers NOT_FOUND for no row', async () => {
      answer({
        'UPDATE accounts': {
          rows: [accountRow({ password_hash: 'new' })],
          rowCount: 1,
        },
      });
      const updated = await backend.updateAccount('user_1_aaaa', {
        passwordHash: 'new',
      });
      if (!updated.ok) throw new Error(updated.error.message);
      expect(updated.value.passwordHash).toBe('new');
      expect(sent()[0]).toEqual([
        'UPDATE accounts SET password_hash = $1, updated_at = NOW() WHERE id = $2 RETURNING id, username, email, password_hash, full_name, roles, created_at, updated_at',
        ['new', 'user_1_aaaa'],
      ]);

      answer();
      const missing = await backend.updateAccount('absent', {
        passwordHash: 'x',
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
    });

    it('deletes an account with its stars, recounting the starred artifacts, in one transaction', async () => {
      const starredId = '3f0c2a52-6c0e-4b8a-9d55-0a0b2c3d4e5f';
      answer({
        'DELETE FROM artifact_stars': {
          rows: [{ artifact_id: starredId }],
          rowCount: 1,
        },
        'DELETE FROM accounts': { rows: [], rowCount: 1 },
      });
      const erased = await backend.deleteAccount('user_1_aaaa');
      expect(erased.ok && erased.value).toBe(true);
      expect(sent()).toEqual([
        ['BEGIN', undefined],
        [
          'SELECT id FROM artifacts WHERE id IN (SELECT artifact_id FROM artifact_stars WHERE principal = $1) ORDER BY id FOR UPDATE',
          ['user_1_aaaa'],
        ],
        [
          'DELETE FROM artifact_stars WHERE principal = $1 RETURNING artifact_id',
          ['user_1_aaaa'],
        ],
        [
          'UPDATE artifacts SET stars = (SELECT COUNT(*) FROM artifact_stars s WHERE s.artifact_id = artifacts.id) WHERE id = ANY($1::uuid[])',
          [[starredId]],
        ],
        // The reports it filed stay, without who filed them.
        [
          'UPDATE artifact_reports SET reporter = NULL WHERE reporter = $1',
          ['user_1_aaaa'],
        ],
        ['DELETE FROM accounts WHERE id = $1', ['user_1_aaaa']],
        ['COMMIT', undefined],
      ]);
      // Sessions go by the cascade; no star, no recount; no account, false.
      answer();
      const before = sent().length;
      const twice = await backend.deleteAccount('user_1_aaaa');
      expect(twice.ok && twice.value).toBe(false);
      expect(
        sent()
          .slice(before)
          .map(([sql]) => sql)
      ).not.toContain(
        'UPDATE artifacts SET stars = (SELECT COUNT(*) FROM artifact_stars s WHERE s.artifact_id = artifacts.id) WHERE id = ANY($1::uuid[])'
      );
    });
  });

  // ── Sessions ───────────────────────────────────────────────────────────────

  describe('sessions', () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    const later = new Date('2026-12-19T12:00:00.000Z');
    const session = {
      digest: DIGEST,
      accountId: 'user_1_aaaa',
      expiresAt: later,
    };

    it('locks the account, inserts and prunes in one transaction', async () => {
      answer({ 'FOR UPDATE': { rows: [{ x: 1 }], rowCount: 1 } });
      const saved = await backend.saveSession(session, { now, keep: 5 });
      if (!saved.ok) throw new Error(saved.error.message);
      expect(sent()).toEqual([
        ['BEGIN', undefined],
        ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', ['user_1_aaaa']],
        [
          'INSERT INTO sessions (digest, account_id, expires_at) VALUES ($1, $2, $3)',
          [DIGEST, 'user_1_aaaa', later],
        ],
        [
          'DELETE FROM sessions WHERE account_id = $1 AND (expires_at <= $2 OR digest NOT IN ( SELECT digest FROM sessions WHERE account_id = $1 AND expires_at > $2 ORDER BY expires_at DESC, digest COLLATE "C" ASC LIMIT $3))',
          ['user_1_aaaa', now, 5],
        ],
        ['COMMIT', undefined],
      ]);
      expect(mockRelease).toHaveBeenCalledTimes(1);
    });

    it('answers NOT_FOUND for no account, writing nothing', async () => {
      const refused = await backend.saveSession(session, { now, keep: 5 });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('NOT_FOUND');
      expect(sent().map(([sql]) => sql)).not.toContain(
        'INSERT INTO sessions (digest, account_id, expires_at) VALUES ($1, $2, $3)'
      );
    });

    it('maps a taken digest to DUPLICATE and rolls back', async () => {
      answer({
        'FOR UPDATE': { rows: [{ x: 1 }], rowCount: 1 },
        'INSERT INTO sessions': sqlError('23505', 'sessions_pkey'),
      });
      const refused = await backend.saveSession(session, { now, keep: 5 });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('DUPLICATE');
      expect(sent().map(([sql]) => sql)).toContain('ROLLBACK');
      expect(sent().map(([sql]) => sql)).not.toContain('COMMIT');
    });

    it('refuses a malformed digest or bound before any SQL', async () => {
      for (const [candidate, bounds] of [
        [
          { ...session, digest: 'plain-token' },
          { now, keep: 5 },
        ],
        [session, { now, keep: 0 }],
      ] as const) {
        const refused = await backend.saveSession(candidate, bounds);
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
      }
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('spends a session in one DELETE … RETURNING', async () => {
      answer({
        'DELETE FROM sessions WHERE digest': {
          rows: [
            { digest: DIGEST, account_id: 'user_1_aaaa', expires_at: later },
          ],
          rowCount: 1,
        },
      });
      const taken = await backend.takeSession(DIGEST, now);
      expect(taken.ok && taken.value).toEqual(session);
      expect(sent()).toEqual([
        [
          'DELETE FROM sessions WHERE digest = $1 RETURNING digest, account_id, expires_at',
          [DIGEST],
        ],
      ]);
    });

    it('answers null for an expired session it removed, and for none', async () => {
      answer({
        'DELETE FROM sessions WHERE digest': {
          rows: [
            { digest: DIGEST, account_id: 'user_1_aaaa', expires_at: now },
          ],
          rowCount: 1,
        },
      });
      const expired = await backend.takeSession(DIGEST, now);
      expect(expired.ok && expired.value).toBeNull();
      answer();
      const none = await backend.takeSession(DIGEST, now);
      expect(none.ok && none.value).toBeNull();
    });

    it('deletes the sessions of one account and counts them', async () => {
      answer({
        'DELETE FROM sessions WHERE account_id': { rows: [], rowCount: 2 },
      });
      const removed = await backend.deleteSessions('user_1_aaaa');
      expect(removed.ok && removed.value).toBe(2);
      expect(sent()[0]).toEqual([
        'DELETE FROM sessions WHERE account_id = $1',
        ['user_1_aaaa'],
      ]);
    });

    it('reports driver failures as REGISTRY_ERROR, never as absence', async () => {
      answer({
        'DELETE FROM sessions': new Error('connection reset'),
        'FROM accounts': new Error('connection reset'),
      });
      for (const result of [
        await backend.takeSession(DIGEST, now),
        await backend.deleteSessions('user_1_aaaa'),
        await backend.readAccount('user_1_aaaa'),
        await backend.findAccount({ email: 'a@b.test' }),
      ]) {
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('REGISTRY_ERROR');
      }
    });
  });
  describe('organisations (ADR-079)', () => {
    const orgRow = (overrides: Record<string, unknown> = {}) => ({
      name: 'acme',
      members: ['user_ada'],
      created_at: new Date('2026-12-19T10:00:00.000Z'),
      updated_at: new Date('2026-12-19T10:00:00.000Z'),
      ...overrides,
    });

    it('claims with one bound INSERT … ON CONFLICT (name) DO NOTHING RETURNING', async () => {
      answer({
        'INSERT INTO organizations': { rows: [orgRow()], rowCount: 1 },
      });
      const claimed = await backend.claimOrg('acme', 'user_ada');
      if (!claimed.ok) throw new Error(claimed.error.message);
      expect(claimed.value).toEqual({
        claimed: true,
        org: {
          name: 'acme',
          members: ['user_ada'],
          createdAt: new Date('2026-12-19T10:00:00.000Z'),
          updatedAt: new Date('2026-12-19T10:00:00.000Z'),
        },
      });
      expect(sent()).toContainEqual([
        'INSERT INTO organizations (name, members, created_at, updated_at) VALUES ($1, $2::text[], NOW(), NOW()) ON CONFLICT (name) DO NOTHING RETURNING name, members, created_at, updated_at',
        ['acme', ['user_ada']],
      ]);
      expect(
        sent().some(([sql]) => sql.startsWith('SELECT name, members'))
      ).toBe(false);
    });

    it('answers an existing organisation unchanged when the insert returns nothing', async () => {
      answer({
        'INSERT INTO organizations': { rows: [], rowCount: 0 },
        'FROM organizations WHERE name': {
          rows: [orgRow({ members: ['user_first'] })],
          rowCount: 1,
        },
      });
      const claimed = await backend.claimOrg('acme', 'user_late');
      expect(claimed.ok && claimed.value.claimed).toBe(false);
      expect(claimed.ok && claimed.value.org.members).toEqual(['user_first']);
      expect(sent()).toContainEqual([
        'SELECT name, members, created_at, updated_at FROM organizations WHERE name = $1',
        ['acme'],
      ]);
    });

    it('refuses a malformed name before any SQL', async () => {
      mockQuery.mockClear();
      const refused = await backend.claimOrg('Acme', 'user_ada');
      expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reads an organisation, and null for none', async () => {
      answer({
        'FROM organizations WHERE name': { rows: [orgRow()], rowCount: 1 },
      });
      const read = await backend.readOrg('acme');
      expect(read.ok && read.value?.members).toEqual(['user_ada']);
      answer();
      const none = await backend.readOrg('nobody');
      expect(none.ok && none.value).toBeNull();
    });

    it('replaces the members in one bound UPDATE … RETURNING, NOT_FOUND for no row', async () => {
      answer({
        'UPDATE organizations': {
          rows: [orgRow({ members: ['user_ada', 'user_bob'] })],
          rowCount: 1,
        },
      });
      const set = await backend.setOrgMembers('acme', ['user_ada', 'user_bob']);
      expect(set.ok && set.value.members).toEqual(['user_ada', 'user_bob']);
      expect(sent()).toContainEqual([
        'UPDATE organizations SET members = $1::text[], updated_at = NOW() WHERE name = $2 RETURNING name, members, created_at, updated_at',
        [['user_ada', 'user_bob'], 'acme'],
      ]);
      answer();
      const missing = await backend.setOrgMembers('nobody', ['user_ada']);
      expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
      mockQuery.mockClear();
      const empty = await backend.setOrgMembers('acme', []);
      expect(!empty.ok && empty.error.code).toBe('VALIDATION_ERROR');
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('reports a driver failure as REGISTRY_ERROR', async () => {
      answer({ 'INSERT INTO organizations': sqlError('08006') });
      const failed = await backend.claimOrg('acme', 'user_ada');
      expect(!failed.ok && failed.error.code).toBe('REGISTRY_ERROR');
    });
  });
});
