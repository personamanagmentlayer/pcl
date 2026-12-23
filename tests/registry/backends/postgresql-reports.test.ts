/**
 * PostgreSQL backend — abuse reports (`src/registry/reports.ts`).
 *
 * Against a mock pool, like the rest of this backend's suites: these cases
 * check the SQL the backend sends, the values it binds, the order of the
 * statements of a filing and how it reads rows and errors back. None of it
 * has run against a PostgreSQL server — `pg` is not installed on the
 * development host and no server is reachable from it — so the advisory lock
 * serialising two filings, the partial unique index and `hashtextextended`
 * (PostgreSQL 11+) are asserted as sent, not as enforced.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

const REPORT_ID = '5d6f9b0e-1c2a-4e3b-8f4d-0a1b2c3d4e5f';
const NOW = new Date('2026-12-19T12:00:00.000Z');
const SINCE = new Date('2026-12-18T12:00:00.000Z');

const squash = (sql: unknown): string =>
  String(sql).replace(/\s+/g, ' ').trim();

const sent = (): [string, unknown[] | undefined][] =>
  mockQuery.mock.calls.map(([sql, params]) => [squash(sql), params]);

type Answer = { rows: unknown[]; rowCount: number } | Error;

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

const reportRow = (overrides: Record<string, unknown> = {}) => ({
  id: REPORT_ID,
  artifact_id: 'artifact-a',
  version: null,
  reporter: 'user_bob',
  reason: 'Ships a hard-coded token in its source',
  filed_at: NOW,
  status: 'open',
  resolved_by: null,
  resolved_at: null,
  resolution: null,
  ...overrides,
});

const newReport = {
  id: REPORT_ID,
  artifactId: 'artifact-a',
  version: null,
  reporterPrincipalId: 'user_bob',
  reason: 'Ships a hard-coded token in its source',
  filedAt: NOW,
};

const COLUMNS =
  'id, artifact_id, version, reporter, reason, filed_at, status, resolved_by, resolved_at, resolution';

describe('PostgreSQLBackend — abuse reports', () => {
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

  it('locks on the reporter, counts the window and inserts, in one transaction', async () => {
    answer({
      'SELECT COUNT(*) AS filed': { rows: [{ filed: '3' }], rowCount: 1 },
    });
    const filed = await backend.fileReport(newReport, {
      since: SINCE,
      limit: 20,
    });
    expect(filed.ok && filed.value).toMatchObject({
      id: REPORT_ID,
      status: 'open',
      reporterPrincipalId: 'user_bob',
    });
    expect(sent()).toEqual([
      ['BEGIN', undefined],
      [
        "SELECT pg_advisory_xact_lock(hashtextextended('pcl.report:' || $1, 0))",
        ['user_bob'],
      ],
      [
        'SELECT COUNT(*) AS filed FROM artifact_reports WHERE reporter = $1 AND filed_at >= $2',
        ['user_bob', SINCE],
      ],
      [
        "INSERT INTO artifact_reports (id, artifact_id, version, reporter, reason, filed_at, status) VALUES ($1, $2, $3, $4, $5, $6, 'open')",
        [
          REPORT_ID,
          'artifact-a',
          null,
          'user_bob',
          'Ships a hard-coded token in its source',
          NOW,
        ],
      ],
      ['COMMIT', undefined],
    ]);
  });

  it('refuses past the quota without inserting', async () => {
    answer({
      'SELECT COUNT(*) AS filed': { rows: [{ filed: '20' }], rowCount: 1 },
    });
    const refused = await backend.fileReport(newReport, {
      since: SINCE,
      limit: 20,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('QUOTA_EXCEEDED');
    expect(sent().map(([sql]) => sql)).not.toContain(
      expect.stringContaining('INSERT INTO artifact_reports')
    );
    expect(sent().at(-1)?.[0]).toBe('COMMIT');
  });

  it('maps the open-report index to DUPLICATE, and rolls back', async () => {
    answer({
      'SELECT COUNT(*) AS filed': { rows: [{ filed: '0' }], rowCount: 1 },
      'INSERT INTO artifact_reports': sqlError(
        '23505',
        'idx_artifact_reports_open'
      ),
    });
    const refused = await backend.fileReport(newReport, {
      since: SINCE,
      limit: 20,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('DUPLICATE');
      expect(refused.error.message).toContain('open report');
    }
    expect(sent().at(-1)?.[0]).toBe('ROLLBACK');
  });

  it('tells a taken report id from a duplicate report', async () => {
    answer({
      'SELECT COUNT(*) AS filed': { rows: [{ filed: '0' }], rowCount: 1 },
      'INSERT INTO artifact_reports': sqlError(
        '23505',
        'artifact_reports_pkey'
      ),
    });
    const refused = await backend.fileReport(newReport, {
      since: SINCE,
      limit: 20,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('already exists');
  });

  it('refuses a report id that is not a UUID, and a malformed report, before the server', async () => {
    for (const bad of [
      { ...newReport, id: 'not-a-uuid' },
      { ...newReport, reason: 'short' },
    ]) {
      const refused = await backend.fileReport(bad, {
        since: SINCE,
        limit: 20,
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    }
    expect(sent()).toEqual([]);
  });

  it('reads, lists and counts with bound values, newest first', async () => {
    answer({
      [`SELECT ${COLUMNS} FROM artifact_reports`]: {
        rows: [reportRow()],
        rowCount: 1,
      },
    });
    const read = await backend.readReport(REPORT_ID);
    expect(read.ok && read.value).toEqual({
      id: REPORT_ID,
      artifactId: 'artifact-a',
      version: null,
      reporterPrincipalId: 'user_bob',
      reason: 'Ships a hard-coded token in its source',
      filedAt: NOW,
      status: 'open',
      resolvedBy: null,
      resolvedAt: null,
      resolution: null,
    });
    // Not a UUID: no row, without asking.
    mockQuery.mockClear();
    const none = await backend.readReport('nope');
    expect(none.ok && none.value).toBeNull();
    expect(sent()).toEqual([]);

    const listed = await backend.listReports({
      artifactId: 'artifact-a',
      reporterPrincipalId: 'user_bob',
      status: 'open',
      offset: 5,
      limit: 10,
    });
    expect(listed.ok && listed.value).toHaveLength(1);
    expect(sent().at(-1)).toEqual([
      `SELECT ${COLUMNS} FROM artifact_reports WHERE artifact_id = $1 AND reporter = $2 AND status = $3 ORDER BY filed_at DESC, id DESC LIMIT $4 OFFSET $5`,
      ['artifact-a', 'user_bob', 'open', 10, 5],
    ]);

    answer({
      'SELECT COUNT(*) AS total': { rows: [{ total: '7' }], rowCount: 1 },
    });
    const counted = await backend.countReports({ status: 'open' });
    expect(counted.ok && counted.value).toBe(7);
    expect(sent().at(-1)).toEqual([
      'SELECT COUNT(*) AS total FROM artifact_reports WHERE status = $1',
      ['open'],
    ]);
  });

  it('resolves with one conditional update, and tells missing from resolved', async () => {
    const resolution = {
      resolvedBy: 'local:admin',
      resolvedAt: NOW,
      resolution: 'Version yanked',
    };
    answer({
      'UPDATE artifact_reports': {
        rows: [
          reportRow({
            status: 'resolved',
            resolved_by: 'local:admin',
            resolved_at: NOW,
            resolution: 'Version yanked',
          }),
        ],
        rowCount: 1,
      },
    });
    const resolved = await backend.resolveReport(REPORT_ID, resolution);
    expect(resolved.ok && resolved.value).toMatchObject({
      status: 'resolved',
      resolvedBy: 'local:admin',
      resolvedAt: NOW,
    });
    expect(sent().at(-1)).toEqual([
      `UPDATE artifact_reports SET status = 'resolved', resolved_by = $1, resolved_at = $2, resolution = $3 WHERE id = $4 AND status = 'open' RETURNING ${COLUMNS}`,
      ['local:admin', NOW, 'Version yanked', REPORT_ID],
    ]);

    answer({
      [`SELECT ${COLUMNS} FROM artifact_reports`]: {
        rows: [reportRow({ status: 'resolved', resolved_at: NOW })],
        rowCount: 1,
      },
    });
    const twice = await backend.resolveReport(REPORT_ID, resolution);
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error.code).toBe('VALIDATION_ERROR');

    answer();
    const missing = await backend.resolveReport(REPORT_ID, resolution);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
  });

  it('sets the reporter to null, never hashes it', async () => {
    answer({
      'UPDATE artifact_reports SET reporter = NULL': { rows: [], rowCount: 2 },
    });
    const cutoff = new Date('2026-06-22T12:00:00.000Z');
    const forgotten = await backend.forgetReporters(cutoff);
    expect(forgotten.ok && forgotten.value).toBe(2);
    expect(sent().at(-1)).toEqual([
      'UPDATE artifact_reports SET reporter = NULL WHERE reporter IS NOT NULL AND resolved_at < $1',
      [cutoff],
    ]);
  });

  it('ships a migration with no foreign key to artifacts, and its rollback', () => {
    const dir = join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'scripts',
      'migrations',
      'postgresql'
    );
    const up = readFileSync(join(dir, '019_artifact_reports.sql'), 'utf8');
    const down = readFileSync(join(dir, '020_rollback_019.sql'), 'utf8');
    expect(up).not.toMatch(/REFERENCES\s+artifacts/i);
    expect(up).toMatch(
      /^UPDATE pcl_schema_version SET version = 19 WHERE version = 17;/m
    );
    expect(up).toMatch(/CREATE UNIQUE INDEX idx_artifact_reports_open/);
    expect(down).toMatch(/^DROP TABLE IF EXISTS artifact_reports;/m);
    expect(down).toMatch(
      /^UPDATE pcl_schema_version SET version = 17 WHERE version = 19;/m
    );
  });
});
