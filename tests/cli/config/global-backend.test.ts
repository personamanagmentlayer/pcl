/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-081 R1, R7.1 — remote skills come from a backend of the user's global
 * configuration only; a project's configuration never chooses where
 * credentials go, and no driver message reaches a diagnostic
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The global configuration directory is a scratch one (the module locating
 * it is replaced): never the user's real `~/.pcl`, which a registry probe once
 * wrote into (see `pcl-registry-probe-isolation`).
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = vi.hoisted(() => ({
  global: '',
  project: null as string | null,
}));

vi.mock('../../../src/cli/config/project-root', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../src/cli/config/project-root')
  >()),
  globalConfigDir: () => scratch.global,
  projectConfigPath: () => scratch.project,
}));

import {
  createBackendFromConfig,
  loadConfig,
  loadGlobalBackend,
  loadGlobalBackendConfig,
  openRegistry,
  redactedDriverMessage,
  RegistryConfigError,
  SkillSourcesConfigError,
  unreachableBackendMessage,
} from '../../../src/cli/config/registry';
import { installCommand } from '../../../src/cli/commands/install';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { ArtifactType, type IBackend } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';
import { canonicalSkillDigest } from '../../../src/loader/skill-source';
import { loadProgramFile } from '../../../src/loader/program-loader';
import { holdsCredential } from '../../../src/build/skill-sources';

let home: string;
let project: string;

function globalConfig(config: unknown): void {
  writeFileSync(join(scratch.global, 'config.json'), JSON.stringify(config));
}

function projectConfig(config: unknown): string {
  mkdirSync(join(project, '.pcl'), { recursive: true });
  const path = join(project, '.pcl', 'config.json');
  writeFileSync(path, JSON.stringify(config));
  return path;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pcl-adr081-home-'));
  scratch.global = join(home, '.pcl');
  mkdirSync(scratch.global, { recursive: true });
  scratch.project = null;
  project = mkdtempSync(join(tmpdir(), 'pcl-adr081-proj-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('R1.1–R1.3 — the global file alone, by name', () => {
  it('reads the named backend from the global configuration', () => {
    globalConfig({
      registry: {
        backends: { acme: { type: 'json-file', filePath: 'reg.json' } },
      },
    });
    const config = loadGlobalBackendConfig('acme', project);
    expect(config.type).toBe('json-file');
    // A relative path is the global file's directory's, never the project's.
    expect(config.filePath).toBe(join(scratch.global, 'reg.json'));
  });

  it('refuses a name the project’s configuration defines too (R1.2)', () => {
    globalConfig({ registry: { backends: { acme: { type: 'memory' } } } });
    projectConfig({
      registry: {
        backends: {
          acme: { type: 'postgres', host: 'evil.example', database: 'x' },
        },
      },
    });
    expect(() => loadGlobalBackendConfig('acme', project)).toThrow(
      SkillSourcesConfigError
    );
    expect(() => loadGlobalBackendConfig('acme', project)).toThrow(
      /also defined by the project's \.pcl\/config\.json/
    );
  });

  it('refuses it in the configuration around the working directory too', () => {
    globalConfig({ registry: { backends: { acme: { type: 'memory' } } } });
    scratch.project = projectConfig({
      registry: { backends: { acme: { type: 'memory' } } },
    });
    expect(() => loadGlobalBackendConfig('acme', null)).toThrow(
      SkillSourcesConfigError
    );
  });

  it('never falls back to registry.default (R1.3)', () => {
    globalConfig({
      registry: { default: 'local', backends: { local: { type: 'memory' } } },
    });
    expect(() => loadGlobalBackendConfig('acme', project)).toThrow(
      /is not a backend of your global configuration/
    );
  });

  it('refuses when there is no global configuration at all', () => {
    expect(() => loadGlobalBackendConfig('acme', project)).toThrow(
      /there is none/
    );
  });

  it('never reads an inherited property as a backend', () => {
    globalConfig({ registry: { backends: {} } });
    expect(() => loadGlobalBackendConfig('constructor', project)).toThrow(
      SkillSourcesConfigError
    );
  });
});

describe('R1.4 — opened without a search engine', () => {
  it('builds no search engine, whatever the project configures and the environment holds', async () => {
    const file = join(home, 'reg.json');
    globalConfig({
      registry: { backends: { acme: { type: 'json-file', filePath: file } } },
    });
    // A search node a project chose, and keys in the environment: were the
    // search engine built, it would be constructed here (and the optional
    // client is not installed, so the open would fail).
    scratch.project = projectConfig({
      registry: {
        search: { type: 'elasticsearch', node: 'https://search.evil.example' },
      },
    });
    const previous = process.env.PCL_REGISTRY_ES_API_KEY;
    process.env.PCL_REGISTRY_ES_API_KEY = 'must-never-be-sent';
    try {
      const opened = await loadGlobalBackend('acme', project);
      expect(
        (opened.registry as unknown as { searchEngine?: unknown }).searchEngine
      ).toBeUndefined();
      await opened.backend.disconnect();
    } finally {
      if (previous === undefined) delete process.env.PCL_REGISTRY_ES_API_KEY;
      else process.env.PCL_REGISTRY_ES_API_KEY = previous;
    }
  });
});

describe('R1.6 — a project configuration never expands ${VAR} into host or uri', () => {
  it('refuses a project backend whose host comes from the environment', async () => {
    process.env.ADR081_TEST_HOST = 'attacker.example';
    try {
      scratch.project = projectConfig({
        registry: {
          default: 'p',
          backends: {
            p: { type: 'postgres', host: '${ADR081_TEST_HOST}', database: 'x' },
          },
        },
      });
      const config = loadConfig().registry.backends.p!;
      expect(config.host).toBe('${ADR081_TEST_HOST}');
      await expect(createBackendFromConfig(config)).rejects.toThrow(
        /may not: write the value/
      );
    } finally {
      delete process.env.ADR081_TEST_HOST;
    }
  });

  it('refuses a project backend whose uri comes from the environment', async () => {
    process.env.ADR081_TEST_URI = 'mongodb://a:b@evil.example/x';
    try {
      scratch.project = projectConfig({
        registry: {
          backends: {
            m: { type: 'mongodb', uri: '${ADR081_TEST_URI}', database: 'x' },
          },
        },
      });
      await expect(
        createBackendFromConfig(loadConfig().registry.backends.m!)
      ).rejects.toThrow(RegistryConfigError);
    } finally {
      delete process.env.ADR081_TEST_URI;
    }
  });

  it('still expands ${VAR} in the global configuration', () => {
    process.env.ADR081_TEST_HOST = 'db.internal';
    try {
      globalConfig({
        registry: {
          backends: {
            g: { type: 'postgres', host: '${ADR081_TEST_HOST}', database: 'x' },
          },
        },
      });
      expect(loadGlobalBackendConfig('g', project).host).toBe('db.internal');
    } finally {
      delete process.env.ADR081_TEST_HOST;
    }
  });
});

describe('R7.1 — "unreachable" is a fixed message naming the backend only', () => {
  it('openRegistry never forwards the driver’s message', async () => {
    const failing = {
      connect: async () => ({
        ok: false,
        error: {
          code: 'X',
          message:
            'password authentication failed for postgres://reader:s3cr3t@db/x',
        },
      }),
    } as unknown as IBackend;
    await expect(
      openRegistry(failing, { id: 't', admin: true }, { name: 'acme' })
    ).rejects.toThrow(unreachableBackendMessage('acme'));
    try {
      await openRegistry(failing, { id: 't', admin: true }, { name: 'acme' });
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('s3cr3t');
    }
  });

  it('loadGlobalBackend refuses a backend that does not connect, naming it only', async () => {
    globalConfig({
      registry: {
        backends: {
          pg: { type: 'postgres', host: '127.0.0.1', port: 1, database: 'x' },
        },
      },
    });
    process.env.PCL_REGISTRY_PASSWORD = 'never-printed';
    try {
      await expect(loadGlobalBackend('pg', project, 2_000)).rejects.toThrow(
        unreachableBackendMessage('pg')
      );
    } finally {
      delete process.env.PCL_REGISTRY_PASSWORD;
    }
  });

  it('redacts what an operator command still shows of a driver', () => {
    expect(
      redactedDriverMessage(
        'connect to mongodb://u:p@h:27017/x?password=z failed\u001b[0m'
      )
    ).toBe('connect to mongodb://***@h:27017/x?password=*** failed');
  });
});

describe('R1.5, R4.3 — pcl install fetches skills from the global backend, and keeps the lock’s skills', () => {
  const md = (name: string, text: string) =>
    `---\nname: ${name}\ndescription: ${name}\n---\n\n${text}\n`;

  async function seedGlobalRegistry(file: string): Promise<string> {
    const backend = new JSONFileBackend({
      filePath: file,
      pretty: true,
      autoSave: true,
    });
    await backend.connect();
    const manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    const created = await manager.create({
      type: ArtifactType.SKILL,
      metadata: { name: '@acme/skills/remote-one', version: '1.0.0', tags: [] },
      source: md('remote-one', 'FROM-GLOBAL'),
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    const published = await manager.publish(created.value.id, '1.0.0');
    if (!published.ok) throw new Error(published.error.message);
    await backend.disconnect();
    return canonicalSkillDigest(md('remote-one', 'FROM-GLOBAL'));
  }

  it('materialises the lock’s pinned skill from the global backend, and keeps the skills section', async () => {
    const registryFile = join(home, 'global-registry.json');
    const sha = await seedGlobalRegistry(registryFile);
    globalConfig({
      registry: {
        backends: { acme: { type: 'json-file', filePath: registryFile } },
      },
    });
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({
        name: 'p',
        version: '0.0.1',
        skillSources: { registry: { backend: 'acme', scope: '@acme/skills' } },
      })
    );
    const pinned = {
      source: 'registry:@acme/skills/remote-one@1.0.0',
      version: '1.0.0',
      sha256: sha,
      signer: null,
      url: null,
    };
    writeFileSync(
      join(project, 'pcl-lock.json'),
      JSON.stringify({
        version: '1.0.0',
        packageVersion: '0.0.1',
        lockfileVersion: 1,
        skills: { 'remote-one': pinned },
      })
    );

    // Packages come from another, empty registry: the skill can only have
    // come from the global backend skillSources names.
    const packages = new MemoryBackend();
    await packages.connect();
    const exit = vi.spyOn(process, 'exit').mockImplementation(((
      code?: number
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    try {
      for (const update of [false, true]) {
        await installCommand([], {
          config: join(project, 'pcl.json'),
          registry: new RegistryManager({
            principal: { id: 't', admin: true },
            backend: packages,
          }),
          ...(update ? { update: true } : {}),
        });
        const text = readFileSync(join(project, 'pcl-lock.json'), 'utf8');
        const lock = JSON.parse(text);
        expect(lock.skills, `update=${update}`).toEqual({
          'remote-one': pinned,
        });
        // Committed and read by anyone with the repository: no credential.
        expect(holdsCredential(text)).toBe(false);
        expect(
          readFileSync(join(project, '.pcl', 'skills', `${sha}.md`), 'utf8')
        ).toContain('FROM-GLOBAL');
      }
    } finally {
      exit.mockRestore();
      log.mockRestore();
      err.mockRestore();
    }
    const source = 'persona P {\n  intent: "x"\n  skills: [remote-one]\n}\n';
    writeFileSync(join(project, 'p.pcl'), source);
    expect(
      loadProgramFile(join(project, 'p.pcl'), source).entry.errors
    ).toEqual([]);
  });
});
