/**
 * SQLite full-text search (ADR-074 D3, migration 009) and the registry state
 * table, on Node's built-in SQLite engine behind the `better-sqlite3` API.
 *
 * Measured on 2026-12-19 (Node v26.8.1, SQLite 3.53.4): the engine has FTS5,
 * its trigram tokenizer and `unicode61 remove_diacritics 2`.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import type { Artifact, SearchResult } from '../../../src/registry/interfaces';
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

function artifact(
  name: string,
  overrides: Partial<Omit<NewArtifact, 'metadata'>> & {
    metadata?: Partial<Artifact['metadata']>;
  } = {}
): NewArtifact {
  const { metadata, ...rest } = overrides;
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      version: '1.0.0',
      tags: [],
      ...metadata,
    },
    source: `persona ${name.replace(/\W/g, '')} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
    ...rest,
  };
}

const PUBLIC = { published: true, deleted: false } as const;

const backends: SQLiteBackend[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const backend of backends.splice(0)) await backend.disconnect();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function open(filename = ':memory:'): Promise<SQLiteBackend> {
  const backend = new SQLiteBackend({ filename, wal: false });
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  backends.push(backend);
  return backend;
}

async function created(
  backend: SQLiteBackend,
  input: NewArtifact
): Promise<Artifact> {
  const result = await backend.create(input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function names(results: readonly SearchResult[]): string[] {
  return results.map((r) => r.artifact!.metadata.name);
}

async function search(
  backend: SQLiteBackend,
  query: string,
  extra: Record<string, unknown> = {}
): Promise<SearchResult[]> {
  const result = await backend.search({ query, filter: PUBLIC, ...extra });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('SQLite full-text search', () => {
  it('ranks a name match above a description match, with distinct scores', async () => {
    const backend = await open();
    await created(
      backend,
      artifact('Report Writer', {
        metadata: { description: 'writes the analyst report' },
      })
    );
    await created(
      backend,
      artifact('Data Analyst', { metadata: { description: 'reads tables' } })
    );

    const found = await search(backend, 'analyst');
    expect(names(found)).toEqual(['Data Analyst', 'Report Writer']);
    expect(found[0]!.score).toBeGreaterThan(found[1]!.score);
    expect(found.every((r) => r.scoreKind === 'bm25')).toBe(true);
  });

  it('requires every word, and reads the last one as a prefix', async () => {
    const backend = await open();
    await created(
      backend,
      artifact('Security Auditor', { metadata: { tags: ['security'] } })
    );
    await created(backend, artifact('Security Guard'));
    expect(names(await search(backend, 'security aud'))).toEqual([
      'Security Auditor',
    ]);
    expect(await search(backend, 'security tomato')).toEqual([]);
  });

  it('matches only the fields named, never the source by default, and keywords', async () => {
    const backend = await open();
    await created(
      backend,
      artifact('Plain', {
        source: 'persona Plain { intent: "zebra" }',
        metadata: { keywords: ['quokka'], description: 'report' },
      })
    );
    expect(await search(backend, 'zebra')).toEqual([]);
    expect(
      names(await search(backend, 'zebra', { fields: ['source'] }))
    ).toEqual(['Plain']);
    expect(names(await search(backend, 'quokka'))).toEqual(['Plain']);
    expect(await search(backend, 'report', { fields: ['name'] })).toEqual([]);
  });

  it('reads query-language syntax as plain words, without error', async () => {
    const backend = await open();
    await created(backend, artifact('Near Secret Or'));
    for (const query of [
      'NEAR(a b)',
      'name:secret',
      '"x"',
      'a*',
      '-b',
      'a OR b',
      '$x',
    ]) {
      const result = await backend.search({ query, filter: PUBLIC });
      expect(result.ok, query).toBe(true);
    }
    // `name:secret` is two words, both required: name and secret.
    expect(names(await search(backend, 'name:secret'))).toEqual([]);
    expect(names(await search(backend, 'secret OR near'))).toEqual([
      'Near Secret Or',
    ]);
  });

  it('refuses a query with no word', async () => {
    const backend = await open();
    const result = await backend.search({ query: '!!!', filter: PUBLIC });
    expect(!result.ok && result.error.code).toBe('VALIDATION_ERROR');
  });

  it('applies the filter and the page inside the query, and counts the same matches', async () => {
    const backend = await open();
    for (let i = 0; i < 5; i++) {
      await created(
        backend,
        artifact(`Agent ${i}`, i < 3 ? { type: ArtifactType.SKILL } : {})
      );
    }
    const page = await backend.search({
      query: 'agent',
      filter: { ...PUBLIC, type: ArtifactType.SKILL },
      pagination: { offset: 1, limit: 1 },
    });
    expect(page.ok && page.value).toHaveLength(1);
    const count = await backend.searchCount({
      query: 'agent',
      filter: { ...PUBLIC, type: ArtifactType.SKILL },
    });
    expect(count).toEqual({ ok: true, value: 3 });
  });

  it('orders by sort first when asked, then score, then id', async () => {
    const backend = await open();
    const alpha = await created(
      backend,
      artifact('Alpha analyst', { stats: { downloads: 1, stars: 0, views: 0 } })
    );
    const beta = await created(
      backend,
      artifact('Beta analyst', { stats: { downloads: 9, stars: 0, views: 0 } })
    );
    const sorted = await search(backend, 'analyst', {
      sort: { field: 'downloads', order: 'desc' },
    });
    expect(sorted.map((r) => r.id)).toEqual([beta.id, alpha.id]);
  });

  it('keeps a draft out of the index, adds it on publish, removes it on unpublish, delete and purge', async () => {
    const backend = await open();
    const draft = await created(
      backend,
      artifact('Hidden Quasar', { published: false })
    );
    expect(await search(backend, 'quasar', { filter: {} })).toEqual([]);

    expect((await backend.update(draft.id, { published: true })).ok).toBe(true);
    expect(names(await search(backend, 'quasar'))).toEqual(['Hidden Quasar']);

    expect((await backend.update(draft.id, { published: false })).ok).toBe(
      true
    );
    expect(await search(backend, 'quasar', { filter: {} })).toEqual([]);

    await backend.update(draft.id, { published: true });
    expect((await backend.delete(draft.id)).ok).toBe(true);
    expect(await search(backend, 'quasar', { filter: {} })).toEqual([]);

    await backend.update(draft.id, { deleted: false });
    expect(names(await search(backend, 'quasar'))).toEqual(['Hidden Quasar']);
    expect((await backend.purge(draft.id)).ok).toBe(true);
    expect(await search(backend, 'quasar', { filter: {} })).toEqual([]);
  });

  it('follows an update of text, tags and keywords', async () => {
    const backend = await open();
    const one = await created(backend, artifact('Changing'));
    await backend.update(one.id, {
      metadata: {
        description: 'now about narwhals',
        tags: ['ocean'],
        keywords: ['tusk'],
      },
    });
    for (const word of ['narwhals', 'ocean', 'tusk']) {
      expect(names(await search(backend, word)), word).toEqual(['Changing']);
    }
  });

  it('writes no index row for a write that was rolled back', async () => {
    const backend = await open();
    const transaction = await backend.beginTransaction();
    if (!transaction.ok) throw new Error(transaction.error.message);
    await created(backend, artifact('Rolled Back'));
    expect((await transaction.value.rollback()).ok).toBe(true);
    expect(await search(backend, 'rolled')).toEqual([]);
    const count = await backend.searchCount({
      query: 'rolled',
      filter: PUBLIC,
    });
    expect(count).toEqual({ ok: true, value: 0 });
  });

  it('leaves public scores byte for byte unchanged when a draft with a rare word comes and goes', async () => {
    const backend = await open();
    await created(
      backend,
      artifact('Quasar Analyst', {
        metadata: { description: 'reads quasar data' },
      })
    );
    await created(
      backend,
      artifact('Plain Analyst', { metadata: { description: 'quasar too' } })
    );
    const before = await search(backend, 'quasar');

    const draft = await created(
      backend,
      artifact('Secret', {
        published: false,
        metadata: { description: 'quasar quasar quasar quasar' },
      })
    );
    const during = await search(backend, 'quasar');
    expect(during).toEqual(before);

    expect((await backend.purge(draft.id)).ok).toBe(true);
    expect(await search(backend, 'quasar')).toEqual(before);
  });

  it('answers a fuzzy search from the trigram table, and refuses words under 3 characters', async () => {
    const backend = await open();
    await created(
      backend,
      artifact('Gardener', { metadata: { description: 'grows tomatoes' } })
    );
    const fuzzy = await search(backend, 'arden', { fuzzy: true });
    expect(names(fuzzy)).toEqual(['Gardener']);
    const short = await backend.search({
      query: 'ab',
      fuzzy: true,
      filter: PUBLIC,
    });
    expect(!short.ok && short.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('SQLite migration 009 on an existing database', () => {
  it('indexes the published, live artefacts a version 8 database already holds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-sqlite-fts-'));
    dirs.push(dir);
    const file = join(dir, 'registry.db');

    const { NodeSqliteDatabase } = await import('./node-sqlite-driver');
    const { readFileSync } = await import('node:fs');
    const root = join(import.meta.dirname, '..', '..', '..');
    const raw = new NodeSqliteDatabase(file);
    for (const migration of [
      '001_initial_schema.sql',
      '002_object_access.sql',
      '003_artifact_stars.sql',
      '004_accounts_and_yank.sql',
      '005_artifact_files.sql',
      '006_audit_trail.sql',
      '007_organizations.sql',
      '008_package_manifest.sql',
    ]) {
      raw.exec(
        readFileSync(
          join(root, 'scripts', 'migrations', 'sqlite', migration),
          'utf8'
        )
      );
    }
    raw.exec(
      'INSERT INTO artifacts (id, type, name, version, custom, source, published, deleted) VALUES ' +
        "('pub', 'persona', 'Visible Walrus', '1.0.0', '{}', 'persona A {}', 1, 0), " +
        "('draft', 'persona', 'Hidden Walrus', '1.0.0', '{}', 'persona B {}', 0, 0), " +
        "('gone', 'persona', 'Gone Walrus', '1.0.0', '{}', 'persona C {}', 1, 1)"
    );
    raw.exec("INSERT INTO tags (artifact_id, tag) VALUES ('pub', 'marine')");
    expect(raw.pragma('user_version', { simple: true })).toBe(8);
    raw.close();

    const backend = await open(file);
    expect(names(await search(backend, 'walrus'))).toEqual(['Visible Walrus']);
    expect(names(await search(backend, 'marine'))).toEqual(['Visible Walrus']);
    const all = await backend.searchCount({ query: 'walrus', filter: {} });
    expect(all).toEqual({ ok: true, value: 1 });
  });
});

describe('SQLite registry state (compare-and-set)', () => {
  it('creates only when absent, updates only at the expected version, and deletes', async () => {
    const backend = await open();
    expect(await backend.readRegistryState('search_index_stale')).toEqual({
      ok: true,
      value: null,
    });

    const first = await backend.writeRegistryState(
      'search_index_stale',
      '{"a":1}',
      null
    );
    if (!first.ok || first.value === null) throw new Error('write failed');
    expect(first.value.version).toBe(1);
    expect(first.value.value).toBe('{"a":1}');

    const again = await backend.writeRegistryState(
      'search_index_stale',
      '{"a":2}',
      null
    );
    expect(!again.ok && again.error.code).toBe('STATE_CONFLICT');

    const stale = await backend.writeRegistryState(
      'search_index_stale',
      '{"a":2}',
      7
    );
    expect(!stale.ok && stale.error.code).toBe('STATE_CONFLICT');

    const second = await backend.writeRegistryState(
      'search_index_stale',
      '{"a":2}',
      1
    );
    expect(second.ok && second.value?.version).toBe(2);

    const read = await backend.readRegistryState('search_index_stale');
    expect(read.ok && read.value?.value).toBe('{"a":2}');

    const cleared = await backend.writeRegistryState(
      'search_index_stale',
      null,
      2
    );
    expect(cleared).toEqual({ ok: true, value: null });
    expect(await backend.readRegistryState('search_index_stale')).toEqual({
      ok: true,
      value: null,
    });
  });

  it('refuses a key outside the closed list, in the backend and in the table', async () => {
    const backend = await open();
    const refused = await backend.writeRegistryState(
      'something_else' as never,
      '{}',
      null
    );
    expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
  });
});
