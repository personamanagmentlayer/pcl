/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The registry's audit trail (ADR-075)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every mutation `RegistryManager` is asked for is recorded on every backend:
 * `authorized` before the effect, `completed` or `failed` after, `denied` for
 * a refusal. An entry that cannot be written refuses the change. Entries name
 * identifiers and versions, never content. Retention is bounded: swept on
 * every write, purged on demand. Only an administrator reads or purges.
 *
 * Exercised: memory, JSON-file, SQLite (Node's engine behind the
 * `better-sqlite3` API, migrated by `connect()` from the shipped files) and
 * MongoDB (the in-memory driver). PostgreSQL: the SQL sent to a mock pool,
 * since no server and no `pg` exist on this host.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  type AuditEntry,
  MAX_AUDIT_RETENTION_DAYS,
} from '../../src/registry/audit';
import { JSONFileBackend } from '../../src/registry/backends/json-file';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { MongoDBBackend } from '../../src/registry/backends/mongodb';
import { PostgreSQLBackend } from '../../src/registry/backends/postgresql';
import { SQLiteBackend } from '../../src/registry/backends/sqlite';
import {
  ArtifactType,
  type IBackend,
  type NewArtifact,
} from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { Err } from '../../src/types';
import { registerUser } from '../http/helpers/accounts.js';
import { resetFakeMongo } from './backends/mongodb-fake-driver';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } = await import('./backends/node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});
vi.mock('mongodb', async () => import('./backends/mongodb-fake-driver'));

const pgQuery = vi.fn();
vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return {
      query: pgQuery,
      connect: vi.fn(),
      end: vi.fn(),
    };
  }),
}));

const ADMIN = { id: 'local:ada', admin: true };
const SECRET_SOURCE = 'persona Auditor { intent: "confidential-source-text" }';
const SECRET_DESCRIPTION = 'confidential-description-text';

function draft(name = 'Auditor'): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name,
      version: '1.0.0',
      tags: ['audit'],
      description: SECRET_DESCRIPTION,
    },
    source: SECRET_SOURCE,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  };
}

const value = <T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } }
): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

/** Every entry, oldest first, as `[action, outcome]`. */
async function trail(
  registry: RegistryManager,
  artifactId?: string
): Promise<[string, string][]> {
  const page = value(
    await registry.queryAudit({
      offset: 0,
      limit: 1000,
      ...(artifactId !== undefined && { artifactId }),
    })
  );
  return [...page].reverse().map((entry) => [entry.action, entry.outcome]);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVERY BACKEND
// ═══════════════════════════════════════════════════════════════════════════════

interface Opened {
  readonly backend: IBackend;
  readonly cleanup: () => void;
}

const backends: [string, () => Promise<Opened>][] = [
  [
    'memory',
    async () => ({ backend: new MemoryBackend(), cleanup: () => undefined }),
  ],
  [
    'json-file',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-audit-json-'));
      return {
        backend: new JSONFileBackend({ filePath: join(dir, 'registry.json') }),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  ],
  [
    'sqlite',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-audit-sqlite-'));
      return {
        backend: new SQLiteBackend({ filename: join(dir, 'registry.db') }),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  ],
  [
    'mongodb (in-memory driver)',
    async () => {
      resetFakeMongo();
      return {
        backend: new MongoDBBackend({
          uri: 'mongodb://fake:27017',
          database: 'pcl',
        }),
        cleanup: () => undefined,
      };
    },
  ],
];

describe.each(backends)('audit trail on %s', (_name, open) => {
  let opened: Opened;
  let admin: RegistryManager;

  beforeEach(async () => {
    opened = await open();
    value(await opened.backend.connect());
    admin = new RegistryManager({ backend: opened.backend, principal: ADMIN });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await opened.backend.disconnect();
    opened.cleanup();
  });

  it('records each mutation before and after its effect', async () => {
    const created = value(await admin.create(draft()));
    const id = created.id;
    value(
      await admin.update(id, {
        metadata: { ...created.metadata, version: '1.1.0' },
      })
    );
    value(await admin.yank(id, '1.1.0', 'broken build'));
    value(await admin.unyank(id, '1.1.0'));
    value(
      await admin.setAccess(id, {
        owner: ADMIN.id,
        editors: ['bob'],
        viewers: [],
      })
    );
    value(await admin.star(id));
    value(await admin.unstar(id));
    value(await admin.delete(id));
    value(await admin.restore(id));
    value(await admin.purge(id));

    const steps = [
      'artifact.update',
      'version.yank',
      'version.unyank',
      'artifact.share',
      'artifact.star',
      'artifact.unstar',
      'artifact.delete',
      'artifact.restore',
      'artifact.purge',
    ];
    expect(await trail(admin, id)).toEqual([
      // The opening entry of a creation has no id yet; its closing one does.
      ['artifact.create', 'completed'],
      ...steps.flatMap((action) => [
        [action, 'authorized'],
        [action, 'completed'],
      ]),
    ]);
    // Outlives the purge of the artefact it names.
    expect(value(await admin.read(id))).toBeNull();

    const all = value(await admin.queryAudit({ offset: 0, limit: 1000 }));
    expect(all).toHaveLength(20);
    for (const entry of all) {
      expect(entry.principal).toBe(ADMIN.id);
      // Outside the HTTP API: no client.
      expect(entry.ipAddress).toBeNull();
      expect(entry.userAgent).toBeNull();
    }
    const yank = all.find(
      (entry) =>
        entry.action === 'version.yank' && entry.outcome === 'completed'
    )!;
    expect(yank.details).toEqual({ version: '1.1.0', reason: 'broken build' });
    const update = all.find((entry) => entry.action === 'artifact.update')!;
    expect(update.details).toEqual({
      fields: ['metadata'],
      version: '1.1.0',
      published: true,
    });
  });

  it('stores no content: neither source nor description reaches an entry', async () => {
    const created = value(await admin.create(draft()));
    value(
      await admin.update(created.id, {
        source: `${SECRET_SOURCE} `,
        metadata: { ...created.metadata, version: '2.0.0' },
      })
    );
    const all = value(await admin.queryAudit({ offset: 0, limit: 1000 }));
    const serialized = JSON.stringify(all);
    expect(serialized).not.toContain('confidential-source-text');
    expect(serialized).not.toContain(SECRET_DESCRIPTION);
  });

  it('records a refused change as denied, and makes none', async () => {
    const created = value(await admin.create(draft()));
    const mallory = admin.withPrincipal({ id: 'mallory' });

    const refused = await mallory.delete(created.id);
    expect(refused.ok && refused.value).toBe(false);
    expect((await mallory.yank(created.id, '1.0.0')).ok).toBe(false);

    const denied = value(
      await admin.queryAudit({ offset: 0, limit: 10, principal: 'mallory' })
    );
    expect(denied.map((entry) => [entry.action, entry.outcome]).sort()).toEqual(
      [
        ['artifact.delete', 'denied'],
        ['version.yank', 'denied'],
      ]
    );
    expect(denied.every((entry) => entry.artifactId === created.id)).toBe(true);
    expect(value(await admin.read(created.id))?.deleted).toBe(false);
  });

  it('answers newest first, filtered and paginated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'));
    const first = value(await admin.create(draft('First')));
    vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'));
    value(await admin.create(draft('Second')));
    vi.setSystemTime(new Date('2026-12-03T00:00:00.000Z'));
    value(await admin.delete(first.id));

    const page = value(
      await admin.queryAudit({
        offset: 1,
        limit: 2,
        since: new Date('2026-12-02T00:00:00.000Z'),
      })
    );
    expect(page.map((entry) => entry.at.toISOString())).toEqual([
      '2026-12-03T00:00:00.000Z',
      '2026-12-02T00:00:00.000Z',
    ]);
    const deletions = value(
      await admin.queryAudit({
        offset: 0,
        limit: 10,
        action: 'artifact.delete',
        until: new Date('2026-12-03T00:00:00.001Z'),
      })
    );
    expect(deletions).toHaveLength(2);
  });

  it('sweeps what is past the window on the next write, and purges on demand', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const kept = new RegistryManager({
      backend: opened.backend,
      principal: ADMIN,
      auditRetentionDays: 30,
    });
    value(await kept.create(draft('Old')));
    expect(
      value(await kept.queryAudit({ offset: 0, limit: 100 }))
    ).toHaveLength(2);

    // 31 days on: the next write removes what is older than 30 days.
    vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
    value(await kept.create(draft('New')));
    const after = value(await kept.queryAudit({ offset: 0, limit: 100 }));
    expect(
      after.every((entry) => entry.at >= new Date('2026-01-02T00:00:00.000Z'))
    ).toBe(true);
    expect(after).toHaveLength(2);

    // 31 more days, no write: the purge's own opening entry sweeps what is
    // past the window, and the purge is itself recorded.
    vi.setSystemTime(new Date('2026-03-04T00:00:00.000Z'));
    value(await kept.purgeAudit());
    expect(await trail(kept)).toEqual([
      ['audit.purge', 'authorized'],
      ['audit.purge', 'completed'],
    ]);
  });

  it('purges every entry before a cutoff, and answers how many', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    value(await admin.create(draft('One')));
    value(await admin.create(draft('Two')));
    vi.setSystemTime(new Date('2026-01-10T00:00:00.000Z'));
    value(await admin.create(draft('Three')));

    expect(
      value(
        await opened.backend.purgeAudit(new Date('2026-01-05T00:00:00.000Z'))
      )
    ).toBe(4);
    expect(
      value(await admin.queryAudit({ offset: 0, limit: 100 })).map((entry) =>
        entry.at.toISOString()
      )
    ).toEqual(['2026-01-10T00:00:00.000Z', '2026-01-10T00:00:00.000Z']);
  });

  it('removes at most the sweep limit on one write', async () => {
    const old = new Date('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 5; i += 1) {
      value(
        await opened.backend.appendAudit(
          {
            id: `00000000-0000-7000-8000-00000000000${i}`,
            at: old,
            principal: 'local:ada',
            action: 'artifact.delete',
            outcome: 'completed',
            artifactId: null,
            details: {},
            ipAddress: null,
            userAgent: null,
          },
          { before: new Date(0), limit: 0 }
        )
      );
    }
    value(
      await opened.backend.appendAudit(
        {
          id: '00000000-0000-7000-8000-000000000009',
          at: new Date('2026-06-01T00:00:00.000Z'),
          principal: 'local:ada',
          action: 'artifact.delete',
          outcome: 'completed',
          artifactId: null,
          details: {},
          ipAddress: null,
          userAgent: null,
        },
        { before: new Date('2026-03-01T00:00:00.000Z'), limit: 2 }
      )
    );
    expect(
      value(await opened.backend.queryAudit({ offset: 0, limit: 100 }))
    ).toHaveLength(4);
  });

  it('lets only an administrator read or purge the trail', async () => {
    const user = admin.withPrincipal({ id: 'bob' });
    for (const result of [
      await user.queryAudit({ offset: 0, limit: 10 }),
      await user.purgeAudit(),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('FORBIDDEN');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              FAIL CLOSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('an entry that cannot be written refuses the change', () => {
  /** A memory backend whose audit store fails, from the `failAt`-th write on. */
  function failing(failAt: number): MemoryBackend {
    const backend = new MemoryBackend();
    let writes = 0;
    const append = backend.appendAudit.bind(backend);
    backend.appendAudit = async (entry, sweep) => {
      writes += 1;
      return writes >= failAt
        ? Err({ code: 'IO_ERROR', message: 'disk full' })
        : append(entry, sweep);
    };
    return backend;
  }

  it('creates nothing when the opening entry fails', async () => {
    const backend = failing(1);
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });

    const created = await registry.create(draft());
    expect(created.ok).toBe(false);
    if (!created.ok) {
      expect(created.error.code).toBe('REGISTRY_ERROR');
      expect(created.error.message).toContain(
        'The audit trail could not record artifact.create (authorized), so it is refused'
      );
    }
    expect(backend.artifacts.size).toBe(0);
  });

  it('deletes nothing when the opening entry fails', async () => {
    const backend = failing(3);
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });
    const created = value(await registry.create(draft()));

    expect((await registry.delete(created.id)).ok).toBe(false);
    expect(backend.artifacts.get(created.id)?.deleted).toBe(false);
  });

  it('says a completed change is committed when its closing entry fails', async () => {
    const backend = failing(2);
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });

    const created = await registry.create(draft());
    expect(created.ok).toBe(false);
    if (!created.ok) expect(created.error.details?.committed).toBe(true);
    expect(backend.artifacts.size).toBe(1);
  });

  it('records a failed effect as failed', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });
    const created = value(await registry.create(draft()));
    backend.delete = async () => Err({ code: 'IO_ERROR', message: 'gone' });

    expect((await registry.delete(created.id)).ok).toBe(false);
    const [last] = value(await registry.queryAudit({ offset: 0, limit: 1 }));
    expect(last).toMatchObject({
      action: 'artifact.delete',
      outcome: 'failed',
      details: { error: 'IO_ERROR' },
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ACCOUNTS
// ═══════════════════════════════════════════════════════════════════════════════

describe('account operations are recorded, never their secrets', () => {
  it('records creation, password change, session revocation and erasure', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });
    const accounts = registry.accounts();

    value(
      await accounts.createAccount({
        id: 'u-1',
        username: 'ada',
        email: 'ada@example.test',
        passwordHash: 'secret-hash-one',
        roles: ['user'],
      })
    );
    value(
      await accounts.updateAccount('u-1', { passwordHash: 'secret-hash-two' })
    );
    value(await accounts.deleteSessions('u-1'));
    value(await accounts.deleteAccount('u-1'));

    const all = value(await registry.queryAudit({ offset: 0, limit: 100 }));
    expect(
      [...all]
        .reverse()
        .map((entry) => [entry.action, entry.outcome, entry.details.account])
    ).toEqual([
      ['account.create', 'authorized', 'u-1'],
      ['account.create', 'completed', 'u-1'],
      ['account.update', 'authorized', 'u-1'],
      ['account.update', 'completed', 'u-1'],
      ['session.revoke', 'authorized', 'u-1'],
      ['session.revoke', 'completed', 'u-1'],
      ['account.delete', 'authorized', 'u-1'],
      ['account.delete', 'completed', 'u-1'],
    ]);
    const serialized = JSON.stringify(all);
    expect(serialized).not.toContain('secret-hash');
    expect(serialized).not.toContain('ada@example.test');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

describe('the retention window', () => {
  it.each([0, -1, 1.5, MAX_AUDIT_RETENTION_DAYS + 1, Number.NaN])(
    'refuses %s days',
    (days) => {
      expect(
        () =>
          new RegistryManager({
            backend: new MemoryBackend(),
            principal: ADMIN,
            auditRetentionDays: days,
          })
      ).toThrow(
        'auditRetentionDays must be a whole number of days from 1 to 3650'
      );
    }
  );

  it('defaults to 90 days, and a view keeps its manager’s', () => {
    const registry = new RegistryManager({
      backend: new MemoryBackend(),
      principal: ADMIN,
    });
    expect(registry.auditRetentionDays).toBe(90);
    const custom = new RegistryManager({
      backend: new MemoryBackend(),
      principal: ADMIN,
      auditRetentionDays: 7,
    });
    expect(custom.withPrincipal({ id: 'bob' }).auditRetentionDays).toBe(7);
  });

  it('refuses a query outside its bounds', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({ backend, principal: ADMIN });
    const refused = await registry.queryAudit({ offset: 0, limit: 5000 });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              HTTP ORIGIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('an entry caused over HTTP names its client', () => {
  it('records the socket address and the user agent, never a forwarded address', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({
      backend,
      principal: { id: 'http-test-base' },
    });
    const admin = registry.withPrincipal(ADMIN);
    const app = new HTTPRegistryServer({ port: 0, registry }).getApp();
    const token = await registerUser(app, 'auditor1');

    const response = await request(app)
      .post('/api/v1/artifacts')
      .set('Authorization', `Bearer ${token}`)
      .set('User-Agent', 'pcl-audit-test/1.0')
      .set('X-Forwarded-For', '203.0.113.9')
      .send({
        type: 'persona',
        metadata: {
          name: 'Audited',
          description: 'A persona whose creation is audited',
          version: '1.0.0',
          tags: [],
        },
        source: 'persona Audited { name: "x" }',
        published: false,
      });
    expect(response.status).toBe(201);

    const created = value(
      await admin.queryAudit({
        offset: 0,
        limit: 10,
        action: 'artifact.create',
      })
    ) as AuditEntry[];
    expect(created).toHaveLength(2);
    for (const entry of created) {
      expect(entry.userAgent).toBe('pcl-audit-test/1.0');
      expect(entry.ipAddress).toMatch(/^(::ffff:)?127\.0\.0\.1$|^::1$/);
      expect(entry.ipAddress).not.toBe('203.0.113.9');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              POSTGRESQL (mock pool)
// ═══════════════════════════════════════════════════════════════════════════════

describe('PostgreSQLBackend audit SQL (mock pool)', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    pgQuery.mockReset();
    pgQuery.mockImplementation(async (sql: string) =>
      String(sql).includes('pcl_schema_version')
        ? { rows: [{ version: 19 }], rowCount: 1 }
        : { rows: [], rowCount: 0 }
    );
    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'pcl',
      user: 'pcl',
      password: 'not-a-secret',
    });
    value(await backend.connect());
  });

  const entry: AuditEntry = {
    id: '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69',
    at: new Date('2026-12-19T10:00:00.000Z'),
    principal: 'local:ada',
    action: 'artifact.delete',
    outcome: 'authorized',
    artifactId: 'a-1',
    details: { version: '1.0.0' },
    ipAddress: '127.0.0.1',
    userAgent: 'ua',
  };

  it('writes the entry and its bounded sweep in one statement, on the pool', async () => {
    const before = new Date('2026-09-20T10:00:00.000Z');
    value(await backend.appendAudit(entry, { before, limit: 100 }));
    const [[sql, params]] = pgQuery.mock.calls.filter(([text]) =>
      String(text).includes('INSERT INTO audit_log')
    );
    expect(String(sql)).toMatch(/WITH swept AS \(\s*DELETE FROM audit_log/);
    expect(String(sql)).toContain('ORDER BY at LIMIT $11');
    expect(params).toEqual([
      entry.id,
      entry.at,
      'local:ada',
      'artifact.delete',
      'authorized',
      'a-1',
      '{"version":"1.0.0"}',
      '127.0.0.1',
      'ua',
      before,
      100,
    ]);
  });

  it('reads a page with bound filters, newest first, and maps the rows', async () => {
    pgQuery.mockImplementation(async (sql: string) =>
      String(sql).includes('FROM audit_log')
        ? {
            rows: [
              {
                id: entry.id,
                at: entry.at,
                principal: entry.principal,
                action: entry.action,
                outcome: entry.outcome,
                artifact_id: entry.artifactId,
                details: entry.details,
                ip_address: entry.ipAddress,
                user_agent: entry.userAgent,
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 }
    );
    const page = value(
      await backend.queryAudit({
        offset: 20,
        limit: 10,
        principal: 'local:ada',
        since: entry.at,
      })
    );
    expect(page).toEqual([entry]);
    const [[sql, params]] = pgQuery.mock.calls.filter(([text]) =>
      String(text).includes('FROM audit_log')
    );
    expect(String(sql)).toContain('WHERE principal = $1 AND at >= $2');
    expect(String(sql)).toContain('ORDER BY at DESC, id DESC');
    expect(String(sql)).toContain('LIMIT $3 OFFSET $4');
    expect(params).toEqual(['local:ada', entry.at, 10, 20]);
  });

  it('purges by a bound cutoff and answers the count', async () => {
    pgQuery.mockImplementation(async (sql: string) =>
      String(sql).startsWith('DELETE FROM audit_log')
        ? { rows: [], rowCount: 4 }
        : { rows: [], rowCount: 0 }
    );
    const before = new Date('2026-09-20T10:00:00.000Z');
    expect(value(await backend.purgeAudit(before))).toBe(4);
    expect(pgQuery).toHaveBeenCalledWith(
      'DELETE FROM audit_log WHERE at < $1',
      [before]
    );
  });
});
