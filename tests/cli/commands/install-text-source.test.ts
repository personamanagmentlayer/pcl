/**
 * `pcl install` refuses an artifact that reads a file's text (ADR-066 D2):
 * the text is outside what the registry serves and what its integrity
 * covers, and an installed package has no project of its own to read it
 * from. Refused before anything is written.
 *
 * A pinned table is different (ADR-067 D12): the registry carries it as one
 * of the version's files, and the pin in the source — which the lock's
 * integrity covers — names its text. Installed when carried, refused
 * (E_SEMANTIC_191) when not.
 */

import { existsSync, readFileSync, realpathSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { installCommand } from '../../../src/cli/commands/install';
import type { PCLPackage } from '../../../src/build/package-format';
import {
  pinnedTableDigest,
  pinnedTableText,
} from '../../../src/compose/pinned-table';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import {
  ArtifactType,
  type ArtifactFile,
} from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('fs');
vi.mock('fs/promises');

const CWD = '/test/project';
const MANIFEST = join(CWD, 'pcl.json');

const PROVENANCE = {
  observations: `sha256:${'0'.repeat(64)}`,
  kept: 0,
  skipped: 0,
  sources: ['run'],
  fitter: 'pcl.fit.v1',
  objective: 'pass-rate',
  minSamples: 1,
} as const;

const ROUTE_TEXT = pinnedTableText({
  format: 'pcl.table.v1',
  kind: 'route',
  subject: 'Lib',
  candidates: ['a', 'b'],
  rows: [{ key: '*', order: ['b', 'a'] }],
  provenance: PROVENANCE,
  evidence: [],
});
const ROUTE_DIGEST = pinnedTableDigest(ROUTE_TEXT);

const WEIGHTS_TEXT = pinnedTableText({
  format: 'pcl.table.v1',
  kind: 'weights',
  subject: 'Lib',
  members: ['A', 'B'],
  floorBp: 500,
  weights: [
    { member: 'A', bp: 6000 },
    { member: 'B', bp: 4000 },
  ],
  provenance: PROVENANCE,
  evidence: [],
});
const WEIGHTS_DIGEST = pinnedTableDigest(WEIGHTS_TEXT);

const routeSource = (digest: string) =>
  `export persona Lib {\n  intent: "x"\n  providers { a, b  route: table("./policies/r.json", sha256: "${digest}") }\n}\n`;

const weightsSource = (digest: string) =>
  `export persona A { intent: "a" }\nexport persona B { intent: "b" }\nexport team Lib {\n  members: [A, B]\n  merge: weighted\n  weights: table("./policies/w.json", sha256: "${digest}")\n}\n`;

async function registryWith(
  source: string,
  files?: ArtifactFile[]
): Promise<RegistryManager> {
  const backend = new MemoryBackend();
  await backend.connect();
  const manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const created = await manager.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'lib', version: '1.0.0', tags: [] },
    source,
    ...(files !== undefined && { files }),
    stats: { downloads: 0, stars: 0, views: 0 },
    published: true,
    deleted: false,
  });
  if (!created.ok) throw new Error(created.error.message);
  return manager;
}

describe('pcl install and const … from', () => {
  let errors: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    errors = [];
    const pkg: PCLPackage = {
      name: 'app',
      version: '1.0.0',
      dependencies: { lib: '1.0.0' },
    };
    vi.mocked(existsSync).mockImplementation((path) => path === MANIFEST);
    vi.mocked(readFileSync).mockImplementation((() =>
      JSON.stringify(pkg)) as never);
    vi.mocked(mkdir).mockResolvedValue(undefined);
    // No links in the scripted file system: a folder is where it is.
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

  it('refuses the artifact, naming the reference, and writes nothing', async () => {
    const source =
      'export const Policy from "./policy.md"\nexport persona Lib { intent: Policy }\n';
    await expect(
      installCommand([], { registry: await registryWith(source) })
    ).rejects.toThrow('process.exit(1)');
    const said = errors.join('\n');
    expect(said).toContain('E_SEMANTIC_186');
    expect(said).toContain('"./policy.md"');
    expect(mkdir).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalledWith(
      join(CWD, 'pcl_modules', 'lib', 'lib.pcl'),
      expect.anything(),
      'utf-8'
    );
  });

  it.each([
    ['a route table', routeSource(ROUTE_DIGEST), './policies/r.json'],
    ['team weights', weightsSource(WEIGHTS_DIGEST), './policies/w.json'],
  ])(
    'refuses an artifact pinning %s its files do not carry (ADR-067 D12), and writes nothing',
    async (_label, source, path) => {
      await expect(
        installCommand([], { registry: await registryWith(source) })
      ).rejects.toThrow('process.exit(1)');
      const said = errors.join('\n');
      expect(said).toContain('E_SEMANTIC_191');
      expect(said).toContain(`table("${path}")`);
      expect(mkdir).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'a route table',
      routeSource(ROUTE_DIGEST),
      { path: 'policies/r.json', text: ROUTE_TEXT },
    ],
    [
      'team weights',
      weightsSource(WEIGHTS_DIGEST),
      { path: 'policies/w.json', text: WEIGHTS_TEXT },
    ],
  ])(
    'installs an artifact pinning %s its files carry, the table before the source',
    async (_label, source, file) => {
      await installCommand([], {
        registry: await registryWith(source, [file]),
      });
      const written = vi
        .mocked(writeFile)
        .mock.calls.map(([path]) => String(path));
      const table = resolve(CWD, 'pcl_modules', 'lib', ...file.path.split('/'));
      const pcl = join(CWD, 'pcl_modules', 'lib', 'lib.pcl');
      expect(writeFile).toHaveBeenCalledWith(table, file.text, 'utf-8');
      expect(writeFile).toHaveBeenCalledWith(pcl, source, 'utf-8');
      expect(written.indexOf(table)).toBeLessThan(written.indexOf(pcl));
    }
  );

  it('installs an artifact whose text is inline', async () => {
    const source = 'export persona Lib { intent: "inline" }\n';
    await installCommand([], { registry: await registryWith(source) });
    expect(writeFile).toHaveBeenCalledWith(
      join(CWD, 'pcl_modules', 'lib', 'lib.pcl'),
      source,
      'utf-8'
    );
  });
});
