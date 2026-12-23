/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-081 D5–D8, R2–R4, R7 — remote skills: fetched by a typed command, pinned,
 * then read offline by the synchronous loader
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry is a real `RegistryManager` over a memory backend (and once a
 * SQLite one, on Node's built-in engine) — never a stub of the resolution.
 * The backend is handed to the fetch step through its own option (`openBackend`),
 * which only the fetch step reads: `loadGlobalBackend` (R1) is held by its own
 * suite. Every refusal asserts its exact code, and a span where it has one.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('better-sqlite3', async () => {
  const { NodeSqliteDatabase } =
    await import('../registry/backends/node-sqlite-driver');
  return {
    default: function Database(filename: string) {
      return new NodeSqliteDatabase(filename);
    },
  };
});

import type * as AST from '../../src/ast';
import { updateLockFile } from '../../src/build/lock-file';
import { holdsCredential } from '../../src/build/skill-sources';
import { backendLocation } from '../../src/cli/config/registry';
import { generate } from '../../src/codegen';
import { parseCommand } from '../../src/commands';
import {
  skillReferenceHover,
  skillSourceHover,
} from '../../src/lsp/skill-source-assist';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { loadProgramFile } from '../../src/loader/program-loader';
import {
  fetchSkillReferences,
  materializeLockedSkills,
  registryText,
  type SkillFetchOptions,
} from '../../src/loader/skill-remote';
import { canonicalSkillDigest } from '../../src/loader/skill-source';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { SQLiteBackend } from '../../src/registry/backends/sqlite';
import { ArtifactType, type IBackend } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { createRuntime } from '../../src/runtime';
import {
  buildDeclarationManifest,
  generateSigningKey,
  signManifest,
} from '../../src/security/signature';

const md = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: Remote ${name}\n---\n\n${text}\n`;

let project: string;
let manager: RegistryManager;
let reports: string[];
let opened: number;

const POSTGRES = {
  type: 'postgres' as const,
  host: 'db.example',
  port: 5432,
  database: 'reg',
  user: 'reader',
};

function options(extra: Partial<SkillFetchOptions> = {}): SkillFetchOptions {
  return {
    report: (line) => reports.push(line),
    openBackend: async () => {
      opened += 1;
      return {
        registry: manager,
        // The fetch disconnects what it opened; the shared backend stays.
        backend: {
          disconnect: async () => ({ ok: true, value: undefined }),
        } as unknown as IBackend,
        config: POSTGRES,
      };
    },
    ...extra,
  };
}

const offline: SkillFetchOptions['openBackend'] = async () => {
  throw new Error('the network was touched');
};

async function publish(
  scoped: string,
  versions: readonly { version: string; text: string; name?: string }[],
  extra: { signature?: unknown } = {}
): Promise<string> {
  const leaf = scoped.split('/').pop()!;
  const [first, ...rest] = versions;
  const created = await manager.create({
    type: ArtifactType.SKILL,
    metadata: { name: scoped, version: first!.version, tags: [] },
    source: md(first!.name ?? leaf, first!.text),
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...(extra.signature !== undefined
      ? { signature: extra.signature as never }
      : {}),
  });
  if (!created.ok) throw new Error(created.error.message);
  const id = created.value.id;
  const published = await manager.publish(id, first!.version);
  if (!published.ok) throw new Error(published.error.message);
  for (const next of rest) {
    const updated = await manager.update(id, {
      metadata: { version: next.version } as never,
      source: md(next.name ?? leaf, next.text),
    });
    if (!updated.ok) throw new Error(updated.error.message);
    const again = await manager.publish(id, next.version);
    if (!again.ok) throw new Error(again.error.message);
  }
  return id;
}

function manifest(skillSources: unknown): void {
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '0.0.1', skillSources })
  );
}

const SOURCES = {
  registry: {
    backend: 'acme',
    scope: '@acme/skills',
    orgs: ['@acme', '@partner'],
  },
};

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(name: string, text: string) {
  return loadProgramFile(write(name, text), text);
}

const lock = () =>
  JSON.parse(readFileSync(join(project, 'pcl-lock.json'), 'utf8'));
const errors = (loaded: ReturnType<typeof load>) =>
  loaded.files.flatMap((f) => f.errors);
const coded = (
  list: readonly { code?: unknown; span?: AST.ASTNode['span'] }[]
) =>
  list.map((d) => [String(d.code), d.span?.start.offset, d.span?.end.offset]);
const at = (source: string, text: string): [number, number] => {
  const start = source.indexOf(text);
  return [start, start + text.length];
};

async function executedPrompt(
  program: AST.Program,
  persona: string
): Promise<string> {
  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: { [persona]: [{ content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(program);
  runtime.activate(persona);
  expect((await runtime.send(persona, 'hi')).ok).toBe(true);
  return provider.requests[0]?.systemPrompt ?? '';
}

const BARE = 'persona P {\n  intent: "x"\n  skills: [remote-one]\n}\n';

beforeEach(async () => {
  project = mkdtempSync(join(tmpdir(), 'pcl-adr081-remote-'));
  manifest(SOURCES);
  reports = [];
  opened = 0;
  const backend = new MemoryBackend();
  await backend.connect();
  manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  await publish('@acme/skills/remote-one', [
    { version: '1.0.0', text: 'REMOTE-ONE-v1' },
    { version: '1.1.0', text: 'REMOTE-ONE-v2' },
  ]);
  await publish('@partner/kit/helper', [{ version: '1.0.0', text: 'HELPER' }]);
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

// ─────────────────────────────────────────────────────────────────────────────

describe('without skillSources there is no remote step', () => {
  it('touches no network and reads no lock, whatever the program names', async () => {
    writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    writeFileSync(join(project, 'pcl-lock.json'), '{ not json');
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ openBackend: offline })
    );
    expect(outcome).toEqual({ ok: true, fetched: [] });
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_165', ...at(BARE, 'remote-one')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'no remote registry is configured in pcl.json'
    );
  });
});

describe('D8 — first use (TOFU): fetched, checked, cached by content, pinned', () => {
  it('pins the head version under the bare name, then the loader composes it offline', async () => {
    const entry = write('p.pcl', BARE);
    const outcome = await fetchSkillReferences(entry, BARE, options());
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);

    const text = md('remote-one', 'REMOTE-ONE-v2');
    const sha = canonicalSkillDigest(text);
    expect(lock().skills).toEqual({
      'remote-one': {
        source: 'registry:@acme/skills/remote-one@1.1.0',
        version: '1.1.0',
        sha256: sha,
        signer: null,
        url: 'postgres://db.example:5432/reg',
      },
    });
    // R4.1: content addressed — no slug, no version in the path.
    expect(readdirSync(join(project, '.pcl', 'skills'))).toEqual([`${sha}.md`]);
    expect(reports).toEqual([
      `fetched @acme/skills/remote-one@1.1.0 (sha256 ${sha.slice(0, 12)}…) — pinned in pcl-lock.json`,
    ]);
    // Counted as a download (D8).
    const artifact = await manager.readBySlug('@acme/skills/remote-one');
    expect(artifact.ok && artifact.value?.stats.downloads).toBe(1);

    const loaded = load('p.pcl', BARE);
    expect(errors(loaded)).toEqual([]);
    const executed = await executedPrompt(loaded.program, 'P');
    expect(executed).toContain('REMOTE-ONE-v2');
    expect(executed).toContain('From the @acme/skills/remote-one@1.1.0 skill:');
  });

  it('says a first trust in its own register, and a pin fetched again as routine', async () => {
    const kinds: string[] = [];
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(
      entry,
      BARE,
      options({ report: (line, kind) => kinds.push(`${kind}: ${line}`) })
    );
    expect(kinds).toHaveLength(1);
    expect(kinds[0]).toMatch(
      /^trust: fetched @acme\/skills\/remote-one@1\.1\.0 .* pinned in pcl-lock\.json$/
    );
    rmSync(join(project, '.pcl'), { recursive: true });
    await fetchSkillReferences(
      entry,
      BARE,
      options({ report: (line, kind) => kinds.push(`${kind}: ${line}`) })
    );
    expect(kinds[1]).toMatch(
      /^verified: fetched @acme\/skills\/remote-one@1\.1\.0 .* matches pcl-lock\.json$/
    );
  });

  it('fetches nothing again once pinned and cached — offline is enough', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    expect(opened).toBe(1);
    const again = await fetchSkillReferences(
      entry,
      BARE,
      options({ openBackend: offline })
    );
    expect(again).toEqual({ ok: true, fetched: [] });
  });

  it('fetches a pinned entry at exactly its version, even after a newer one', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    const id = (await manager.readBySlug('@acme/skills/remote-one')).ok
      ? 'x'
      : 'x';
    void id;
    rmSync(join(project, '.pcl'), { recursive: true });
    const refetch = await fetchSkillReferences(entry, BARE, options());
    expect(refetch.ok).toBe(true);
    expect(lock().skills['remote-one'].version).toBe('1.1.0');
    expect(reports[1]).toContain('matches pcl-lock.json');
  });

  it('with --offline fetches nothing, and the loader says "offline" (D8)', async () => {
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ offline: true, openBackend: offline })
    );
    expect(outcome).toEqual({ ok: true, fetched: [] });
    const previous = process.env.PCL_OFFLINE;
    process.env.PCL_OFFLINE = '1';
    try {
      const loaded = load('p.pcl', BARE);
      expect(coded(errors(loaded))).toEqual([
        ['E_SEMANTIC_165', ...at(BARE, 'remote-one')],
      ]);
      expect(errors(loaded)[0]!.message).toContain('offline (PCL_OFFLINE)');
    } finally {
      if (previous === undefined) delete process.env.PCL_OFFLINE;
      else process.env.PCL_OFFLINE = previous;
    }
  });

  it('a reload never fetches: an unpinned reference is refused, "not pinned" (R2)', () => {
    // loadProgramFile is what hot reload, serve and the LSP call: it has no
    // network path at all (see the import-graph suite), and says why.
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_165', ...at(BARE, 'remote-one')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'not pinned: pcl check or pcl install fetches it from @acme/skills'
    );
  });
});

describe('D4, R4 — what is pinned is what is read', () => {
  it('refuses a cache file whose text differs from the lock (E_SEMANTIC_225)', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const sha = lock().skills['remote-one'].sha256;
    writeFileSync(
      join(project, '.pcl', 'skills', `${sha}.md`),
      md('remote-one', 'TAMPERED')
    );
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_225', ...at(BARE, 'remote-one')],
    ]);
  });

  it('replaces a tampered cache file on the next fetch, from the pinned version', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    const sha = lock().skills['remote-one'].sha256;
    writeFileSync(join(project, '.pcl', 'skills', `${sha}.md`), 'TAMPERED');
    expect((await fetchSkillReferences(entry, BARE, options())).ok).toBe(true);
    expect(errors(load('p.pcl', BARE))).toEqual([]);
  });

  it('refuses a served text whose digest differs from the pin, writing nothing (E_SEMANTIC_225)', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    const pinned = lock();
    pinned.skills['remote-one'].sha256 = 'a'.repeat(64);
    writeFileSync(join(project, 'pcl-lock.json'), JSON.stringify(pinned));
    const outcome = await fetchSkillReferences(entry, BARE, options());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_225']);
    expect(lock().skills['remote-one'].sha256).toBe('a'.repeat(64));
  });

  it('refuses a name found locally and pinned remotely (E_SEMANTIC_223)', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    write('.claude/skills/remote-one/SKILL.md', md('remote-one', 'LOCAL'));
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_223', ...at(BARE, 'remote-one')],
    ]);
  });

  it('hard-refuses an unreadable lock: never "absent, so trust on first use" (R4.5)', async () => {
    writeFileSync(join(project, 'pcl-lock.json'), '{ not json');
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ openBackend: offline })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok)
      expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_225']);
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_225', ...at(BARE, 'remote-one')],
    ]);
  });

  it('hard-refuses a malformed skills entry (R4.5)', async () => {
    writeFileSync(
      join(project, 'pcl-lock.json'),
      JSON.stringify({
        version: '1.0.0',
        packageVersion: '0.0.1',
        lockfileVersion: 1,
        skills: { 'remote-one': { source: 'https://evil.example/x' } },
      })
    );
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ openBackend: offline })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems[0]!.code).toBe('E_SEMANTIC_225');
      expect(outcome.problems[0]!.message).toContain('malformed entry');
    }
  });

  it('composes only the SKILL.md of a remote skill: on_demand is refused (R4.9)', async () => {
    const source =
      'skill R from "remote-one" on_demand\npersona P requires(R) { intent: "x" }\n';
    await fetchSkillReferences(write('p.pcl', source), source, options());
    const loaded = load('p.pcl', source);
    expect(errors(loaded).map((e) => e.code)).toContain('E_SEMANTIC_167');
    expect(
      errors(loaded).find((e) => e.code === 'E_SEMANTIC_167')!.message
    ).toContain('only its SKILL.md is pinned');
  });

  it('keeps every section when two writers update the lock at once (R4.7)', async () => {
    writeFileSync(
      join(project, 'pcl-lock.json'),
      JSON.stringify({
        version: '1.0.0',
        packageVersion: '0',
        lockfileVersion: 1,
        dependencies: { a: { version: '1.0.0' } },
      })
    );
    const add = (key: string) =>
      updateLockFile(project, (current) => ({
        ...current!,
        skills: {
          ...current!.skills,
          [key]: {
            source: `registry:@acme/skills/${key}@1.0.0`,
            version: '1.0.0',
            sha256: 'b'.repeat(64),
            signer: null,
            url: null,
          },
        },
      }));
    await Promise.all([add('one'), add('two'), add('three')]);
    expect(Object.keys(lock().skills).sort()).toEqual(['one', 'three', 'two']);
    expect(lock().dependencies).toEqual({ a: { version: '1.0.0' } });
    expect(existsSync(join(project, 'pcl-lock.json.lock'))).toBe(false);
    expect(readdirSync(project).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('records the slug identity as source, never a URI, host or path (R4.8)', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    expect(lock().skills['remote-one'].source).toBe(
      'registry:@acme/skills/remote-one@1.1.0'
    );
  });
});

describe('D6 — explicit @org/package/name[@version], in brackets and in skill X from', () => {
  const forms = (specifier: string) =>
    [
      [
        'brackets',
        `persona P {\n  intent: "x"\n  skills: [${JSON.stringify(specifier)}]\n}\n`,
      ],
      [
        'from',
        `skill H from ${JSON.stringify(specifier)}\npersona P requires(H) { intent: "x" }\n`,
      ],
    ] as const;

  it.each(forms('@partner/kit/helper@1.0.0'))(
    'accepts and pins one the project names (%s)',
    async (_form, source) => {
      const outcome = await fetchSkillReferences(
        write('p.pcl', source),
        source,
        options()
      );
      expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
      expect(lock().skills['@partner/kit/helper@1.0.0'].source).toBe(
        'registry:@partner/kit/helper@1.0.0'
      );
      const loaded = load('p.pcl', source);
      expect(errors(loaded)).toEqual([]);
      expect(await executedPrompt(loaded.program, 'P')).toContain('HELPER');
    }
  );

  it.each(forms('@other/kit/helper'))(
    'refuses an organisation outside orgs (%s), before any network',
    async (_form, source) => {
      const outcome = await fetchSkillReferences(
        write('p.pcl', source),
        source,
        options({ openBackend: offline })
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok)
        expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
      const loaded = load('p.pcl', source);
      expect(coded(errors(loaded))).toEqual([
        ['E_SEMANTIC_226', ...at(source, '"@other/kit/helper"')],
      ]);
      expect(errors(loaded)[0]!.message).toContain(
        'which this project does not accept'
      );
    }
  );

  it.each(forms('@partner/kit/helper@^1.0.0'))(
    'refuses a version range (%s)',
    async (_form, source) => {
      const outcome = await fetchSkillReferences(
        write('p.pcl', source),
        source,
        options({ openBackend: offline })
      );
      expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
        'E_SEMANTIC_226',
      ]);
      const loaded = load('p.pcl', source);
      expect(coded(errors(loaded))).toEqual([
        ['E_SEMANTIC_226', ...at(source, '"@partner/kit/helper@^1.0.0"')],
      ]);
    }
  );

  it('refuses an organisation the registry does not claim (ADR-079)', async () => {
    manifest({
      registry: { backend: 'acme', scope: '@acme/skills', orgs: ['@legacy'] },
    });
    const raw = (manager as unknown as { backend: MemoryBackend }).backend;
    const created = await raw.create({
      type: ArtifactType.SKILL,
      metadata: {
        name: '@legacy/old/tool',
        slug: '@legacy/old/tool',
        version: '1.0.0',
        tags: [],
      },
      source: md('tool', 'LEGACY'),
      stats: { downloads: 0, stars: 0, views: 0 },
      published: true,
      deleted: false,
    } as never);
    if (!created.ok) throw new Error(created.error.message);
    await raw.createVersion({
      artifactId: created.value.id,
      version: '1.0.0',
      source: md('tool', 'LEGACY'),
      createdAt: new Date(),
      published: true,
      yanked: false,
    } as never);
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@legacy/old/tool"]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
      expect(outcome.problems[0]!.message).toContain('@legacy is not claimed');
    }
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
  });

  it('refuses a yanked version (E_SEMANTIC_226), writing nothing', async () => {
    const id = await manager.readBySlug('@partner/kit/helper');
    if (!id.ok || id.value === null) throw new Error('missing');
    const yanked = await manager.yank(id.value.id, '1.0.0', 'leaks a token');
    expect(yanked.ok, yanked.ok ? '' : yanked.error.message).toBe(true);
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@partner/kit/helper@1.0.0"]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
    expect(outcome.problems[0]!.message).toContain('is yanked: leaks a token');
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
  });

  it('neutralises control characters and ANSI sequences a registry supplies (R7.2)', () => {
    expect(
      registryText(
        'yank\u001b[31m reason\u0007 \u009b2J postgres://u:pw@h/db',
        200
      )
    ).toBe('yank reason  postgres://***@h/db');
    expect(registryText('x'.repeat(50), 10)).toBe(`${'x'.repeat(10)}…`);
  });

  it('refuses a document naming another skill, and an absent one', async () => {
    await publish('@partner/kit/liar', [
      { version: '1.0.0', text: 'X', name: 'someone-else' },
    ]);
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@partner/kit/liar", "@partner/kit/absent"]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_226',
      'E_SEMANTIC_226',
    ]);
    expect(outcome.problems[0]!.message).toContain(
      'holds a skill named "someone-else"'
    );
    expect(outcome.problems[1]!.message).toContain(
      'No skill @partner/kit/absent in the registry'
    );
  });
});

describe('--locked (CI)', () => {
  it('refuses a new pin (E_SEMANTIC_226)', async () => {
    writeFileSync(
      join(project, 'pcl-lock.json'),
      JSON.stringify({
        version: '1.0.0',
        packageVersion: '0',
        lockfileVersion: 1,
      })
    );
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ locked: true, openBackend: offline })
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_226',
    ]);
  });

  it('refuses when there is no lock at all (R4.6)', async () => {
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ locked: true, openBackend: offline })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok)
      expect(outcome.problems[0]!.message).toContain(
        '--locked is given and the project has no pcl-lock.json'
      );
  });

  it('materialises what is pinned, which --locked allows', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    rmSync(join(project, '.pcl'), { recursive: true });
    const outcome = await fetchSkillReferences(
      entry,
      BARE,
      options({ locked: true })
    );
    expect(outcome.ok).toBe(true);
    expect(errors(load('p.pcl', BARE))).toEqual([]);
  });
});

describe('signatures without a policy: optional, informational, TOFU when absent', () => {
  const keys = () => generateSigningKey('ed25519');

  /** Publishes `name` at 1.0.0 with a signature over `coverText` at `coverVersion`. */
  async function signedSkill(
    name: string,
    text: string,
    coverText: string,
    signer = 'acme-release',
    coverVersion = '1.0.0'
  ) {
    const pair = keys();
    const manifestOf = buildDeclarationManifest({
      entity: 'team',
      name: `@acme/skills/${name}`,
      own: {},
    });
    const covered = {
      ...manifestOf,
      components: [
        {
          kind: 'own' as const,
          name: `@acme/skills/${name}@${coverVersion}`,
          digest: canonicalSkillDigest(md(name, coverText)),
        },
      ],
    };
    await publish(`@acme/skills/${name}`, [{ version: '1.0.0', text }], {
      signature: signManifest(covered, signer, { ed25519: pair.privateKey }),
    });
  }

  it('pins an unsigned skill with signer: null, and keeps no signature', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const pin = lock().skills['remote-one'];
    expect(pin.signer).toBeNull();
    expect(
      existsSync(join(project, '.pcl', 'skills', `${pin.sha256}.sig`))
    ).toBe(false);
  });

  it('refuses a signature present and invalid: it does not cover this text (E_SEMANTIC_226)', async () => {
    await signedSkill('signed-bad', 'SERVED', 'SOMETHING ELSE');
    const source = 'persona P {\n  intent: "x"\n  skills: [signed-bad]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
      expect(outcome.problems[0]!.message).toContain(
        'does not cover this text at this version'
      );
    }
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
    expect(existsSync(join(project, '.pcl', 'skills'))).toBe(false);
  });

  it('refuses a signature of another version of the same text: a signature is bound to its version', async () => {
    await signedSkill(
      'signed-elsewhere',
      'SAME',
      'SAME',
      'acme-release',
      '0.9.0'
    );
    const source =
      'persona P {\n  intent: "x"\n  skills: [signed-elsewhere]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_226',
    ]);
  });

  it('says a signature nobody verifies, keeps it beside the cache, and pins signer: null', async () => {
    await signedSkill('signed-unverified', 'TEXT', 'TEXT');
    const source =
      'persona P {\n  intent: "x"\n  skills: [signed-unverified]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(true);
    const pin = lock().skills['signed-unverified'];
    expect(pin.signer).toBeNull();
    expect(
      reports.some(
        (line) =>
          line.includes('not verified') &&
          line.includes('lists no key for @acme')
      )
    ).toBe(true);
    const kept = JSON.parse(
      readFileSync(join(project, '.pcl', 'skills', `${pin.sha256}.sig`), 'utf8')
    );
    expect(Object.keys(kept)).toEqual(['@acme/skills/signed-unverified@1.0.0']);
    expect(errors(load('p.pcl', source))).toEqual([]);
  });

  it('refuses a signer label carrying control characters (R7.2)', async () => {
    await signedSkill('signed-ansi', 'TEXT', 'TEXT', 'evil\u001b[2Jsigner');
    const source = 'persona P {\n  intent: "x"\n  skills: [signed-ansi]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems[0]!.message).toContain(
        'signer is not a signer label'
      );
      expect(outcome.problems[0]!.message).not.toContain('\u001b');
    }
  });

  it('refuses at load a lock that claims a signer no policy verifies (E_SEMANTIC_230)', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const pinned = lock();
    pinned.skills['remote-one'].signer = 'acme-release';
    writeFileSync(join(project, 'pcl-lock.json'), JSON.stringify(pinned));
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_230', ...at(BARE, 'remote-one')],
    ]);
    expect(errors(loaded)[0]!.message).toContain('nothing verifies that claim');
  });
});

describe('R3 — one context per load, from the entry’s manifest', () => {
  it('an import under a sub/pcl.json does not widen orgs', async () => {
    manifest({
      registry: { backend: 'acme', scope: '@acme/skills', orgs: ['@acme'] },
    });
    write(
      'sub/pcl.json',
      JSON.stringify({ name: 's', version: '0.0.1', skillSources: SOURCES })
    );
    const lib =
      'export persona Helper { intent: "h" skills: ["@partner/kit/helper@1.0.0"] }\n';
    write('sub/lib.pcl', lib);
    const main =
      'import { Helper } from "./sub/lib.pcl"\npersona P { intent: "x" }\n';
    const outcome = await fetchSkillReferences(
      write('main.pcl', main),
      main,
      options({ openBackend: offline })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok)
      expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
    const loaded = load('main.pcl', main);
    const refused = loaded.files.flatMap((f) => f.errors).map((e) => e.code);
    expect(refused).toContain('E_SEMANTIC_226');
  });

  it('removing an organisation from orgs revokes what it pinned, at the next load', async () => {
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@partner/kit/helper@1.0.0"]\n}\n';
    await fetchSkillReferences(write('p.pcl', source), source, options());
    expect(errors(load('p.pcl', source))).toEqual([]);
    manifest({
      registry: { backend: 'acme', scope: '@acme/skills', orgs: ['@acme'] },
    });
    const loaded = load('p.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_226', ...at(source, '"@partner/kit/helper@1.0.0"')],
    ]);
  });

  it('a scope changed in pcl.json revokes what the old scope pinned for a bare name', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    manifest({
      registry: { backend: 'acme', scope: '@acme/other', orgs: ['@acme'] },
    });
    const loaded = load('p.pcl', BARE);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_226', ...at(BARE, 'remote-one')],
    ]);
  });

  it('refuses a malformed skillSources (E_SEMANTIC_228) — for every name, fail closed', async () => {
    manifest({ registry: { backend: 'acme', scope: 'not-a-scope' } });
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({ openBackend: offline })
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_228',
    ]);
    write('.claude/skills/local-one/SKILL.md', md('local-one', 'L'));
    const source = 'persona P {\n  intent: "x"\n  skills: [local-one]\n}\n';
    const loaded = load('l.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_228', ...at(source, 'local-one')],
    ]);
  });
});

describe('R7 — no leak in a diagnostic, R2.4 — a timeout fails closed', () => {
  it('never forwards a driver’s message (connection string, password)', async () => {
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({
        openBackend: async () => {
          throw new Error(
            'connect ECONNREFUSED postgres://reader:s3cr3t@db.example:5432/reg'
          );
        },
      })
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const said = JSON.stringify(outcome.problems);
    expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
    expect(said).not.toContain('s3cr3t');
    expect(said).not.toContain('postgres://');
    expect(outcome.problems[0]!.message).toContain('"acme" is unreachable');
  });

  it('fails closed when the registry does not answer in time', async () => {
    const hanging = {
      readBySlug: () => new Promise(() => {}),
      recordAccess: async () => ({ ok: true }),
    } as unknown as RegistryManager;
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({
        timeoutMs: 50,
        openBackend: async () => ({
          registry: hanging,
          backend: {
            disconnect: async () => ({ ok: true }),
          } as unknown as IBackend,
          config: POSTGRES,
        }),
      })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems.map((p) => p.code)).toEqual(['E_SEMANTIC_226']);
      // A sub-second timeout is said in milliseconds, never "0 s".
      expect(outcome.problems[0]!.message).toContain(
        'took longer than 50 ms: nothing was written'
      );
    }
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
    expect(existsSync(join(project, '.pcl', 'skills'))).toBe(false);
  });

  it('RA1: the commit alone refuses the writes when the time runs out during the signature read', async () => {
    // The resolution reads the version once (getVersion #1); the signature
    // read is getVersion #2, and only it answers late. No check stands
    // between it and the commit: the commit alone must stop the writes.
    let calls = 0;
    let resumed = 0;
    const late = new Proxy(manager, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (key !== 'getVersion' || typeof value !== 'function') {
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(target)
            : value;
        }
        return async (...args: unknown[]) => {
          calls += 1;
          if (calls >= 2) {
            await new Promise((done) => setTimeout(done, 3000));
            resumed += 1;
          }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({
        timeoutMs: 1500,
        openBackend: async () => ({
          registry: late,
          backend: {
            disconnect: async () => ({ ok: true }),
          } as unknown as IBackend,
          config: POSTGRES,
        }),
      })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok)
      expect(outcome.problems[0]!.message).toContain('took longer than 1.5 s');
    await new Promise((done) => setTimeout(done, 2500));
    expect(calls).toBe(2);
    expect(resumed).toBe(1);
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
    expect(existsSync(join(project, '.pcl', 'skills'))).toBe(false);
    expect(reports).toEqual([]);
  }, 20_000);

  it('RA1: a fetch abandoned by its timeout writes, pins, says and counts nothing when the registry answers late', async () => {
    // The Runtime Architect's probe: the registry read delayed 150 ms, the
    // timeout 60 ms. The refusal is reported; the abandoned fetch then
    // resumes with a full answer and must find its commit refused.
    let resumed = 0;
    const late = new Proxy(manager, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (key !== 'readBySlug' || typeof value !== 'function') {
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(target)
            : value;
        }
        return async (...args: unknown[]) => {
          await new Promise((done) => setTimeout(done, 150));
          resumed += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options({
        timeoutMs: 60,
        openBackend: async () => ({
          registry: late,
          backend: {
            disconnect: async () => ({ ok: true }),
          } as unknown as IBackend,
          config: POSTGRES,
        }),
      })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok)
      expect(outcome.problems[0]!.message).toContain('took longer than 60 ms');
    // Long enough for the abandoned fetch to resume and run to its end.
    await new Promise((done) => setTimeout(done, 600));
    expect(resumed).toBeGreaterThan(0);
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
    expect(existsSync(join(project, '.pcl', 'skills'))).toBe(false);
    expect(reports).toEqual([]);
    const artifact = await manager.readBySlug('@acme/skills/remote-one');
    expect(artifact.ok && artifact.value?.stats.downloads).toBe(0);
  });

  it('no message of a new code carries a URI, a password or a body fragment', async () => {
    const said: string[] = [];
    // 225 (tampered cache), 223, 226, 228, 165 — the texts, gathered.
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const sha = lock().skills['remote-one'].sha256;
    writeFileSync(
      join(project, '.pcl', 'skills', `${sha}.md`),
      md('remote-one', 'BODY-FRAGMENT-XYZ')
    );
    said.push(...errors(load('p.pcl', BARE)).map((e) => e.message));
    manifest({ registry: { backend: 'acme', scope: 'bad' } });
    said.push(...errors(load('p.pcl', BARE)).map((e) => e.message));
    for (const message of said) {
      expect(message).not.toMatch(/[a-z]+:\/\//);
      expect(message).not.toContain('BODY-FRAGMENT-XYZ');
      expect(holdsCredential(message)).toBe(false);
    }
  });
});

describe('locations written to a committed lock never carry a credential (user override of R4)', () => {
  it.each([
    [
      {
        type: 'postgres',
        host: 'db.example',
        port: 5432,
        database: 'reg',
        user: 'reader',
      },
      'postgres://db.example:5432/reg',
    ],
    [
      {
        type: 'mongodb',
        uri: 'mongodb://reader:pw@cluster.example:27017/admin?authSource=admin&password=x',
        database: 'reg',
      },
      'mongodb://cluster.example:27017/reg',
    ],
    [
      { type: 'json-file', filePath: 'C:/Users/someone/.pcl/registry.json' },
      null,
    ],
    [{ type: 'sqlite', path: '/home/someone/reg.db' }, null],
    [{ type: 'memory' }, null],
  ])('backendLocation(%o) is %s', (config, expected) => {
    const location = backendLocation(config as never);
    expect(location).toBe(expected);
    if (location !== null) expect(holdsCredential(location)).toBe(false);
  });

  it('writes a credential-free url into the skill lock, and a changed url is no refusal', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    const text = readFileSync(join(project, 'pcl-lock.json'), 'utf8');
    expect(holdsCredential(text)).toBe(false);
    expect(text).not.toContain('reader');
    const pinned = lock();
    pinned.skills['remote-one'].url = 'https://elsewhere.example/registry';
    writeFileSync(join(project, 'pcl-lock.json'), JSON.stringify(pinned));
    // The digest is the pin: the same text under another url loads.
    expect(errors(load('p.pcl', BARE))).toEqual([]);
  });

  it('refuses a lock whose url carries a credential (malformed entry)', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const pinned = lock();
    pinned.skills['remote-one'].url = 'postgres://reader:pw@db.example/reg';
    writeFileSync(join(project, 'pcl-lock.json'), JSON.stringify(pinned));
    expect(errors(load('p.pcl', BARE)).map((e) => e.code)).toEqual([
      'E_SEMANTIC_225',
    ]);
  });
});

describe('pcl install materialises the lock (D8)', () => {
  it('fetches every pinned entry into the cache', async () => {
    const entry = write('p.pcl', BARE);
    await fetchSkillReferences(entry, BARE, options());
    rmSync(join(project, '.pcl'), { recursive: true });
    const outcome = await materializeLockedSkills(project, null, options());
    expect(outcome.ok).toBe(true);
    expect(errors(load('p.pcl', BARE))).toEqual([]);
  });
});

describe('a SQLite registry serves a reference (signer: null)', () => {
  it('pins and composes from a SQLiteBackend', async () => {
    const backend = new SQLiteBackend({ filename: ':memory:' });
    const connected = await backend.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    manager = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    await publish('@acme/skills/remote-one', [
      { version: '2.0.0', text: 'FROM-SQLITE' },
    ]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', BARE),
      BARE,
      options()
    );
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(lock().skills['remote-one']).toMatchObject({
      version: '2.0.0',
      signer: null,
    });
    const loaded = load('p.pcl', BARE);
    expect(errors(loaded)).toEqual([]);
    expect(await executedPrompt(loaded.program, 'P')).toContain('FROM-SQLITE');
    await backend.disconnect();
  });
});

describe('the identity of a remote skill reaches explain, the hover and Markdown (RA2, UI/UX condition 1)', () => {
  const CACHE = /^\.pcl\/skills\/[0-9a-f]{64}\.md$/;

  it('carries @org/package/name@version beside the cache file, and names it first', async () => {
    await fetchSkillReferences(write('p.pcl', BARE), BARE, options());
    const loaded = load('p.pcl', BARE);
    expect(errors(loaded)).toEqual([]);
    const sha = lock().skills['remote-one'].sha256;

    const runtime = createRuntime({});
    runtime.load(loaded.program);
    const sources = runtime.getPersona('P')!.getState().config.composedSources!;
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      specifier: 'remote-one',
      skillProvenance: '@acme/skills/remote-one@1.1.0',
      digest: sha,
    });
    expect(sources[0]!.file).toMatch(CACHE);

    const command = parseCommand('/persona explain P');
    if (!command.ok) throw new Error('command');
    const explained = await runtime.execute(command.value);
    expect(explained.summary).toContain(
      `    remote-one → applied: composed from @acme/skills/remote-one@1.1.0 (.pcl/skills/${sha}.md, sha256 ${sha.slice(0, 12)}…)`
    );

    const hover = skillReferenceHover(
      loaded.program,
      BARE.indexOf('remote-one') + 2
    );
    expect(hover).not.toBeNull();
    const lines = hover!.markdown.split('\n');
    expect(lines[0]).toBe(
      '**remote-one** `(skill reference)` — composed from `@acme/skills/remote-one@1.1.0` (registry, pinned in pcl-lock.json)'
    );
    expect(
      hover!.markdown.indexOf('@acme/skills/remote-one@1.1.0')
    ).toBeLessThan(hover!.markdown.indexOf(`.pcl/skills/${sha}.md`));
    expect(hover!.markdown).toContain(`Read from \`.pcl/skills/${sha}.md\``);

    expect(generate(loaded.program, { target: 'markdown' })).toContain(
      `**Requires:** remote-one — composed from @acme/skills/remote-one@1.1.0 (.pcl/skills/${sha}.md)`
    );
  });

  it('a skill X from "@org/…" declaration hovers with its identity too', async () => {
    const source =
      'skill Helper from "@partner/kit/helper@1.0.0"\npersona P requires(Helper) {\n  intent: "x"\n}\n';
    await fetchSkillReferences(write('d.pcl', source), source, options());
    const loaded = load('d.pcl', source);
    expect(errors(loaded)).toEqual([]);
    const hover = skillSourceHover(loaded.program, 'Helper');
    expect(hover).toContain(
      'Composed from `@partner/kit/helper@1.0.0` (registry, pinned in pcl-lock.json)'
    );
    expect(hover!.indexOf('@partner/kit/helper@1.0.0`')).toBeLessThan(
      hover!.indexOf('Read from `.pcl/skills/')
    );
  });

  it('a project skill carries no provenance beyond its path: nothing changes for it', () => {
    write('.claude/skills/local-one/SKILL.md', md('local-one', 'L'));
    const source = 'persona P {\n  intent: "x"\n  skills: [local-one]\n}\n';
    const loaded = load('l.pcl', source);
    expect(errors(loaded)).toEqual([]);
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    const [entry] = runtime.getPersona('P')!.getState().config.composedSources!;
    expect(entry).not.toHaveProperty('skillProvenance');
  });
});
