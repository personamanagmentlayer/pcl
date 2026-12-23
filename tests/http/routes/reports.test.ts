/**
 * Abuse reports over HTTP (`src/registry/reports.ts`, decisions Q1–Q6).
 *
 * `POST /artifacts/:id/reports` and `GET /reports`, against the registry the
 * CLI holds (a `MemoryBackend` behind the same `RegistryManager`):
 *
 * - who may file: a signed-in reader with no write grant; 404 for what the
 *   caller may not read, 403 for the owner and the editors (Q1);
 * - who sees what: a reporter its own reports; the owner and editors the
 *   reports on their artifact without the reporter; the resolver never (Q2);
 * - the store's bounds: 409 for an open duplicate, 429 past 20 in 24 hours,
 *   nothing stored then (Q3);
 * - erasure: an account deleting itself leaves its reports anonymous; a
 *   purge leaves the reports (Q4); no route resolves, and a report changes
 *   nothing about the artifact (Q5).
 */

import type { Express } from 'express';
import request from 'supertest';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { ArtifactType } from '../../../src/registry/interfaces.js';
import type { RegistryManager } from '../../../src/registry/manager.js';
import { REPORTS_PER_DAY } from '../../../src/registry/reports.js';
import { registerUser, TEST_PASSWORD } from '../helpers/accounts.js';
import { memoryStore } from '../helpers/registry.js';

type Who = 'owner' | 'editor' | 'viewer' | 'stranger' | 'flooder' | 'leaver';
const WHO: readonly Who[] = [
  'owner',
  'editor',
  'viewer',
  'stranger',
  'flooder',
  'leaver',
];

let app: Express;
let cli: RegistryManager;
const token = {} as Record<Who, string>;
const userId = {} as Record<Who, string>;
let publicId = '';
let draftId = '';

const REASON = 'Ships a hard-coded token in its source';

function as(
  who: Who | null,
  method: 'get' | 'post' | 'patch' | 'delete',
  path: string
) {
  const call = request(app)[method](path);
  return who === null
    ? call
    : call.set('Authorization', `Bearer ${token[who]}`);
}

const fileOn = (id: string) => `/api/v1/artifacts/${id}/reports`;

async function publishedArtifact(name: string): Promise<string> {
  const created = await cli.create({
    type: ArtifactType.SKILL,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `skill ${name.replaceAll(/\W/g, '')} { instructions: "x" }`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
    access: { owner: userId.owner, editors: [], viewers: [] },
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.value.id;
}

beforeAll(async () => {
  const store = await memoryStore();
  cli = store.admin;
  const server = new HTTPRegistryServer({ port: 0, registry: store.registry });
  app = server.getApp();
  for (const who of WHO) {
    token[who] = await registerUser(app, `report${who}`);
    userId[who] = (await as(who, 'get', '/api/v1/auth/me')).body.data.id;
  }
  publicId = await publishedArtifact('Report Public');
  const draft = await cli.create({
    type: ArtifactType.SKILL,
    metadata: { name: 'Report Draft', version: '1.0.0', tags: [] },
    source: 'skill ReportDraft { instructions: "x" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    access: { owner: userId.owner, editors: [], viewers: [] },
  });
  if (!draft.ok) throw new Error(draft.error.message);
  draftId = draft.value.id;
  for (const id of [publicId, draftId]) {
    const shared = await cli.setAccess(id, {
      owner: userId.owner,
      editors: [userId.editor],
      viewers: [userId.viewer],
    });
    if (!shared.ok) throw new Error(shared.error.message);
  }
});

describe('POST /artifacts/:id/reports', () => {
  it('refuses an anonymous caller', async () => {
    const response = await as(null, 'post', fileOn(publicId)).send({
      reason: REASON,
    });
    expect(response.status).toBe(401);
  });

  it('files a stranger report on a published artifact, changing nothing about it', async () => {
    const before = await cli.read(publicId);
    const response = await as('stranger', 'post', fileOn(publicId)).send({
      reason: REASON,
    });
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      artifactId: publicId,
      version: null,
      reporterId: userId.stranger,
      reason: REASON,
      status: 'open',
      resolvedAt: null,
      resolution: null,
    });
    expect(response.body.data).not.toHaveProperty('resolvedBy');
    expect(typeof response.body.data.id).toBe('string');
    expect(new Date(response.body.data.filedAt).toISOString()).toBe(
      response.body.data.filedAt
    );
    const after = await cli.read(publicId);
    expect(after).toEqual(before);
  });

  it('refuses a second open report by the same caller with 409', async () => {
    const response = await as('stranger', 'post', fileOn(publicId)).send({
      reason: 'Another wording of the same complaint',
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('REPORT_ALREADY_OPEN');
  });

  it('files on a version, and answers 404 for one it cannot see', async () => {
    const onVersion = await as('stranger', 'post', fileOn(publicId)).send({
      reason: REASON,
      version: '1.0.0',
    });
    expect(onVersion.status).toBe(201);
    expect(onVersion.body.data.version).toBe('1.0.0');
    const missing = await as('stranger', 'post', fileOn(publicId)).send({
      reason: REASON,
      version: '9.9.9',
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('VERSION_NOT_FOUND');
  });

  it('lets a viewer report a draft, and hides the draft from a stranger (404)', async () => {
    const viewer = await as('viewer', 'post', fileOn(draftId)).send({
      reason: REASON,
    });
    expect(viewer.status).toBe(201);
    const stranger = await as('stranger', 'post', fileOn(draftId)).send({
      reason: REASON,
    });
    expect(stranger.status).toBe(404);
    expect(stranger.body.error.code).toBe('ARTIFACT_NOT_FOUND');
    const missing = await as(
      'stranger',
      'post',
      fileOn('no-such-artifact')
    ).send({
      reason: REASON,
    });
    expect(missing.status).toBe(404);
  });

  it('refuses the owner and an editor with 403', async () => {
    for (const who of ['owner', 'editor'] as const) {
      const response = await as(who, 'post', fileOn(publicId)).send({
        reason: REASON,
      });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
    }
  });

  it.each([
    ['too short', { reason: 'short' }],
    ['a line break', { reason: 'First line\nsecond line of it' }],
    ['a zero-width space', { reason: 'Looks​fine but carries a hidden one' }],
    ['a bidirectional override', { reason: 'Reads ‮backwards on a terminal' }],
    ['an unknown field', { reason: REASON, severity: 'high' }],
    ['no reason', {}],
  ])('refuses a body with %s (400), storing nothing', async (_label, body) => {
    const before = await cli.countOpenReports();
    const response = await as('viewer', 'post', fileOn(publicId)).send(body);
    expect(response.status).toBe(400);
    const after = await cli.countOpenReports();
    expect(after).toEqual(before);
  });

  it('refuses a deleted artifact as absent', async () => {
    const id = await publishedArtifact('Report Deleted');
    const deleted = await cli.delete(id);
    if (!deleted.ok) throw new Error(deleted.error.message);
    const response = await as('stranger', 'post', fileOn(id)).send({
      reason: REASON,
    });
    expect(response.status).toBe(404);
  });

  it(`refuses the ${REPORTS_PER_DAY + 1}th report of one caller in 24 hours (429), storing nothing`, async () => {
    const ids: string[] = [];
    for (let i = 0; i <= REPORTS_PER_DAY; i++) {
      ids.push(await publishedArtifact(`Report Flood ${i}`));
    }
    for (const id of ids.slice(0, REPORTS_PER_DAY)) {
      const filed = await as('flooder', 'post', fileOn(id)).send({
        reason: REASON,
      });
      expect(filed.status).toBe(201);
    }
    const over = await as(
      'flooder',
      'post',
      fileOn(ids[REPORTS_PER_DAY]!)
    ).send({
      reason: REASON,
    });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('REPORT_QUOTA_EXCEEDED');
    const listed = await cli.listReports({
      artifactId: ids[REPORTS_PER_DAY]!,
    });
    expect(listed.ok && listed.value).toEqual([]);
  });
});

describe('GET /reports', () => {
  it('refuses an anonymous caller', async () => {
    const response = await as(null, 'get', '/api/v1/reports');
    expect(response.status).toBe(401);
  });

  it('shows a reporter its own reports only', async () => {
    const response = await as('stranger', 'get', '/api/v1/reports');
    expect(response.status).toBe(200);
    const reports = response.body.data.reports as { reporterId: string }[];
    expect(reports.length).toBe(2);
    for (const report of reports)
      expect(report.reporterId).toBe(userId.stranger);
    expect(response.body.data).toMatchObject({ offset: 0, limit: 20 });
  });

  it('shows the owner and an editor the reports on their artifact, without the reporter', async () => {
    for (const who of ['owner', 'editor'] as const) {
      const response = await as(
        who,
        'get',
        `/api/v1/reports?artifactId=${publicId}`
      );
      expect(response.status).toBe(200);
      const reports = response.body.data.reports as Record<string, unknown>[];
      expect(reports.length).toBe(2);
      for (const report of reports) {
        expect(report.reporterId).toBeNull();
        expect(report).not.toHaveProperty('resolvedBy');
        expect(report.reason).toBe(REASON);
      }
      // Without the artifact: what it filed, which is nothing.
      const own = await as(who, 'get', '/api/v1/reports');
      expect(own.body.data.reports).toEqual([]);
    }
  });

  it('shows nobody else anything, and never refuses in a way that names an id', async () => {
    const viewerOnPublic = await as(
      'viewer',
      'get',
      `/api/v1/reports?artifactId=${publicId}`
    );
    expect(viewerOnPublic.status).toBe(200);
    expect(viewerOnPublic.body.data.reports).toEqual([]);
    const strangerOnDraft = await as(
      'stranger',
      'get',
      `/api/v1/reports?artifactId=${draftId}`
    );
    expect(strangerOnDraft.status).toBe(200);
    expect(strangerOnDraft.body.data.reports).toEqual([]);
    const unknown = await as(
      'stranger',
      'get',
      '/api/v1/reports?artifactId=nothing'
    );
    expect(unknown.status).toBe(200);
    expect(unknown.body.data.reports).toEqual([]);
  });

  it('shows a resolution to its reporter, never who resolved it', async () => {
    const mine = await as('viewer', 'get', '/api/v1/reports');
    const reportId = mine.body.data.reports[0].id as string;
    const resolved = await cli.resolveReport(
      reportId,
      'Draft withdrawn by its owner'
    );
    if (!resolved.ok) throw new Error(resolved.error.message);

    const response = await as(
      'viewer',
      'get',
      '/api/v1/reports?status=resolved'
    );
    expect(response.status).toBe(200);
    expect(response.body.data.reports).toEqual([
      expect.objectContaining({
        id: reportId,
        status: 'resolved',
        resolution: 'Draft withdrawn by its owner',
        reporterId: userId.viewer,
      }),
    ]);
    expect(response.body.data.reports[0]).not.toHaveProperty('resolvedBy');
    expect(JSON.stringify(response.body)).not.toContain('local:tester');
  });

  it.each([
    ['an unknown status', '?status=escalated'],
    ['a limit past 100', '?limit=101'],
    ['a negative offset', '?offset=-1'],
    ['an unknown parameter', '?reporter=someone'],
  ])('refuses %s with 400', async (_label, query) => {
    const response = await as('stranger', 'get', `/api/v1/reports${query}`);
    expect(response.status).toBe(400);
  });
});

describe('what no route does, and what outlives what', () => {
  it('exposes no route that resolves a report', async () => {
    const listed = await cli.listReports({ status: 'open' });
    const id = listed.ok ? listed.value[0]!.id : '';
    for (const [method, path] of [
      ['patch', `/api/v1/reports/${id}`],
      ['post', `/api/v1/reports/${id}`],
      ['delete', `/api/v1/reports/${id}`],
    ] as const) {
      const response = await as('owner', method, path).send({
        status: 'resolved',
      });
      expect(response.status).toBe(404);
    }
    const still = await cli.listReports({ status: 'open' });
    expect(still.ok && still.value.map((r) => r.id)).toContain(id);
  });

  it('records each filing in the audit trail by ids, never its reason', async () => {
    const entries = await cli.queryAudit({
      action: 'report.file',
      offset: 0,
      limit: 1000,
    });
    if (!entries.ok) throw new Error(entries.error.message);
    expect(entries.value.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries.value)).not.toContain('hard-coded');
    const completed = entries.value.find(
      (entry) => entry.outcome === 'completed'
    );
    expect(Object.keys(completed!.details).sort()).toEqual([
      'report',
      'version',
    ]);
    expect(completed!.ipAddress).not.toBeNull();
  });

  it('leaves the reports of an account that deletes itself, without its identity', async () => {
    const id = await publishedArtifact('Report Leaver Target');
    const filed = await as('leaver', 'post', fileOn(id)).send({
      reason: REASON,
    });
    expect(filed.status).toBe(201);
    const gone = await as('leaver', 'delete', '/api/v1/auth/me').send({
      password: TEST_PASSWORD,
    });
    expect(gone.status).toBe(200);
    const listed = await cli.listReports({ artifactId: id });
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value).toEqual([
      expect.objectContaining({
        id: filed.body.data.id,
        reporterPrincipalId: null,
        reason: REASON,
      }),
    ]);
  });

  it('keeps the reports of a purged artifact', async () => {
    const id = await publishedArtifact('Report Purged');
    const filed = await as('stranger', 'post', fileOn(id)).send({
      reason: REASON,
    });
    expect(filed.status).toBe(201);
    const purged = await cli.purge(id);
    if (!purged.ok) throw new Error(purged.error.message);
    const listed = await cli.listReports({ artifactId: id });
    expect(listed.ok && listed.value.map((r) => r.id)).toEqual([
      filed.body.data.id,
    ]);
    // Its reporter still reads it, though the artifact is gone.
    const own = await as('stranger', 'get', `/api/v1/reports?artifactId=${id}`);
    expect(own.body.data.reports.map((r: { id: string }) => r.id)).toEqual([
      filed.body.data.id,
    ]);
  });
});
