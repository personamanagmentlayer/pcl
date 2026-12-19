/**
 * Export and import over any `IBackend` (src/registry/transfer.ts).
 *
 * They were methods of `JSONFileBackend` alone, so a SQLite, PostgreSQL or
 * MongoDB registry could not be exported at all. The same cases run here
 * against the memory, JSON-file and SQLite backends, and across them.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSONFileBackend } from '../../src/registry/backends/json-file';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { SQLiteBackend } from '../../src/registry/backends/sqlite';
import type { Artifact, IBackend } from '../../src/registry/interfaces';
import { ArtifactType } from '../../src/registry/interfaces';
import {
  exportRegistry,
  exportRegistryToFile,
  importRegistry,
  importRegistryFromFile,
} from '../../src/registry/transfer';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } = await import('./backends/node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

function artifact(
  name: string,
  overrides: Partial<NewArtifact> = {}
): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: {
      name,
      slug: name.toLowerCase(),
      version: '1.0.0',
      tags: ['test'],
    },
    source: `persona ${name} {}`,
    stats: { downloads: 10, stars: 5, views: 20 },
    published: true,
    deleted: false,
    access: { owner: 'user:ada', editors: [], viewers: ['user:bob'] },
    ...overrides,
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-transfer-'));
  dirs.push(dir);
  return dir;
}

const backends: Record<string, () => Promise<IBackend>> = {
  MemoryBackend: async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    return backend;
  },
  JSONFileBackend: async () => {
    const backend = new JSONFileBackend({
      filePath: join(scratch(), 'r.json'),
    });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    return backend;
  },
  SQLiteBackend: async () => {
    const backend = new SQLiteBackend({ filename: ':memory:' });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    return backend;
  },
};

async function seeded(open: () => Promise<IBackend>): Promise<{
  backend: IBackend;
  alpha: Artifact;
}> {
  const backend = await open();
  const alpha = await backend.create(artifact('Alpha'));
  if (!alpha.ok) throw new Error(alpha.error.message);
  const version = await backend.createVersion({
    artifactId: alpha.value.id,
    version: '1.0.0',
    source: alpha.value.source,
    published: true,
  });
  if (!version.ok) throw new Error(version.error.message);
  const gone = await backend.create(artifact('Gone', { published: false }));
  if (!gone.ok) throw new Error(gone.error.message);
  await backend.delete(gone.value.id);
  return { backend, alpha: alpha.value };
}

describe.each(Object.entries(backends))('transfer over %s', (_name, open) => {
  it('exports live artefacts, and deleted ones only when asked', async () => {
    const { backend } = await seeded(open);

    const live = await exportRegistry(backend);
    if (!live.ok) throw new Error(live.error.message);
    expect(JSON.parse(live.value).metadata.totalArtifacts).toBe(1);

    const all = await exportRegistry(backend, { includeDeleted: true });
    if (!all.ok) throw new Error(all.error.message);
    expect(JSON.parse(all.value).metadata.totalArtifacts).toBe(2);
  });

  it('round-trips content, statistics, access and versions into an empty backend', async () => {
    const { backend, alpha } = await seeded(open);
    const exported = await exportRegistry(backend, { includeVersions: true });
    if (!exported.ok) throw new Error(exported.error.message);

    const target = await open();
    const report = await importRegistry(target, exported.value);
    if (!report.ok) throw new Error(report.error.message);
    expect(report.value).toEqual({ imported: 1, skipped: 0, errors: [] });

    const found = await target.find({ filter: { deleted: false } });
    if (!found.ok) throw new Error(found.error.message);
    const copy = found.value[0];
    expect(copy.metadata.name).toBe('Alpha');
    expect(copy.source).toBe(alpha.source);
    expect(copy.stats.downloads).toBe(10);
    expect(copy.published).toBe(true);
    expect(copy.access).toEqual(alpha.access);
    // The id a lock file recorded still names the artefact.
    expect(copy.id).toBe(alpha.id);

    const versions = await target.listVersions(copy.id);
    if (!versions.ok) throw new Error(versions.error.message);
    expect(versions.value.map((v) => v.version)).toEqual(['1.0.0']);
  });

  it('carries a yank through export and import, and a merge adds one but never withdraws one (ADR-065)', async () => {
    const { backend, alpha } = await seeded(open);
    const plain = await exportRegistry(backend, { includeVersions: true });
    if (!plain.ok) throw new Error(plain.error.message);
    const at = new Date('2026-12-10T09:00:00.000Z');
    const yanked = await backend.setVersionYank(alpha.id, '1.0.0', {
      at,
      reason: 'wrong gate',
    });
    if (!yanked.ok) throw new Error(yanked.error.message);
    const withYank = await exportRegistry(backend, { includeVersions: true });
    if (!withYank.ok) throw new Error(withYank.error.message);

    const fresh = await open();
    const report = await importRegistry(fresh, withYank.value);
    expect(report.ok && report.value.errors).toEqual([]);
    const carried = await fresh.getVersion(alpha.id, '1.0.0');
    expect(carried.ok && carried.value).toMatchObject({
      yanked: true,
      yankReason: 'wrong gate',
    });
    expect(carried.ok && carried.value?.yankedAt?.toISOString()).toBe(
      at.toISOString()
    );

    // Held here, not yanked: a merge of the yanked export adds the yank.
    const held = await open();
    await importRegistry(held, plain.value);
    const merged = await importRegistry(held, withYank.value, { merge: true });
    expect(merged.ok && merged.value.errors).toEqual([]);
    const added = await held.getVersion(alpha.id, '1.0.0');
    expect(added.ok && added.value?.yanked).toBe(true);

    // Yanked here, not in the export: a merge keeps the yank.
    const kept = await importRegistry(fresh, plain.value, { merge: true });
    expect(kept.ok && kept.value.errors).toEqual([]);
    const still = await fresh.getVersion(alpha.id, '1.0.0');
    expect(still.ok && still.value?.yanked).toBe(true);
  });

  it('reports a taken id, skips it on request, and overwrites it on merge', async () => {
    const { backend } = await seeded(open);
    const exported = await exportRegistry(backend, { includeVersions: true });
    if (!exported.ok) throw new Error(exported.error.message);

    const plain = await importRegistry(backend, exported.value);
    if (!plain.ok) throw new Error(plain.error.message);
    expect(plain.value.imported).toBe(0);
    expect(plain.value.errors).toHaveLength(1);
    expect(plain.value.errors[0]).toMatch(
      /^Duplicate artifact: id "[^"]+" already exists$/
    );

    const skipped = await importRegistry(backend, exported.value, {
      skipDuplicates: true,
    });
    if (!skipped.ok) throw new Error(skipped.error.message);
    expect(skipped.value).toEqual({ imported: 0, skipped: 1, errors: [] });

    const merged = await importRegistry(backend, exported.value, {
      merge: true,
    });
    if (!merged.ok) throw new Error(merged.error.message);
    expect(merged.value).toEqual({ imported: 1, skipped: 0, errors: [] });
    const count = await backend.count({ filter: { deleted: false } });
    expect(count.ok && count.value).toBe(1);
  });

  it('refuses to give a slug held by another id to an imported artefact, even with merge', async () => {
    const { backend } = await seeded(open);
    const exported = await exportRegistry(backend);
    if (!exported.ok) throw new Error(exported.error.message);

    const target = await open();
    const squatter = await target.create(artifact('Alpha'));
    if (!squatter.ok) throw new Error(squatter.error.message);

    for (const options of [{}, { merge: true }]) {
      const report = await importRegistry(target, exported.value, options);
      if (!report.ok) throw new Error(report.error.message);
      expect(report.value.imported).toBe(0);
      expect(report.value.errors[0]).toContain(
        `is held by artifact "${squatter.value.id}"`
      );
    }
    const skipped = await importRegistry(target, exported.value, {
      skipDuplicates: true,
    });
    expect(skipped.ok && skipped.value.skipped).toBe(1);
    const all = await target.find({});
    expect(all.ok && all.value.map((a) => a.id)).toEqual([squatter.value.id]);
  });

  it('writes and reads a compressed export file', async () => {
    const { backend } = await seeded(open);
    const path = join(scratch(), 'nested', 'export.json.gz');
    const written = await exportRegistryToFile(backend, path, {
      compress: true,
    });
    expect(written.ok).toBe(true);
    expect(readFileSync(path)[0]).toBe(0x1f);
    expect(existsSync(`${path}.tmp`)).toBe(false);

    const target = await open();
    const read = await importRegistryFromFile(target, path, {
      compressed: true,
    });
    if (!read.ok) throw new Error(read.error.message);
    expect(read.value.imported).toBe(1);
  });
});

describe('transfer between backends', () => {
  it('moves a JSON-file registry into SQLite, keeping ids and versions', async () => {
    const { backend, alpha } = await seeded(backends.JSONFileBackend);
    const exported = await exportRegistry(backend, { includeVersions: true });
    if (!exported.ok) throw new Error(exported.error.message);
    const sqlite = await backends.SQLiteBackend();
    const report = await importRegistry(sqlite, exported.value);
    if (!report.ok) throw new Error(report.error.message);
    expect(report.value.errors).toEqual([]);
    expect(report.value.imported).toBe(1);
    const copy = await sqlite.read(alpha.id);
    expect(copy.ok && copy.value?.metadata.name).toBe('Alpha');
    const versions = await sqlite.listVersions(alpha.id);
    expect(versions.ok && versions.value.map((v) => v.version)).toEqual([
      '1.0.0',
    ]);
  });
});

describe('transfer refusals', () => {
  it('refuses a document that is not a registry export', async () => {
    const backend = await backends.MemoryBackend();
    const notJson = await importRegistry(backend, '{ nope');
    expect(!notJson.ok && notJson.error.code).toBe('IMPORT_ERROR');
    const noArtifacts = await importRegistry(backend, '{}');
    expect(!noArtifacts.ok && noArtifacts.error.code).toBe('INVALID_IMPORT');
    const otherFormat = await importRegistry(
      backend,
      JSON.stringify({ format: 'something/9', artifacts: {} })
    );
    expect(!otherFormat.ok && otherFormat.error.code).toBe('INVALID_IMPORT');
  });

  it('reports a malformed artefact without importing it', async () => {
    const backend = await backends.MemoryBackend();
    const report = await importRegistry(
      backend,
      JSON.stringify({
        artifacts: {
          a: {
            type: 'spaceship',
            metadata: { name: 'x', version: '1.0.0' },
            source: '',
          },
          b: {
            type: 'persona',
            metadata: { name: 'y', version: '1.0.0' },
            source: 'persona Y {}',
            access: { owner: '', editors: [], viewers: [] },
          },
        },
      })
    );
    if (!report.ok) throw new Error(report.error.message);
    expect(report.value.imported).toBe(0);
    expect(report.value.errors).toHaveLength(2);
  });

  it('refuses an id that is not a registry id', async () => {
    const backend = await backends.MemoryBackend();
    const report = await importRegistry(
      backend,
      JSON.stringify({
        artifacts: {
          '../../escape': {
            type: 'persona',
            metadata: { name: 'x', version: '1.0.0', tags: [] },
            source: 'persona X {}',
          },
        },
      })
    );
    if (!report.ok) throw new Error(report.error.message);
    expect(report.value.imported).toBe(0);
    expect(report.value.errors[0]).toContain('not a registry id');
  });

  it('refuses a missing import file', async () => {
    const backend = await backends.MemoryBackend();
    const read = await importRegistryFromFile(
      backend,
      join(scratch(), 'none.json')
    );
    expect(!read.ok && read.error.code).toBe('FILE_NOT_FOUND');
  });
});
