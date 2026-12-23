/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — MongoDBBackend against the in-memory driver (ADR-060)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `mongodb` is not installed on the development host and no server is
 * reachable: the driver is replaced by `mongodb-fake-driver.ts`. What that
 * proves — the backend's logic and the queries it emits — and what it does
 * not — a real server's semantics — is written at the top of that file.
 */

import { vi } from 'vitest';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import {
  constructedWith,
  failures,
  rawCollection,
  rawIndexes,
  resetFakeMongo,
  seedDocument,
} from './mongodb-fake-driver';
import { draft, mongoContract } from './mongodb-suite';

vi.mock('mongodb', async () => import('./mongodb-fake-driver'));

const URI = 'mongodb://fake:27017';

async function connected(
  config: Partial<ConstructorParameters<typeof MongoDBBackend>[0]> = {}
): Promise<MongoDBBackend> {
  const backend = new MongoDBBackend({ uri: URI, database: 'pcl', ...config });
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

mongoContract('in-memory driver', () => connected(), { transactions: true });

describe('MongoDBBackend search documents (ADR-074)', () => {
  it('stores search fields on a published, live artefact only', async () => {
    const backend = await connected();
    const draftResult = await backend.create(draft('Draft'));
    const shown = await backend.create(draft('Shown', { published: true }));
    if (!draftResult.ok || !shown.ok) throw new Error('create failed');
    const doc = (id: string) =>
      rawCollection(URI, 'pcl', 'pcl_artifacts').find((d) => d._id === id)!;
    expect(doc(draftResult.value.id)).not.toHaveProperty('search');
    expect(doc(shown.value.id).search).toEqual({
      name: 'Shown',
      description: '',
      tags: [],
      skills: [],
      keywords: [],
      source: 'persona Shown { intent: "x" }',
    });
    await backend.update(shown.value.id, { published: false });
    expect(doc(shown.value.id)).not.toHaveProperty('search');
    await backend.update(draftResult.value.id, { published: true });
    await backend.delete(draftResult.value.id);
    expect(doc(draftResult.value.id)).not.toHaveProperty('search');
    // Neither field leaks into the artefact read back.
    const read = await backend.read(shown.value.id);
    expect(read.ok && read.value).not.toHaveProperty('search');
    await backend.disconnect();
  });
});

describe('MongoDBBackend schema and connection', () => {
  it('creates the shipped indexes and records schema version 6', async () => {
    const backend = await connected();
    await backend.disconnect();

    expect(rawCollection(URI, 'pcl', 'pcl_schema')).toEqual([
      { _id: 'registry', version: 6 },
    ]);
    const text = rawIndexes(URI, 'pcl', 'pcl_artifacts').find(
      (index) => index.name === 'search_text'
    );
    expect(text).toMatchObject({
      key: {
        'search.name': 'text',
        'search.description': 'text',
        'search.tags': 'text',
        'search.skills': 'text',
        'search.keywords': 'text',
        'search.source': 'text',
      },
      weights: {
        'search.name': 10,
        'search.description': 3,
        'search.tags': 2,
        'search.skills': 2,
        'search.keywords': 2,
        'search.source': 1,
      },
      default_language: 'none',
      language_override: 'pcl_text_language_unused',
    });
    // Abuse reports: one open report per reporter, artefact and version;
    // the quota documents expire a day after their last filing.
    expect(
      rawIndexes(URI, 'pcl', 'pcl_reports').find(
        (index) => index.name === 'open_unique'
      )
    ).toMatchObject({
      key: { reporterPrincipalId: 1, artifactId: 1, version: 1 },
      unique: true,
      partialFilterExpression: {
        status: 'open',
        reporterPrincipalId: { $type: 'string' },
      },
    });
    expect(
      rawIndexes(URI, 'pcl', 'pcl_report_quota').find(
        (index) => index.name === 'last'
      )
    ).toMatchObject({ key: { lastAt: 1 }, expireAfterSeconds: 86400 });
    // A second connect to the same database is idempotent.
    const again = await connected();
    await again.disconnect();
    expect(rawCollection(URI, 'pcl', 'pcl_schema')).toHaveLength(1);
  });

  it('uses the configured collection prefix', async () => {
    const backend = await connected({ collectionPrefix: 'reg_' });
    await backend.create(draft('Auditor'));
    await backend.disconnect();
    expect(rawCollection(URI, 'pcl', 'reg_artifacts')).toHaveLength(1);
    expect(
      () =>
        new MongoDBBackend({
          uri: URI,
          database: 'pcl',
          collectionPrefix: 'a.$',
        })
    ).toThrow(/collectionPrefix/);
  });

  it('refuses a database recording another schema version', async () => {
    seedDocument(URI, 'pcl', 'pcl_schema', { _id: 'registry', version: 7 });
    const backend = new MongoDBBackend({ uri: URI, database: 'pcl' });
    const result = await backend.connect();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REGISTRY_ERROR');
    expect(result.error.message).toContain('schema version 7');
    expect(result.error.cause).toBeInstanceOf(Error);
    expect(backend.isConnected()).toBe(false);
  });

  it('upgrades a version 3 database to 6, keeping its documents, with no organisation (ADR-079)', async () => {
    seedDocument(URI, 'pcl', 'pcl_schema', { _id: 'registry', version: 3 });
    seedDocument(URI, 'pcl', 'pcl_accounts', {
      _id: 'user_three',
      username: 'Three',
      usernameKey: 'three',
      email: 'three@x.test',
      emailKey: 'three@x.test',
      passwordHash: 'hash',
      roles: ['user'],
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    });
    const backend = await connected();
    expect(rawCollection(URI, 'pcl', 'pcl_schema')).toEqual([
      { _id: 'registry', version: 6 },
    ]);
    const account = await backend.readAccount('user_three');
    expect(account.ok && account.value?.username).toBe('Three');
    const none = await backend.readOrg('acme');
    expect(none.ok && none.value).toBeNull();
    const claimed = await backend.claimOrg('acme', 'user_three');
    expect(claimed.ok && claimed.value.claimed).toBe(true);
    await backend.disconnect();
    expect(rawCollection(URI, 'pcl', 'pcl_orgs')).toEqual([
      expect.objectContaining({ _id: 'acme', members: ['user_three'] }),
    ]);
  });

  it('upgrades a version 1 database, reading its versions as not yanked (ADR-065)', async () => {
    seedDocument(URI, 'pcl', 'pcl_schema', { _id: 'registry', version: 1 });
    seedDocument(URI, 'pcl', 'pcl_artifacts', {
      _id: 'legacy',
      type: 'persona',
      metadata: { name: 'Legacy', version: '1.0.0', tags: [] },
      source: 'persona Legacy {}',
      stats: { downloads: 0, stars: 0, views: 0 },
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      published: true,
      deleted: false,
    });
    seedDocument(URI, 'pcl', 'pcl_versions', {
      _id: 'v-legacy',
      artifactId: 'legacy',
      version: '1.0.0',
      source: 'persona Legacy {}',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      published: true,
    });
    const backend = await connected();
    expect(rawCollection(URI, 'pcl', 'pcl_schema')).toEqual([
      { _id: 'registry', version: 6 },
    ]);
    const version = await backend.getVersion('legacy', '1.0.0');
    expect(version.ok && version.value).toMatchObject({
      version: '1.0.0',
      yanked: false,
    });
    expect(version.ok && version.value).not.toHaveProperty('yankedAt');
    const unyanked = await backend.count({ filter: { yanked: false } });
    expect(unyanked.ok && unyanked.value).toBe(1);
    // The upgrade rewrote no version document.
    expect(rawCollection(URI, 'pcl', 'pcl_versions')[0]).not.toHaveProperty(
      'yanked'
    );
    // It gave the published artefact its search fields (ADR-074), so it is
    // found at once.
    expect(rawCollection(URI, 'pcl', 'pcl_artifacts')[0]).toMatchObject({
      search: { name: 'Legacy', source: 'persona Legacy {}' },
    });
    const found = await backend.search({
      query: 'legacy',
      filter: { published: true, deleted: false },
    });
    expect(found.ok && found.value.map((hit) => hit.id)).toEqual(['legacy']);
    // Accounts work at once: the unique indexes were created.
    const first = await backend.createAccount({
      id: 'u1',
      username: 'ada',
      email: 'a@x.test',
      passwordHash: 'h',
      roles: ['user'],
    });
    expect(first.ok).toBe(true);
    const clash = await backend.createAccount({
      id: 'u2',
      username: 'ADA',
      email: 'b@x.test',
      passwordHash: 'h',
      roles: ['user'],
    });
    expect(clash.ok).toBe(false);
    await backend.disconnect();
  });

  it('stores account keys lowercased beside the names, and sessions by digest', async () => {
    const backend = await connected();
    await backend.createAccount({
      id: 'u1',
      username: 'Ada',
      email: 'Ada@X.test',
      passwordHash: 'h',
      roles: ['user'],
    });
    const digest = `sha256:${'a'.repeat(64)}`;
    await backend.saveSession(
      { digest, accountId: 'u1', expiresAt: new Date(Date.now() + 60_000) },
      { now: new Date(), keep: 3 }
    );
    await backend.disconnect();
    expect(rawCollection(URI, 'pcl', 'pcl_accounts')[0]).toMatchObject({
      _id: 'u1',
      username: 'Ada',
      usernameKey: 'ada',
      email: 'Ada@X.test',
      emailKey: 'ada@x.test',
    });
    expect(rawCollection(URI, 'pcl', 'pcl_sessions')).toEqual([
      { _id: digest, accountId: 'u1', expiresAt: expect.any(Date) },
    ]);
  });

  it('names the duplicated account field by asking the server when the error carries no keyPattern', async () => {
    const backend = await connected();
    const base = {
      id: 'u1',
      username: 'ada',
      email: 'a@x.test',
      passwordHash: 'h',
      roles: ['user'],
    };
    await backend.createAccount(base);
    failures.omitKeyPattern = true;
    for (const [overrides, field] of [
      [{ username: 'o', email: 'o@x.test' }, 'id'],
      [{ id: 'u2', email: 'o@x.test' }, 'username'],
      [{ id: 'u3', username: 'o' }, 'email'],
    ] as const) {
      const refused = await backend.createAccount({ ...base, ...overrides });
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.error.code).toBe('DUPLICATE');
        expect(refused.error.details).toEqual({ field });
      }
    }
    await backend.disconnect();
  });

  it('stores no undefined member as a field', async () => {
    const backend = await connected();
    await backend.create(draft('Auditor', { metadata: { slug: undefined } }));
    await backend.disconnect();
    const [doc] = rawCollection(URI, 'pcl', 'pcl_artifacts');
    expect(Object.keys(doc.metadata as object)).not.toContain('slug');
    expect(doc).not.toHaveProperty('id');
    expect(typeof doc._id).toBe('string');
  });

  it('passes credentials to the driver and never into an error', async () => {
    failures.connect = new Error(
      'getaddrinfo ENOTFOUND mongodb://admin:s3cret@db.internal:27017'
    );
    const backend = new MongoDBBackend({
      uri: URI,
      database: 'pcl',
      auth: { username: 'admin', password: 's3cret' },
    });
    const result = await backend.connect();
    expect(constructedWith[0]).toMatchObject({
      auth: { username: 'admin', password: 's3cret' },
      ignoreUndefined: true,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CONNECTION_ERROR');
    expect(result.error.message).not.toContain('s3cret');
    expect(result.error.message).toContain('//***@');
    expect((result.error.cause as Error).message).not.toContain('s3cret');
  });

  it('refuses transactions on a standalone server rather than failing later', async () => {
    resetFakeMongo({ ismaster: true });
    const backend = await connected();
    const result = await backend.beginTransaction();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('TRANSACTION_ERROR');
      expect(result.error.message).toContain('replica set');
    }
    await backend.disconnect();
  });

  it('reports a stored document it cannot read, rather than inventing a date', async () => {
    const backend = await connected();
    seedDocument(URI, 'pcl', 'pcl_artifacts', {
      _id: 'broken',
      type: 'persona',
      metadata: { name: 'X', version: '1.0.0', tags: [] },
      source: 'x',
      stats: { downloads: 0, stars: 0, views: 0 },
      createdAt: 'not a date',
      updatedAt: new Date(),
      published: false,
      deleted: false,
    });
    const result = await backend.read('broken');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('REGISTRY_ERROR');
      expect(result.error.cause).toBeInstanceOf(Error);
    }
    await backend.disconnect();
  });
});
