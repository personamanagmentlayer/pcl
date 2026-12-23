/**
 * PostgreSQLBackend and the dependency manifest (ADR-077 D4, migration 017):
 * bound as JSON text, validated before any SQL, read back from JSONB, and on
 * a version `{}` (declares nothing) kept apart from NULL (recorded before 017,
 * unknown). Checked against a mock pool: no PostgreSQL server is reachable
 * from the development host.
 */

import { PostgreSQLBackend } from '../../../src/registry/backends/postgresql';
import { ArtifactType } from '../../../src/registry/interfaces';

const mockQuery = vi.fn();
const mockConnection = { query: mockQuery, release: vi.fn() };
const mockPool = {
  query: mockQuery,
  connect: vi.fn(() => Promise.resolve(mockConnection)),
  end: vi.fn(),
};

vi.mock('pg', () => ({
  Pool: vi.fn(function () {
    return mockPool;
  }),
}));

const ID = '8c0c3e4a-5b1f-4a7e-9a52-1d2f3c4b5a69';
const MANIFEST = {
  dependencies: { 'code-review': '^1.0.0' },
  peerDependencies: { base: '>=2.0.0' },
};

function versionRow(overrides: Record<string, unknown> = {}) {
  return {
    artifact_id: ID,
    version: '1.0.0',
    source: 'persona Test {}',
    changelog: null,
    created_at: new Date('2026-12-19T00:00:00Z'),
    published: true,
    yanked: false,
    yank_reason: null,
    yanked_at: null,
    files: null,
    manifest: null,
    ...overrides,
  };
}

describe('PostgreSQLBackend — package manifest (ADR-077)', () => {
  let backend: PostgreSQLBackend;

  beforeEach(async () => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string) =>
      String(sql).includes('pcl_schema_version')
        ? { rows: [{ version: 19 }], rowCount: 1 }
        : { rows: [], rowCount: 0 }
    );
    backend = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'pcl',
      user: 'pcl',
      password: 'x',
    });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    mockQuery.mockClear();
  });

  afterEach(async () => {
    await backend.disconnect();
  });

  it('binds a version manifest as JSON text, and {} for one that declares nothing', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [versionRow({ manifest: MANIFEST })],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [versionRow({ version: '1.1.0', manifest: {} })],
        rowCount: 1,
      });

    const declared = await backend.createVersion({
      artifactId: ID,
      version: '1.0.0',
      source: 'persona Test {}',
      manifest: MANIFEST,
      published: true,
    });
    if (!declared.ok) throw new Error(declared.error.message);
    expect(declared.value.manifest).toEqual(MANIFEST);
    expect(mockQuery.mock.calls[1]![1]!.at(-1)).toBe(JSON.stringify(MANIFEST));

    const empty = await backend.createVersion({
      artifactId: ID,
      version: '1.1.0',
      source: 'persona Test {}',
      manifest: {},
      published: true,
    });
    if (!empty.ok) throw new Error(empty.error.message);
    expect(empty.value.manifest).toEqual({});
    expect(mockQuery.mock.calls[3]![1]!.at(-1)).toBe('{}');
  });

  it('reads a version recorded before 017 (NULL) without a manifest', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [versionRow()], rowCount: 1 });
    const read = await backend.getVersion(ID, '1.0.0');
    if (!read.ok) throw new Error(read.error.message);
    expect(read.value !== null && 'manifest' in read.value).toBe(false);
  });

  it('refuses a manifest it would not store, before any SQL', async () => {
    const refused = await backend.create({
      type: ArtifactType.PERSONA,
      metadata: { name: 'Bad', version: '1.0.0', tags: [] },
      source: 'persona Bad {}',
      manifest: { dependencies: { x: 'not a range' } },
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(refused.error.details).toEqual({ field: 'manifest' });
    }
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('refuses a stored manifest it would not write, rather than serve it', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [versionRow({ manifest: { scripts: { postinstall: 'x' } } })],
      rowCount: 1,
    });
    const read = await backend.getVersion(ID, '1.0.0');
    expect(read.ok).toBe(false);
  });
});
