/**
 * Comprehensive Test Suite: PCL Install Command
 * Tests package installation, dependency resolution, and lock file management
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile, readFile, rm } from 'fs/promises';
import { join } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import type {
  PCLPackage,
  PCLLockFile,
} from '../../../src/build/package-format';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType, type IRegistry } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

/**
 * A registry holding the artifacts a test says are published.
 *
 * Supplied to `installCommand` so resolution has something to resolve against.
 * Before 2026-10-01 the command resolved every dependency to `'1.0.0'` without
 * looking anything up, so these tests passed with no registry at all.
 */
async function registryWith(
  published: readonly { name: string; version: string; source?: string }[]
): Promise<IRegistry> {
  const backend = new MemoryBackend();
  await backend.connect();
  const registry = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
    autoGenerateSlugs: true,
    validateArtifacts: false,
  });

  for (const entry of published) {
    const created = await registry.create({
      type: ArtifactType.SKILL,
      metadata: {
        name: entry.name,
        version: entry.version,
        // One slug per published version: the slug index is unique, and two
        // versions of one package are two artifacts.
        slug: `${entry.name}-${entry.version}`,
        tags: [],
      },
      source: entry.source ?? `skill ${entry.name} { category: "test" }`,
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
    });
    if (!created.ok) {
      throw new Error(
        `Could not publish ${entry.name}@${entry.version}: ${created.error.message}`
      );
    }
  }
  return registry;
}

/**
 * The same integrity string `installCommand` computes for an artifact's
 * source (`sha256Integrity` in `src/cli/commands/install.ts`), so a lock
 * fixture can be built with a value that actually matches what
 * `registryWith`'s default source hashes to, instead of a placeholder the
 * integrity check would now correctly refuse.
 */
function sha256Integrity(source: string): string {
  return `sha256-${createHash('sha256').update(source).digest('base64')}`;
}

/** The default artifact source `registryWith` publishes when none is given. */
function defaultArtifactSource(name: string): string {
  return `skill ${name} { category: "test" }`;
}

// Mock filesystem and external modules
vi.mock('fs');
vi.mock('fs/promises');

/**
 * Everything these tests name, in a manifest or on the command line.
 *
 * A dependency absent from this list is refused by `installCommand`, which is
 * the behaviour `tests for an unpublished dependency` below exercises.
 */
const PUBLISHED = [
  { name: 'example-lib', version: '1.0.0' },
  { name: 'example-lib', version: '1.4.0' },
  { name: 'lib-a', version: '1.0.0' },
  { name: 'lib-a', version: '1.2.3' },
  { name: 'lib-a', version: '1.3.0' },
  { name: 'lib-b', version: '2.0.0' },
  { name: 'lib-prod', version: '1.0.0' },
  { name: 'lib-dev', version: '1.0.0' },
  { name: 'lib', version: '1.0.0' },
  { name: 'lib', version: '1.5.0' },
  { name: 'new-lib', version: '1.0.0' },
  { name: 'dev-lib', version: '1.0.0' },
  { name: 'some-lib', version: '1.0.0' },
  { name: '@scope/package', version: '1.0.0' },
  { name: '@scope/package', version: '2.0.0' },
];

describe('PCL Install Command', () => {
  const mockCwd = '/test/project';
  const mockConfigPath = join(mockCwd, 'pcl.json');
  const mockLockPath = join(mockCwd, 'pcl-lock.json');

  let consoleLogSpy: any;
  let consoleErrorSpy: any;
  let consoleWarnSpy: any;
  let processExitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation(((
      code?: number
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as any);
    vi.spyOn(process, 'cwd').mockReturnValue(mockCwd);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    processExitSpy.mockRestore();
  });

  describe('Package File Validation', () => {
    it('should exit with error when pcl.json not found', async () => {
      vi.mocked(existsSync).mockReturnValue(false);

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('pcl.json not found')
      );
    });

    it('finds pcl.json by walking up from a subdirectory, like pcl build', async () => {
      // `pcl install` used to read and write only under `process.cwd()`:
      // run from a subdirectory of a project, it reported "pcl.json not
      // found" (or, worse, wrote `pcl-lock.json`/`pcl_modules` into the
      // subdirectory) instead of finding the project root the way `pcl
      // build`, `git` and `npm` do.
      const subCwd = join(mockCwd, 'src', 'personas');
      vi.spyOn(process, 'cwd').mockReturnValue(subCwd);

      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: { 'lib-a': '1.0.0' },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      // Written under the project root found by walking up, not under the
      // subdirectory pcl was invoked from.
      expect(mkdir).toHaveBeenCalledWith(
        join(mockCwd, 'pcl_modules', 'lib-a'),
        {
          recursive: true,
        }
      );
      expect(writeFile).toHaveBeenCalledWith(
        join(mockCwd, 'pcl-lock.json.tmp'),
        expect.any(String),
        'utf-8'
      );
    });

    it('should load and validate pcl.json successfully', async () => {
      const validPackage: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'example-lib': '^1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(validPackage));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      // Mock import for fs.promises.rename
      vi.doMock('fs', () => ({
        promises: {
          rename: vi.fn().mockResolvedValue(undefined),
        },
      }));

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(readFileSync).toHaveBeenCalledWith(mockConfigPath, 'utf-8');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should exit on invalid package name', async () => {
      const invalidPackage = {
        name: 'Invalid Package Name!',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(invalidPackage));

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Invalid pcl.json')
      );
    });

    it('should exit on invalid version format', async () => {
      const invalidPackage = {
        name: 'test-package',
        version: 'invalid.version',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(invalidPackage));

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Invalid version')
      );
    });
  });

  describe('Install All Dependencies', () => {
    it('should install all dependencies from pcl.json', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
          'lib-b': '2.0.0',
        },
      };

      // No lock file: `existsSync` is blanket `true` nowhere else in this
      // file reads a real lock shape, and a blanket-`true` `readFileSync`
      // would otherwise hand the installer `pkg` itself as the "lock file",
      // whose `dependencies` are version-range strings, not
      // `{ version, integrity }` entries.
      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      // One recursive mkdir per package: `pcl_modules` and the package
      // directory are created in the same call.
      expect(mkdir).toHaveBeenCalledWith(
        join(mockCwd, 'pcl_modules', 'lib-a'),
        { recursive: true }
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-a@1.0.0')
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-b@2.0.0')
      );
    });

    it('should skip devDependencies when --production flag is set', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-prod': '1.0.0',
        },
        devDependencies: {
          'lib-dev': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], {
        production: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-prod@1.0.0')
      );
      expect(consoleLogSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('lib-dev')
      );
    });

    it('should install devDependencies by default', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        devDependencies: {
          'lib-dev': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-dev@1.0.0 (dev)')
      );
    });

    it('should handle empty dependencies gracefully', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('No dependencies to install')
      );
    });
  });

  describe('Install Specific Packages', () => {
    it('should install specific packages and save to dependencies', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['new-lib@1.0.0'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ new-lib@1.0.0')
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('pcl.json'),
        expect.stringContaining('"new-lib"'),
        'utf-8'
      );
    });

    it('should install specific packages and save to devDependencies', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['dev-lib@1.0.0'], {
        saveDev: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ dev-lib@1.0.0')
      );
    });

    it('should install multiple specific packages', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['lib-a@1.0.0', 'lib-b@2.0.0'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Installing 2 package(s)')
      );
    });
  });

  describe('Package Specification Parsing', () => {
    it('should parse package without version', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['some-lib'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ some-lib@1.0.0')
      );
    });

    it('should parse scoped package without version', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['@scope/package'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('@scope/package')
      );
    });

    it('should parse scoped package with version', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['@scope/package@2.0.0'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('@scope/package@2.0.0')
      );
    });

    it('should handle version ranges', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['lib@^1.0.0'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib@')
      );
    });
  });

  describe('Lock File Management', () => {
    it('should create new lock file if not exists', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation((path) => {
        return path === mockConfigPath;
      });
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('pcl-lock.json'),
        expect.any(String),
        'utf-8'
      );
    });

    it('should use existing lock file versions', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '^1.0.0',
        },
      };

      const lockFile: PCLLockFile = {
        version: '1.0.0',
        packageVersion: '1.0.0',
        lockfileVersion: 1,
        dependencies: {
          'lib-a': {
            version: '1.2.3',
            resolved: 'https://registry.pcl.dev/lib-a/-/lib-a-1.2.3.tgz',
            integrity: sha256Integrity(defaultArtifactSource('lib-a')),
            dependencies: {},
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (path === mockConfigPath) return JSON.stringify(pkg);
        if (path === mockLockPath) return JSON.stringify(lockFile);
        return '';
      });
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-a@1.2.3')
      );

      // The locked version was installed with no registry round-trip to
      // "resolve" it: `maxSatisfying` never ran over `^1.0.0`, which a
      // registry that later stopped publishing 1.2.3 could otherwise have
      // silently resolved to a different version than the one locked.
      const generateLockFileRun = vi
        .mocked(writeFile)
        .mock.calls.find(
          ([path]) =>
            typeof path === 'string' && path.endsWith('pcl-lock.json.tmp')
        );
      expect(generateLockFileRun).toBeDefined();
      const writtenLock = JSON.parse(String(generateLockFileRun![1]));
      expect(writtenLock.dependencies['lib-a'].version).toBe('1.2.3');
      expect(writtenLock.dependencies['lib-a'].integrity).toBe(
        sha256Integrity(defaultArtifactSource('lib-a'))
      );
    });

    it('refuses an install whose downloaded content no longer matches the locked integrity', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '^1.0.0',
        },
      };

      const lockFile: PCLLockFile = {
        version: '1.0.0',
        packageVersion: '1.0.0',
        lockfileVersion: 1,
        dependencies: {
          'lib-a': {
            version: '1.2.3',
            resolved: 'https://registry.pcl.dev/lib-a/-/lib-a-1.2.3.tgz',
            // Deliberately stale: the registry's actual content for
            // lib-a@1.2.3 hashes to something else.
            integrity: 'sha256-stale-does-not-match',
            dependencies: {},
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (path === mockConfigPath) return JSON.stringify(pkg);
        if (path === mockLockPath) return JSON.stringify(lockFile);
        return '';
      });
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed its integrity check')
      );
      // Fail closed: nothing of the mismatched artifact was written.
      expect(writeFile).not.toHaveBeenCalledWith(
        join(mockCwd, 'pcl_modules', 'lib-a', 'lib-a.pcl'),
        expect.any(String),
        'utf-8'
      );
    });

    it('--update re-resolves and rewrites a lock entry instead of trusting it', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '^1.0.0',
        },
      };

      const lockFile: PCLLockFile = {
        version: '1.0.0',
        packageVersion: '1.0.0',
        lockfileVersion: 1,
        dependencies: {
          // Stale on purpose: --update must re-resolve past this entry
          // rather than install it, and must not be refused by its
          // (also stale) integrity.
          'lib-a': {
            version: '1.0.0',
            resolved: 'https://registry.pcl.dev/lib-a/-/lib-a-1.0.0.tgz',
            integrity: 'sha256-stale-does-not-match',
            dependencies: {},
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (path === mockConfigPath) return JSON.stringify(pkg);
        if (path === mockLockPath) return JSON.stringify(lockFile);
        return '';
      });
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], {
        update: true,
        registry: await registryWith(PUBLISHED),
      });

      // `^1.0.0` resolves to the highest matching published version, 1.3.0 —
      // the lock's stale 1.0.0 is not installed, and the integrity check
      // never runs against the stale value because --update bypasses it.
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ lib-a@1.3.0')
      );

      const generateLockFileRun = vi
        .mocked(writeFile)
        .mock.calls.find(
          ([path]) =>
            typeof path === 'string' && path.endsWith('pcl-lock.json.tmp')
        );
      const writtenLock = JSON.parse(String(generateLockFileRun![1]));
      expect(writtenLock.dependencies['lib-a'].version).toBe('1.3.0');
      expect(writtenLock.dependencies['lib-a'].integrity).toBe(
        sha256Integrity(defaultArtifactSource('lib-a'))
      );
    });

    it('should update lock file after installation', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ Updated pcl-lock.json')
      );
    });

    it('should handle corrupted lock file gracefully', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (path === mockConfigPath) return JSON.stringify(pkg);
        if (path === mockLockPath) return 'invalid json{';
        return '';
      });
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Could not parse pcl-lock.json')
      );
    });
  });

  describe('Error Handling', () => {
    it('should handle package download errors', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));

      await expect(
        installCommand(['lib@1.0.0'], {
          save: true,
          registry: await registryWith(PUBLISHED),
        })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Permission denied')
      );
    });

    it('should continue installation after single package failure', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));

      let callCount = 0;
      vi.mocked(mkdir).mockImplementation(async () => {
        callCount++;
        if (callCount === 2) {
          throw new Error('Network error');
        }
        return undefined;
      });
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await expect(
        installCommand(['lib-a@1.0.0', 'lib-b@1.0.0'], {
          save: true,
          registry: await registryWith(PUBLISHED),
        })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('1 succeeded, 1 failed')
      );
    });

    it('should exit with code 1 on any installation failure', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockRejectedValue(new Error('Failed'));

      await expect(installCommand(['lib@1.0.0'])).rejects.toThrow(
        'process.exit(1)'
      );
    });
  });

  describe('Verbose Mode', () => {
    it('should log detailed information in verbose mode', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], {
        verbose: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Installing lib-a@1.0.0...')
      );
    });

    it('should show installation directory in verbose mode', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['lib@1.0.0'], {
        verbose: true,
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Installing to')
      );
    });
  });

  describe('Atomic File Operations', () => {
    it('should use atomic writes for pcl.json updates', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand(['lib@1.0.0'], {
        save: true,
        registry: await registryWith(PUBLISHED),
      });

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.tmp'),
        expect.any(String),
        'utf-8'
      );
    });

    it('should use atomic writes for lock file updates', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: {
          'lib-a': '1.0.0',
        },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], { registry: await registryWith(PUBLISHED) });

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('pcl-lock.json.tmp'),
        expect.any(String),
        'utf-8'
      );
    });
  });

  describe('a dependency the registry does not have', () => {
    // Before 2026-10-01 both of these printed `✓ name@1.0.0` in green and
    // wrote a two-field `package.json`: `resolvePackageVersion` returned the
    // literal '1.0.0' for anything it could not resolve, and nothing was
    // downloaded.
    it('refuses an unpublished dependency and names it', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: { 'never-published': '^1.0.0' },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          '"never-published" is not published in the configured registry'
        )
      );
    });

    it('names the versions that exist when none satisfies the range', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: { 'lib-b': '^9.0.0' },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await expect(
        installCommand([], { registry: await registryWith(PUBLISHED) })
      ).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Available: 2.0.0')
      );
    });

    it('writes the artifact source, not a placeholder manifest', async () => {
      const pkg: PCLPackage = {
        name: 'test-package',
        version: '1.0.0',
        dependencies: { 'lib-b': '2.0.0' },
      };

      vi.mocked(existsSync).mockImplementation(
        (path) => path === mockConfigPath
      );
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await installCommand([], {
        registry: await registryWith(PUBLISHED),
      });

      expect(writeFile).toHaveBeenCalledWith(
        join(mockCwd, 'pcl_modules', 'lib-b', 'lib-b.pcl'),
        'skill lib-b { category: "test" }',
        'utf-8'
      );
    });
  });
});
