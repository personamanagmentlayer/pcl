/**
 * Abuse reports in the registry itself (`src/registry/reports.ts`, Q1–Q6).
 *
 * Decided by `RegistryManager`, so the CLI and the HTTP API meet the same
 * rule: who may file (a reader with no write grant, never an administrator),
 * who sees what (administrators everything; a reporter its own; an
 * artefact's owner and editors its reports without reporter), who resolves
 * (administrators), what the audit trail keeps (ids, never the reason), and
 * the retention of the reporter (null 180 days after resolution).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { MemoryCache } from '../../src/registry/cache/memory-cache';
import type { Artifact, Principal } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { REPORTS_PER_DAY } from '../../src/registry/reports';

const ADMIN: Principal = { id: 'local:root', admin: true };
const ADA: Principal = { id: 'user:ada' }; // owner
const BOB: Principal = { id: 'user:bob' }; // editor
const VIC: Principal = { id: 'user:vic' }; // viewer
const EVE: Principal = { id: 'user:eve' }; // stranger
const MAL: Principal = { id: 'user:mal' }; // another stranger

const REASON = 'Ships a hard-coded token in its source';

function persona(name: string, published: boolean) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published,
    deleted: false,
  };
}

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } }
): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('RegistryManager abuse reports', () => {
  let backend: MemoryBackend;
  let admin: RegistryManager;
  let as: Record<'ada' | 'bob' | 'vic' | 'eve' | 'mal', RegistryManager>;
  let published: Artifact;
  let draft: Artifact;

  beforeEach(async () => {
    backend = new MemoryBackend();
    await backend.connect();
    const base = new RegistryManager({
      backend,
      principal: ADA,
      cache: new MemoryCache({ maxSize: 100 }),
    });
    admin = base.withPrincipal(ADMIN);
    as = {
      ada: base,
      bob: base.withPrincipal(BOB),
      vic: base.withPrincipal(VIC),
      eve: base.withPrincipal(EVE),
      mal: base.withPrincipal(MAL),
    };
    for (const [name, isPublished] of [
      ['Public', true],
      ['Draft', false],
    ] as const) {
      const created = value(await as.ada.create(persona(name, isPublished)));
      const shared = value(
        await as.ada.setAccess(created.id, {
          owner: ADA.id,
          editors: [BOB.id],
          viewers: [VIC.id],
        })
      );
      if (isPublished) published = shared;
      else draft = shared;
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── Filing (Q1) ───────────────────────────────────────────────────────────

  it('lets a stranger report a published artefact, and changes nothing about it', async () => {
    const before = value(await admin.read(published.id));
    const filed = value(await as.eve.report(published.id, { reason: REASON }));
    expect(filed).toMatchObject({
      artifactId: published.id,
      version: null,
      reporterPrincipalId: EVE.id,
      reason: REASON,
      status: 'open',
    });
    const after = value(await admin.read(published.id));
    expect(after).toEqual(before);
    const version = value(await admin.getVersion(published.id, '1.0.0'));
    expect(version?.yanked).toBe(false);
  });

  it('lets a viewer report a draft it may read, and a stranger not at all', async () => {
    value(await as.vic.report(draft.id, { reason: REASON }));
    const hidden = await as.eve.report(draft.id, { reason: REASON });
    expect(hidden.ok).toBe(false);
    if (!hidden.ok) expect(hidden.error.code).toBe('NOT_FOUND');
  });

  it('refuses the owner and the editors: they yank or update instead', async () => {
    for (const who of [as.ada, as.bob]) {
      const refused = await who.report(published.id, { reason: REASON });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('FORBIDDEN');
    }
    expect(value(await admin.countOpenReports())).toBe(0);
  });

  it('refuses an administrator: it resolves, it does not report (Q6)', async () => {
    const refused = await admin.report(published.id, { reason: REASON });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('FORBIDDEN');
    const denied = value(
      await admin.queryAudit({ action: 'report.file', offset: 0, limit: 10 })
    );
    expect(denied.map((entry) => entry.outcome)).toEqual(['denied']);
  });

  it('answers a deleted or missing artefact as absent', async () => {
    value(await as.ada.delete(published.id));
    for (const id of [published.id, 'no-such-artifact']) {
      const refused = await as.eve.report(id, { reason: REASON });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('NOT_FOUND');
    }
  });

  it('reports a recorded version, and refuses one that is not', async () => {
    const filed = value(
      await as.eve.report(published.id, { reason: REASON, version: '1.0.0' })
    );
    expect(filed.version).toBe('1.0.0');
    const missing = await as.eve.report(published.id, {
      reason: REASON,
      version: '9.9.9',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
  });

  it('refuses a reason the rule refuses, before anything else', async () => {
    for (const reason of [
      'short',
      'a‮reversed reason text',
      'x'.repeat(2001),
    ]) {
      const refused = await as.eve.report(published.id, { reason });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('refuses a duplicate and the 21st filing in 24 hours (Q3)', async () => {
    value(await as.eve.report(published.id, { reason: REASON }));
    const twice = await as.eve.report(published.id, { reason: REASON });
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error.code).toBe('DUPLICATE');

    const ids: string[] = [];
    for (let i = 0; i < REPORTS_PER_DAY; i++) {
      ids.push(value(await as.ada.create(persona(`Many${i}`, true))).id);
    }
    for (const id of ids.slice(0, REPORTS_PER_DAY - 1)) {
      value(await as.mal.report(id, { reason: REASON }));
    }
    value(await as.mal.report(published.id, { reason: REASON }));
    const over = await as.mal.report(ids[REPORTS_PER_DAY - 1]!, {
      reason: REASON,
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error.code).toBe('QUOTA_EXCEEDED');
  });

  // ── The audit trail (Q4) ──────────────────────────────────────────────────

  it('audits a filing by ids, never by its reason', async () => {
    const filed = value(
      await as.eve.report(published.id, { reason: REASON, version: '1.0.0' })
    );
    const entries = value(
      await admin.queryAudit({ action: 'report.file', offset: 0, limit: 10 })
    );
    expect(entries.map((entry) => entry.outcome).sort()).toEqual([
      'authorized',
      'completed',
    ]);
    for (const entry of entries) {
      expect(entry.principal).toBe(EVE.id);
      expect(entry.artifactId).toBe(published.id);
      expect(entry.details).toEqual({ report: filed.id, version: '1.0.0' });
    }
    expect(JSON.stringify(entries)).not.toContain('hard-coded');
  });

  // ── Reading (Q2) ──────────────────────────────────────────────────────────

  it('shows each principal what Q2 lets it see', async () => {
    const eves = value(await as.eve.report(published.id, { reason: REASON }));
    const vics = value(await as.vic.report(draft.id, { reason: REASON }));
    const mals = value(
      await as.mal.report(published.id, {
        reason: 'Copies a licensed prompt verbatim',
      })
    );
    value(
      await admin.resolveReport(mals.id, 'Licence confirmed; nothing to do')
    );

    // The administrator: everything, as stored.
    const all = value(await admin.listReports());
    expect(all.map((r) => r.id).sort()).toEqual(
      [eves.id, vics.id, mals.id].sort()
    );
    expect(all.find((r) => r.id === mals.id)?.resolvedBy).toBe(ADMIN.id);

    // A reporter: its own, with itself as reporter, never the resolver.
    const own = value(await as.mal.listReports());
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      id: mals.id,
      reporterPrincipalId: MAL.id,
      status: 'resolved',
      resolution: 'Licence confirmed; nothing to do',
      resolvedBy: null,
    });

    // The owner and an editor, with the artefact: its reports, redacted.
    for (const who of [as.ada, as.bob]) {
      const onIt = value(await who.listReports({ artifactId: published.id }));
      expect(onIt.map((r) => r.id).sort()).toEqual([eves.id, mals.id].sort());
      for (const report of onIt) {
        expect(report.reporterPrincipalId).toBeNull();
        expect(report.resolvedBy).toBeNull();
        expect(report.reason.length).toBeGreaterThan(0);
      }
      // Without the artefact: only what it filed — nothing.
      expect(value(await who.listReports())).toEqual([]);
    }

    // A viewer is not an editor: on the published artefact, only its own.
    expect(
      value(await as.vic.listReports({ artifactId: published.id }))
    ).toEqual([]);
    expect(
      value(await as.vic.listReports({ artifactId: draft.id })).map((r) => r.id)
    ).toEqual([vics.id]);

    // A stranger asking for an artefact: its own reports on it, never others.
    expect(
      value(await as.eve.listReports({ artifactId: published.id })).map(
        (r) => r.id
      )
    ).toEqual([eves.id]);
    expect(value(await as.eve.listReports({ artifactId: draft.id }))).toEqual(
      []
    );

    // Status filter and page bounds.
    expect(
      value(await admin.listReports({ status: 'resolved' })).map((r) => r.id)
    ).toEqual([mals.id]);
    const tooLarge = await admin.listReports({ limit: 101 });
    expect(tooLarge.ok).toBe(false);
  });

  // ── Resolving (Q2, Q5) ────────────────────────────────────────────────────

  it('lets only an administrator resolve, once, with a note, audited by id', async () => {
    const filed = value(await as.eve.report(published.id, { reason: REASON }));
    for (const who of [as.ada, as.eve]) {
      const refused = await who.resolveReport(filed.id, 'Not mine to resolve');
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe('FORBIDDEN');
    }
    const blank = await admin.resolveReport(filed.id, '');
    expect(blank.ok).toBe(false);

    const resolved = value(
      await admin.resolveReport(filed.id, 'Version yanked')
    );
    expect(resolved).toMatchObject({
      status: 'resolved',
      resolvedBy: ADMIN.id,
      resolution: 'Version yanked',
    });
    const twice = await admin.resolveReport(filed.id, 'Again');
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.error.code).toBe('VALIDATION_ERROR');
    const missing = await admin.resolveReport('no-such-report', 'Nothing');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');

    const entries = value(
      await admin.queryAudit({ action: 'report.resolve', offset: 0, limit: 10 })
    );
    const completed = entries.find((entry) => entry.outcome === 'completed');
    expect(completed?.details).toEqual({ report: filed.id });
    expect(completed?.artifactId).toBe(published.id);
    expect(JSON.stringify(entries)).not.toContain('Version yanked');

    // Resolution touches nothing of the artefact.
    const version = value(await admin.getVersion(published.id, '1.0.0'));
    expect(version?.yanked).toBe(false);
  });

  it('counts the open reports for an administrator only', async () => {
    value(await as.eve.report(published.id, { reason: REASON }));
    value(await as.vic.report(draft.id, { reason: REASON }));
    expect(value(await admin.countOpenReports())).toBe(2);
    const refused = await as.eve.countOpenReports();
    expect(refused.ok).toBe(false);
  });

  // ── Retention and erasure (Q4) ────────────────────────────────────────────

  it('sets the reporter to null 180 days after resolution, at the next report operation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const filed = value(await as.eve.report(published.id, { reason: REASON }));
    vi.setSystemTime(new Date('2026-01-02T00:00:00.000Z'));
    value(await admin.resolveReport(filed.id, 'Handled'));

    vi.setSystemTime(new Date('2026-06-30T00:00:00.000Z')); // 179 days on
    expect(value(await as.eve.listReports()).map((r) => r.id)).toEqual([
      filed.id,
    ]);

    vi.setSystemTime(new Date('2026-07-02T00:00:00.000Z')); // 181 days on
    expect(value(await as.eve.listReports())).toEqual([]);
    const stored = value(await admin.listReports());
    expect(stored[0]).toMatchObject({
      id: filed.id,
      reporterPrincipalId: null,
      reason: REASON,
      resolution: 'Handled',
    });
  });

  it('forgets reporters on an administrator request, audited', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const filed = value(await as.eve.report(published.id, { reason: REASON }));
    value(await admin.resolveReport(filed.id, 'Handled'));
    vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'));
    const refused = await as.eve.forgetReporters();
    expect(refused.ok).toBe(false);
    expect(value(await admin.forgetReporters())).toBe(1);
    const entries = value(
      await admin.queryAudit({ action: 'report.forget', offset: 0, limit: 10 })
    );
    expect(entries.map((entry) => entry.outcome).sort()).toEqual([
      'authorized',
      'completed',
    ]);
  });

  it('sets to null the reporter of a deleted account, and keeps reports past a purge', async () => {
    const created = await backend.createAccount({
      id: EVE.id,
      username: 'eve',
      email: 'eve@example.test',
      passwordHash: '$2b$12$hash',
      roles: ['user'],
    });
    if (!created.ok) throw new Error(created.error.message);
    const filed = value(await as.eve.report(published.id, { reason: REASON }));

    value(await admin.deleteAccount(EVE.id));
    const afterErasure = value(await admin.listReports());
    expect(afterErasure[0]).toMatchObject({
      id: filed.id,
      reporterPrincipalId: null,
    });

    value(await as.ada.purge(published.id));
    const afterPurge = value(await admin.listReports());
    expect(afterPurge.map((r) => r.id)).toEqual([filed.id]);
  });
});
