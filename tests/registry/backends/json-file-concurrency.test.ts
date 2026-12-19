/**
 * Two `JSONFileBackend` instances on one file (ADR-057).
 *
 * Each instance used to keep the file in memory from `connect()` and write
 * that copy back whole on every change, without a lock: the second writer
 * overwrote the first one's artefact, and both calls reported success.
 * Measured before the fix with the first test below: one of the two
 * artefacts was gone from the file.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { ArtifactType } from '../../../src/registry/interfaces';

function draft(name: string) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, slug: name.toLowerCase(), version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

async function namesOnDisk(filePath: string): Promise<string[]> {
  const reader = new JSONFileBackend({ filePath });
  const connected = await reader.connect();
  expect(connected.ok).toBe(true);
  const found = await reader.find({});
  await reader.disconnect();
  if (!found.ok) throw new Error(found.error.message);
  return found.value.map((a) => a.metadata.name).sort();
}

describe('JSONFileBackend under concurrent writers', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-lock-'));
    filePath = join(dir, 'registry.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps both writes of two instances connected to the same file', async () => {
    const a = new JSONFileBackend({ filePath });
    const b = new JSONFileBackend({ filePath });
    expect((await a.connect()).ok).toBe(true);
    expect((await b.connect()).ok).toBe(true);

    expect((await a.create(draft('Alpha'))).ok).toBe(true);
    expect((await b.create(draft('Beta'))).ok).toBe(true);

    expect(await namesOnDisk(filePath)).toEqual(['Alpha', 'Beta']);
  });

  it('keeps every write of interleaved concurrent creates and updates', async () => {
    const a = new JSONFileBackend({ filePath });
    const b = new JSONFileBackend({ filePath });
    await a.connect();
    await b.connect();

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 === 0 ? a : b).create(draft(`P${i}`))
      )
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await namesOnDisk(filePath)).toHaveLength(20);

    const first = results[0];
    if (!first.ok) throw new Error('unreachable');
    const updates = await Promise.all([
      a.update(first.value.id, { metadata: { description: 'from a' } }),
      b.update(first.value.id, { stats: { stars: 3 } }),
    ]);
    expect(updates.every((r) => r.ok)).toBe(true);

    const reader = new JSONFileBackend({ filePath });
    await reader.connect();
    const merged = await reader.read(first.value.id);
    expect(merged.ok && merged.value?.metadata.description).toBe('from a');
    expect(merged.ok && merged.value?.stats.stars).toBe(3);
  });

  it('sees another instance’s write on its next read', async () => {
    const a = new JSONFileBackend({ filePath });
    const b = new JSONFileBackend({ filePath });
    await a.connect();
    await b.connect();

    const created = await a.create(draft('Alpha'));
    if (!created.ok) throw new Error(created.error.message);
    const seen = await b.read(created.value.id);
    expect(seen.ok && seen.value?.metadata.name).toBe('Alpha');
  });

  it('refuses a duplicate slug written by another instance', async () => {
    const a = new JSONFileBackend({ filePath });
    const b = new JSONFileBackend({ filePath });
    await a.connect();
    await b.connect();

    expect((await a.create(draft('Alpha'))).ok).toBe(true);
    const second = await b.create(draft('Alpha'));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('DUPLICATE');
  });

  it('leaves no temporary or lock file behind', async () => {
    const a = new JSONFileBackend({ filePath });
    await a.connect();
    await a.create(draft('Alpha'));
    await a.disconnect();
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(dir)).toEqual(['registry.json']);
  });

  it('times out with LOCK_TIMEOUT while a live holder keeps the lock', async () => {
    const a = new JSONFileBackend({ filePath, lockTimeoutMs: 200 });
    await a.connect();
    writeFileSync(
      `${filePath}.lock`,
      JSON.stringify({ pid: process.pid, host: hostname(), token: 'other' })
    );
    const refused = await a.create(draft('Alpha'));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('LOCK_TIMEOUT');
    rmSync(`${filePath}.lock`);
    expect((await a.create(draft('Alpha'))).ok).toBe(true);
  });

  it('breaks a lock left by a process that no longer exists', async () => {
    const a = new JSONFileBackend({ filePath, lockTimeoutMs: 2000 });
    await a.connect();
    // A pid far above any real one on this host: no such process.
    writeFileSync(
      `${filePath}.lock`,
      JSON.stringify({ pid: 2 ** 31 - 2, host: hostname(), token: 'dead' })
    );
    expect((await a.create(draft('Alpha'))).ok).toBe(true);
    expect(await namesOnDisk(filePath)).toEqual(['Alpha']);
  });

  it('holds the lock for a whole session when autoSave is off', async () => {
    const a = new JSONFileBackend({ filePath, autoSave: false });
    expect((await a.connect()).ok).toBe(true);
    await a.create(draft('Alpha'));

    // A reader may connect and read; a writer waits for the session to end.
    const b = new JSONFileBackend({ filePath, lockTimeoutMs: 200 });
    expect((await b.connect()).ok).toBe(true);
    const refused = await b.create(draft('Beta'));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('LOCK_TIMEOUT');

    await a.disconnect();
    expect((await b.create(draft('Beta'))).ok).toBe(true);
    expect(await namesOnDisk(filePath)).toEqual(['Alpha', 'Beta']);
  });

  it('writes the file whole: a reader never sees half of it', async () => {
    const a = new JSONFileBackend({ filePath });
    await a.connect();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => a.create(draft(`P${i}`)))
    );
    expect(() => JSON.parse(readFileSync(filePath, 'utf8'))).not.toThrow();
  });
});
