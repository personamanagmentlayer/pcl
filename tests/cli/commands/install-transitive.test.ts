/**
 * `pcl install` resolves what published versions need (ADR-077 D5), against
 * the manifest each froze when it was published: transitive packages are
 * installed and locked, and a cycle, two incompatible requirements or an
 * unsatisfied peer stops the install before anything is written.
 */

import { existsSync, readFileSync, realpathSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import type {
  PCLLockFile,
  PCLPackage,
} from '../../../src/build/package-format';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import {
  ArtifactType,
  type PackageManifest,
} from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('fs');
vi.mock('fs/promises');

const CWD = '/test/project';
const MANIFEST = join(CWD, 'pcl.json');

interface Release {
  readonly name: string;
  readonly version: string;
  readonly manifest?: PackageManifest;
}

/** Publishes each release, in order: a dependency before what needs it. */
async function registryWith(releases: readonly Release[]) {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const ids = new Map<string, string>();
  for (const release of releases) {
    const source = `export persona ${release.name.replace(/-/g, '_')} { intent: "x" }\n`;
    const known = ids.get(release.name);
    const written =
      known === undefined
        ? await manager.create({
            type: ArtifactType.PERSONA,
            metadata: {
              name: release.name,
              version: release.version,
              tags: [],
            },
            source,
            ...(release.manifest && { manifest: release.manifest }),
            stats: { downloads: 0, stars: 0, views: 0 },
            published: false,
            deleted: false,
          })
        : await manager.update(known, {
            source: `${source}// ${release.version}\n`,
            metadata: {
              name: release.name,
              version: release.version,
              tags: [],
            },
            manifest: release.manifest ?? null,
          });
    if (!written.ok) throw new Error(written.error.message);
    ids.set(release.name, written.value.id);
    const published = await manager.publish(written.value.id, release.version);
    if (!published.ok) throw new Error(published.error.message);
  }
  return manager;
}

function project(pkg: PCLPackage): void {
  vi.mocked(existsSync).mockImplementation((path) => path === MANIFEST);
  vi.mocked(readFileSync).mockImplementation((() =>
    JSON.stringify(pkg)) as never);
}

/**
 * What the install wrote as `pcl-lock.json`: through a temporary file of
 * unique name (`pcl-lock.json.<pid>.<random>.tmp`, ADR-081 R4.7) renamed
 * over the lock.
 */
function writtenLock(): PCLLockFile {
  const call = vi
    .mocked(writeFile)
    .mock.calls.find(([path]) =>
      /pcl-lock\.json\.\d+\.[0-9a-f]{12}\.tmp$/.test(String(path))
    );
  if (call === undefined) throw new Error('no lock was written');
  return JSON.parse(String(call[1])) as PCLLockFile;
}

const installedNames = (): string[] =>
  vi
    .mocked(writeFile)
    .mock.calls.map(([path]) => String(path).replace(/\\/g, '/'))
    .filter((path) => /pcl_modules\/[^/]+\/pcl\.json$/.test(path))
    .map((path) => path.split('/').at(-2)!);

describe('pcl install across published dependency manifests', () => {
  let errors: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    errors = [];
    vi.mocked(mkdir).mockResolvedValue(undefined);
    vi.mocked(realpathSync).mockImplementation(((path: string) =>
      String(path)) as never);
    vi.mocked(writeFile).mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((line) => {
      errors.push(String(line));
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    vi.spyOn(process, 'cwd').mockReturnValue(CWD);
    delete process.env.PCL_ENV;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('installs and locks what a dependency needs, dependencies first', async () => {
    project({
      name: 'app',
      version: '1.0.0',
      dependencies: { reviewer: '^1.0.0' },
    });
    const registry = await registryWith([
      { name: 'style-guide', version: '1.3.0' },
      {
        name: 'reviewer',
        version: '1.0.0',
        manifest: { dependencies: { 'style-guide': '^1.0.0' } },
      },
    ]);

    await installCommand([], { registry });

    expect(installedNames()).toEqual(['style-guide', 'reviewer']);
    const lock = writtenLock();
    expect(Object.keys(lock.dependencies!).sort()).toEqual([
      'reviewer',
      'style-guide',
    ]);
    expect(lock.dependencies!.reviewer!.dependencies).toEqual({
      'style-guide': '1.3.0',
    });
  });

  it('refuses a cycle and writes nothing', async () => {
    project({ name: 'app', version: '1.0.0', dependencies: { a: '^1.0.0' } });
    // b@1 needs a@^1, published first; a@1 then needs b — D3 allows it,
    // since b@1 is published: the cycle is only seen when resolved.
    const registry = await registryWith([
      { name: 'a', version: '0.9.0' },
      {
        name: 'b',
        version: '1.0.0',
        manifest: { dependencies: { a: '>=0.9.0' } },
      },
      {
        name: 'a',
        version: '1.0.0',
        manifest: { dependencies: { b: '^1.0.0' } },
      },
    ]);

    await expect(installCommand([], { registry })).rejects.toThrow(
      'process.exit(1)'
    );
    expect(errors.join('\n')).toContain('Circular dependency: a -> b -> a');
    expect(vi.mocked(writeFile)).not.toHaveBeenCalled();
  });

  it('refuses two requirements of one package no version satisfies', async () => {
    project({
      name: 'app',
      version: '1.0.0',
      dependencies: { left: '1.0.0', right: '1.0.0' },
    });
    const registry = await registryWith([
      { name: 'shared', version: '1.0.0' },
      { name: 'shared', version: '2.0.0' },
      {
        name: 'left',
        version: '1.0.0',
        manifest: { dependencies: { shared: '^1.0.0' } },
      },
      {
        name: 'right',
        version: '1.0.0',
        manifest: { dependencies: { shared: '^2.0.0' } },
      },
    ]);

    await expect(installCommand([], { registry })).rejects.toThrow(
      'process.exit(1)'
    );
    expect(errors.join('\n')).toContain(
      '"shared" is required at ^2.0.0 by right, but left already needs shared@1.0.0'
    );
    expect(vi.mocked(writeFile)).not.toHaveBeenCalled();
  });

  it('refuses a peer the project does not install', async () => {
    project({
      name: 'app',
      version: '1.0.0',
      dependencies: { plugin: '1.0.0' },
    });
    const registry = await registryWith([
      { name: 'host', version: '2.0.0' },
      {
        name: 'plugin',
        version: '1.0.0',
        manifest: { peerDependencies: { host: '^2.0.0' } },
      },
    ]);

    await expect(installCommand([], { registry })).rejects.toThrow(
      'process.exit(1)'
    );
    expect(errors.join('\n')).toContain(
      'plugin needs the peer host@^2.0.0, which nothing in this project installs'
    );
  });
});
