/**
 * `pcl skill report` and the route it names, end to end: the command — the
 * registry's administrator on a backend it opens directly — files nothing and
 * prints the route and body an account files through; that exact route and
 * body, sent by a reader account, files the report; the owner is refused, and
 * the command itself stored nothing.
 */

import type { Express } from 'express';
import request from 'supertest';
import { skillReportCommand } from '../../../src/cli/commands/skills/report.js';
import { HTTPRegistryServer } from '../../../src/http/server.js';
import { ArtifactType } from '../../../src/registry/interfaces.js';
import type { RegistryManager } from '../../../src/registry/manager.js';
import { registerUser } from '../helpers/accounts.js';
import { memoryStore } from '../helpers/registry.js';

let admin: RegistryManager;

vi.mock('../../../src/cli/config/registry.js', () => ({
  openRegistryOrExit: async () => admin,
}));

const REASON = 'Ships a hard-coded token in its examples';

/** What the command prints on stderr, and the exit status it asked for. */
async function runReport(name: string, reason: string) {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  let exit: number | undefined;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exit = code;
    throw new Error(`exit ${code}`);
  }) as never);
  await skillReportCommand(name, { reason }).catch((error: Error) => {
    if (!error.message.startsWith('exit ')) throw error;
  });
  vi.restoreAllMocks();
  return { exit, out: lines.join('\n') };
}

describe('pcl skill report → POST /api/v1/artifacts/:id/reports', () => {
  let app: Express;
  let ownerToken: string;
  let readerToken: string;
  let artifactId: string;

  beforeAll(async () => {
    const store = await memoryStore();
    admin = store.admin;
    app = new HTTPRegistryServer({
      port: 0,
      registry: store.registry,
    }).getApp();
    ownerToken = await registerUser(app, 'reportcliowner');
    readerToken = await registerUser(app, 'reportclireader');
    const ownerId = (
      await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${ownerToken}`)
    ).body.data.id as string;
    const created = await admin.create({
      type: ArtifactType.SKILL,
      metadata: { name: 'counted-skill', version: '1.0.0', tags: [] },
      source: '---\nname: counted-skill\ndescription: d\n---\n\nText\n',
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
      access: { owner: ownerId, editors: [], viewers: [] },
    });
    if (!created.ok) throw new Error(created.error.message);
    artifactId = created.value.id;
  });

  it('prints the route and body a reader files through, and that exact request files the report', async () => {
    const { exit, out } = await runReport('counted-skill', REASON);
    expect(exit).toBe(1);
    expect(out).toContain('does not file reports');

    // The command stored nothing.
    const before = await request(app)
      .get(`/api/v1/reports?artifactId=${artifactId}`)
      .set('Authorization', `Bearer ${readerToken}`);
    expect(before.status).toBe(200);
    expect(before.body.data.reports).toEqual([]);

    // The route and body exactly as printed.
    const printed = out.match(/POST (\S+)\s+(\{.*\})/);
    expect(printed, out).not.toBeNull();
    const [, path, body] = printed!;
    expect(path).toBe(`/api/v1/artifacts/${artifactId}/reports`);

    const filed = await request(app)
      .post(path!)
      .set('Authorization', `Bearer ${readerToken}`)
      .send(JSON.parse(body!));
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    expect(filed.body.data).toMatchObject({
      artifactId,
      reason: REASON,
      status: 'open',
    });

    const owner = await request(app)
      .post(path!)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(JSON.parse(body!));
    expect(owner.status).toBe(403);
  });

  it('refuses, with the route’s own rule, a reason the route would refuse', async () => {
    const { exit, out } = await runReport('counted-skill', 'short');
    expect(exit).toBe(1);
    expect(out).toContain('Cannot report counted-skill');
    expect(out).not.toContain('POST ');
  });
});
