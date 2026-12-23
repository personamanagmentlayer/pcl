/**
 * `pcl registry audit list|purge` (ADR-075): the operator's view of the
 * registry's audit trail, through the configured registry.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

let registry: RegistryManager;

vi.mock('../../../src/cli/config/registry', () => ({
  createRegistry: async () => registry,
}));

const { auditListCommand, auditPurgeCommand, auditQueryOf } =
  await import('../../../src/cli/commands/registry/audit');

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('pcl registry audit', () => {
  let out: string[];
  let err: string[];

  beforeEach(async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    registry = new RegistryManager({
      backend,
      principal: { id: 'local:ada', admin: true },
      auditRetentionDays: 30,
    });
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
    vi.useRealTimers();
  });

  const create = async (name: string) => {
    const created = await registry.create({
      type: ArtifactType.PERSONA,
      metadata: { name, version: '1.0.0', tags: [] },
      source: `persona ${name} {}`,
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    return created.value.id;
  };

  it('lists one page as JSON, newest first, filtered by artefact', async () => {
    const first = await create('First');
    await create('Second');

    await auditListCommand({ artifact: first, format: 'json' });

    const listed = JSON.parse(out.join('\n')) as {
      action: string;
      outcome: string;
      artifact: string;
      principal: string;
    }[];
    expect(listed).toEqual([
      expect.objectContaining({
        action: 'artifact.create',
        outcome: 'completed',
        artifact: first,
        principal: 'local:ada',
      }),
    ]);
  });

  it('refuses an unknown action and a date that is not one, before reading', () => {
    expect(() => auditQueryOf({ action: 'artifact.explode' })).toThrow(Exit);
    expect(err.join('\n')).toContain('Unknown audit action "artifact.explode"');
    expect(() => auditQueryOf({ since: 'yesterday' })).toThrow(Exit);
    expect(err.join('\n')).toContain('--since is not a date: "yesterday"');
  });

  it('builds the query the options name', () => {
    expect(
      auditQueryOf({
        principal: 'bob',
        action: 'version.yank',
        since: '2026-12-01',
        until: '2026-12-02T00:00:00Z',
        limit: 5,
        offset: 10,
      })
    ).toEqual({
      principal: 'bob',
      action: 'version.yank',
      since: new Date('2026-12-01T00:00:00.000Z'),
      until: new Date('2026-12-02T00:00:00.000Z'),
      limit: 5,
      offset: 10,
    });
  });

  it('purges what is past the window, and says how much', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    await create('Old');
    vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));

    await auditPurgeCommand({ force: true });

    // The purge's own opening entry swept the two old ones first.
    expect(out.join('\n')).toMatch(/Removed 0 audit entries/);
    const page = await registry.queryAudit({ offset: 0, limit: 10 });
    expect(page.ok && page.value.map((entry) => entry.action)).toEqual([
      'audit.purge',
      'audit.purge',
    ]);
  });

  it('fails with the registry’s refusal for a principal that is not admin', async () => {
    registry = registry.withPrincipal({ id: 'bob' });
    await expect(auditListCommand({})).rejects.toThrow(Exit);
    expect(err.join('\n')).toContain('administrators only');
  });
});
