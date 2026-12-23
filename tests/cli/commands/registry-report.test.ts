/**
 * `pcl registry report list|resolve|forget`: the administrator's side of
 * abuse reports, through the configured registry — and `pcl skill report`
 * refusing a reason with the route's own rule.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

let registry: RegistryManager;

vi.mock('../../../src/cli/config/registry', () => ({
  createRegistry: async () => registry,
  openRegistryOrExit: async () => registry,
}));

const { reportForgetCommand, reportListCommand, reportResolveCommand } =
  await import('../../../src/cli/commands/registry/report');
const { skillReportCommand } =
  await import('../../../src/cli/commands/skills/report');

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

const REASON = 'Ships a hard-coded token in its source';

describe('pcl registry report', () => {
  let out: string[];
  let err: string[];
  let artifactId: string;
  let reportId: string;

  beforeEach(async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    registry = new RegistryManager({
      backend,
      principal: { id: 'local:ada', admin: true },
    });
    const created = await registry.create({
      type: ArtifactType.SKILL,
      metadata: { name: 'Leaky', version: '1.0.0', tags: [] },
      source: 'skill Leaky {}',
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    artifactId = created.value.id;
    const filed = await registry
      .withPrincipal({ id: 'user_bob' })
      .report(artifactId, { reason: REASON });
    if (!filed.ok) throw new Error(filed.error.message);
    reportId = filed.value.id;

    out = [];
    err = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      out.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line) => {
      err.push(String(line));
    });
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Exit(code as number | undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the reports in full for the administrator, with the open count', async () => {
    await reportListCommand({ format: 'json' });
    const listed = JSON.parse(out.join('\n')) as Record<string, unknown>[];
    expect(listed).toEqual([
      expect.objectContaining({
        id: reportId,
        artifact: artifactId,
        status: 'open',
        reporter: 'user_bob',
        reason: REASON,
      }),
    ]);

    out.length = 0;
    await reportListCommand({});
    expect(err.join('\n')).toContain('1 open report in the registry');
  });

  it('resolves a report with a note, leaving the artifact as it was', async () => {
    await reportResolveCommand(reportId, {
      note: 'Token revoked; version yanked',
    });
    expect(out.join('\n')).toContain(`Resolved report ${reportId}`);
    const listed = await registry.listReports({ status: 'resolved' });
    expect(listed.ok && listed.value[0]).toMatchObject({
      resolvedBy: 'local:ada',
      resolution: 'Token revoked; version yanked',
    });
    const version = await registry.getVersion(artifactId, '1.0.0');
    expect(version.ok && version.value?.yanked).toBe(false);
  });

  it('refuses to resolve without a note, or twice', async () => {
    await expect(reportResolveCommand(reportId, {})).rejects.toThrow(Exit);
    expect(err.join('\n')).toContain('no --note');
    await reportResolveCommand(reportId, { note: 'Handled' });
    err.length = 0;
    await expect(
      reportResolveCommand(reportId, { note: 'Again' })
    ).rejects.toThrow(Exit);
    expect(err.join('\n')).toContain('already resolved');
  });

  it('forgets the reporters past the retention', async () => {
    await reportForgetCommand({});
    expect(out.join('\n')).toContain('Set to null the reporter of 0 reports');
  });

  it('pcl skill report refuses a reason the route would refuse, before opening anything', async () => {
    await expect(
      skillReportCommand('@acme/tools/leaky', {
        reason: 'First line\nsecond line of the reason',
      })
    ).rejects.toThrow(Exit);
    expect(err.join('\n')).toContain('line breaks included');
  });
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

function cli(
  dir: string,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: dir, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stdout, stderr });
      }
    );
  });
}

describe('pcl registry report (dispatch)', () => {
  it(
    'lists, refuses a resolve without its note, and resolves, through the real argv',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-registry-report-'));
      writeFileSync(
        join(dir, 'pcl.json'),
        JSON.stringify({ name: 'probe', version: '1.0.0' })
      );
      const init = await cli(
        dir,
        'registry',
        'init',
        '--backend',
        'json-file',
        '--db',
        'registry.json',
        '--scope',
        'local'
      );
      expect(init.code, init.stdout + init.stderr).toBe(0);
      const backend = new JSONFileBackend({
        filePath: join(dir, 'registry.json'),
      });
      const connected = await backend.connect();
      if (!connected.ok) throw new Error(connected.error.message);
      const id = randomUUID();
      const now = new Date();
      const filed = await backend.fileReport(
        {
          id,
          artifactId: 'some-artifact',
          version: null,
          reporterPrincipalId: 'user_bob',
          reason: REASON,
          filedAt: now,
        },
        { since: new Date(now.getTime() - 86_400_000), limit: 20 }
      );
      if (!filed.ok) throw new Error(filed.error.message);
      await backend.disconnect();

      const list = await cli(dir, 'registry', 'report', 'list', '-f', 'json');
      expect(list.code, list.stderr).toBe(0);
      expect(JSON.parse(list.stdout)).toEqual([
        expect.objectContaining({ id, status: 'open', reporter: 'user_bob' }),
      ]);

      const noNote = await cli(dir, 'registry', 'report', 'resolve', id);
      expect(noNote.code).toBe(2);
      expect(noNote.stderr).toContain('No --note specified');

      const mixed = await cli(
        dir,
        'registry',
        'report',
        'forget',
        '--status',
        'open'
      );
      expect(mixed.code).toBe(2);

      const resolved = await cli(
        dir,
        'registry',
        'report',
        'resolve',
        id,
        '--note',
        'Handled'
      );
      expect(resolved.code, resolved.stderr).toBe(0);
      const open = await cli(
        dir,
        'registry',
        'report',
        'list',
        '--status',
        'open',
        '-f',
        'json'
      );
      expect(JSON.parse(open.stdout)).toEqual([]);
    },
    TIMEOUT
  );
});
