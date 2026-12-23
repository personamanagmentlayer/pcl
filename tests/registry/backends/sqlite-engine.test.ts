/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — SQLite backend on a real SQLite engine, beyond the shared contract
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `contract.test.ts` runs the cases every backend shares. This file covers what
 * is particular to the SQLite backend's SQL: the refusals it makes before any
 * SQL runs, bound parameters under hostile input, the label tables an update
 * replaces, the zone of the timestamps SQLite writes, and the version snapshot
 * trigger the shipped schema installs.
 *
 * The engine is Node's built-in SQLite behind the `better-sqlite3` API (see
 * `node-sqlite-driver.ts` for what that does and does not prove).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import type { Artifact, Query } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } = await import('./node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

function artifact(slug: string, overrides: Partial<NewArtifact> = {}) {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name: slug,
      slug,
      version: '1.0.0',
      tags: ['data'],
    },
    source: `persona ${slug} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
  } satisfies NewArtifact;
}

describe('SQLiteBackend on a real SQLite engine', () => {
  let backend: SQLiteBackend;

  beforeEach(async () => {
    backend = new SQLiteBackend({ filename: ':memory:' });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
  });

  afterEach(async () => {
    await backend.disconnect();
  });

  async function create(slug: string, overrides: Partial<NewArtifact> = {}) {
    const result = await backend.create(artifact(slug, overrides));
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  // ── Refusals made before any SQL runs ──────────────────────────────────────

  it('refuses a custom-metadata filter instead of ignoring it', async () => {
    await create('a');
    const query: Query = { filter: { custom: { tier: 'gold' } } };

    for (const result of [
      await backend.find(query),
      await backend.count(query),
      await backend.findOne(query),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_IMPLEMENTED');
        expect(result.error.message).toContain('custom metadata');
      }
    }
  });

  it('accepts an empty custom filter, which constrains nothing', async () => {
    await create('a');
    const found = await backend.find({ filter: { custom: {} } });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toHaveLength(1);
  });

  it.each([
    [{ offset: -1, limit: 10 }],
    [{ offset: 0, limit: -1 }],
    [{ offset: 0.5, limit: 1 }],
    [{ offset: 0, limit: Number.NaN }],
  ])(
    'refuses pagination %o rather than reading it as "no limit"',
    async (pagination) => {
      await create('a');
      const found = await backend.find({ pagination });
      expect(found.ok).toBe(false);
      if (!found.ok) expect(found.error.code).toBe('VALIDATION_ERROR');
    }
  );

  it('refuses a sort field or order outside the contract', async () => {
    const field = await backend.find({
      sort: { field: 'source; DROP TABLE artifacts', order: 'asc' } as never,
    });
    expect(field.ok).toBe(false);
    if (!field.ok) expect(field.error.code).toBe('VALIDATION_ERROR');

    const order = await backend.find({
      sort: { field: 'name', order: 'sideways' } as never,
    });
    expect(order.ok).toBe(false);
    if (!order.ok) expect(order.error.code).toBe('VALIDATION_ERROR');

    // The table is still there: nothing reached SQL.
    expect((await backend.count({})).ok).toBe(true);
  });

  it('counts while ignoring a sort it would never apply', async () => {
    await create('a');
    const counted = await backend.count({
      sort: { field: 'nonsense', order: 'asc' } as never,
    });
    expect(counted.ok).toBe(true);
    if (counted.ok) expect(counted.value).toBe(1);
  });

  // ── Bound parameters ───────────────────────────────────────────────────────

  it('binds filter values: hostile input matches nothing and changes nothing', async () => {
    await create('a');
    const hostile = "x') OR 1=1 --";

    for (const filter of [
      { tags: [hostile] },
      { skills: [hostile] },
      { author: hostile },
      { organization: hostile },
      { type: hostile as ArtifactType },
    ]) {
      const found = await backend.find({ filter });
      expect(found.ok).toBe(true);
      if (found.ok) expect(found.value).toEqual([]);
    }

    const counted = await backend.count({});
    if (counted.ok) expect(counted.value).toBe(1);
  });

  it('matches nothing for an empty type union', async () => {
    await create('a');
    const found = await backend.find({ filter: { type: [] } });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toEqual([]);
  });

  it('does not match an artefact without skills against a skills filter', async () => {
    await create('none');
    const found = await backend.find({ filter: { skills: ['statistics'] } });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value).toEqual([]);
  });

  // ── Update ─────────────────────────────────────────────────────────────────

  it('replaces the labels an update names and keeps the others', async () => {
    const created = await create('a', {
      metadata: {
        name: 'a',
        slug: 'a',
        version: '1.0.0',
        tags: ['old', 'kept'],
        skills: ['s1'],
      },
    });

    const updated = await backend.update(created.id, {
      metadata: { tags: ['new', 'new', 'kept'] },
    });
    if (!updated.ok) throw new Error(updated.error.message);
    expect([...updated.value.metadata.tags].sort()).toEqual(['kept', 'new']);
    expect(updated.value.metadata.skills).toEqual(['s1']);

    const byOld = await backend.find({ filter: { tags: ['old'] } });
    if (byOld.ok) expect(byOld.value).toEqual([]);
    const byNew = await backend.find({ filter: { tags: ['new'] } });
    if (byNew.ok) expect(byNew.value.map((a) => a.id)).toEqual([created.id]);
  });

  it('writes every scalar field an update names', async () => {
    const created = await create('a');
    const seen = new Date('2026-06-01T12:00:00.000Z');

    const updated = await backend.update(created.id, {
      type: ArtifactType.TEAM,
      metadata: {
        description: 'd',
        author: 'ada',
        authorEmail: 'ada@example.test',
        organization: 'acme',
        license: 'MIT',
        repository: 'https://example.test/r',
        homepage: 'https://example.test',
        custom: { tier: 'gold' },
      },
      stats: { stars: 4, views: 9, lastAccessed: seen },
      deleted: true,
    });
    if (!updated.ok) throw new Error(updated.error.message);

    const value = updated.value;
    expect(value.type).toBe(ArtifactType.TEAM);
    expect(value.metadata).toMatchObject({
      name: 'a',
      description: 'd',
      author: 'ada',
      authorEmail: 'ada@example.test',
      organization: 'acme',
      license: 'MIT',
      repository: 'https://example.test/r',
      homepage: 'https://example.test',
      custom: { tier: 'gold' },
    });
    expect(value.stats).toMatchObject({ downloads: 0, stars: 4, views: 9 });
    expect(value.stats.lastAccessed?.getTime()).toBe(seen.getTime());
    expect(value.deleted).toBe(true);
  });

  it('refuses an update to a slug another artefact holds', async () => {
    await create('taken');
    const other = await create('free');

    const updated = await backend.update(other.id, {
      metadata: { slug: 'taken' },
    });
    expect(updated.ok).toBe(false);
    if (!updated.ok) {
      expect(updated.error.code).toBe('DUPLICATE');
      expect(updated.error.message).toContain('taken');
    }
  });

  it('collapses repeated labels on create instead of failing the insert', async () => {
    const created = await create('a', {
      metadata: { name: 'a', slug: 'a', version: '1.0.0', tags: ['x', 'x'] },
    });
    expect(created.metadata.tags).toEqual(['x']);
  });

  // ── Timestamps ─────────────────────────────────────────────────────────────

  it('reads the UTC timestamps SQLite writes as UTC, not as local time', async () => {
    // `datetime('now')` has no zone suffix; read as local time, it shifted
    // every timestamp by the host offset.
    const before = Date.now();
    const created = await create('a');
    const after = Date.now();

    // SQLite stores whole seconds.
    expect(created.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(created.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
  });

  // ── Versions ───────────────────────────────────────────────────────────────

  it('round-trips a changelog, and omits one that was not given', async () => {
    const parent = await create('a');

    const withLog = await backend.createVersion({
      artifactId: parent.id,
      version: '1.0.0',
      source: 's',
      changelog: 'first',
      published: false,
    });
    if (!withLog.ok) throw new Error(withLog.error.message);
    expect(withLog.value.changelog).toBe('first');

    const without = await backend.createVersion({
      artifactId: parent.id,
      version: '1.1.0',
      source: 's',
      published: false,
    });
    if (!without.ok) throw new Error(without.error.message);
    expect('changelog' in without.value).toBe(false);
  });

  it('keeps versions that are not semver after every valid one, in insertion order', async () => {
    const parent = await create('a');
    for (const version of ['zeta', '1.0.0', 'alpha', '2.0.0']) {
      const written = await backend.createVersion({
        artifactId: parent.id,
        version,
        source: 's',
        published: false,
      });
      expect(written.ok).toBe(true);
    }

    const listed = await backend.listVersions(parent.id);
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value.map((v) => v.version)).toEqual([
      '2.0.0',
      '1.0.0',
      'zeta',
      'alpha',
    ]);
  });

  it('accepts a version for a soft-deleted artefact, which still exists', async () => {
    const parent = await create('a');
    await backend.delete(parent.id);

    const written = await backend.createVersion({
      artifactId: parent.id,
      version: '1.0.0',
      source: 's',
      published: false,
    });
    expect(written.ok).toBe(true);
  });

  // ── Slugs and soft deletes ─────────────────────────────────────────────────

  it('soft-deletes and purges several artefacts that held the same slug', async () => {
    // UNIQUE(slug, deleted) allowed one soft-deleted row per slug: deleting
    // the second artefact to hold a slug failed on the constraint.
    const first = await create('shared');
    expect((await backend.delete(first.id)).ok).toBe(true);
    const second = await create('shared');
    const deleted = await backend.delete(second.id);
    expect(deleted.ok && deleted.value).toBe(true);

    // A live artefact still holds its slug alone.
    const third = await create('shared');
    const clash = await backend.create(artifact('shared'));
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.error.code).toBe('DUPLICATE');

    // Restoring a soft-deleted one while the slug is live is a conflict too.
    const restored = await backend.update(first.id, { deleted: false });
    expect(restored.ok).toBe(false);
    if (!restored.ok) expect(restored.error.code).toBe('DUPLICATE');

    for (const id of [first.id, second.id, third.id]) {
      const purged = await backend.purge(id);
      expect(purged.ok && purged.value).toBe(true);
    }
    const counted = await backend.count({});
    if (counted.ok) expect(counted.value).toBe(0);
  });

  it('never makes two artefacts without a slug conflict', async () => {
    const one = await backend.create(
      artifact('x', { metadata: { name: 'one', version: '1.0.0', tags: [] } })
    );
    const two = await backend.create(
      artifact('y', { metadata: { name: 'two', version: '1.0.0', tags: [] } })
    );
    expect(one.ok && two.ok).toBe(true);
  });

  // ── Labels ─────────────────────────────────────────────────────────────────

  it('round-trips a label containing a comma, in insertion order', async () => {
    // Labels were joined with commas by the view and split on read, so
    // "a,b" came back as two labels.
    const created = await create('a', {
      metadata: {
        name: 'a',
        slug: 'a',
        version: '1.0.0',
        tags: ['zeta', 'comma,inside', 'alpha'],
        skills: ['s,1'],
        keywords: ['k'],
      },
    });
    expect(created.metadata.tags).toEqual(['zeta', 'comma,inside', 'alpha']);
    expect(created.metadata.skills).toEqual(['s,1']);
    expect(created.metadata.keywords).toEqual(['k']);

    const found = await backend.find({ filter: { tags: ['comma,inside'] } });
    if (!found.ok) throw new Error(found.error.message);
    expect(found.value.map((a) => a.metadata.tags)).toEqual([
      ['zeta', 'comma,inside', 'alpha'],
    ]);
  });

  it('records no version of its own when the version changes', async () => {
    // Migration 002 drops the trigger 001 created, which snapshotted the
    // outgoing version on every change — drafts included — while no other
    // backend did. Versions are recorded by `RegistryManager` only.
    const parent = await create('a');
    const updated = await backend.update(parent.id, {
      metadata: { version: '2.0.0' },
    });
    expect(updated.ok).toBe(true);

    const listed = await backend.listVersions(parent.id);
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value).toEqual([]);
  });

  it('refuses to restore an artefact whose slug a live one has taken', async () => {
    const first = await create('taken');
    expect((await backend.delete(first.id)).ok).toBe(true);
    await create('taken');

    const restored = await backend.update(first.id, { deleted: false });
    expect(restored.ok).toBe(false);
    if (!restored.ok) {
      expect(restored.error.code).toBe('DUPLICATE');
      expect(restored.error.message).toContain('"taken"');
      expect(restored.error.cause).toBeInstanceOf(Error);
    }
  });

  it('refuses to read access grants that have no owner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-sqlite-access-'));
    const path = join(dir, 'registry.db');
    const onFile = new SQLiteBackend({ filename: path });
    try {
      if (!(await onFile.connect()).ok) throw new Error('connect failed');
      const created = await onFile.create(
        artifact('a', {
          access: { owner: 'alice', editors: ['bob'], viewers: [] },
        })
      );
      if (!created.ok) throw new Error(created.error.message);
      // Rows no backend writes: the owner removed underneath the grants.
      const raw = new DatabaseSync(path);
      try {
        raw
          .prepare('UPDATE artifacts SET access_owner = NULL WHERE id = ?')
          .run(created.value.id);
      } finally {
        raw.close();
      }
      const read = await onFile.read(created.value.id);
      expect(read.ok).toBe(false);
      if (!read.ok) {
        expect(read.error.code).toBe('REGISTRY_ERROR');
        expect(read.error.message).toContain('no owner');
        expect(read.error.cause).toBeInstanceOf(Error);
      }
    } finally {
      await onFile.disconnect();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE SCHEMA `connect()` APPLIES
// ═══════════════════════════════════════════════════════════════════════════════

const MIGRATIONS_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  'scripts',
  'migrations',
  'sqlite'
);
const MIGRATION = join(MIGRATIONS_DIR, '001_initial_schema.sql');
const ACCESS_MIGRATION = join(MIGRATIONS_DIR, '002_object_access.sql');
const STARS_MIGRATION = join(MIGRATIONS_DIR, '003_artifact_stars.sql');
const ACCOUNTS_MIGRATION = join(MIGRATIONS_DIR, '004_accounts_and_yank.sql');

describe('SQLiteBackend.connect() migrates the database', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-sqlite-migration-'));
    file = join(dir, 'registry.db');
  });

  afterEach(() => {
    // Fails on Windows if a connection were left open on the file.
    rmSync(dir, { recursive: true, force: true });
  });

  /** Reads the file with a connection of its own, then closes it. */
  function inspect<T>(read: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(file);
    try {
      return read(db);
    } finally {
      db.close();
    }
  }

  function userVersion(db: DatabaseSync): number {
    return Number(
      (db.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version
    );
  }

  function objects(db: DatabaseSync): string[] {
    return (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name"
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
  }

  it('applies the shipped migrations to a new file, and records the current version', async () => {
    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    await backend.disconnect();

    // Every object the shipped file declares — read from the file, not from a
    // list kept here — exists in the database.
    const declared = [
      ...readFileSync(MIGRATION, 'utf8').matchAll(
        /CREATE (?:UNIQUE )?(?:TABLE|INDEX|TRIGGER|VIEW) IF NOT EXISTS (\w+)/g
      ),
    ].map((match) => match[1]);
    expect(declared.length).toBeGreaterThan(20);

    inspect((db) => {
      expect(userVersion(db)).toBe(10);
      const present = objects(db);
      // 005: the files of artefacts and versions (ADR-067 D12).
      for (const table of ['artifacts', 'versions']) {
        expect(
          (
            db.prepare(`PRAGMA table_info(${table})`).all() as {
              name: string;
            }[]
          ).map((column) => column.name)
        ).toContain('files');
      }
      // 007: organisations (ADR-079).
      expect(present).toContain('organizations');
      // 004: accounts, sessions, and the yank columns of versions.
      expect(present).toContain('accounts');
      expect(present).toContain('sessions');
      expect(present).toContain('idx_sessions_account');
      const versionColumns = (
        db.prepare('PRAGMA table_info(versions)').all() as { name: string }[]
      ).map((column) => column.name);
      expect(versionColumns).toEqual(
        expect.arrayContaining(['yanked', 'yank_reason', 'yanked_at'])
      );
      for (const name of declared) {
        // Dropped by 002 and 003 respectively.
        if (name === 'trigger_artifacts_version_snapshot') continue;
        if (name === 'trigger_artifacts_updated_at') continue;
        // Dropped with the 001 audit table, which 006 rebuilds.
        if (name.startsWith('idx_audit_log_')) continue;
        expect(present).toContain(name);
      }
      // 006: the audit trail, rebuilt with its own indexes (ADR-075).
      const auditColumns = (
        db.prepare('PRAGMA table_info(audit_log)').all() as { name: string }[]
      ).map((column) => column.name);
      expect(auditColumns).toEqual([
        'id',
        'at',
        'principal',
        'action',
        'outcome',
        'artifact_id',
        'details',
        'ip_address',
        'user_agent',
      ]);
      for (const index of [
        'idx_audit_log_at',
        'idx_audit_log_artifact',
        'idx_audit_log_principal',
      ]) {
        expect(present).toContain(index);
      }
      expect(db.prepare('PRAGMA foreign_key_list(audit_log)').all()).toEqual(
        []
      );
      // 003: the star relation exists, and no trigger rewrites updated_at.
      expect(present).toContain('artifact_stars');
      expect(present).not.toContain('trigger_artifacts_updated_at');
      // 002: the access objects exist, and the version trigger is dropped.
      expect(present).toContain('access_grants');
      expect(present).toContain('idx_access_grants_principal');
      expect(present).not.toContain('trigger_artifacts_version_snapshot');
      // The defective full-text table is gone, and so is the slug constraint
      // that let only one soft-deleted artefact per slug exist.
      expect(present).not.toContain('artifacts_fts');
      expect(present).toContain('idx_artifacts_slug_live');
    });
  });

  it('reopens a migrated file without migrating it again, keeping its data', async () => {
    const first = new SQLiteBackend({ filename: file });
    if (!(await first.connect()).ok) throw new Error('connect failed');
    const created = await first.create(artifact('kept'));
    if (!created.ok) throw new Error(created.error.message);
    await first.disconnect();

    const second = new SQLiteBackend({ filename: file });
    const connected = await second.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const read = await second.read(created.value.id);
    expect(read.ok && read.value?.metadata.slug).toBe('kept');
    await second.disconnect();
  });

  it('refuses registry tables with no schema version, and closes the file', async () => {
    // What a database migrated by hand with the earlier file looks like.
    inspect((db) => {
      db.exec(
        'CREATE TABLE artifacts (id TEXT PRIMARY KEY, slug TEXT, deleted INTEGER, UNIQUE(slug, deleted))'
      );
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    expect(connected.ok).toBe(false);
    if (!connected.ok) {
      expect(connected.error.code).toBe('CONNECTION_ERROR');
      expect(connected.error.message).toContain('no schema version');
      expect(connected.error.message).toContain('artifacts');
    }
    expect(backend.isConnected()).toBe(false);

    // Nothing was added to the foreign schema.
    inspect((db) => {
      expect(userVersion(db)).toBe(0);
      expect(objects(db)).toEqual(['artifacts']);
    });
  });

  it('upgrades a version-1 database to the current version, keeping its data', async () => {
    // A file exactly as 001 alone left it, with one artefact in it.
    inspect((db) => {
      db.exec(readFileSync(MIGRATION, 'utf8'));
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source) VALUES ('old', 'persona', 'Old', 'old', '1.0.0', 'persona Old {}')"
      ).run();
      expect(userVersion(db)).toBe(1);
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const read = await backend.read('old');
    expect(read.ok && read.value?.metadata.slug).toBe('old');
    // Unowned: written before object access existed.
    expect(read.ok && read.value?.access).toBeUndefined();

    const shared = await backend.update('old', {
      access: { owner: 'alice', editors: [], viewers: ['bob'] },
    });
    if (!shared.ok) throw new Error(shared.error.message);
    expect(shared.value.access).toEqual({
      owner: 'alice',
      editors: [],
      viewers: ['bob'],
    });
    await backend.disconnect();

    inspect((db) => {
      expect(userVersion(db)).toBe(10);
      expect(objects(db)).not.toContain('trigger_artifacts_version_snapshot');
    });
  });

  it('applies 002 only together with the version it records', () => {
    // The file ends by recording version 2: a migration that applied its
    // objects without it would be re-run, and fail, on the next connect.
    expect(readFileSync(ACCESS_MIGRATION, 'utf8').trim()).toMatch(
      /PRAGMA user_version = 2;$/
    );
  });

  it('applies 003 only together with the version it records', () => {
    expect(readFileSync(STARS_MIGRATION, 'utf8').trim()).toMatch(
      /PRAGMA user_version = 3;$/
    );
  });

  it('applies 004 only together with the version it records', () => {
    expect(readFileSync(ACCOUNTS_MIGRATION, 'utf8').trim()).toMatch(
      /PRAGMA user_version = 4;$/
    );
  });

  it('upgrades a version-3 database to the current version, keeping artefacts and versions, not yanked', async () => {
    // A file exactly as 001-003 left it, with one artefact and one version.
    inspect((db) => {
      db.exec(readFileSync(MIGRATION, 'utf8'));
      db.exec(readFileSync(ACCESS_MIGRATION, 'utf8'));
      db.exec(readFileSync(STARS_MIGRATION, 'utf8'));
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner) VALUES ('v3', 'persona', 'Three', 'three', '1.0.0', 'persona Three {}', 1, 'alice')"
      ).run();
      db.prepare(
        "INSERT INTO versions (id, artifact_id, version, source, published) VALUES ('ver-1', 'v3', '1.0.0', 'persona Three {}', 1)"
      ).run();
      expect(userVersion(db)).toBe(3);
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const read = await backend.read('v3');
    expect(read.ok && read.value?.access?.owner).toBe('alice');
    const versions = await backend.listVersions('v3');
    if (!versions.ok) throw new Error(versions.error.message);
    expect(versions.value).toHaveLength(1);
    expect(versions.value[0]).toMatchObject({
      version: '1.0.0',
      source: 'persona Three {}',
      published: true,
      yanked: false,
    });
    expect(versions.value[0].yankedAt).toBeUndefined();
    const listed = await backend.find({ filter: { yanked: false } });
    expect(listed.ok && listed.value.map((a) => a.id)).toEqual(['v3']);
    await backend.disconnect();

    inspect((db) => expect(userVersion(db)).toBe(10));
  });

  it('keeps accounts, sessions and a yank across closing and reopening the file', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    const later = new Date('2026-12-25T12:00:00.000Z');
    const digest = `sha256:${'a'.repeat(64)}`;
    const yankedAt = new Date('2026-12-18T09:15:00.000Z');

    const first = new SQLiteBackend({ filename: file });
    if (!(await first.connect()).ok) throw new Error('connect failed');
    const created = await first.create(artifact('durable'));
    if (!created.ok) throw new Error(created.error.message);
    const recorded = await first.createVersion({
      artifactId: created.value.id,
      version: '1.0.0',
      source: 'persona Durable {}',
      published: true,
    });
    if (!recorded.ok) throw new Error(recorded.error.message);
    const yanked = await first.setVersionYank(created.value.id, '1.0.0', {
      at: yankedAt,
      reason: 'wrong gate',
    });
    if (!yanked.ok) throw new Error(yanked.error.message);
    const account = await first.createAccount({
      id: 'user_1_durable',
      username: 'Durable',
      email: 'durable@example.test',
      passwordHash: '$2b$12$hash',
      roles: ['user', 'operator'],
    });
    if (!account.ok) throw new Error(account.error.message);
    const saved = await first.saveSession(
      { digest, accountId: 'user_1_durable', expiresAt: later },
      { now, keep: 5 }
    );
    if (!saved.ok) throw new Error(saved.error.message);
    await first.disconnect();

    const second = new SQLiteBackend({ filename: file });
    const connected = await second.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const found = await second.findAccount({ username: 'durable' });
    expect(found.ok && found.value).toMatchObject({
      id: 'user_1_durable',
      email: 'durable@example.test',
      passwordHash: '$2b$12$hash',
      roles: ['user', 'operator'],
    });
    const version = await second.getVersion(created.value.id, '1.0.0');
    expect(version.ok && version.value).toMatchObject({
      yanked: true,
      yankReason: 'wrong gate',
    });
    expect(version.ok && version.value?.yankedAt?.toISOString()).toBe(
      yankedAt.toISOString()
    );
    const taken = await second.takeSession(digest, now);
    expect(taken.ok && taken.value?.accountId).toBe('user_1_durable');
    expect(taken.ok && taken.value?.expiresAt.toISOString()).toBe(
      later.toISOString()
    );
    // Spent: a third connection finds it gone.
    await second.disconnect();
    const third = new SQLiteBackend({ filename: file });
    if (!(await third.connect()).ok) throw new Error('connect failed');
    const again = await third.takeSession(digest, now);
    expect(again.ok && again.value).toBeNull();
    await third.disconnect();
  });

  it('upgrades a version-5 database to 6, carrying a 001 audit row into the rebuilt trail', async () => {
    inspect((db) => {
      for (const name of [
        '001_initial_schema.sql',
        '002_object_access.sql',
        '003_artifact_stars.sql',
        '004_accounts_and_yank.sql',
        '005_artifact_files.sql',
      ]) {
        db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
      }
      db.prepare(
        "INSERT INTO audit_log (id, user_id, artifact_id, action, details, created_at) VALUES ('old-1', 'local:ada', NULL, 'artifact.delete', '{}', '2026-12-01 10:00:00')"
      ).run();
      expect(userVersion(db)).toBe(5);
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const page = await backend.queryAudit({ offset: 0, limit: 10 });
    await backend.disconnect();

    expect(page.ok && page.value).toEqual([
      {
        id: 'old-1',
        at: new Date('2026-12-01T10:00:00.000Z'),
        principal: 'local:ada',
        action: 'artifact.delete',
        outcome: 'completed',
        artifactId: null,
        details: {},
        ipAddress: null,
        userAgent: null,
      },
    ]);
    inspect((db) => expect(userVersion(db)).toBe(10));
  });

  it('applies 006 only together with the version it records', () => {
    expect(
      readFileSync(join(MIGRATIONS_DIR, '006_audit_trail.sql'), 'utf8').trim()
    ).toMatch(/PRAGMA user_version = 6;$/);
  });

  it('applies 007 only together with the version it records', () => {
    expect(
      readFileSync(join(MIGRATIONS_DIR, '007_organizations.sql'), 'utf8').trim()
    ).toMatch(/PRAGMA user_version = 7;$/);
  });

  it('applies 008 only together with the version it records', () => {
    expect(
      readFileSync(
        join(MIGRATIONS_DIR, '008_package_manifest.sql'),
        'utf8'
      ).trim()
    ).toMatch(/PRAGMA user_version = 8;$/);
  });

  it('applies 009 only together with the version it records', () => {
    expect(
      readFileSync(join(MIGRATIONS_DIR, '009_full_text.sql'), 'utf8').trim()
    ).toMatch(/PRAGMA user_version = 9;$/);
  });

  it('applies 010 only together with the version it records', () => {
    expect(
      readFileSync(
        join(MIGRATIONS_DIR, '010_artifact_reports.sql'),
        'utf8'
      ).trim()
    ).toMatch(/PRAGMA user_version = 10;$/);
  });

  it('upgrades a version-9 database to 10: what it held is kept, and reports are stored', async () => {
    inspect((db) => {
      for (const name of [
        '001_initial_schema.sql',
        '002_object_access.sql',
        '003_artifact_stars.sql',
        '004_accounts_and_yank.sql',
        '005_artifact_files.sql',
        '006_audit_trail.sql',
        '007_organizations.sql',
        '008_package_manifest.sql',
        '009_full_text.sql',
      ]) {
        db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
      }
      expect(userVersion(db)).toBe(9);
      expect(objects(db)).not.toContain('artifact_reports');
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner) VALUES ('v9', 'persona', 'Nine', 'nine', '1.0.0', 'persona Nine {}', 1, 'alice')"
      ).run();
    });

    const backend = new SQLiteBackend({ filename: file });
    if (!(await backend.connect()).ok) throw new Error('connect failed');
    const read = await backend.read('v9');
    expect(read.ok && read.value?.access?.owner).toBe('alice');
    const filedAt = new Date('2026-12-19T10:00:00.000Z');
    const filed = await backend.fileReport(
      {
        id: '5d6f9b0e-1c2a-4e3b-8f4d-0a1b2c3d4e5f',
        artifactId: 'v9',
        version: null,
        reporterPrincipalId: 'user_bob',
        reason: 'Ships a hard-coded token in its source',
        filedAt,
      },
      { since: new Date(filedAt.getTime() - 86_400_000), limit: 20 }
    );
    expect(filed.ok).toBe(true);
    await backend.disconnect();

    inspect((db) => {
      expect(userVersion(db)).toBe(10);
      expect(objects(db)).toEqual(
        expect.arrayContaining([
          'artifact_reports',
          'idx_artifact_reports_open',
          'idx_artifact_reports_reporter',
        ])
      );
    });
  });

  it('upgrades a version-7 database to 8: what it held has no manifest, and a new one round-trips', async () => {
    inspect((db) => {
      for (const name of [
        '001_initial_schema.sql',
        '002_object_access.sql',
        '003_artifact_stars.sql',
        '004_accounts_and_yank.sql',
        '005_artifact_files.sql',
        '006_audit_trail.sql',
        '007_organizations.sql',
      ]) {
        db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
      }
      expect(userVersion(db)).toBe(7);
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner) VALUES ('v7', 'persona', 'Seven', 'seven', '1.0.0', 'persona Seven {}', 1, 'alice')"
      ).run();
      db.prepare(
        "INSERT INTO versions (id, artifact_id, version, source, published) VALUES ('ver7', 'v7', '1.0.0', 'persona Seven {}', 1)"
      ).run();
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const old = await backend.read('v7');
    expect(old.ok && old.value !== null && 'manifest' in old.value).toBe(false);
    const oldVersion = await backend.getVersion('v7', '1.0.0');
    // Recorded before 008: unknown, never an invented empty manifest.
    expect(
      oldVersion.ok &&
        oldVersion.value !== null &&
        'manifest' in oldVersion.value
    ).toBe(false);

    const manifest = {
      dependencies: { 'code-review': '^1.0.0' },
      peerDependencies: { base: '>=2.0.0' },
    };
    const updated = await backend.update('v7', {
      metadata: { version: '1.1.0' },
      manifest,
    });
    expect(updated.ok && updated.value.manifest).toEqual(manifest);
    const recorded = await backend.createVersion({
      artifactId: 'v7',
      version: '1.1.0',
      source: 'persona Seven {}',
      manifest,
      published: true,
    });
    expect(recorded.ok && recorded.value.manifest).toEqual(manifest);
    await backend.disconnect();

    inspect((db) => expect(userVersion(db)).toBe(10));

    const reopened = new SQLiteBackend({ filename: file });
    if (!(await reopened.connect()).ok) throw new Error('reconnect failed');
    const head = await reopened.read('v7');
    expect(head.ok && head.value?.manifest).toEqual(manifest);
    const version = await reopened.getVersion('v7', '1.1.0');
    expect(version.ok && version.value?.manifest).toEqual(manifest);
    // Removed from the head with null; the recorded version keeps its own.
    const removed = await reopened.update('v7', { manifest: null });
    expect(removed.ok && 'manifest' in removed.value).toBe(false);
    const kept = await reopened.getVersion('v7', '1.1.0');
    expect(kept.ok && kept.value?.manifest).toEqual(manifest);
    await reopened.disconnect();
  });

  it('refuses a manifest it would not store, and one it reads back malformed', async () => {
    const backend = new SQLiteBackend({ filename: file });
    if (!(await backend.connect()).ok) throw new Error('connect failed');
    const created = await backend.create({
      type: 'persona' as never,
      metadata: { name: 'Bad', version: '1.0.0', tags: [] },
      source: 'persona Bad {}',
      manifest: { dependencies: { x: 'not a range' } },
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });
    expect(created.ok).toBe(false);
    if (!created.ok) {
      expect(created.error.code).toBe('VALIDATION_ERROR');
      expect(created.error.message).toContain('Invalid manifest');
    }
    await backend.disconnect();

    inspect((db) => {
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner, manifest) VALUES ('m1', 'persona', 'Tampered', 'tampered', '1.0.0', 'persona T {}', 0, 'alice', '{\"scripts\":{}}')"
      ).run();
    });
    const reopened = new SQLiteBackend({ filename: file });
    if (!(await reopened.connect()).ok) throw new Error('reconnect failed');
    const read = await reopened.read('m1');
    expect(read.ok).toBe(false);
    await reopened.disconnect();
  });

  it('upgrades a version-6 database to 7, keeping its artefacts, accounts and audit trail', async () => {
    // A file exactly as 001-006 left it.
    inspect((db) => {
      for (const name of [
        '001_initial_schema.sql',
        '002_object_access.sql',
        '003_artifact_stars.sql',
        '004_accounts_and_yank.sql',
        '005_artifact_files.sql',
        '006_audit_trail.sql',
      ]) {
        db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
      }
      expect(userVersion(db)).toBe(6);
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner) VALUES ('v6', 'persona', 'Six', 'six', '1.0.0', 'persona Six {}', 1, 'alice')"
      ).run();
      db.prepare(
        "INSERT INTO accounts (id, username, username_key, email, email_key, password_hash, roles, created_at, updated_at) VALUES ('user_six', 'Six', 'six', 'six@x.test', 'six@x.test', 'hash', '[\"user\"]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')"
      ).run();
    });

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const read = await backend.read('v6');
    expect(read.ok && read.value?.access?.owner).toBe('alice');
    const account = await backend.readAccount('user_six');
    expect(account.ok && account.value?.username).toBe('Six');
    const none = await backend.readOrg('acme');
    expect(none.ok && none.value).toBeNull();
    const claimed = await backend.claimOrg('acme', 'user_six');
    expect(claimed.ok && claimed.value.claimed).toBe(true);
    await backend.disconnect();

    inspect((db) => expect(userVersion(db)).toBe(10));

    // The claim survives closing and reopening the file.
    const reopened = new SQLiteBackend({ filename: file });
    if (!(await reopened.connect()).ok) throw new Error('reconnect failed');
    const again = await reopened.claimOrg('acme', 'user_eve');
    expect(again.ok && again.value.claimed).toBe(false);
    expect(again.ok && again.value.org.members).toEqual(['user_six']);
    await reopened.disconnect();
  });

  it('refuses a database at a newer schema version', async () => {
    inspect((db) => db.exec('PRAGMA user_version = 11'));

    const backend = new SQLiteBackend({ filename: file });
    const connected = await backend.connect();
    expect(connected.ok).toBe(false);
    if (!connected.ok) {
      expect(connected.error.code).toBe('CONNECTION_ERROR');
      expect(connected.error.message).toContain('schema version 11');
      expect(connected.error.cause).toBeInstanceOf(Error);
    }
    inspect((db) => expect(objects(db)).toEqual([]));
  });

  it('honours wal: false — the migration does not force a journal mode', async () => {
    const backend = new SQLiteBackend({ filename: file, wal: false });
    if (!(await backend.connect()).ok) throw new Error('connect failed');
    await backend.disconnect();
    inspect((db) => {
      const mode = (
        db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
      ).journal_mode;
      expect(mode).not.toBe('wal');
    });
  });
});
