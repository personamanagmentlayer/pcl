/**
 * Paths and variables in the registry configuration, on a real filesystem.
 *
 * `pcl registry init --db .pcl/r.json` stored the path as typed, and every
 * later command resolved it against its own working directory: run from a
 * subdirectory, it created and used a second, empty registry there. `~` was
 * taken literally (a directory named `~`). `expandEnvVars` existed and was
 * called by nothing.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'pcl-home-'));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => home };
});
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => home };
});

const { createBackendFromConfig, getBackendConfig, resolveUserPath } =
  await import('../../../src/cli/config/registry');

describe('registry configuration paths', () => {
  let project: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-project-'));
    mkdirSync(join(project, '.pcl'));
    mkdirSync(join(project, 'deep', 'er'), { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(project, { recursive: true, force: true });
    delete process.env.PCL_TEST_REGISTRY_DIR;
  });

  it('expands ~ to the home directory and resolves a relative path against a base', () => {
    expect(resolveUserPath('~', '/anywhere')).toBe(home);
    expect(resolveUserPath('~/r.json', '/anywhere')).toBe(join(home, 'r.json'));
    expect(resolveUserPath('r.json', project)).toBe(join(project, 'r.json'));
    const absolute = join(project, 'x.json');
    expect(resolveUserPath(absolute, '/elsewhere')).toBe(absolute);
  });

  it('reads a relative path in a project config against the config file, from any subdirectory', () => {
    writeFileSync(
      join(project, '.pcl', 'config.json'),
      JSON.stringify({
        registry: {
          default: 'local',
          backends: { local: { type: 'json-file', filePath: 'registry.json' } },
        },
      })
    );
    const expected = join(project, '.pcl', 'registry.json');

    vi.spyOn(process, 'cwd').mockReturnValue(project);
    expect(getBackendConfig()?.filePath).toBe(expected);
    vi.spyOn(process, 'cwd').mockReturnValue(join(project, 'deep', 'er'));
    expect(getBackendConfig()?.filePath).toBe(expected);
  });

  it('expands ${VAR} in backend settings, and refuses an unset one when the backend is used', async () => {
    writeFileSync(
      join(project, '.pcl', 'config.json'),
      JSON.stringify({
        registry: {
          default: 'local',
          backends: {
            local: {
              type: 'json-file',
              filePath: '${PCL_TEST_REGISTRY_DIR}/r.json',
            },
            other: { type: 'memory' },
          },
        },
      })
    );
    vi.spyOn(process, 'cwd').mockReturnValue(project);

    process.env.PCL_TEST_REGISTRY_DIR = join(project, 'stores');
    expect(getBackendConfig()?.filePath).toBe(
      join(project, 'stores', 'r.json')
    );

    delete process.env.PCL_TEST_REGISTRY_DIR;
    const unset = getBackendConfig();
    if (unset === null) throw new Error('backend missing');
    await expect(createBackendFromConfig(unset)).rejects.toThrow(
      /PCL_TEST_REGISTRY_DIR, which is not set/
    );
    // A backend that names no variable is unaffected.
    const other = getBackendConfig('other');
    if (other === null) throw new Error('backend missing');
    await expect(createBackendFromConfig(other)).resolves.toBeDefined();
  });

  it('refuses a MongoDB configuration carrying credentials in its URI', async () => {
    await expect(
      createBackendFromConfig({
        type: 'mongodb',
        uri: 'mongodb://ada:hunter2@db.internal:27017',
        database: 'pcl',
      })
    ).rejects.toThrow(/password in plain text/);
  });
});
