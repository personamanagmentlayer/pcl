/**
 * `pcl install` writes, in `pcl_modules/<name>/pcl.json`, what the installed
 * package exposes (ADR-078 D6): its published declaration under the list of
 * its kind — only when its source exports it, since a consumer imports
 * nothing else.
 */

import { existsSync, readFileSync, realpathSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import {
  validatePackage,
  type PCLPackage,
} from '../../../src/build/package-format';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('fs');
vi.mock('fs/promises');

const CWD = '/test/project';
const MANIFEST = join(CWD, 'pcl.json');

async function registryWith(
  type: ArtifactType,
  source: string
): Promise<RegistryManager> {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const created = await manager.create({
    type,
    metadata: { name: 'lib', version: '1.0.0', tags: [] },
    source,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  if (!created.ok) throw new Error(created.error.message);
  return manager;
}

/** The manifest install wrote for `lib`. */
function installedManifest(): PCLPackage {
  const call = vi
    .mocked(writeFile)
    .mock.calls.find(([path]) =>
      String(path).replace(/\\/g, '/').endsWith('pcl_modules/lib/pcl.json')
    );
  if (call === undefined) throw new Error('no installed pcl.json was written');
  return JSON.parse(String(call[1])) as PCLPackage;
}

describe('pcl install: the installed manifest says what the package exposes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const pkg: PCLPackage = {
      name: 'app',
      version: '1.0.0',
      dependencies: { lib: '1.0.0' },
    };
    vi.mocked(existsSync).mockImplementation((path) => path === MANIFEST);
    vi.mocked(readFileSync).mockImplementation((() =>
      JSON.stringify(pkg)) as never);
    vi.mocked(mkdir).mockResolvedValue(undefined);
    vi.mocked(realpathSync).mockImplementation(((path: string) =>
      String(path)) as never);
    vi.mocked(writeFile).mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    vi.spyOn(process, 'cwd').mockReturnValue(CWD);
    delete process.env.PCL_ENV;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists an exported team under teams, and the manifest is valid', async () => {
    const source =
      'persona A { intent: "a" }\npersona B { intent: "b" }\nexport team Review {\n  members: [A, B]\n  merge: append\n}\n';
    await installCommand([], {
      registry: await registryWith(ArtifactType.TEAM, source),
    });

    const manifest = installedManifest();
    // ADR-035: a file that exports a team publishes the team.
    expect(manifest.personas).toBeUndefined();
    expect(manifest.teams).toEqual(['Review']);
    expect(manifest.main).toBe('lib.pcl');
    expect(validatePackage(manifest)).toEqual({ valid: true, errors: [] });
  });

  it('lists nothing for a declaration its source does not export', async () => {
    await installCommand([], {
      registry: await registryWith(
        ArtifactType.PERSONA,
        'persona Lib { intent: "x" }\n'
      ),
    });

    const manifest = installedManifest();
    for (const field of ['personas', 'teams', 'workflows', 'skills']) {
      expect(manifest[field as keyof PCLPackage]).toBeUndefined();
    }
  });
});
