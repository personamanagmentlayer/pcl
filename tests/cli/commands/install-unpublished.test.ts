/**
 * `pcl install` and artifacts that are not published (ADR-062).
 *
 * The resolver read every artefact's head, published or not, deleted or not:
 * a draft its author could still rewrite under the same version was installed
 * like a release. Now the environment decides — refused in `prod` (the
 * default) and `staging`, installed with a warning in `dev` or with
 * `--allow-unpublished`.
 */

import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import { installPolicy } from '../../../src/cli/install-policy';
import type { PCLPackage } from '../../../src/build/package-format';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { ArtifactType, type IRegistry } from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('fs');
vi.mock('fs/promises');

const CWD = '/test/project';
const MANIFEST = join(CWD, 'pcl.json');

async function registry(): Promise<IRegistry> {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const entries = [
    { name: 'released', version: '1.0.0', published: true },
    { name: 'draft', version: '1.0.0', published: false },
    { name: 'gone', version: '1.0.0', published: true },
  ];
  for (const entry of entries) {
    const created = await manager.create({
      type: ArtifactType.SKILL,
      metadata: { name: entry.name, version: entry.version, tags: [] },
      source: `skill ${entry.name} { category: "test" }`,
      stats: { downloads: 0, stars: 0, views: 0 },
      published: entry.published,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    if (entry.name === 'gone') await manager.delete(created.value.id);
  }
  return manager;
}

function manifest(dependencies: Record<string, string>): void {
  const pkg: PCLPackage = { name: 'app', version: '1.0.0', dependencies };
  vi.mocked(existsSync).mockImplementation((path) => path === MANIFEST);
  vi.mocked(readFileSync).mockReturnValue(JSON.stringify(pkg));
  vi.mocked(mkdir).mockResolvedValue(undefined);
  vi.mocked(writeFile).mockResolvedValue(undefined);
}

describe('pcl install and unpublished artifacts', () => {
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
    delete process.env.PCL_ENV;
  });

  it('refuses a draft by default, and says it exists but is not published', async () => {
    manifest({ draft: '^1.0.0' });
    await expect(
      installCommand([], { registry: await registry() })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain(
      '"draft@1.0.0" exists in the registry but is not published'
    );
    expect(writeFile).not.toHaveBeenCalledWith(
      join(CWD, 'pcl_modules', 'draft', 'draft.pcl'),
      expect.anything(),
      'utf-8'
    );
  });

  it.each(['staging', 'prod'])('refuses a draft in %s', async (env) => {
    manifest({ draft: '1.0.0' });
    await expect(
      installCommand([], { registry: await registry(), env })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('not published');
  });

  it('installs a draft in dev, with a warning naming why', async () => {
    manifest({ draft: '1.0.0' });
    await installCommand([], { registry: await registry(), env: 'dev' });
    expect(writeFile).toHaveBeenCalledWith(
      join(CWD, 'pcl_modules', 'draft', 'draft.pcl'),
      'skill draft { category: "test" }',
      'utf-8'
    );
    expect(warnings.join('\n')).toMatch(
      /draft@1\.0\.0 is not published: installed because of the dev environment/
    );
  });

  it('reads the environment from PCL_ENV when --env is absent', async () => {
    manifest({ draft: '1.0.0' });
    process.env.PCL_ENV = 'dev';
    await installCommand([], { registry: await registry() });
    expect(warnings.join('\n')).toContain('not published');
  });

  it('installs a draft in prod only with --allow-unpublished, and still warns', async () => {
    manifest({ draft: '1.0.0' });
    await installCommand([], {
      registry: await registry(),
      env: 'prod',
      allowUnpublished: true,
    });
    expect(warnings.join('\n')).toContain('because of --allow-unpublished');
  });

  it('installs a published artifact silently in prod', async () => {
    manifest({ released: '1.0.0' });
    await installCommand([], { registry: await registry() });
    expect(warnings).toEqual([]);
  });

  it('never installs a deleted artifact, whatever the environment', async () => {
    manifest({ gone: '1.0.0' });
    await expect(
      installCommand([], { registry: await registry(), allowUnpublished: true })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('"gone" is not published');
  });

  it('refuses an unknown environment before reading anything', async () => {
    manifest({ released: '1.0.0' });
    await expect(
      installCommand([], { registry: await registry(), env: 'production' })
    ).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('--env is "production"');
    expect(readFileSync).not.toHaveBeenCalled();
  });
});

describe('installPolicy', () => {
  it('defaults to prod, which refuses drafts', () => {
    expect(installPolicy({}, {})).toEqual({
      ok: true,
      value: { environment: 'prod', unpublished: 'refuse', reason: null },
    });
  });

  it('lets --env override PCL_ENV', () => {
    const policy = installPolicy({ env: 'staging' }, { PCL_ENV: 'dev' });
    expect(policy.ok && policy.value.environment).toBe('staging');
  });

  it('refuses an unknown PCL_ENV rather than reading it as permissive', () => {
    const policy = installPolicy({}, { PCL_ENV: 'development' });
    expect(policy.ok).toBe(false);
    if (!policy.ok) expect(policy.error).toContain('PCL_ENV is "development"');
  });
});
