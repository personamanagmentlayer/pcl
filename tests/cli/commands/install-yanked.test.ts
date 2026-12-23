/**
 * `pcl install` and yanked versions (ADR-065).
 *
 * A yank withdraws a published version from new installs without erasing it,
 * as npm and cargo do: no range resolves to it and naming it exactly is
 * refused with its reason, while a `pcl-lock.json` that already pins it still
 * installs it — what was built on it keeps building — with a warning.
 * `--update` moves such a lock off it.
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import type {
  PCLLockFile,
  PCLPackage,
} from '../../../src/build/package-format';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('fs');
vi.mock('fs/promises');

const CWD = '/test/project';
const MANIFEST = join(CWD, 'pcl.json');
const LOCK = join(CWD, 'pcl-lock.json');
/** The lock's temporary file: a name unique to the write (ADR-081 R4.7). */
const LOCK_TEMPORARY = /pcl-lock\.json\.\d+\.[0-9a-f]{12}\.tmp$/;

const LIB_1_0 = 'skill lib { category: "one" }';
const LIB_1_1 = 'skill lib { category: "one-one" }';

const integrity = (source: string) =>
  `sha256-${createHash('sha256').update(source).digest('base64')}`;

/** `lib` published at 1.0.0 and 1.1.0, 1.1.0 yanked; `solo` 1.0.0, yanked. */
async function registry(): Promise<RegistryManager> {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const lib = await manager.create({
    type: ArtifactType.SKILL,
    metadata: { name: 'lib', version: '1.0.0', tags: [] },
    source: LIB_1_0,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  if (!lib.ok) throw new Error(lib.error.message);
  const bumped = await manager.update(lib.value.id, {
    metadata: { version: '1.1.0' },
    source: LIB_1_1,
  });
  if (!bumped.ok) throw new Error(bumped.error.message);
  const yanked = await manager.yank(lib.value.id, '1.1.0', 'breaks its gate');
  if (!yanked.ok) throw new Error(yanked.error.message);

  const solo = await manager.create({
    type: ArtifactType.SKILL,
    metadata: { name: 'solo', version: '1.0.0', tags: [] },
    source: 'skill solo { category: "s" }',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  if (!solo.ok) throw new Error(solo.error.message);
  const soloYanked = await manager.yank(solo.value.id, '1.0.0');
  if (!soloYanked.ok) throw new Error(soloYanked.error.message);
  return manager;
}

function project(
  dependencies: Record<string, string>,
  lock?: PCLLockFile
): void {
  const pkg: PCLPackage = { name: 'app', version: '1.0.0', dependencies };
  vi.mocked(existsSync).mockImplementation(
    (path) => path === MANIFEST || (lock !== undefined && path === LOCK)
  );
  vi.mocked(readFileSync).mockImplementation(((path: string) =>
    path === LOCK ? JSON.stringify(lock) : JSON.stringify(pkg)) as never);
  vi.mocked(mkdir).mockResolvedValue(undefined);
  vi.mocked(writeFile).mockResolvedValue(undefined);
}

function lockPinning(
  name: string,
  version: string,
  source: string
): PCLLockFile {
  return {
    version: '1.0.0',
    packageVersion: '1.0.0',
    lockfileVersion: 1,
    dependencies: {
      [name]: {
        version,
        resolved: 'registry:pinned',
        integrity: integrity(source),
        dependencies: {},
      },
    },
    devDependencies: {},
    integrity: {},
  };
}

const wrote = (name: string, source: string) =>
  expect(writeFile).toHaveBeenCalledWith(
    join(CWD, 'pcl_modules', name, `${name}.pcl`),
    source,
    'utf-8'
  );

describe('pcl install and yanked versions', () => {
  let errors: string[];
  let warnings: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    errors = [];
    warnings = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((line) => {
      errors.push(String(line));
    });
    vi.spyOn(console, 'warn').mockImplementation((line) => {
      warnings.push(String(line));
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

  it('resolves a range past a yanked version, to the newest one that is not', async () => {
    project({ lib: '^1.0.0' });
    await installCommand([], { registry: await registry() });
    wrote('lib', LIB_1_0);
    expect(warnings).toEqual([]);
  });

  it('refuses a yanked version named exactly, with its reason, writing nothing', async () => {
    project({ lib: '1.1.0' });
    await expect(
      installCommand([], { registry: await registry() })
    ).rejects.toThrow('process.exit(1)');
    const said = errors.join('\n');
    expect(said).toContain('"lib@1.1.0" was yanked: breaks its gate');
    expect(said).toContain('Installable versions: 1.0.0');
    expect(writeFile).not.toHaveBeenCalledWith(
      join(CWD, 'pcl_modules', 'lib', 'lib.pcl'),
      expect.anything(),
      'utf-8'
    );
  });

  it('refuses a yanked version on the command line too', async () => {
    project({});
    await expect(
      installCommand(['lib@1.1.0'], { registry: await registry() })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('was yanked: breaks its gate');
  });

  it('says when every version is yanked', async () => {
    project({ solo: '^1.0.0' });
    await expect(
      installCommand([], { registry: await registry() })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain(
      '"solo@1.0.0" was yanked. A yanked version is not installed by a new resolution'
    );
    expect(errors.join('\n')).toContain(
      'No other version of "solo" is installable'
    );
  });

  it('installs a yanked version a lock file pins, with a warning naming the reason', async () => {
    project({ lib: '^1.0.0' }, lockPinning('lib', '1.1.0', LIB_1_1));
    await installCommand([], { registry: await registry() });
    wrote('lib', LIB_1_1);
    expect(warnings.join('\n')).toContain(
      'lib@1.1.0 was yanked: breaks its gate. Installed because pcl-lock.json pins it'
    );
    // The lock keeps the pin: an install does not move it.
    const lockWrite = vi
      .mocked(writeFile)
      .mock.calls.find(([path]) => LOCK_TEMPORARY.test(String(path)));
    expect(JSON.parse(String(lockWrite?.[1])).dependencies.lib.version).toBe(
      '1.1.0'
    );
  });

  it('still checks the integrity of a pinned yanked version', async () => {
    project({ lib: '^1.0.0' }, lockPinning('lib', '1.1.0', 'tampered'));
    await expect(
      installCommand([], { registry: await registry() })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('failed its integrity check');
  });

  it('moves a lock off a yanked version with --update', async () => {
    project({ lib: '^1.0.0' }, lockPinning('lib', '1.1.0', LIB_1_1));
    await installCommand([], { registry: await registry(), update: true });
    wrote('lib', LIB_1_0);
    const lockWrite = vi
      .mocked(writeFile)
      .mock.calls.find(([path]) => LOCK_TEMPORARY.test(String(path)));
    expect(JSON.parse(String(lockWrite?.[1])).dependencies.lib.version).toBe(
      '1.0.0'
    );
  });
});
