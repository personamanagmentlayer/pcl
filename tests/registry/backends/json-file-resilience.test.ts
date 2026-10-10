/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The JSON-file backend under conditions it does not choose
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This backend is the default for local use (`src/cli/config/registry.ts` builds
 * it for `type: 'json-file'`), so the file it writes is a user's whole registry
 * and every way of losing it matters more here than anywhere else.
 *
 * The case that led to this file: `connect()` is what loads the file into
 * memory, the constructor only sets an empty store, and nothing refused an
 * operation before `connect()`. So a `create()` on a freshly constructed
 * backend inserted into the empty store and — `autoSave` being on by default —
 * wrote that one-artefact store over the existing registry, returning `Ok`. The
 * first test below is the regression for that: the file on disk must still hold
 * what it held.
 *
 * The rest are the conditions a stored file can be in and the backend does not
 * control: truncated JSON, a directory where a file should be, a wrong
 * decryption key.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import type { Artifact } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';

type NewArtifact = Omit<Artifact, 'id' | 'createdAt' | 'updatedAt'>;

function artifact(name = 'Analyst', slug = 'analyst'): NewArtifact {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, slug, version: '1.0.0', tags: ['analysis'] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

describe('JSONFileBackend before connect()', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-resilience-'));
    filePath = join(dir, 'registry.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not overwrite the stored registry with an empty one', async () => {
    // Arrange a registry with one artefact in it, the way a user would have.
    const first = new JSONFileBackend({ filePath });
    await first.connect();
    const stored = await first.create(artifact());
    if (!stored.ok) throw new Error(stored.error.message);
    await first.disconnect();

    const before = readFileSync(filePath, 'utf8');
    expect(before).toContain(stored.value.id);

    // A second backend that was never connected. This used to insert into an
    // empty store and save it over the file, destroying the artefact above.
    const unconnected = new JSONFileBackend({ filePath });
    const written = await unconnected.create(artifact('Other', 'other'));

    expect(written.ok).toBe(false);
    if (!written.ok) {
      expect(written.error.code).toBe('CONNECTION_ERROR');
      expect(written.error.message).toContain('connect()');
    }

    expect(readFileSync(filePath, 'utf8')).toBe(before);
  });

  it('refuses every operation, rather than answering from an empty store', async () => {
    const backend = new JSONFileBackend({ filePath });
    expect(backend.isConnected()).toBe(false);

    // A read answering `null` here is the dangerous one: it reads as "no such
    // artefact" when the truth is "nothing has been loaded".
    const calls: Array<[string, Promise<{ ok: boolean }>]> = [
      ['read', backend.read('any')],
      ['update', backend.update('any', { published: true })],
      ['delete', backend.delete('any')],
      ['purge', backend.purge('any')],
      ['find', backend.find({})],
      ['count', backend.count({})],
      ['exists', backend.exists('any')],
      ['search', backend.search({ query: 'any' })],
      ['listVersions', backend.listVersions('any')],
      ['getVersion', backend.getVersion('any', '1.0.0')],
      ['beginTransaction', backend.beginTransaction()],
      ['flush', backend.flush()],
      [
        'createVersion',
        backend.createVersion({
          artifactId: 'any',
          version: '1.0.0',
          source: 'x',
          published: false,
        }),
      ],
    ];

    for (const [name, call] of calls) {
      const result = await call;
      expect(result.ok, `${name} answered instead of refusing`).toBe(false);
    }
  });

  it('refuses again after disconnect', async () => {
    const backend = new JSONFileBackend({ filePath });
    await backend.connect();
    const created = await backend.create(artifact());
    expect(created.ok).toBe(true);

    await backend.disconnect();
    expect(backend.isConnected()).toBe(false);

    const afterwards = await backend.read('any');
    expect(afterwards.ok).toBe(false);
    if (!afterwards.ok) expect(afterwards.error.code).toBe('CONNECTION_ERROR');
  });
});

describe('JSONFileBackend with a file it cannot read', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-corrupt-'));
    filePath = join(dir, 'registry.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to connect to a file holding invalid JSON', async () => {
    writeFileSync(filePath, '{ "artifacts": { "a": ');

    const backend = new JSONFileBackend({ filePath });
    const connected = await backend.connect();

    // Fail closed: a half-written file must not be read as an empty registry
    // and then saved back over, which is how the rest of it would be lost.
    expect(connected.ok).toBe(false);
    if (!connected.ok) {
      expect(connected.error.code).toBe('CONNECTION_ERROR');
      expect(connected.error.message).toContain('JSON');
    }
    expect(backend.isConnected()).toBe(false);

    // And the unreadable file is left exactly as it was, for recovery.
    expect(readFileSync(filePath, 'utf8')).toBe('{ "artifacts": { "a": ');
  });

  it('refuses to connect when the path is a directory', async () => {
    mkdirSync(filePath);

    const backend = new JSONFileBackend({ filePath });
    const connected = await backend.connect();

    expect(connected.ok).toBe(false);
    if (!connected.ok) expect(connected.error.code).toBe('CONNECTION_ERROR');
  });

  it('refuses to connect to encrypted data with the wrong key', async () => {
    const writer = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: 'the-right-key',
    });
    await writer.connect();
    await writer.create(artifact());
    await writer.disconnect();

    const reader = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: 'the-wrong-key',
    });
    const connected = await reader.connect();

    expect(connected.ok).toBe(false);
    if (!connected.ok) expect(connected.error.code).toBe('CONNECTION_ERROR');
  });

  it('refuses a backend configured to encrypt with no key at all', () => {
    expect(() => new JSONFileBackend({ filePath, encrypt: true })).toThrow(
      /key is required/i
    );
  });

  it('tolerates a stored document missing the optional top-level keys', async () => {
    // Written by an older version, or by hand. The reader fills in what is
    // absent rather than throwing on the first access.
    writeFileSync(filePath, JSON.stringify({ lastModified: 'whenever' }));

    const backend = new JSONFileBackend({ filePath });
    const connected = await backend.connect();
    expect(connected.ok).toBe(true);

    const found = await backend.find({});
    if (!found.ok) throw new Error(found.error.message);
    expect(found.value).toEqual([]);
  });
});

describe('JSONFileBackend ids never reach the filesystem', () => {
  // Audited alongside the traversal defect found in the legacy file backend,
  // which kept one file per entry named after its id. This backend keeps a
  // single file at the configured path, so an artefact id or slug is never a
  // path segment — probed on 2026-10-10 and confirmed. The assertion is here so
  // that stays true: if someone gives this backend a file per artefact, these
  // fail rather than quietly reintroducing the escape.
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-ids-'));
    filePath = join(dir, 'nested', 'registry.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes only the configured file, whatever the id and slug contain', async () => {
    const backend = new JSONFileBackend({ filePath });
    await backend.connect();

    const created = await backend.create({
      ...artifact('Escape', '../../escaped'),
      metadata: {
        name: 'Escape',
        slug: '../../escaped',
        version: '1.0.0',
        tags: ['../../tag'],
      },
    });
    expect(created.ok).toBe(true);

    await backend.createVersion({
      artifactId: '../../escaped',
      version: '../../1.0.0',
      source: 'x',
      published: false,
    });

    // One directory, one file: nothing was created beside or above it.
    expect(readdirSync(dir)).toEqual(['nested']);
    expect(readdirSync(join(dir, 'nested'))).toEqual(['registry.json']);
  });

  it('reads a traversing id as absent rather than as a file', async () => {
    const backend = new JSONFileBackend({ filePath });
    await backend.connect();

    const read = await backend.read('../../../../etc/passwd');

    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value).toBeNull();
  });
});

describe('JSONFileBackend persistence', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-persist-'));
    filePath = join(dir, 'nested', 'registry.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the directory it was pointed at', async () => {
    const backend = new JSONFileBackend({ filePath });
    const connected = await backend.connect();
    expect(connected.ok).toBe(true);
    expect(existsSync(filePath)).toBe(true);
  });

  it('reads back everything it wrote, dates included, after a reconnect', async () => {
    const writer = new JSONFileBackend({ filePath });
    await writer.connect();
    const created = await writer.create(artifact());
    if (!created.ok) throw new Error(created.error.message);
    await writer.createVersion({
      artifactId: created.value.id,
      version: '1.0.0',
      source: 'persona Analyst {}',
      published: true,
    });
    await writer.disconnect();

    const reader = new JSONFileBackend({ filePath });
    await reader.connect();

    const read = await reader.read(created.value.id);
    if (!read.ok || !read.value)
      throw new Error('the artefact did not survive');

    // Dates have to come back as Dates: stored as ISO strings, they read as
    // strings and the next `getTime()` throws.
    expect(read.value.createdAt).toBeInstanceOf(Date);
    expect(read.value.createdAt.getTime()).toBe(
      created.value.createdAt.getTime()
    );
    expect(read.value.metadata).toEqual(created.value.metadata);
    expect(read.value.stats).toEqual(created.value.stats);

    const versions = await reader.listVersions(created.value.id);
    if (!versions.ok) throw new Error(versions.error.message);
    expect(versions.value).toHaveLength(1);
    expect(versions.value[0].createdAt).toBeInstanceOf(Date);
    expect(versions.value[0].published).toBe(true);
  });

  it('keeps a rolled-back write out of the file, not only out of memory', async () => {
    const backend = new JSONFileBackend({ filePath });
    await backend.connect();

    const begun = await backend.beginTransaction();
    if (!begun.ok) throw new Error(begun.error.message);
    const discarded = await backend.create(artifact('Ghost', 'ghost'));
    if (!discarded.ok) throw new Error(discarded.error.message);

    // `autoSave` already wrote it to disk, so a rollback that only restored the
    // in-memory store left the row in the file and the next connect brought it
    // back.
    expect(readFileSync(filePath, 'utf8')).toContain(discarded.value.id);

    const rolledBack = await begun.value.rollback();
    expect(rolledBack.ok).toBe(true);
    await backend.disconnect();

    const reader = new JSONFileBackend({ filePath });
    await reader.connect();
    const resurrected = await reader.read(discarded.value.id);
    expect(resurrected.ok).toBe(true);
    if (resurrected.ok) expect(resurrected.value).toBeNull();
  });

  it('reports the size of the file it wrote', async () => {
    const backend = new JSONFileBackend({ filePath });

    // No file yet, and no exception either.
    expect(backend.getFileSize()).toBe(0);

    await backend.connect();
    await backend.create(artifact());

    // This line used to call `require('fs')`, which is not defined in this
    // package's ESM output: it threw once built while passing under the test
    // transform.
    const size = backend.getFileSize();
    expect(size).toBeGreaterThan(0);
    expect(size).toBe(readFileSync(filePath).byteLength);
    expect(backend.getArtifactCount()).toBe(1);
  });
});
