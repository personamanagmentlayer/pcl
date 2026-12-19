/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A pinned table goes through the registry and comes back (ADR-067 D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * On real files: a project with a `pcl.json`, a persona pinning a route
 * table, `pcl registry create --publish` reading the table from the project
 * and recording it with the version, then `pcl install` in another project
 * writing it beside the installed source — and the installed program loading
 * with no error, its route read from the table.
 *
 * And every refusal, before anything is written: a table the project does
 * not hold, one that does not match its pin, one above the `.pcl`'s folder at
 * publication; at install, a table the version does not carry, a text that is
 * not the pinned one, a file nothing pins, a path that leaves the package.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installCommand } from '../../../src/cli/commands/install';
import { createCommand } from '../../../src/cli/commands/registry/create';
import { createRegistry } from '../../../src/cli/config/registry';
import {
  pinnedTableDigest,
  pinnedTableText,
  type RouteTable,
} from '../../../src/compose/pinned-table';
import { loadProgramFile } from '../../../src/loader/program-loader';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import {
  ArtifactType,
  type ArtifactFile,
} from '../../../src/registry/interfaces';
import { RegistryManager } from '../../../src/registry/manager';

vi.mock('../../../src/cli/config/registry', () => ({
  createRegistry: vi.fn(),
}));

const PROVENANCE = {
  observations: `sha256:${'0'.repeat(64)}`,
  kept: 0,
  skipped: 0,
  sources: ['run'],
  fitter: 'pcl.fit.v1',
  objective: 'pass-rate',
  minSamples: 1,
} as const;

function routeTable(): RouteTable {
  return {
    format: 'pcl.table.v1',
    kind: 'route',
    subject: 'Summarizer',
    candidates: ['anthropic', 'openai'],
    rows: [
      { key: '*', order: ['openai', 'anthropic'] },
      { key: 'billing', order: ['anthropic', 'openai'] },
    ],
    provenance: PROVENANCE,
    evidence: [],
  };
}

const TABLE = pinnedTableText(routeTable());
const DIGEST = pinnedTableDigest(TABLE);

const persona = (path: string, digest = DIGEST) =>
  `persona Summarizer {\n  intent: "summarize"\n  providers { anthropic, openai  route: table("${path}", sha256: "${digest}") }\n}\n`;

let root: string;
let author: string;
let consumer: string;
let registry: RegistryManager;
let backend: MemoryBackend;
let errors: string[];

function write(dir: string, name: string, text: string): string {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** Every file under `dir`, relative and `/`-separated. */
function listed(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .split('\\')
        .join('/')
    )
    .sort();
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'pcl-registry-table-'));
  author = join(root, 'author');
  consumer = join(root, 'consumer');
  write(author, 'pcl.json', '{"name":"author","version":"0.0.1"}');
  write(
    consumer,
    'pcl.json',
    JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: { summarizer: '1.0.0' },
    })
  );
  backend = new MemoryBackend();
  await backend.connect();
  registry = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  vi.mocked(createRegistry).mockResolvedValue(registry as never);
  errors = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((line) => {
    errors.push(String(line));
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  delete process.env.PCL_ENV;
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function publish(file: string): Promise<void> {
  await createCommand(file, { publish: true });
}

async function install(): Promise<void> {
  await installCommand([], { config: join(consumer, 'pcl.json'), registry });
}

describe('pcl registry create --publish carries the tables a file pins', () => {
  it('records the table with the published version, at its path from the .pcl', async () => {
    write(author, 'policies/route.json', TABLE);
    await publish(
      write(author, 'summarizer.pcl', persona('./policies/route.json'))
    );

    const found = await registry.find({});
    if (!found.ok) throw new Error(found.error.message);
    const [artifact] = found.value;
    expect(artifact.published).toBe(true);
    expect(artifact.files).toEqual([
      { path: 'policies/route.json', text: TABLE },
    ]);
    const version = await registry.getVersion(artifact.id, '1.0.0');
    expect(version.ok && version.value?.files).toEqual([
      { path: 'policies/route.json', text: TABLE },
    ]);
  });

  it('normalizes the path: ./a/../policies/route.json is policies/route.json', async () => {
    write(author, 'policies/route.json', TABLE);
    await publish(
      write(
        author,
        'summarizer.pcl',
        persona('./policies/../policies/route.json')
      )
    );
    const found = await registry.find({});
    expect(found.ok && found.value[0].files?.map((f) => f.path)).toEqual([
      'policies/route.json',
    ]);
  });

  it('carries the text as the project reader reads it (CRLF as LF)', async () => {
    write(author, 'policies/route.json', TABLE.replace(/\n/g, '\r\n'));
    await publish(
      write(author, 'summarizer.pcl', persona('./policies/route.json'))
    );
    const found = await registry.find({});
    expect(found.ok && found.value[0].files?.[0].text).toBe(TABLE);
  });

  it('refuses a table the project does not hold, and records nothing', async () => {
    await expect(
      publish(write(author, 'summarizer.pcl', persona('./policies/route.json')))
    ).rejects.toThrow('process.exit(1)');
    // Refused by the check the command runs first, as `pcl check` refuses it.
    const said = errors.join('\n');
    expect(said).toContain('does not pass pcl check');
    expect(said).toContain(
      'table("./policies/route.json"): policies/route.json does not exist'
    );
    expect(backend.artifacts.size).toBe(0);
  });

  it('refuses a table whose text is not the pinned one, and records nothing', async () => {
    write(author, 'policies/route.json', TABLE.replace('openai', 'openaj'));
    await expect(
      publish(write(author, 'summarizer.pcl', persona('./policies/route.json')))
    ).rejects.toThrow('process.exit(1)');
    const said = errors.join('\n');
    expect(said).toContain('does not pass pcl check');
    expect(said).toContain(`the pin says ${DIGEST}`);
    expect(said).not.toContain('openaj');
    expect(backend.artifacts.size).toBe(0);
  });

  it('refuses a table above the folder of the .pcl, naming why', async () => {
    write(author, 'policies/route.json', TABLE);
    const file = write(
      author,
      'personas/summarizer.pcl',
      persona('../policies/route.json')
    );
    await expect(publish(file)).rejects.toThrow('process.exit(1)');
    const said = errors.join('\n');
    expect(said).toContain('E_SEMANTIC_192');
    expect(said).toContain('above the folder of the .pcl');
    expect(backend.artifacts.size).toBe(0);
  });

  it('still refuses a const … from text: the registry carries tables only', async () => {
    write(author, 'prompts/policy.md', 'Be brief.\n');
    const file = write(
      author,
      'summarizer.pcl',
      'const Policy from "./prompts/policy.md"\npersona Summarizer { intent: Policy }\n'
    );
    await expect(publish(file)).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain(
      'a published artifact carries no text file'
    );
    expect(backend.artifacts.size).toBe(0);
  });
});

describe('pcl install writes the tables back, and the installed program loads', () => {
  it('round-trips: published from one project, installed and loaded in another', async () => {
    write(author, 'policies/route.json', TABLE);
    const source = persona('./policies/route.json');
    await publish(write(author, 'summarizer.pcl', source));

    await install();

    const packageDir = join(consumer, 'pcl_modules', 'summarizer');
    expect(listed(packageDir)).toEqual([
      'pcl.json',
      'policies/route.json',
      'summarizer.pcl',
    ]);
    expect(
      readFileSync(join(packageDir, 'policies', 'route.json'), 'utf8')
    ).toBe(TABLE);

    // The lock covers the source; the source pins the table.
    const lock = JSON.parse(
      readFileSync(join(consumer, 'pcl-lock.json'), 'utf8')
    );
    expect(lock.dependencies.summarizer.version).toBe('1.0.0');

    const installed = join(packageDir, 'summarizer.pcl');
    const loaded = loadProgramFile(installed, readFileSync(installed, 'utf8'));
    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
    const declaration = loaded.program.statements.find(
      (statement) => statement.kind === 'PersonaDeclaration'
    ) as unknown as {
      body: {
        members: {
          kind: string;
          route?: { value: { kind: string; text: string | null } };
        }[];
      };
    };
    const providers = declaration.body.members.find(
      (member) => member.kind === 'PersonaProvidersDeclaration'
    );
    expect(providers?.route?.value.kind).toBe('PinnedTableReference');
    expect(providers?.route?.value.text).toBe(TABLE);
  });

  it('a lock-pinned reinstall installs the same table again', async () => {
    write(author, 'policies/route.json', TABLE);
    await publish(
      write(author, 'summarizer.pcl', persona('./policies/route.json'))
    );
    await install();
    rmSync(join(consumer, 'pcl_modules'), { recursive: true, force: true });
    await install();
    expect(
      readFileSync(
        join(consumer, 'pcl_modules', 'summarizer', 'policies', 'route.json'),
        'utf8'
      )
    ).toBe(TABLE);
  });
});

describe('pcl install refuses, before writing anything', () => {
  /** A published artefact, as an import or a raw store write could leave it. */
  async function served(source: string, files?: ArtifactFile[]) {
    const created = await backend.create({
      type: ArtifactType.PERSONA,
      metadata: {
        name: 'Summarizer',
        slug: 'summarizer',
        version: '1.0.0',
        tags: [],
      },
      source,
      ...(files !== undefined && { files }),
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
    });
    if (!created.ok) throw new Error(created.error.message);
    return created.value;
  }

  async function refused(code: string | null, said: string): Promise<void> {
    await expect(install()).rejects.toThrow('process.exit(1)');
    const text = errors.join('\n');
    if (code !== null) expect(text).toContain(code);
    expect(text).toContain(said);
    expect(existsSync(join(consumer, 'pcl_modules'))).toBe(false);
  }

  it('a pinned table the version does not carry (E_SEMANTIC_191)', async () => {
    await served(persona('./policies/route.json'));
    await refused('E_SEMANTIC_191', 'table("./policies/route.json")');
  });

  it('a carried text that is not the pinned one (E_SEMANTIC_193)', async () => {
    const altered = TABLE.replace('"billing"', '"billinh"');
    await served(persona('./policies/route.json'), [
      { path: 'policies/route.json', text: altered },
    ]);
    await refused('E_SEMANTIC_193', DIGEST);
    // The text is never quoted.
    expect(errors.join('\n')).not.toContain('billinh');
  });

  it('a carried file no table(…) pins', async () => {
    await served(persona('./policies/route.json'), [
      { path: 'policies/route.json', text: TABLE },
      { path: 'policies/extra.json', text: TABLE },
    ]);
    await refused(
      null,
      '"policies/extra.json", which no table(…) of its source pins'
    );
  });

  it('files on a source that pins none', async () => {
    await served('persona Summarizer { intent: "summarize" }\n', [
      { path: 'policies/route.json', text: TABLE },
    ]);
    await refused(null, 'which no table(…) of its source pins');
  });

  it('a pin whose path leaves the package (E_SEMANTIC_192)', async () => {
    await served(persona('../outside/route.json'), [
      { path: 'policies/route.json', text: TABLE },
    ]);
    await refused('E_SEMANTIC_192', 'above the folder of the .pcl');
    expect(existsSync(join(consumer, 'outside'))).toBe(false);
  });

  it('a stored file whose path leaves the package, written behind the registry’s back', async () => {
    const artifact = await served(persona('./policies/route.json'), [
      { path: 'policies/route.json', text: TABLE },
    ]);
    // What a tampered store would serve: the registry never writes it.
    backend.artifacts.set(artifact.id, {
      ...artifact,
      files: [{ path: '../../escape.json', text: TABLE }],
    });
    await refused(null, 'carries files the registry should not have stored');
    expect(existsSync(join(root, 'escape.json'))).toBe(false);
  });
});

describe('pcl install never writes through a link', () => {
  it('refuses a package folder a link carries outside, and writes nothing there', async () => {
    write(author, 'policies/route.json', TABLE);
    await publish(
      write(author, 'summarizer.pcl', persona('./policies/route.json'))
    );
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const packageDir = join(consumer, 'pcl_modules', 'summarizer');
    mkdirSync(packageDir, { recursive: true });
    // Left there by something else: a junction to a folder outside.
    symlinkSync(outside, join(packageDir, 'policies'), 'junction');

    await expect(install()).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toContain('resolves outside its package folder');
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(packageDir, 'summarizer.pcl'))).toBe(false);
  });
});
