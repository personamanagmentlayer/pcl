/**
 * ADR-073 P11 — the registry has no ambient authority in engine mode: a
 * request reads the registry the host named at initialize, never a
 * configuration found in the home or working directory; `registry/install`
 * writes nothing outside the named root (it is refused until the install
 * logic returns instead of exiting — engine change F0 — so it writes nothing
 * at all).
 */

import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const ambient = vi.hoisted(() => ({ reads: 0 }));

// Every way the CLI finds its ambient configuration — the global directory
// under the home directory, the project's `.pcl/config.json` above the
// working directory — goes through these two functions; the engine must call
// neither, directly or through a CLI helper.
vi.mock('../../src/cli/config/project-root', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/cli/config/project-root')>();
  return {
    ...actual,
    globalConfigDir: () => {
      ambient.reads++;
      return actual.globalConfigDir();
    },
    projectConfigPath: (from?: string) => {
      ambient.reads++;
      return actual.projectConfigPath(from);
    },
  };
});

import { JSONFileBackend } from '../../src/registry/backends/json-file';
import { ArtifactType } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import {
  initializeParams,
  request,
  startEngine,
  type JsonObject,
} from './support/engine-harness';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

async function seeded(file: string): Promise<void> {
  const backend = new JSONFileBackend({
    filePath: file,
    pretty: false,
    autoSave: true,
  });
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
    autoGenerateSlugs: true,
  });
  const created = await manager.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'Incident Analyst', version: '1.0.0', tags: ['ops'] },
    source: 'persona IncidentAnalyst {\n  intent: "Summarize incidents"\n}\n',
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  await backend.disconnect();
}

describe('registry confinement (P11)', () => {
  it('reads only the registry the host named, with no ambient configuration', async () => {
    const store = temp('pcl-engine-registry-');
    const file = join(store, 'registry.json');
    await seeded(file);
    ambient.reads = 0;

    const engine = startEngine();
    const init = await request(
      engine,
      1,
      'engine/initialize',
      initializeParams({
        registries: { team: { type: 'json-file', filePath: file } },
      })
    );
    expect(init.result, JSON.stringify(init)).toBeDefined();

    const search = await request(engine, 2, 'registry/search', {
      registry: 'team',
      query: 'incident',
    });
    expect(search.result, JSON.stringify(search)).toBeDefined();
    const results = (search.result as JsonObject).results as JsonObject[];
    expect(results).toHaveLength(1);
    expect((results[0]!.artifact as JsonObject).metadata).toMatchObject({
      name: 'Incident Analyst',
    });

    const info = await request(engine, 3, 'registry/info', {
      registry: 'team',
      artifact: 'incident-analyst',
    });
    expect(info.result, JSON.stringify(info)).toMatchObject({
      artifact: { metadata: { name: 'Incident Analyst', version: '1.0.0' } },
    });

    // A registry the host did not name does not exist for the engine.
    const unnamed = await request(engine, 4, 'registry/search', {
      registry: 'default',
      query: '',
    });
    expect(unnamed).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect(ambient.reads).toBe(0);
    engine.close();
    await engine.exited;
  });

  it('registry/install writes only under the named root', async () => {
    ambient.reads = 0;
    const root = temp('pcl-engine-install-');
    const engine = startEngine();
    await request(
      engine,
      1,
      'engine/initialize',
      initializeParams({ registries: { team: { type: 'memory' } } })
    );
    const before = readdirSync(root);
    const install = await request(engine, 2, 'registry/install', {
      root,
      registry: 'team',
      packages: ['incident-analyst'],
    });
    // Refused (F0): the install logic exits the process on a refusal.
    expect(install).toMatchObject({
      error: { code: 'WORKFLOW_CONFIGURATION' },
    });
    expect(readdirSync(root)).toEqual(before);
    expect(ambient.reads).toBe(0);
    engine.close();
    await engine.exited;
  });

  it('a file-backed registry at a relative path is refused, and search/info take no root', async () => {
    const engine = startEngine();
    const refused = await request(
      engine,
      1,
      'engine/initialize',
      initializeParams({
        registries: { team: { type: 'json-file', filePath: 'registry.json' } },
      })
    );
    expect(refused).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    await request(
      engine,
      2,
      'engine/initialize',
      initializeParams({ registries: { team: { type: 'memory' } } })
    );
    // `root` had no consumer on search and info: it is no longer a param.
    const search = await request(engine, 3, 'registry/search', {
      root: '/tmp',
      registry: 'team',
      query: '',
    });
    expect(search).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    const plain = await request(engine, 4, 'registry/search', {
      registry: 'team',
      query: 'incident',
    });
    expect(plain).toEqual({ jsonrpc: '2.0', id: 4, result: { results: [] } });
    engine.close();
    await engine.exited;
  });
});
