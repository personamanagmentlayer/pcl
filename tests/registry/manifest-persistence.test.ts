/**
 * ADR-077 D4: the manifest survives the JSON-file store and a registry
 * export/import, head and versions, and the `{}` of a version that declares
 * nothing stays distinct from the absence of a version recorded before.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSONFileBackend } from '../../src/registry/backends/json-file';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { ArtifactType, type IBackend } from '../../src/registry/interfaces';
import { exportRegistry, importRegistry } from '../../src/registry/transfer';

const MANIFEST = {
  dependencies: { 'code-review': '^1.0.0' },
  peerDependencies: { base: '>=2.0.0' },
};

async function seed(backend: IBackend): Promise<string> {
  const created = await backend.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'app', slug: 'app', version: '1.1.0', tags: [] },
    source: 'persona App {}',
    manifest: MANIFEST,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  if (!created.ok) throw new Error(created.error.message);
  const id = created.value.id;
  for (const [version, manifest] of [
    ['0.9.0', undefined],
    ['1.0.0', {}],
    ['1.1.0', MANIFEST],
  ] as const) {
    const recorded = await backend.createVersion({
      artifactId: id,
      version,
      source: 'persona App {}',
      ...(manifest !== undefined && { manifest }),
      published: true,
    });
    if (!recorded.ok) throw new Error(recorded.error.message);
  }
  return id;
}

async function expectSeeded(backend: IBackend, id: string): Promise<void> {
  const head = await backend.read(id);
  expect(head.ok && head.value?.manifest).toEqual(MANIFEST);
  const versions = await backend.listVersions(id);
  if (!versions.ok) throw new Error(versions.error.message);
  const byNumber = new Map(versions.value.map((v) => [v.version, v]));
  expect('manifest' in byNumber.get('0.9.0')!).toBe(false);
  expect(byNumber.get('1.0.0')!.manifest).toEqual({});
  expect(byNumber.get('1.1.0')!.manifest).toEqual(MANIFEST);
}

describe('the manifest in the JSON-file store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-manifest-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('survives closing and reopening the file', async () => {
    const filePath = join(dir, 'registry.json');
    const first = new JSONFileBackend({ filePath });
    if (!(await first.connect()).ok) throw new Error('connect');
    const id = await seed(first);
    await first.disconnect();

    const second = new JSONFileBackend({ filePath });
    if (!(await second.connect()).ok) throw new Error('reconnect');
    await expectSeeded(second, id);
    await second.disconnect();
  });

  it('refuses a file holding a manifest it would not write', async () => {
    const filePath = join(dir, 'registry.json');
    const first = new JSONFileBackend({ filePath });
    if (!(await first.connect()).ok) throw new Error('connect');
    const id = await seed(first);
    await first.disconnect();

    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    raw.artifacts[id].manifest = { scripts: { postinstall: 'rm -rf /' } };
    writeFileSync(filePath, JSON.stringify(raw));
    const tampered = new JSONFileBackend({ filePath });
    const connected = await tampered.connect();
    expect(connected.ok).toBe(false);
    if (!connected.ok) {
      expect(connected.error.message).toContain('stored manifest is refused');
    }
  });
});

describe('the manifest through export and import', () => {
  it('carries the head and every version as they were', async () => {
    const from = new MemoryBackend();
    await from.connect();
    const id = await seed(from);

    const exported = await exportRegistry(from, { includeVersions: true });
    if (!exported.ok) throw new Error(exported.error.message);

    const to = new MemoryBackend();
    await to.connect();
    const report = await importRegistry(to, exported.value);
    if (!report.ok) throw new Error(report.error.message);
    expect(report.value.errors).toEqual([]);
    await expectSeeded(to, id);
  });
});
