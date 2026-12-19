/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI - Registry Configuration Tests
 * Comprehensive tests for registry configuration management
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  loadConfig,
  saveConfig,
  getBackendConfig,
  createBackend,
  createRegistry,
  getProviderConfig,
  initConfigDir,
  hasConfig,
  getConfigPath,
  REGISTRY_PASSWORD_ENV,
  type CLIConfig,
} from '../../../src/cli/config/registry';

// Mock fs module
vi.mock('node:fs');
vi.mock('node:os');
vi.mock('node:path');

describe('Registry Configuration', () => {
  const mockHomedir = '/home/testuser';
  const mockCwd = '/project';
  const mockGlobalConfigPath = `${mockHomedir}/.pcl/config.json`;
  const mockLocalConfigPath = `${mockCwd}/.pcl/config.json`;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(homedir).mockReturnValue(mockHomedir);
    vi.spyOn(process, 'cwd').mockReturnValue(mockCwd);

    // Mock join to create paths
    vi.mocked(join).mockImplementation((...args: string[]) => args.join('/'));

    // Mock dirname to extract directory
    vi.mocked(dirname).mockImplementation((path: string) => {
      const parts = path.split('/');
      parts.pop();
      return parts.join('/');
    });
    vi.mocked(isAbsolute).mockImplementation((path: string) =>
      path.startsWith('/')
    );
    vi.mocked(resolve).mockImplementation((...parts: string[]) => {
      const last = parts[parts.length - 1]!;
      if (last.startsWith('/')) return last;
      return `${parts[0]}/${last}`.replace(/\/\.\//g, '/');
    });

    vi.mocked(existsSync).mockReturnValue(false);
  });

  /**
   * `existsSync` for a real project at `/project`.
   *
   * The local config path is no longer `cwd + '/.pcl/config.json'` taken on
   * faith: it is the config of the **project root**, found by walking up
   * (B1). So a test that wants a local config has to describe a project — the
   * `.pcl` directory that marks one — and not only the file inside it. That
   * is what a project on disk looks like, and asserting against less was how
   * running from a subdirectory came to read the global registry in silence.
   */
  function projectWith(...existing: string[]) {
    const present = new Set([`${mockCwd}/.pcl`, ...existing]);
    vi.mocked(existsSync).mockImplementation((path) =>
      present.has(String(path))
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // loadConfig
  // ───────────────────────────────────────────────────────────────────────────

  describe('loadConfig', () => {
    test('loads local config if it exists', () => {
      const localConfig: CLIConfig = {
        registry: {
          default: 'custom',
          backends: {
            custom: { type: 'sqlite', path: './db.sqlite' },
          },
        },
      };

      projectWith(mockLocalConfigPath);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(localConfig));

      const config = loadConfig();

      // A relative path is the config file's directory's, made absolute at
      // load: resolved later, against each command's working directory, it
      // named a different file from every subdirectory.
      expect(config).toEqual({
        registry: {
          default: 'custom',
          backends: {
            custom: { type: 'sqlite', path: `${mockCwd}/.pcl/db.sqlite` },
          },
        },
      });
      expect(readFileSync).toHaveBeenCalledWith(mockLocalConfigPath, 'utf-8');
    });

    test('layers the project config over the global one, key by key', () => {
      // It used to return the **first** file it found, whole. A project file
      // that set only `providers` therefore erased the user's global
      // backends: the global file was never read at all, and the defaults
      // took its place. A per-project file overrides what it states and
      // inherits the rest (B2).
      projectWith(mockLocalConfigPath, mockGlobalConfigPath);
      vi.mocked(readFileSync).mockImplementation((path) =>
        String(path) === mockGlobalConfigPath
          ? JSON.stringify({
              registry: {
                default: 'global',
                backends: {
                  global: { type: 'json-file', filePath: '/tmp/g.json' },
                },
              },
              providers: { default: 'anthropic' },
            })
          : JSON.stringify({
              registry: {
                default: 'project',
                backends: { project: { type: 'memory' } },
              },
            })
      );

      const config = loadConfig();

      // The project wins where it speaks...
      expect(config.registry.default).toBe('project');
      expect(config.registry.backends.project).toEqual({ type: 'memory' });
      // ...and inherits where it is silent.
      expect(config.registry.backends.global).toEqual({
        type: 'json-file',
        filePath: '/tmp/g.json',
      });
      expect(config.providers?.default).toBe('anthropic');
    });

    test('a project file that sets only providers keeps the global backends', () => {
      projectWith(mockLocalConfigPath, mockGlobalConfigPath);
      vi.mocked(readFileSync).mockImplementation((path) =>
        String(path) === mockGlobalConfigPath
          ? JSON.stringify({
              registry: {
                default: 'global',
                backends: {
                  global: { type: 'json-file', filePath: '/tmp/g.json' },
                },
              },
            })
          : JSON.stringify({ providers: { default: 'openai' } })
      );

      const config = loadConfig();

      expect(config.providers?.default).toBe('openai');
      // The exact regression: this used to be the DEFAULT backend set.
      expect(config.registry.default).toBe('global');
      expect(Object.keys(config.registry.backends)).toEqual(['global']);
    });

    test('loads global config if local does not exist', () => {
      const globalConfig: CLIConfig = {
        registry: {
          default: 'global',
          backends: {
            global: { type: 'json-file', filePath: '/tmp/registry.json' },
          },
        },
      };

      vi.mocked(existsSync).mockImplementation((path) => {
        return path === mockGlobalConfigPath;
      });
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(globalConfig));

      const config = loadConfig();

      expect(config).toEqual(globalConfig);
      expect(readFileSync).toHaveBeenCalledWith(mockGlobalConfigPath, 'utf-8');
    });

    test('returns default config if no config exists', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const config = loadConfig();

      expect(config.registry.default).toBe('local');
      expect(config.registry.backends.local.type).toBe('json-file');
      expect(config.registry.backends.memory.type).toBe('memory');
    });

    test('handles corrupted local config gracefully', () => {
      const consoleWarnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      projectWith(mockLocalConfigPath);
      vi.mocked(readFileSync).mockReturnValue('{ invalid json }');

      const config = loadConfig();

      expect(consoleWarnSpy).toHaveBeenCalled();
      expect(config.registry.default).toBe('local'); // Falls back to default

      consoleWarnSpy.mockRestore();
    });

    test('handles corrupted global config gracefully', () => {
      const consoleWarnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      vi.mocked(existsSync).mockImplementation((path) => {
        return path === mockGlobalConfigPath;
      });
      vi.mocked(readFileSync).mockReturnValue('not json');

      const config = loadConfig();

      expect(consoleWarnSpy).toHaveBeenCalled();
      expect(config.registry.default).toBe('local');

      consoleWarnSpy.mockRestore();
    });

    test('prefers local config over global', () => {
      const localConfig: CLIConfig = {
        registry: {
          default: 'local-backend',
          backends: { 'local-backend': { type: 'memory' } },
        },
      };
      const globalConfig: CLIConfig = {
        registry: {
          default: 'global-backend',
          backends: { 'global-backend': { type: 'sqlite', path: '/tmp/db' } },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (path === mockLocalConfigPath) return JSON.stringify(localConfig);
        return JSON.stringify(globalConfig);
      });

      const config = loadConfig();

      expect(config.registry.default).toBe('local-backend');
    });

    test('handles readFileSync throwing error', () => {
      const consoleWarnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => {});

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation(() => {
        throw new Error('Permission denied');
      });

      const config = loadConfig();

      expect(consoleWarnSpy).toHaveBeenCalled();
      expect(config.registry.default).toBe('local');

      consoleWarnSpy.mockRestore();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // saveConfig
  // ───────────────────────────────────────────────────────────────────────────

  describe('saveConfig', () => {
    test('saves config to global location by default', () => {
      const config: CLIConfig = {
        registry: {
          default: 'test',
          backends: { test: { type: 'memory' } },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);

      saveConfig(config);

      expect(writeFileSync).toHaveBeenCalledWith(
        mockGlobalConfigPath,
        JSON.stringify(config, null, 2)
      );
    });

    test('saves config to local location when specified', () => {
      const config: CLIConfig = {
        registry: {
          default: 'test',
          backends: { test: { type: 'memory' } },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);

      saveConfig(config, 'local');

      expect(writeFileSync).toHaveBeenCalledWith(
        mockLocalConfigPath,
        JSON.stringify(config, null, 2)
      );
    });

    test('creates directory if it does not exist', () => {
      const config: CLIConfig = {
        registry: { default: 'test', backends: {} },
      };

      vi.mocked(existsSync).mockReturnValue(false);

      saveConfig(config);

      expect(mkdirSync).toHaveBeenCalled();
      const calls = vi.mocked(mkdirSync).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(String(calls[0][0])).toContain('.pcl');
      expect(calls[0][1]).toEqual({ recursive: true });
    });

    test('formats JSON with proper indentation', () => {
      const config: CLIConfig = {
        registry: {
          default: 'test',
          backends: {
            test: { type: 'memory' },
            another: { type: 'sqlite', path: '/tmp/db' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);

      saveConfig(config, 'global');

      const savedContent = vi.mocked(writeFileSync).mock.calls[0][1] as string;
      expect(savedContent).toContain('\n');
      expect(savedContent).toContain('  ');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // getBackendConfig
  // ───────────────────────────────────────────────────────────────────────────

  describe('getBackendConfig', () => {
    test('returns backend config by name', () => {
      const config: CLIConfig = {
        registry: {
          default: 'local',
          backends: {
            local: { type: 'json-file', filePath: '/tmp/registry.json' },
            remote: { type: 'postgres', host: 'localhost', database: 'pcl' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backendConfig = getBackendConfig('remote');

      expect(backendConfig).toEqual({
        type: 'postgres',
        host: 'localhost',
        database: 'pcl',
      });
    });

    test('returns default backend when name not specified', () => {
      const config: CLIConfig = {
        registry: {
          default: 'memory',
          backends: {
            memory: { type: 'memory' },
            local: { type: 'json-file', filePath: '/tmp/registry.json' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backendConfig = getBackendConfig();

      expect(backendConfig?.type).toBe('memory');
    });

    test('returns null if backend not found', () => {
      const config: CLIConfig = {
        registry: {
          default: 'local',
          backends: {
            local: { type: 'memory' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backendConfig = getBackendConfig('nonexistent');

      expect(backendConfig).toBeNull();
    });

    test('falls back to local when default not set', () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            local: { type: 'sqlite', path: '/tmp/db' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backendConfig = getBackendConfig();

      expect(backendConfig?.type).toBe('sqlite');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // createBackend
  // ───────────────────────────────────────────────────────────────────────────

  describe('createBackend', () => {
    test('creates memory backend', async () => {
      const config: CLIConfig = {
        registry: {
          default: 'memory',
          backends: {
            memory: { type: 'memory' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backend = await createBackend('memory');

      expect(backend).toBeDefined();
      expect(backend.constructor.name).toBe('MemoryBackend');
    });

    test('creates json-file backend', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            jsonfile: {
              type: 'json-file',
              filePath: '/tmp/registry.json',
              pretty: true,
              autoSave: true,
            },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backend = await createBackend('jsonfile');

      expect(backend).toBeDefined();
      expect(backend.constructor.name).toBe('JSONFileBackend');
    });

    test('throws error for json-file backend without filePath', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            invalid: { type: 'json-file' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend('invalid')).rejects.toThrow(
        'JSON file backend requires a filePath'
      );
    });

    test('creates sqlite backend', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            sqlite: { type: 'sqlite', path: '/tmp/db.sqlite' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backend = await createBackend('sqlite');

      expect(backend).toBeDefined();
      expect(backend.constructor.name).toBe('SQLiteBackend');
    });

    test('creates directory for sqlite if needed', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            sqlite: { type: 'sqlite', path: '/new/path/db.sqlite' },
          },
        },
      };

      // Mock existsSync: config exists, but db directory doesn't
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.includes('config.json')) {
          return true;
        }
        return false; // Directory doesn't exist
      });

      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await createBackend('sqlite');

      expect(mkdirSync).toHaveBeenCalled();
    });

    test('throws error for sqlite backend without path', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            invalid: { type: 'sqlite' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend('invalid')).rejects.toThrow(
        'SQLite backend requires a path'
      );
    });

    test('creates postgres backend', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            postgres: {
              type: 'postgres',
              host: 'localhost',
              port: 5432,
              database: 'pcl_test',
              user: 'testuser',
            },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backend = await createBackend('postgres');

      expect(backend).toBeDefined();
      expect(backend.constructor.name).toBe('PostgreSQLBackend');
    });

    test('takes the postgres password from PCL_REGISTRY_PASSWORD', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            postgres: { type: 'postgres', host: 'localhost', database: 'pcl' },
          },
        },
      };
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));
      const previous = process.env[REGISTRY_PASSWORD_ENV];
      process.env[REGISTRY_PASSWORD_ENV] = 'from-the-environment';
      try {
        const backend = await createBackend('postgres');

        expect(
          (backend as unknown as { config: { password: string } }).config
            .password
        ).toBe('from-the-environment');
      } finally {
        if (previous === undefined) delete process.env[REGISTRY_PASSWORD_ENV];
        else process.env[REGISTRY_PASSWORD_ENV] = previous;
      }
    });

    test('refuses a configuration that stores a password, without echoing it', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            postgres: {
              type: 'postgres',
              host: 'localhost',
              database: 'pcl',
              password: 'stored-in-clear',
            },
          },
        },
      };
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const attempt = createBackend('postgres');

      await expect(attempt).rejects.toThrow(REGISTRY_PASSWORD_ENV);
      await expect(createBackend('postgres')).rejects.not.toThrow(
        'stored-in-clear'
      );
    });

    test('uses default values for postgres options', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            postgres: {
              type: 'postgres',
              host: 'localhost',
              database: 'pcl',
            },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const backend = await createBackend('postgres');

      expect(backend).toBeDefined();
    });

    test('throws error for postgres without required fields', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            invalid: { type: 'postgres' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend('invalid')).rejects.toThrow(
        'PostgreSQL backend requires host and database'
      );
    });

    test('throws error for unknown backend type', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            unknown: { type: 'unknown-type' as any },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend('unknown')).rejects.toThrow(
        'Unknown backend type'
      );
    });

    test('throws error when backend not found in config', async () => {
      const config: CLIConfig = {
        registry: { backends: {} },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend('nonexistent')).rejects.toThrow(
        'Backend not found'
      );
    });

    test('includes helpful message in error', async () => {
      const config: CLIConfig = {
        registry: { backends: {} },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      await expect(createBackend()).rejects.toThrow(
        "Run 'pcl registry init' to configure"
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // createRegistry
  // ───────────────────────────────────────────────────────────────────────────

  describe('createRegistry', () => {
    test('creates registry with backend', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            memory: { type: 'memory' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const registry = await createRegistry('memory');

      expect(registry).toBeDefined();
      expect(registry.constructor.name).toBe('RegistryManager');
    });

    test('connects backend before returning registry', async () => {
      const config: CLIConfig = {
        registry: {
          backends: {
            memory: { type: 'memory' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const registry = await createRegistry('memory');

      expect(registry).toBeDefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // getProviderConfig
  // ───────────────────────────────────────────────────────────────────────────

  describe('getProviderConfig', () => {
    test('returns provider config by name', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
        providers: {
          default: 'anthropic',
          anthropic: { apiKey: 'sk-test-123' },
          openai: { apiKey: 'sk-openai-456' },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig('openai');

      expect(providerConfig).toEqual({ apiKey: 'sk-openai-456' });
    });

    test('returns default provider when name not specified', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
        providers: {
          default: 'anthropic',
          anthropic: { apiKey: 'sk-test-123' },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig();

      expect(providerConfig).toEqual({ apiKey: 'sk-test-123' });
    });

    test('returns null if providers not configured', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig('anthropic');

      expect(providerConfig).toBeNull();
    });

    test('returns null if provider not found', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
        providers: {
          anthropic: { apiKey: 'sk-test' },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig('nonexistent');

      expect(providerConfig).toBeNull();
    });

    test('falls back to mock when default not set', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
        providers: {
          mock: { apiKey: 'mock-key' },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig();

      expect(providerConfig).toEqual({ apiKey: 'mock-key' });
    });

    test('handles string values in provider config', () => {
      const config: CLIConfig = {
        registry: { backends: {} },
        providers: {
          default: 'mock' as any,
          anthropic: { apiKey: 'test' },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const providerConfig = getProviderConfig('anthropic');

      expect(providerConfig).toEqual({ apiKey: 'test' });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // initConfigDir
  // ───────────────────────────────────────────────────────────────────────────

  describe('initConfigDir', () => {
    test('creates global config directory', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const dir = initConfigDir('global');

      expect(mkdirSync).toHaveBeenCalled();
      const calls = vi.mocked(mkdirSync).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(String(calls[0][0])).toContain('.pcl');
      expect(calls[0][1]).toEqual({ recursive: true });
      expect(dir).toBeTruthy();
      expect(dir).toContain('.pcl');
    });

    test('creates local config directory', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const dir = initConfigDir('local');

      expect(mkdirSync).toHaveBeenCalled();
      const calls = vi.mocked(mkdirSync).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(String(calls[0][0])).toContain('.pcl');
      expect(calls[0][1]).toEqual({ recursive: true });
      expect(dir).toBeTruthy();
      expect(dir).toContain('.pcl');
    });

    test('does not create directory if it exists', () => {
      vi.mocked(existsSync).mockReturnValue(true);

      const result = initConfigDir('global');

      expect(mkdirSync).not.toHaveBeenCalled();
      expect(result).toBeTruthy();
    });

    test('uses global scope by default', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      initConfigDir();

      expect(mkdirSync).toHaveBeenCalled();
    });

    test('returns directory path', () => {
      vi.mocked(existsSync).mockReturnValue(true);

      const dir = initConfigDir('global');

      expect(dir).toBeTruthy();
      expect(dir).toContain('.pcl');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // hasConfig
  // ───────────────────────────────────────────────────────────────────────────

  describe('hasConfig', () => {
    test('returns true if global config exists', () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        return path === mockGlobalConfigPath;
      });

      expect(hasConfig('global')).toBe(true);
    });

    test('returns true if local config exists', () => {
      projectWith(mockLocalConfigPath);

      expect(hasConfig('local')).toBe(true);
    });

    test('returns false for a local config outside any project', () => {
      // The file is there, but nothing marks the directory as a project, so
      // there is no project whose config it could be.
      vi.mocked(existsSync).mockImplementation(
        (path) => String(path) === mockLocalConfigPath
      );

      expect(hasConfig('local')).toBe(false);
    });

    test('returns false if specified config does not exist', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      expect(hasConfig('global')).toBe(false);
      expect(hasConfig('local')).toBe(false);
    });

    test('checks both configs when scope not specified', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      expect(hasConfig()).toBe(false);

      projectWith(mockLocalConfigPath);

      expect(hasConfig()).toBe(true);
    });

    test('returns true if either config exists', () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        return path === mockGlobalConfigPath;
      });

      expect(hasConfig()).toBe(true);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // getConfigPath
  // ───────────────────────────────────────────────────────────────────────────

  describe('getConfigPath', () => {
    test('returns global config path', () => {
      const path = getConfigPath('global');

      expect(path).toContain('.pcl');
      expect(path).toContain('config.json');
    });

    test('returns local config path', () => {
      const path = getConfigPath('local');

      expect(path).toContain('.pcl');
      expect(path).toContain('config.json');
    });

    test('uses global scope by default', () => {
      const defaultPath = getConfigPath();
      const globalPath = getConfigPath('global');

      expect(defaultPath).toBe(globalPath);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Edge Cases
  // ───────────────────────────────────────────────────────────────────────────

  describe('Edge Cases', () => {
    test('handles config with all backend types', () => {
      const config: CLIConfig = {
        registry: {
          default: 'memory',
          backends: {
            memory: { type: 'memory' },
            jsonfile: { type: 'json-file', filePath: '/tmp/reg.json' },
            sqlite: { type: 'sqlite', path: '/tmp/db.sqlite' },
            postgres: { type: 'postgres', host: 'localhost', database: 'pcl' },
          },
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const loadedConfig = loadConfig();

      expect(Object.keys(loadedConfig.registry.backends)).toHaveLength(4);
    });

    test('handles empty backends object', () => {
      const config: CLIConfig = {
        registry: {
          backends: {},
        },
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const loadedConfig = loadConfig();

      expect(loadedConfig.registry.backends).toBeDefined();
    });

    test('handles config with additional unknown fields', () => {
      const config: any = {
        registry: {
          default: 'memory',
          backends: { memory: { type: 'memory' } },
          unknownField: 'value',
        },
        unknownTopLevel: 123,
      };

      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify(config));

      const loadedConfig = loadConfig();

      expect(loadedConfig).toBeDefined();
    });

    test('handles very long config paths', () => {
      const longPath = '/very/long/path/'.repeat(50) + 'config.json';
      vi.mocked(join).mockReturnValue(longPath);

      const path = getConfigPath('global');

      expect(path).toBe(longPath);
    });
  });
});
