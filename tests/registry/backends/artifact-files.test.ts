/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The files an artefact carries, on every store (ADR-067 D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An artefact whose source pins a table carries the table's text beside it
 * (`Artifact.files`), and each version recorded of it carries its own. A
 * backend that dropped, reordered or altered one would make `pcl install`
 * refuse the artefact — or, worse, a backend that invented an empty list for
 * an artefact written before the field existed would read as "carries
 * nothing" where it never said so.
 *
 * Exercised here, each with what it proves:
 *
 * - memory, JSON-file (plain and encrypted, reopened from disk), SQLite
 *   (Node's SQLite engine behind the `better-sqlite3` API, the shipped
 *   migrations applied by `connect()`), MongoDB (the in-memory driver of
 *   `mongodb-fake-driver.ts`): the same round-trip contract, run;
 * - SQLite migration 005: a database at version 4 with an artefact and a
 *   version reopens at 5 and reads them without files;
 * - PostgreSQL: the SQL text, bound parameters and row mapping against a
 *   mock pool — no PostgreSQL server is reachable from this host, so the
 *   migration 009 has not run against one;
 * - Elasticsearch: what is indexed and what a hit gives back, against a mock
 *   client — no cluster either.
 */

import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { SQLiteBackend } from '../../../src/registry/backends/sqlite';
import { ElasticsearchBackend } from '../../../src/registry/search/elasticsearch';
import type {
  Artifact,
  ArtifactFile,
  IBackend,
  NewArtifact,
} from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';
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

// ── PostgreSQL: a mock pool that answers what each test queues ──────────────
const pgQuery = vi.fn();
const pgClient = { query: pgQuery, release: vi.fn() };
const pgPool = {
  query: pgQuery,
  connect: vi.fn(() => Promise.resolve(pgClient)),
  end: vi.fn(),
};
vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return pgPool;
  }),
}));

// ── Elasticsearch: a mock client ─────────────────────────────────────────────
const esClient = {
  indices: {
    exists: vi.fn(),
    create: vi.fn(),
    getMapping: vi.fn(),
    getAlias: vi.fn(),
    updateAliases: vi.fn(),
  },
  index: vi.fn(),
  bulk: vi.fn(),
  search: vi.fn(),
  delete: vi.fn(),
  deleteByQuery: vi.fn(),
  close: vi.fn(),
};
vi.mock('@elastic/elasticsearch', () => ({
  Client: vi.fn(function () {
    return esClient;
  }),
}));

const MIGRATIONS = join(__dirname, '..', '..', '..', 'scripts', 'migrations');

/**
 * The schema version the last shipped forward migration of an engine records:
 * the version a backend must reach (SQLite) or require (PostgreSQL). Read from
 * the scripts so a later migration does not silently re-break these figures.
 */
function latestRecorded(engine: 'sqlite' | 'postgresql', pattern: RegExp) {
  const recorded = readdirSync(join(MIGRATIONS, engine))
    .filter((name) => name.endsWith('.sql') && !name.includes('rollback'))
    .map((name) => {
      const match = readFileSync(join(MIGRATIONS, engine, name), 'utf8').match(
        pattern
      );
      return match ? Number(match[1]) : 0;
    });
  return Math.max(...recorded);
}
// Anchored to a line start: the scripts quote their rollback in comments.
const SQLITE_LATEST = latestRecorded(
  'sqlite',
  /^PRAGMA user_version = (\d+);/m
);
const PG_LATEST = latestRecorded(
  'postgresql',
  /^UPDATE pcl_schema_version SET version = (\d+) WHERE version = \d+;/m
);

/** Two tables, out of alphabetical order: the order written is the order read. */
const FILES: readonly ArtifactFile[] = [
  {
    path: 'policies/route.json',
    text: '{"format":"pcl.table.v1","kind":"route"}\n',
  },
  { path: 'a/calibration.json', text: '{"kind":"calibration","é":"ü"}\n' },
];

const OTHER: readonly ArtifactFile[] = [
  { path: 'policies/weights.json', text: '{"kind":"weights"}\n' },
];

function draft(overrides: Partial<NewArtifact> = {}): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name: 'Router',
      slug: 'router',
      version: '1.0.0',
      tags: ['routing'],
    },
    source: 'persona Router { intent: "route" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...overrides,
  };
}

interface Store {
  readonly backend: IBackend;
  /** A fresh backend over the same storage, when the store has one. */
  readonly reopen?: () => Promise<IBackend>;
  readonly cleanup: () => void;
}

interface Candidate {
  readonly name: string;
  readonly open: () => Promise<Store>;
}

async function connected<T extends IBackend>(backend: T): Promise<T> {
  const result = await backend.connect();
  if (!result.ok) throw new Error(result.error.message);
  return backend;
}

const KEY = 'a passphrase long enough for the tests of the files field';

const candidates: readonly Candidate[] = [
  {
    name: 'MemoryBackend',
    open: async () => ({
      backend: await connected(new MemoryBackend()),
      cleanup: () => undefined,
    }),
  },
  {
    name: 'SQLiteBackend (file, reopened)',
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-files-sqlite-'));
      const file = join(dir, 'registry.db');
      return {
        backend: await connected(new SQLiteBackend({ filename: file })),
        reopen: () => connected(new SQLiteBackend({ filename: file })),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'JSONFileBackend (reopened)',
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-files-json-'));
      const filePath = join(dir, 'registry.json');
      return {
        backend: await connected(new JSONFileBackend({ filePath })),
        reopen: () => connected(new JSONFileBackend({ filePath })),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'JSONFileBackend, encrypted (reopened)',
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pcl-files-json-enc-'));
      const filePath = join(dir, 'registry.json');
      const config = { filePath, encrypt: true, encryptionKey: KEY };
      return {
        backend: await connected(new JSONFileBackend(config)),
        reopen: () => connected(new JSONFileBackend(config)),
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'MongoDBBackend (in-memory driver, reopened)',
    open: async () => {
      resetFakeMongo();
      const config = { uri: 'mongodb://fake:27017', database: 'pcl' };
      return {
        backend: await connected(new MongoDBBackend(config)),
        reopen: () => connected(new MongoDBBackend(config)),
        cleanup: () => undefined,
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

describe.each(candidates)('Artifact.files on $name', ({ open }) => {
  let store: Store;
  let backend: IBackend;

  beforeEach(async () => {
    store = await open();
    backend = store.backend;
  });

  afterEach(async () => {
    await backend.disconnect();
    store.cleanup();
  });

  /** The backend to read with: a reopened one when the store persists. */
  async function reader(): Promise<IBackend> {
    if (store.reopen === undefined) return backend;
    await backend.disconnect();
    backend = await store.reopen();
    return backend;
  }

  it('stores the files and reads them back identical, in order', async () => {
    const created = value(await backend.create(draft({ files: FILES })));
    expect(created.files).toEqual(FILES);

    const read = value(await (await reader()).read(created.id));
    expect(read?.files).toEqual(FILES);
    const listed = value(await backend.find({ filter: { deleted: false } }));
    expect(listed.find((a) => a.id === created.id)?.files).toEqual(FILES);
  });

  it('reads an artefact written without files without the field', async () => {
    const created = value(await backend.create(draft()));
    const read = value(await (await reader()).read(created.id));
    expect(read).not.toBeNull();
    expect(read!.files).toBeUndefined();
    expect('files' in read!).toBe(false);
  });

  it('replaces the files on update, keeps them when not named, removes them with null', async () => {
    const created = value(await backend.create(draft({ files: FILES })));

    const kept = value(
      await backend.update(created.id, { metadata: { description: 'kept' } })
    );
    expect(kept.files).toEqual(FILES);

    const replaced = value(await backend.update(created.id, { files: OTHER }));
    expect(replaced.files).toEqual(OTHER);
    expect(value(await (await reader()).read(created.id))?.files).toEqual(
      OTHER
    );

    const removed = value(await backend.update(created.id, { files: null }));
    expect(removed.files).toBeUndefined();
    const read = value(await (await reader()).read(created.id));
    expect(read?.files).toBeUndefined();
    expect('files' in read!).toBe(false);
  });

  it('records a version with its own files, and one without none', async () => {
    const created = value(await backend.create(draft({ files: FILES })));
    const v1 = value(
      await backend.createVersion({
        artifactId: created.id,
        version: '1.0.0',
        source: created.source,
        published: true,
        files: FILES,
      })
    );
    expect(v1.files).toEqual(FILES);
    value(
      await backend.createVersion({
        artifactId: created.id,
        version: '0.9.0',
        source: 'persona Router { intent: "old" }',
        published: true,
      })
    );

    const again = await reader();
    const one = value(await again.getVersion(created.id, '1.0.0'));
    expect(one?.files).toEqual(FILES);
    const old = value(await again.getVersion(created.id, '0.9.0'));
    expect(old?.files).toBeUndefined();
    expect('files' in old!).toBe(false);
    const all = value(await again.listVersions(created.id));
    expect(all.map((v) => v.files)).toEqual([FILES, undefined]);
  });

  it.each([
    ['an empty list', []],
    ['a path with ..', [{ path: '../escape.json', text: '{}' }]],
    ['an absolute path', [{ path: '/etc/x.json', text: '{}' }]],
    ['a hidden segment', [{ path: '.git/x.json', text: '{}' }]],
    ['a backslash', [{ path: 'a\\x.json', text: '{}' }]],
    ['another extension', [{ path: 'x.md', text: '{}' }]],
    ['the package manifest', [{ path: 'pcl.json', text: '{}' }]],
    [
      'a duplicate without regard to case',
      [
        { path: 'A.json', text: '{}' },
        { path: 'a.json', text: '{}' },
      ],
    ],
    ['an extra field', [{ path: 'x.json', text: '{}', mode: 0o755 }]],
    [
      'a text above 256 KiB',
      [{ path: 'x.json', text: 'x'.repeat(256 * 1024 + 1) }],
    ],
  ])('refuses %s before writing anything', async (_label, files) => {
    const refused = await backend.create(
      draft({ files: files as unknown as ArtifactFile[] })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('VALIDATION_ERROR');
    expect(value(await backend.find({})).length).toBe(0);

    const created = value(await backend.create(draft({ files: FILES })));
    const update = await backend.update(created.id, {
      files: files as unknown as ArtifactFile[],
    });
    expect(update.ok).toBe(false);
    if (!update.ok) expect(update.error.code).toBe('VALIDATION_ERROR');
    expect(value(await backend.read(created.id))?.files).toEqual(FILES);

    const version = await backend.createVersion({
      artifactId: created.id,
      version: '1.0.0',
      source: created.source,
      published: true,
      files: files as unknown as ArtifactFile[],
    });
    expect(version.ok).toBe(false);
    if (!version.ok) expect(version.error.code).toBe('VALIDATION_ERROR');
    expect(value(await backend.listVersions(created.id))).toEqual([]);
  });

  it('never names a refused file by its text', async () => {
    const secret = 'sk-ant-this-text-must-not-leak';
    const refused = await backend.create(
      draft({
        files: [{ path: 'x.json', text: `${secret}${String.fromCharCode(0)}` }],
      })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain('x.json');
      expect(refused.error.message).not.toContain(secret);
    }
  });
});

describe('the encrypted JSON file keeps the files encrypted at rest', () => {
  it('writes no file text in clear', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-files-json-enc-raw-'));
    try {
      const filePath = join(dir, 'registry.json');
      const backend = await connected(
        new JSONFileBackend({ filePath, encrypt: true, encryptionKey: KEY })
      );
      value(await backend.create(draft({ files: FILES })));
      await backend.disconnect();
      const raw = readFileSync(filePath);
      expect(raw.includes(Buffer.from('policies/route.json'))).toBe(false);
      expect(raw.includes(Buffer.from('pcl.table.v1'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('MongoDBBackend stores files in the document', () => {
  it('keeps them as written, and refuses a stored list that is malformed', async () => {
    resetFakeMongo();
    const backend = await connected(
      new MongoDBBackend({ uri: 'mongodb://fake:27017', database: 'pcl' })
    );
    const created = value(await backend.create(draft({ files: FILES })));
    const [doc] = rawCollection('mongodb://fake:27017', 'pcl', 'pcl_artifacts');
    expect(doc.files).toEqual(FILES);

    // Written by something else: a list nobody validated is not served.
    doc.files = [{ path: '../x.json', text: '{}' }];
    const read = await backend.read(created.id);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('REGISTRY_ERROR');
    await backend.disconnect();
  });
});

describe('SQLite migration 005', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-files-migration-'));
    file = join(dir, 'registry.db');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads an artefact and a version written at version 4 without files', async () => {
    const db = new DatabaseSync(file);
    try {
      for (const name of [
        '001_initial_schema.sql',
        '002_object_access.sql',
        '003_artifact_stars.sql',
        '004_accounts_and_yank.sql',
      ]) {
        db.exec(readFileSync(join(MIGRATIONS, 'sqlite', name), 'utf8'));
      }
      db.prepare(
        "INSERT INTO artifacts (id, type, name, slug, version, source, published, access_owner) VALUES ('v4', 'persona', 'Four', 'four', '1.0.0', 'persona Four {}', 1, 'alice')"
      ).run();
      db.prepare(
        "INSERT INTO versions (id, artifact_id, version, source, published) VALUES ('ver-4', 'v4', '1.0.0', 'persona Four {}', 1)"
      ).run();
      expect(
        (db.prepare('PRAGMA user_version').get() as { user_version: number })
          .user_version
      ).toBe(4);
    } finally {
      db.close();
    }

    const backend = await connected(new SQLiteBackend({ filename: file }));
    const read = value(await backend.read('v4'));
    expect(read?.source).toBe('persona Four {}');
    expect(read?.files).toBeUndefined();
    expect('files' in read!).toBe(false);
    const version = value(await backend.getVersion('v4', '1.0.0'));
    expect(version?.files).toBeUndefined();
    expect('files' in version!).toBe(false);

    // The migrated row takes files like a new one.
    const updated = value(await backend.update('v4', { files: FILES }));
    expect(updated.files).toEqual(FILES);
    await backend.disconnect();

    const after = new DatabaseSync(file);
    try {
      expect(
        (after.prepare('PRAGMA user_version').get() as { user_version: number })
          .user_version
      ).toBe(SQLITE_LATEST);
      for (const table of ['artifacts', 'versions']) {
        const columns = (
          after.prepare(`PRAGMA table_info(${table})`).all() as {
            name: string;
          }[]
        ).map((column) => column.name);
        expect(columns).toContain('files');
      }
    } finally {
      after.close();
    }
  });

  it('refuses a stored list that is malformed instead of serving it', async () => {
    const backend = await connected(new SQLiteBackend({ filename: file }));
    const created = value(await backend.create(draft({ files: FILES })));
    await backend.disconnect();

    const db = new DatabaseSync(file);
    try {
      db.prepare('UPDATE artifacts SET files = ? WHERE id = ?').run(
        JSON.stringify([{ path: '/abs.json', text: '{}' }]),
        created.id
      );
    } finally {
      db.close();
    }

    const again = await connected(new SQLiteBackend({ filename: file }));
    const read = await again.read(created.id);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('REGISTRY_ERROR');
    await again.disconnect();
  });

  it('records version 5 together with the columns it adds', () => {
    expect(
      readFileSync(
        join(MIGRATIONS, 'sqlite', '005_artifact_files.sql'),
        'utf8'
      ).trim()
    ).toMatch(/PRAGMA user_version = 5;$/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     PostgreSQL — SQL text and row mapping only
// ═══════════════════════════════════════════════════════════════════════════════

const PG_ID = '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69';

function pgRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PG_ID,
    type: ArtifactType.PERSONA,
    name: 'Router',
    slug: 'router',
    description: null,
    version: '1.0.0',
    author: null,
    author_email: null,
    organization: null,
    license: null,
    repository: null,
    homepage: null,
    custom: {},
    source: 'persona Router { intent: "route" }',
    downloads: 0,
    stars: 0,
    views: 0,
    last_accessed: null,
    created_at: new Date(),
    updated_at: new Date(),
    published: false,
    deleted: false,
    tags: ['routing'],
    skills: null,
    keywords: null,
    access_owner: null,
    editors: null,
    viewers: null,
    files: null,
    ...overrides,
  };
}

describe('PostgreSQLBackend and Artifact.files (mock pool)', () => {
  let backend: PostgreSQLBackend;
  /** What a query whose text contains the key answers. */
  let answers: [string, unknown][];

  beforeEach(async () => {
    pgQuery.mockReset();
    answers = [];
    pgQuery.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (text.includes('pcl_schema_version')) {
        return { rows: [{ version: PG_LATEST }], rowCount: 1 };
      }
      const found = answers.find(([key]) => text.includes(key));
      return found ? found[1] : { rows: [], rowCount: 0 };
    });
    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'pcl',
      user: 'pcl',
      password: 'not-a-secret',
    });
    value(await backend.connect());
  });

  afterEach(async () => {
    if (backend.isConnected()) await backend.disconnect();
  });

  /** Every [sql, params] sent whose text contains `key`. */
  const sent = (key: string): [string, unknown[]][] =>
    pgQuery.mock.calls
      .filter(([sql]) => String(sql).includes(key))
      .map(([sql, params]) => [String(sql), params as unknown[]]);

  /** The parameter an `INSERT INTO table (columns) VALUES ($1, …)` binds to `column`. */
  const bound = (sql: string, params: unknown[], column: string): unknown => {
    const columns = /INSERT INTO \w+ \(([^)]*)\)/
      .exec(sql)![1]
      .split(',')
      .map((name) => name.trim());
    expect(columns).toContain(column);
    expect(columns).toHaveLength(params.length);
    return params[columns.indexOf(column)];
  };

  it('refuses a database at schema version 7, naming migration 009', async () => {
    await backend.disconnect();
    pgQuery.mockImplementation(async () => ({
      rows: [{ version: 7 }],
      rowCount: 1,
    }));
    const result = await backend.connect();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain(`version ${PG_LATEST} only`);
      expect(result.error.message).toContain('009_artifact_files.sql');
    }
  });

  it('binds the files as JSON text on insert, and reads the JSONB value back', async () => {
    answers.push([
      'INSERT INTO artifacts',
      { rows: [pgRow({ files: FILES })], rowCount: 1 },
    ]);
    const created = value(await backend.create(draft({ files: FILES })));
    expect(created.files).toEqual(FILES);

    const [[sql, params]] = sent('INSERT INTO artifacts');
    expect(bound(sql, params, 'files')).toBe(JSON.stringify(FILES));
  });

  it('binds null for an artefact without files, and reads it without the field', async () => {
    answers.push(['INSERT INTO artifacts', { rows: [pgRow()], rowCount: 1 }]);
    const created = value(await backend.create(draft()));
    expect('files' in created).toBe(false);
    const [[sql, params]] = sent('INSERT INTO artifacts');
    expect(bound(sql, params, 'files')).toBeNull();
  });

  it('writes the files on update, and null to remove them', async () => {
    answers.push(['WHERE a.id = $1', { rows: [pgRow()], rowCount: 1 }]);
    value(await backend.update(PG_ID, { files: OTHER }));
    value(await backend.update(PG_ID, { files: null }));
    const updates = sent('UPDATE artifacts SET');
    expect(updates[0][0]).toContain('files = $1');
    expect(updates[0][1][0]).toBe(JSON.stringify(OTHER));
    expect(updates[1][0]).toContain('files = $1');
    expect(updates[1][1][0]).toBeNull();
  });

  it('records and reads a version with its files', async () => {
    answers.push(['SELECT 1 FROM artifacts', { rows: [{}], rowCount: 1 }]);
    answers.push([
      'INSERT INTO versions',
      {
        rows: [
          {
            artifact_id: PG_ID,
            version: '1.0.0',
            source: 'persona Router {}',
            changelog: null,
            created_at: new Date(),
            published: true,
            yanked: false,
            yank_reason: null,
            yanked_at: null,
            files: FILES,
          },
        ],
        rowCount: 1,
      },
    ]);
    const version = value(
      await backend.createVersion({
        artifactId: PG_ID,
        version: '1.0.0',
        source: 'persona Router {}',
        published: true,
        files: FILES,
      })
    );
    expect(version.files).toEqual(FILES);
    const [[sql, params]] = sent('INSERT INTO versions');
    expect(sql).toContain('files');
    expect(params).toContain(JSON.stringify(FILES));
  });

  it('refuses a stored list that is malformed instead of serving it', async () => {
    answers.push([
      'WHERE a.id = $1',
      {
        rows: [pgRow({ files: [{ path: 'C:/x.json', text: '{}' }] })],
        rowCount: 1,
      },
    ]);
    const read = await backend.read(PG_ID);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('REGISTRY_ERROR');
  });

  it('refuses invalid files before any statement is sent', async () => {
    const bad = [{ path: '../x.json', text: '{}' }];
    pgQuery.mockClear();
    const results = [
      await backend.create(draft({ files: bad })),
      await backend.update(PG_ID, { files: bad }),
      await backend.createVersion({
        artifactId: PG_ID,
        version: '1.0.0',
        source: 'persona Router {}',
        published: true,
        files: bad,
      }),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('VALIDATION_ERROR');
        expect(result.error.details).toEqual({ field: 'files' });
      }
    }
    expect(pgQuery).not.toHaveBeenCalled();
  });

  it('migration 009 adds both columns and records version 9; 010 undoes it', () => {
    const up = readFileSync(
      join(MIGRATIONS, 'postgresql', '009_artifact_files.sql'),
      'utf8'
    );
    expect(up).toMatch(/ALTER TABLE artifacts\s+ADD COLUMN files JSONB/);
    expect(up).toMatch(/ALTER TABLE versions\s+ADD COLUMN files JSONB/);
    expect(up).toContain(
      'UPDATE pcl_schema_version SET version = 9 WHERE version = 7;'
    );
    const down = readFileSync(
      join(MIGRATIONS, 'postgresql', '010_rollback_009.sql'),
      'utf8'
    );
    expect(down).toContain('DROP COLUMN IF EXISTS files');
    expect(down).toContain(
      'UPDATE pcl_schema_version SET version = 7 WHERE version = 9;'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     Elasticsearch — stored with the copy, never indexed
// ═══════════════════════════════════════════════════════════════════════════════

describe('ElasticsearchBackend and Artifact.files (mock client)', () => {
  // Only a published, live artefact is indexed (ADR-074): a draft would be
  // removed from the index, not written to it.
  const stored: Artifact = {
    ...draft({ files: FILES, published: true }),
    id: 'a-1',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-02T10:00:00.000Z'),
  };
  /** The concrete index the configured name is an alias of. */
  const CONCRETE = 'pcl-files-k1';

  beforeEach(() => {
    vi.clearAllMocks();
    esClient.indices.exists.mockResolvedValue(true);
    esClient.indices.getAlias.mockResolvedValue({
      [CONCRETE]: { aliases: { 'pcl-files': {} } },
    });
    esClient.indices.getMapping.mockResolvedValue({
      [CONCRETE]: {
        mappings: {
          _meta: {
            pcl_mapping_version: 3,
            pcl_index_built: { at: '2026-12-19T00:00:00.000Z' },
          },
        },
      },
    });
    esClient.indices.updateAliases.mockResolvedValue({ acknowledged: true });
    esClient.index.mockResolvedValue({ result: 'created' });
  });

  it('stores the files only inside the unindexed artefact copy', async () => {
    const engine = new ElasticsearchBackend({ indexName: 'pcl-files' });
    value(await engine.index(stored));
    const document = esClient.index.mock.calls[0][0].document;
    // Not a top-level field: the strict mapping has none, and a field
    // there would be searched.
    expect('files' in document).toBe(false);
    expect(document.artifact.files).toEqual(FILES);
  });

  it('gives the files back with a hit, in order', async () => {
    esClient.search.mockResolvedValue({
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [
          {
            _id: 'a-1',
            _score: 1,
            _source: JSON.parse(
              JSON.stringify({ id: 'a-1', artifact: stored })
            ),
          },
        ],
      },
    });
    const engine = new ElasticsearchBackend({ indexName: 'pcl-files' });
    const hits = value(await engine.search({ query: 'router' }));
    expect(hits[0].artifact?.files).toEqual(FILES);
  });

  it('declares no files field in the mapping it creates', async () => {
    esClient.indices.exists.mockResolvedValue(false);
    esClient.indices.create.mockResolvedValue({ acknowledged: true });
    const engine = new ElasticsearchBackend({ indexName: 'pcl-files' });
    value(await engine.initialize());
    const [[created]] = esClient.indices.create.mock.calls;
    expect(created.index.startsWith('pcl-files-')).toBe(true);
    const mappings = created.mappings;
    expect(mappings.properties.files).toBeUndefined();
    expect(mappings.properties.artifact).toEqual({
      type: 'object',
      enabled: false,
    });
  });
});

describe('JSONFileBackend refuses a stored list it would not write', () => {
  it('fails the read of a file edited to carry a path with ..', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-files-json-raw-'));
    try {
      const filePath = join(dir, 'registry.json');
      const first = await connected(new JSONFileBackend({ filePath }));
      const created = value(await first.create(draft({ files: FILES })));
      await first.disconnect();

      const raw = JSON.parse(readFileSync(filePath, 'utf8'));
      raw.artifacts[created.id].files = [{ path: '../x.json', text: '{}' }];
      writeFileSync(filePath, JSON.stringify(raw));

      const again = new JSONFileBackend({ filePath });
      const opened = await again.connect();
      const read = opened.ok ? await again.read(created.id) : opened;
      expect(read.ok).toBe(false);
      await again.disconnect();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
