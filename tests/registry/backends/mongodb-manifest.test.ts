/**
 * MongoDBBackend and the dependency manifest (ADR-077 D4): a document field on
 * the head and on each version, validated on every write and every read,
 * never indexed — so the schema version does not move. Against the in-memory
 * driver (`mongodb-fake-driver.ts`): no MongoDB server is reachable from the
 * development host.
 */

import { vi } from 'vitest';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import {
  constructedWith,
  failures,
  rawCollection,
  resetFakeMongo,
  seedDocument,
} from './mongodb-fake-driver';
import { draft } from './mongodb-suite';

vi.mock('mongodb', async () => import('./mongodb-fake-driver'));

const URI = 'mongodb://fake:27017';
const MANIFEST = {
  dependencies: { 'code-review': '^1.0.0' },
  peerDependencies: { base: '>=2.0.0' },
};

async function connected(): Promise<MongoDBBackend> {
  const backend = new MongoDBBackend({ uri: URI, database: 'pcl' });
  const result = await backend.connect();
  if (!result.ok) throw new Error(result.error.message);
  return backend;
}

beforeEach(() => {
  resetFakeMongo();
  failures.connect = null;
  failures.omitKeyPattern = false;
  constructedWith.length = 0;
});

describe('MongoDBBackend — package manifest (ADR-077)', () => {
  it('keeps the head manifest, replaces it, and removes it with null', async () => {
    const backend = await connected();
    const created = await backend.create(draft('App', { manifest: MANIFEST }));
    if (!created.ok) throw new Error(created.error.message);
    expect(created.value.manifest).toEqual(MANIFEST);

    const read = await backend.read(created.value.id);
    expect(read.ok && read.value?.manifest).toEqual(MANIFEST);

    const replaced = await backend.update(created.value.id, {
      manifest: { dependencies: { other: '1.0.0' } },
    });
    expect(replaced.ok && replaced.value.manifest).toEqual({
      dependencies: { other: '1.0.0' },
    });

    const removed = await backend.update(created.value.id, { manifest: null });
    expect(removed.ok && 'manifest' in removed.value).toBe(false);
    // An absent manifest on the update leaves the stored one as it is.
    await backend.update(created.value.id, { manifest: MANIFEST });
    const kept = await backend.update(created.value.id, {
      source: 'persona App {}',
    });
    expect(kept.ok && kept.value.manifest).toEqual(MANIFEST);
  });

  it('stores {} on a version that declares nothing, and nothing on one recorded before', async () => {
    const backend = await connected();
    const created = await backend.create(draft('App'));
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;

    const empty = await backend.createVersion({
      artifactId: id,
      version: '1.0.0',
      source: 'persona App {}',
      manifest: {},
      published: true,
    });
    expect(empty.ok && empty.value.manifest).toEqual({});
    const declared = await backend.createVersion({
      artifactId: id,
      version: '1.1.0',
      source: 'persona App {}',
      manifest: MANIFEST,
      published: true,
    });
    expect(declared.ok && declared.value.manifest).toEqual(MANIFEST);
    const legacy = await backend.createVersion({
      artifactId: id,
      version: '0.9.0',
      source: 'persona App {}',
      published: true,
    });
    expect(legacy.ok && 'manifest' in legacy.value).toBe(false);

    const versions = await backend.listVersions(id);
    if (!versions.ok) throw new Error(versions.error.message);
    const byNumber = new Map(versions.value.map((v) => [v.version, v]));
    expect(byNumber.get('1.0.0')!.manifest).toEqual({});
    expect(byNumber.get('1.1.0')!.manifest).toEqual(MANIFEST);
    expect('manifest' in byNumber.get('0.9.0')!).toBe(false);
  });

  it('refuses a manifest it would not store, before writing', async () => {
    const backend = await connected();
    const refused = await backend.create(
      draft('Bad', { manifest: { dependencies: { x: 'not a range' } } })
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('VALIDATION_ERROR');
      expect(refused.error.details).toEqual({ field: 'manifest' });
    }
    expect(rawCollection(URI, 'pcl', 'pcl_artifacts')).toEqual([]);
  });

  it('refuses a stored manifest it would not write, rather than serve it', async () => {
    const backend = await connected();
    const created = await backend.create(draft('App'));
    if (!created.ok) throw new Error(created.error.message);
    const doc = rawCollection(URI, 'pcl', 'pcl_artifacts').find(
      (d) => d._id === created.value.id
    )!;
    doc.manifest = { scripts: { postinstall: 'x' } };

    const read = await backend.read(created.value.id);
    expect(read.ok).toBe(false);
    void seedDocument;
  });
});
