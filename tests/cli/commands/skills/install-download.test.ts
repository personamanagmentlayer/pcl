/**
 * `pcl skill install` of a registry artefact counts a download — the figure
 * `pcl skill stats` reports — and records what it installed. Before, only the
 * HTTP route counted one, so a skill installed from the command line stayed at
 * 0 downloads.
 */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { skillInstallCommand } from '../../../../src/cli/commands/skills/install';
import { MemoryBackend } from '../../../../src/registry/backends/memory';
import { ArtifactType } from '../../../../src/registry/interfaces';
import { RegistryManager } from '../../../../src/registry/manager';

const DOCUMENT = '---\nname: counted\ndescription: Counts\n---\n\nDo it.\n';

let registry: RegistryManager;

vi.mock('../../../../src/cli/config/registry.js', () => ({
  openRegistryOrExit: async () => registry,
}));

async function published(): Promise<string> {
  const backend = new MemoryBackend();
  await backend.connect();
  registry = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const created = await registry.create({
    type: ArtifactType.SKILL,
    metadata: { name: '@acme/tools/counted', version: '1.0.0', tags: [] },
    source: DOCUMENT,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  });
  if (!created.ok) throw new Error(created.error.message);
  const done = await registry.publish(created.value.id, '1.0.0');
  if (!done.ok) throw new Error(done.error.message);
  return created.value.id;
}

describe('pcl skill install from the registry', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts the install as a download, writes the published bytes and pins them', async () => {
    const id = await published();
    const directory = mkdtempSync(join(tmpdir(), 'pcl-skill-download-'));

    await skillInstallCommand('@acme/tools/counted@1.0.0', { directory });

    const read = await registry.read(id);
    expect(read.ok && read.value?.stats.downloads).toBe(1);
    expect(readFileSync(join(directory, 'counted', 'SKILL.md'), 'utf8')).toBe(
      DOCUMENT
    );
    const pin = JSON.parse(
      readFileSync(join(directory, 'counted', '.pcl-install.json'), 'utf8')
    ) as { source: string; sha256: string };
    expect(pin.source).toBe('registry:@acme/tools/counted@1.0.0');
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('says so, and keeps the install, when the count cannot be recorded', async () => {
    await published();
    vi.spyOn(registry, 'recordAccess').mockResolvedValue({
      ok: false,
      error: { code: 'E_REGISTRY_ERROR', message: 'registry is read-only' },
    } as never);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line) => {
      errors.push(String(line));
    });
    const directory = mkdtempSync(join(tmpdir(), 'pcl-skill-download-'));

    await skillInstallCommand('@acme/tools/counted', { directory });

    expect(errors.join('\n')).toContain(
      'installed, but the download was not counted: registry is read-only'
    );
    expect(readFileSync(join(directory, 'counted', 'SKILL.md'), 'utf8')).toBe(
      DOCUMENT
    );
  });
});
