/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Abuse reports: the store contract, on every backend that runs here
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `src/registry/reports.ts` and the decisions Q1–Q6 of the report
 * specification. What the store itself must decide — so that concurrent
 * requests cannot get round it — is asserted here, backend by backend:
 *
 * - one open report per reporter, artefact and version (null included);
 * - at most `limit` filings by one reporter at or after `since`, concurrent
 *   filings included, a refusal storing nothing;
 * - a resolution happens once;
 * - the reporter is set to null — never hashed — when resolved before the
 *   cutoff, and when its account is deleted;
 * - a purge of the artefact leaves its reports.
 *
 * SQLite runs on Node's own engine (`node-sqlite-driver.ts`), MongoDB on the
 * in-memory driver (`mongodb-fake-driver.ts`, which states what it does not
 * prove: a real server's isolation and TTL expiry). PostgreSQL has no engine
 * here: `postgresql-reports.test.ts` checks the statements it sends.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import {
  ArtifactType,
  type IBackend,
  type NewReport,
} from '../../../src/registry/interfaces';
import { REPORTS_PER_DAY } from '../../../src/registry/reports';
import { rawCollection, resetFakeMongo } from './mongodb-fake-driver';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } = await import('./node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});
vi.mock('mongodb', async () => import('./mongodb-fake-driver'));

const MONGO_URI = 'mongodb://fake-reports:27017';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-19T12:00:00.000Z');
const QUOTA = { since: new Date(NOW.getTime() - DAY), limit: REPORTS_PER_DAY };

interface Candidate {
  readonly name: string;
  readonly open: () => Promise<{ backend: IBackend; cleanup: () => void }>;
}

async function connected<T extends IBackend>(backend: T): Promise<T> {
  const result = await backend.connect();
  if (!result.ok) throw new Error(result.error.message);
  return backend;
}

const candidates: readonly Candidate[] = [
  {
    name: 'MemoryBackend',
    open: async () => ({
      backend: await connected(new MemoryBackend()),
      cleanup: () => undefined,
    }),
  },
  {
    name: 'SQLiteBackend',
    open: async () => ({
      backend: await connected(new SQLiteBackend({ filename: ':memory:' })),
      cleanup: () => undefined,
    }),
  },
  {
    name: 'JSONFileBackend',
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-reports-'));
      return {
        backend: await connected(
          new JSONFileBackend({ filePath: join(dir, 'registry.json') })
        ),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'MongoDBBackend',
    open: async () => {
      resetFakeMongo();
      return {
        backend: await connected(
          new MongoDBBackend({ uri: MONGO_URI, database: 'pcl' })
        ),
        cleanup: () => resetFakeMongo(),
      };
    },
  },
];

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } }
): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/** A report, a fresh UUID — the id shape every backend accepts. */
function report(overrides: Partial<NewReport> = {}): NewReport {
  return {
    id: randomUUID(),
    artifactId: 'artifact-a',
    version: null,
    reporterPrincipalId: 'user_bob',
    reason: 'Ships a hard-coded token in its source',
    filedAt: NOW,
    ...overrides,
  };
}

describe.each(candidates)('abuse reports: $name', ({ open }) => {
  let backend: IBackend;
  let cleanup: () => void;

  beforeEach(async () => {
    ({ backend, cleanup } = await open());
  });

  afterEach(async () => {
    await backend.disconnect();
    cleanup();
  });

  it('stores a report open, and reads it back field for field', async () => {
    const filed = value(
      await backend.fileReport(report({ version: '1.0.0' }), QUOTA)
    );
    expect(filed).toEqual({
      id: filed.id,
      artifactId: 'artifact-a',
      version: '1.0.0',
      reporterPrincipalId: 'user_bob',
      reason: 'Ships a hard-coded token in its source',
      filedAt: NOW,
      status: 'open',
      resolvedBy: null,
      resolvedAt: null,
      resolution: null,
    });
    expect(value(await backend.readReport(filed.id))).toEqual(filed);
    expect(value(await backend.readReport(randomUUID()))).toBeNull();
  });

  it('refuses a second open report by one reporter on one artefact and version', async () => {
    value(await backend.fileReport(report(), QUOTA));
    const again = await backend.fileReport(report(), QUOTA);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe('DUPLICATE');

    // Another version, another reporter, another artefact: other reports.
    value(await backend.fileReport(report({ version: '1.0.0' }), QUOTA));
    value(
      await backend.fileReport(
        report({ reporterPrincipalId: 'user_eve' }),
        QUOTA
      )
    );
    value(
      await backend.fileReport(report({ artifactId: 'artifact-b' }), QUOTA)
    );
    expect(value(await backend.countReports({}))).toBe(4);
  });

  it('accepts the same report again once the first is resolved', async () => {
    const first = value(await backend.fileReport(report(), QUOTA));
    value(
      await backend.resolveReport(first.id, {
        resolvedBy: 'local:admin',
        resolvedAt: NOW,
        resolution: 'Token revoked by the owner',
      })
    );
    value(await backend.fileReport(report(), QUOTA));
    expect(value(await backend.countReports({ status: 'open' }))).toBe(1);
  });

  it(`refuses the filing past the quota, and stores nothing then`, async () => {
    for (let i = 0; i < REPORTS_PER_DAY; i++) {
      value(await backend.fileReport(report({ artifactId: `a-${i}` }), QUOTA));
    }
    const over = await backend.fileReport(report({ artifactId: 'a-x' }), QUOTA);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error.code).toBe('QUOTA_EXCEEDED');
    expect(value(await backend.countReports({}))).toBe(REPORTS_PER_DAY);
    // Another reporter has a quota of its own.
    value(
      await backend.fileReport(
        report({ artifactId: 'a-x', reporterPrincipalId: 'user_eve' }),
        QUOTA
      )
    );
  });

  it('counts only the filings at or after the start of the window', async () => {
    const earlier = new Date(NOW.getTime() - DAY - 1);
    for (let i = 0; i < REPORTS_PER_DAY; i++) {
      value(
        await backend.fileReport(
          report({ artifactId: `old-${i}`, filedAt: earlier }),
          { since: new Date(earlier.getTime() - DAY), limit: REPORTS_PER_DAY }
        )
      );
    }
    value(await backend.fileReport(report({ artifactId: 'new' }), QUOTA));
  });

  it('spends no quota on a refused duplicate', async () => {
    for (let i = 0; i < REPORTS_PER_DAY - 1; i++) {
      value(await backend.fileReport(report({ artifactId: `a-${i}` }), QUOTA));
    }
    const duplicate = await backend.fileReport(
      report({ artifactId: 'a-0' }),
      QUOTA
    );
    expect(duplicate.ok).toBe(false);
    value(await backend.fileReport(report({ artifactId: 'last' }), QUOTA));
  });

  it('lets exactly the quota through when filings race', async () => {
    const settled = await Promise.all(
      Array.from({ length: REPORTS_PER_DAY + 5 }, (_, i) =>
        backend.fileReport(report({ artifactId: `race-${i}` }), QUOTA)
      )
    );
    const filed = settled.filter((result) => result.ok);
    const refused = settled.filter((result) => !result.ok);
    expect(filed).toHaveLength(REPORTS_PER_DAY);
    for (const result of refused) {
      if (!result.ok) expect(result.error.code).toBe('QUOTA_EXCEEDED');
    }
    expect(value(await backend.countReports({}))).toBe(REPORTS_PER_DAY);
  });

  it('lets one of several racing duplicates through', async () => {
    const settled = await Promise.all(
      Array.from({ length: 5 }, () => backend.fileReport(report(), QUOTA))
    );
    expect(settled.filter((result) => result.ok)).toHaveLength(1);
    expect(value(await backend.countReports({}))).toBe(1);
  });

  it('refuses a report it would not store, storing nothing', async () => {
    for (const bad of [
      report({ reason: 'too short' }),
      report({ reason: 'Line one\nline two of the reason' }),
      report({ reason: 'Hidden​zero width character here' }),
      report({ version: '' }),
      report({ reporterPrincipalId: '' }),
    ]) {
      const refused = await backend.fileReport(bad, QUOTA);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    }
    expect(value(await backend.countReports({}))).toBe(0);
  });

  it('lists newest first, ties by id, filtered before the page', async () => {
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
    const old = value(
      await backend.fileReport(
        report({ artifactId: 'x', filedAt: at(30) }),
        QUOTA
      )
    );
    const tieA = value(
      await backend.fileReport(
        report({
          id: '00000000-0000-4000-8000-00000000000a',
          artifactId: 'y',
          filedAt: at(10),
        }),
        QUOTA
      )
    );
    const tieB = value(
      await backend.fileReport(
        report({
          id: '00000000-0000-4000-8000-00000000000b',
          artifactId: 'z',
          filedAt: at(10),
        }),
        QUOTA
      )
    );
    const eve = value(
      await backend.fileReport(
        report({
          reporterPrincipalId: 'user_eve',
          artifactId: 'x',
          filedAt: at(5),
        }),
        QUOTA
      )
    );

    const all = value(await backend.listReports({ offset: 0, limit: 10 }));
    expect(all.map((r) => r.id)).toEqual([eve.id, tieB.id, tieA.id, old.id]);
    const page = value(await backend.listReports({ offset: 1, limit: 2 }));
    expect(page.map((r) => r.id)).toEqual([tieB.id, tieA.id]);
    const onX = value(
      await backend.listReports({ artifactId: 'x', offset: 0, limit: 10 })
    );
    expect(onX.map((r) => r.id)).toEqual([eve.id, old.id]);
    const bobs = value(
      await backend.listReports({
        reporterPrincipalId: 'user_bob',
        offset: 0,
        limit: 1,
      })
    );
    expect(bobs.map((r) => r.id)).toEqual([tieB.id]);
    expect(
      value(await backend.countReports({ reporterPrincipalId: 'user_eve' }))
    ).toBe(1);

    const tooLarge = await backend.listReports({ offset: 0, limit: 101 });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error.code).toBe('VALIDATION_ERROR');
  });

  it('resolves a report once', async () => {
    const filed = value(await backend.fileReport(report(), QUOTA));
    const resolvedAt = new Date(NOW.getTime() + 60_000);
    const resolved = value(
      await backend.resolveReport(filed.id, {
        resolvedBy: 'local:admin',
        resolvedAt,
        resolution: 'Version 1.0.0 yanked',
      })
    );
    expect(resolved).toEqual({
      ...filed,
      status: 'resolved',
      resolvedBy: 'local:admin',
      resolvedAt,
      resolution: 'Version 1.0.0 yanked',
    });
    expect(value(await backend.readReport(filed.id))).toEqual(resolved);

    const twice = await backend.resolveReport(filed.id, {
      resolvedBy: 'local:other',
      resolvedAt,
      resolution: 'Again',
    });
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error.code).toBe('VALIDATION_ERROR');
    expect(value(await backend.readReport(filed.id))?.resolvedBy).toBe(
      'local:admin'
    );

    const missing = await backend.resolveReport(randomUUID(), {
      resolvedBy: 'local:admin',
      resolvedAt,
      resolution: 'Nothing',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');

    const blank = await backend.resolveReport(filed.id, {
      resolvedBy: 'local:admin',
      resolvedAt,
      resolution: '',
    });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.code).toBe('VALIDATION_ERROR');
  });

  it('sets to null the reporter of reports resolved before the cutoff, only', async () => {
    const resolve = async (id: string, at: Date) =>
      value(
        await backend.resolveReport(id, {
          resolvedBy: 'local:admin',
          resolvedAt: at,
          resolution: 'Handled',
        })
      );
    const cutoff = new Date('2026-06-01T00:00:00.000Z');
    const old = value(
      await backend.fileReport(report({ artifactId: 'old' }), QUOTA)
    );
    await resolve(old.id, new Date(cutoff.getTime() - 1));
    const recent = value(
      await backend.fileReport(report({ artifactId: 'recent' }), QUOTA)
    );
    await resolve(recent.id, cutoff);
    const open = value(
      await backend.fileReport(report({ artifactId: 'open' }), QUOTA)
    );

    expect(value(await backend.forgetReporters(cutoff))).toBe(1);
    const forgotten = value(await backend.readReport(old.id));
    expect(forgotten?.reporterPrincipalId).toBeNull();
    // The rest of the record stays: reason, resolution, dates.
    expect(forgotten).toMatchObject({
      reason: old.reason,
      status: 'resolved',
      resolution: 'Handled',
    });
    expect(
      value(await backend.readReport(recent.id))?.reporterPrincipalId
    ).toBe('user_bob');
    expect(value(await backend.readReport(open.id))?.reporterPrincipalId).toBe(
      'user_bob'
    );
    // Nulled, not hashed: the stored record names no one.
    expect(JSON.stringify(forgotten)).not.toContain('user_bob');
    // Idempotent.
    expect(value(await backend.forgetReporters(cutoff))).toBe(0);
  });

  it('keeps the reports of an artefact it purges', async () => {
    const artifact = value(
      await backend.create({
        type: ArtifactType.SKILL,
        metadata: { name: 'Leaky', version: '1.0.0', tags: [] },
        source: 'skill Leaky {}',
        stats: { downloads: 0, stars: 0, views: 0 },
        published: true,
        deleted: false,
      })
    );
    const filed = value(
      await backend.fileReport(report({ artifactId: artifact.id }), QUOTA)
    );
    expect(value(await backend.purge(artifact.id))).toBe(true);
    expect(value(await backend.read(artifact.id))).toBeNull();
    expect(value(await backend.readReport(filed.id))).toEqual(filed);
  });

  it('sets to null the reporter of every report a deleted account filed', async () => {
    const open = value(
      await backend.fileReport(report({ artifactId: 'p' }), QUOTA)
    );
    const closed = value(
      await backend.fileReport(report({ artifactId: 'q' }), QUOTA)
    );
    value(
      await backend.resolveReport(closed.id, {
        resolvedBy: 'local:admin',
        resolvedAt: NOW,
        resolution: 'Handled',
      })
    );
    const eves = value(
      await backend.fileReport(
        report({ reporterPrincipalId: 'user_eve' }),
        QUOTA
      )
    );

    // No account by that id: the reports are cleared all the same.
    expect(value(await backend.deleteAccount('user_bob'))).toBe(false);
    for (const id of [open.id, closed.id]) {
      const read = value(await backend.readReport(id));
      expect(read?.reporterPrincipalId).toBeNull();
      expect(read?.reason).toBe(open.reason);
    }
    expect(value(await backend.readReport(eves.id))?.reporterPrincipalId).toBe(
      'user_eve'
    );
    expect(
      value(await backend.countReports({ reporterPrincipalId: 'user_bob' }))
    ).toBe(0);
    // An anonymised open report does not hold the slot of a new one.
    value(await backend.fileReport(report({ artifactId: 'p' }), QUOTA));
  });
});

describe('JSONFileBackend: reports in the file', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-reports-file-'));
    file = join(dir, 'registry.json');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('survives a reconnect, and another instance sees the quota', async () => {
    const first = await connected(new JSONFileBackend({ filePath: file }));
    const filed = value(await first.fileReport(report(), QUOTA));
    await first.disconnect();

    const second = await connected(new JSONFileBackend({ filePath: file }));
    expect(value(await second.readReport(filed.id))).toEqual(filed);
    const again = await second.fileReport(report(), QUOTA);
    expect(again.ok).toBe(false);
    await second.disconnect();
  });

  it('refuses to open a file whose report is malformed', async () => {
    const backend = await connected(new JSONFileBackend({ filePath: file }));
    const filed = value(await backend.fileReport(report(), QUOTA));
    await backend.disconnect();
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.reports[filed.id].status = 'escalated';
    writeFileSync(file, JSON.stringify(raw));

    const reopened = new JSONFileBackend({ filePath: file });
    const result = await reopened.connect();
    expect(result.ok).toBe(false);
  });
});

describe('MongoDBBackend: the quota document', () => {
  beforeEach(() => resetFakeMongo());

  it('holds only the filing instants of the window, and goes with the account', async () => {
    const backend = await connected(
      new MongoDBBackend({ uri: MONGO_URI, database: 'pcl' })
    );
    value(await backend.fileReport(report(), QUOTA));
    expect(rawCollection(MONGO_URI, 'pcl', 'pcl_report_quota')).toEqual([
      { _id: 'user_bob', slots: [NOW], lastAt: NOW },
    ]);
    // A refused duplicate gives its slot back when it got that far; the
    // pre-check refuses it before.
    const dup = await backend.fileReport(report(), QUOTA);
    expect(dup.ok).toBe(false);
    expect(
      (
        rawCollection(MONGO_URI, 'pcl', 'pcl_report_quota')[0] as {
          slots: Date[];
        }
      ).slots
    ).toHaveLength(1);

    value(await backend.deleteAccount('user_bob'));
    expect(rawCollection(MONGO_URI, 'pcl', 'pcl_report_quota')).toEqual([]);
    await backend.disconnect();
  });

  it('drops the quota document of a reporter with no filing in the window', async () => {
    const backend = await connected(
      new MongoDBBackend({ uri: MONGO_URI, database: 'pcl' })
    );
    const longAgo = new Date(NOW.getTime() - 3 * DAY);
    value(
      await backend.fileReport(report({ filedAt: longAgo }), {
        since: new Date(longAgo.getTime() - DAY),
        limit: REPORTS_PER_DAY,
      })
    );
    value(
      await backend.fileReport(
        report({ reporterPrincipalId: 'user_eve', artifactId: 'b' }),
        QUOTA
      )
    );
    expect(
      rawCollection(MONGO_URI, 'pcl', 'pcl_report_quota').map((doc) => doc._id)
    ).toEqual(['user_eve']);
    await backend.disconnect();
  });
});
