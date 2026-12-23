/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-081, reinforced signatures — the opt-in policy of
 * `skillSources.registry.signers`: a signature that authenticates origin,
 * bound to its version, kept beside the cache, re-verified at every load
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry is a real `RegistryManager` over a memory backend; the keys
 * are real Ed25519 keys written into the project, read by the loader through
 * the same `publicKeyFromPem` a run uses. Every refusal asserts its exact
 * code, and the span where the reference is written.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KeyObject } from 'node:crypto';

import type * as AST from '../../src/ast';
import { readSkillSourcesConfig } from '../../src/build/skill-sources';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { loadProgramFile } from '../../src/loader/program-loader';
import {
  fetchSkillReferences,
  materializeLockedSkills,
  type SkillFetchOptions,
} from '../../src/loader/skill-remote';
import { canonicalSkillDigest } from '../../src/loader/skill-source';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { exportRegistry, importRegistry } from '../../src/registry/transfer';
import { ArtifactType, type IBackend } from '../../src/registry/interfaces';
import { RegistryManager } from '../../src/registry/manager';
import { createRuntime } from '../../src/runtime';
import {
  buildDeclarationManifest,
  generateSigningKey,
  signManifest,
  type DetachedSignature,
} from '../../src/security/signature';

const md = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: Remote ${name}\n---\n\n${text}\n`;

let project: string;
let manager: RegistryManager;
let backend: MemoryBackend;
let reports: string[];
let release: { publicKey: KeyObject; privateKey: KeyObject };
let intruder: { publicKey: KeyObject; privateKey: KeyObject };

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
    openBackend: async () => ({
      registry: manager,
      backend: {
        disconnect: async () => ({ ok: true, value: undefined }),
      } as unknown as IBackend,
      config: POSTGRES,
    }),
    ...extra,
  };
}

const offline: SkillFetchOptions['openBackend'] = async () => {
  throw new Error('the network was touched');
};

/** The signature `signer` makes over `name@version` with the text `text`. */
function signatureOf(
  name: string,
  version: string,
  text: string,
  key: KeyObject = release.privateKey,
  signer = 'acme-release'
): DetachedSignature {
  const slug = `@acme/skills/${name}`;
  const manifest = {
    ...buildDeclarationManifest({ entity: 'team', name: slug, own: {} }),
    components: [
      {
        kind: 'own' as const,
        name: `${slug}@${version}`,
        digest: canonicalSkillDigest(md(name, text)),
      },
    ],
  };
  return signManifest(manifest, signer, { ed25519: key });
}

/**
 * Publishes `name` at each version, the artefact carrying the signature
 * given for that version when it is published (null: unsigned).
 */
async function publish(
  name: string,
  versions: readonly {
    version: string;
    text: string;
    signature?: DetachedSignature | null;
  }[]
): Promise<string> {
  const [first, ...rest] = versions;
  const created = await manager.create({
    type: ArtifactType.SKILL,
    metadata: {
      name: `@acme/skills/${name}`,
      version: first!.version,
      tags: [],
    },
    source: md(name, first!.text),
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
    ...(first!.signature ? { signature: first!.signature } : {}),
  });
  if (!created.ok) throw new Error(created.error.message);
  const id = created.value.id;
  const published = await manager.publish(id, first!.version);
  if (!published.ok) throw new Error(published.error.message);
  for (const next of rest) {
    const updated = await manager.update(id, {
      metadata: { version: next.version } as never,
      source: md(name, next.text),
      ...(next.signature ? { signature: next.signature } : {}),
    });
    if (!updated.ok) throw new Error(updated.error.message);
    const again = await manager.publish(id, next.version);
    if (!again.ok) throw new Error(again.error.message);
  }
  return id;
}

function pem(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function manifest(registry: Record<string, unknown>): void {
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '0.0.1', skillSources: { registry } })
  );
}

const POLICY = {
  backend: 'acme',
  scope: '@acme/skills',
  orgs: ['@acme', '@partner'],
  signers: { '@acme': ['acme-release=keys/acme-release.ed25519.pub'] },
};
const NO_POLICY = {
  backend: 'acme',
  scope: '@acme/skills',
  orgs: ['@acme', '@partner'],
};

const SOURCE = (name: string) =>
  `persona P {\n  intent: "x"\n  skills: [${name}]\n}\n`;
const load = (name: string, text: string) =>
  loadProgramFile(write(name, text), text);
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
const sigFile = (sha: string) => join(project, '.pcl', 'skills', `${sha}.sig`);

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

beforeEach(async () => {
  project = mkdtempSync(join(tmpdir(), 'pcl-adr081-signers-'));
  release = generateSigningKey('ed25519');
  intruder = generateSigningKey('ed25519');
  write('keys/acme-release.ed25519.pub', pem(release.publicKey));
  manifest(POLICY);
  reports = [];
  backend = new MemoryBackend();
  await backend.connect();
  manager = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

// ─────────────────────────────────────────────────────────────────────────────

describe('skillSources.registry.signers is read whole, never partially used (E_SEMANTIC_228)', () => {
  const read = (signers: unknown) =>
    readSkillSourcesConfig({ registry: { ...NO_POLICY, signers } });

  it('reads <label>=<key file> per accepted organisation', () => {
    const reading = read({
      '@acme': ['acme-release=keys/a.pub', 'acme-release=keys/a.ml-dsa-65.pub'],
    });
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect([...reading.registry!.signers]).toEqual([
        [
          'acme',
          [
            { label: 'acme-release', path: 'keys/a.pub' },
            { label: 'acme-release', path: 'keys/a.ml-dsa-65.pub' },
          ],
        ],
      ]);
    }
    const none = readSkillSourcesConfig({ registry: NO_POLICY });
    expect(none.ok && none.registry!.signers.size).toBe(0);
  });

  it.each([
    [{ '@other': ['x=keys/a.pub'] }, 'neither scope nor orgs accepts'],
    [{ acme: ['x=keys/a.pub'] }, 'is not an organisation'],
    [{ '@acme': [] }, 'must list 1 to 16 keys'],
    [{ '@acme': 'x=keys/a.pub' }, 'must list 1 to 16 keys'],
    [{ '@acme': ['keys/a.pub'] }, '<signer label>=<public key file>'],
    [{ '@acme': ['x=../outside.pub'] }, '<signer label>=<public key file>'],
    [{ '@acme': ['x=/etc/key.pub'] }, '<signer label>=<public key file>'],
    [{ '@acme': ['x=keys\\a.pub'] }, '<signer label>=<public key file>'],
    [{ '@acme': ['bad label=keys/a.pub'] }, '<signer label>=<public key file>'],
    [{ '@acme': ['x=keys/a.pub', 'x=keys/a.pub'] }, 'twice'],
    [['@acme'], 'must be an object'],
  ])('refuses %j', (signers, said) => {
    const reading = read(signers);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.message).toContain(said);
  });

  it('refuses at load a key file that is missing, private or no key — for every remote name', async () => {
    await publish('one', [
      {
        version: '1.0.0',
        text: 'ONE',
        signature: signatureOf('one', '1.0.0', 'ONE'),
      },
    ]);
    expect(
      (
        await fetchSkillReferences(
          write('p.pcl', SOURCE('one')),
          SOURCE('one'),
          options()
        )
      ).ok
    ).toBe(true);
    for (const [content, said] of [
      [null, 'does not exist'],
      [
        release.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        'holds a private key',
      ],
      ['not a key', 'is not a public key'],
    ] as const) {
      if (content === null)
        rmSync(join(project, 'keys', 'acme-release.ed25519.pub'));
      else write('keys/acme-release.ed25519.pub', content);
      const loaded = load('p.pcl', SOURCE('one'));
      expect(coded(errors(loaded))).toEqual([
        ['E_SEMANTIC_228', ...at(SOURCE('one'), 'one')],
      ]);
      expect(errors(loaded)[0]!.message).toContain(said);
    }
  });
});

describe('fetch: for a listed organisation a signature is required and must verify (E_SEMANTIC_230)', () => {
  it('refuses an unsigned skill, writing nothing', async () => {
    await publish('bare', [{ version: '1.0.0', text: 'BARE' }]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', SOURCE('bare')),
      SOURCE('bare'),
      options()
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.problems.map((p) => [p.code, p.reference])).toEqual([
        ['E_SEMANTIC_230', 'bare'],
      ]);
      expect(outcome.problems[0]!.message).toContain(
        'is served without a signature, and skillSources.registry.signers requires one for @acme'
      );
    }
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
    expect(existsSync(join(project, '.pcl', 'skills'))).toBe(false);
    expect(reports).toEqual([]);
  });

  it('pins a signed skill whose signature verifies, keeps the signature beside the cache, and composes it', async () => {
    await publish('signed', [
      {
        version: '1.0.0',
        text: 'SIGNED-TEXT',
        signature: signatureOf('signed', '1.0.0', 'SIGNED-TEXT'),
      },
    ]);
    const source = SOURCE('signed');
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    const pin = lock().skills.signed;
    expect(pin).toMatchObject({ version: '1.0.0', signer: 'acme-release' });
    expect(reports).toEqual([
      `fetched @acme/skills/signed@1.0.0 (sha256 ${pin.sha256.slice(0, 12)}…) — pinned in pcl-lock.json, signed by acme-release (verified against skillSources.registry.signers)`,
    ]);
    const kept = JSON.parse(readFileSync(sigFile(pin.sha256), 'utf8'));
    expect(Object.keys(kept)).toEqual(['@acme/skills/signed@1.0.0']);
    const loaded = load('p.pcl', source);
    expect(errors(loaded)).toEqual([]);
    expect(await executedPrompt(loaded.program, 'P')).toContain('SIGNED-TEXT');
  });

  it('refuses a signature by a key the policy does not trust for that organisation', async () => {
    await publish('forged', [
      {
        version: '1.0.0',
        text: 'FORGED',
        signature: signatureOf(
          'forged',
          '1.0.0',
          'FORGED',
          intruder.privateKey
        ),
      },
    ]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', SOURCE('forged')),
      SOURCE('forged'),
      options()
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_230',
    ]);
    if (!outcome.ok)
      expect(outcome.problems[0]!.message).toContain(
        "does not verify against @acme's keys"
      );
    expect(existsSync(join(project, 'pcl-lock.json'))).toBe(false);
  });

  it('refuses a signature by a label the policy does not name, even with a valid key', async () => {
    await publish('relabelled', [
      {
        version: '1.0.0',
        text: 'R',
        signature: signatureOf(
          'relabelled',
          '1.0.0',
          'R',
          release.privateKey,
          'someone-else'
        ),
      },
    ]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', SOURCE('relabelled')),
      SOURCE('relabelled'),
      options()
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_230',
    ]);
  });

  it('refuses a signature that covers another version of the same text', async () => {
    await publish('wrong-version', [
      {
        version: '1.0.0',
        text: 'W',
        signature: signatureOf('wrong-version', '0.9.0', 'W'),
      },
    ]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', SOURCE('wrong-version')),
      SOURCE('wrong-version'),
      options()
    );
    expect(!outcome.ok && outcome.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_230',
    ]);
    if (!outcome.ok)
      expect(outcome.problems[0]!.message).toContain(
        'does not cover this text at this version'
      );
  });

  it('an organisation the policy does not list keeps trust on first use', async () => {
    manifest({
      ...POLICY,
      signers: { '@partner': ['acme-release=keys/acme-release.ed25519.pub'] },
    });
    await publish('bare', [{ version: '1.0.0', text: 'BARE' }]);
    const outcome = await fetchSkillReferences(
      write('p.pcl', SOURCE('bare')),
      SOURCE('bare'),
      options()
    );
    expect(outcome.ok).toBe(true);
    expect(lock().skills.bare.signer).toBeNull();
    expect(errors(load('p.pcl', SOURCE('bare')))).toEqual([]);
  });
});

describe('a signature is the version’s, never only the head’s', () => {
  it('fetches an older pinned version with the signature frozen with it, after the head moved on', async () => {
    const id = await publish('moving', [
      {
        version: '1.0.0',
        text: 'OLD',
        signature: signatureOf('moving', '1.0.0', 'OLD'),
      },
      {
        version: '2.0.0',
        text: 'NEW',
        signature: signatureOf('moving', '2.0.0', 'NEW'),
      },
    ]);
    const recorded = await manager.getVersion(id, '1.0.0');
    expect(
      recorded.ok && recorded.value?.signature?.manifest.components[0]!.name
    ).toBe('@acme/skills/moving@1.0.0');
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@acme/skills/moving@1.0.0"]\n}\n';
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(lock().skills['@acme/skills/moving@1.0.0']).toMatchObject({
      version: '1.0.0',
      signer: 'acme-release',
    });
    // The cache wiped (a fresh clone): `pcl install` fetches 1.0.0 and its own signature again.
    rmSync(join(project, '.pcl'), { recursive: true });
    expect((await materializeLockedSkills(project, null, options())).ok).toBe(
      true
    );
    const loaded = load('p.pcl', source);
    expect(errors(loaded)).toEqual([]);
    expect(await executedPrompt(loaded.program, 'P')).toContain('OLD');
  });

  it('keeps a version’s signature across an export and an import of the registry', async () => {
    const id = await publish('carried', [
      {
        version: '1.0.0',
        text: 'C',
        signature: signatureOf('carried', '1.0.0', 'C'),
      },
    ]);
    const exported = await exportRegistry(backend, { includeVersions: true });
    expect(exported.ok).toBe(true);
    const target = new MemoryBackend();
    await target.connect();
    const imported = await importRegistry(
      target,
      exported.ok ? exported.value : ''
    );
    expect(imported.ok).toBe(true);
    const versions = await target.listVersions(id);
    expect(versions.ok && versions.value[0]?.signature?.signer).toBe(
      'acme-release'
    );
  });
});

describe('re-verified at every load, from the cached signature — never from the lock (E_SEMANTIC_230)', () => {
  let source: string;
  let sha: string;

  beforeEach(async () => {
    await publish('kept', [
      {
        version: '1.0.0',
        text: 'KEPT',
        signature: signatureOf('kept', '1.0.0', 'KEPT'),
      },
    ]);
    source = SOURCE('kept');
    expect(
      (await fetchSkillReferences(write('p.pcl', source), source, options())).ok
    ).toBe(true);
    sha = lock().skills.kept.sha256;
    expect(errors(load('p.pcl', source))).toEqual([]);
  });

  it('refuses a pinned skill whose cached signature was deleted', () => {
    rmSync(sigFile(sha));
    const loaded = load('p.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
    expect(errors(loaded)[0]!.message).toContain('none is cached');
  });

  it('refuses a cached signature whose bytes were altered', () => {
    const kept = JSON.parse(readFileSync(sigFile(sha), 'utf8'));
    const entry = kept['@acme/skills/kept@1.0.0'];
    entry.signatures.ed25519 = Buffer.alloc(64, 7).toString('base64');
    writeFileSync(sigFile(sha), JSON.stringify(kept));
    const loaded = load('p.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
    expect(errors(loaded)[0]!.message).toContain('does not verify');
  });

  it('refuses a cached signature replaced by one of another key, even with the lock untouched', () => {
    writeFileSync(
      sigFile(sha),
      JSON.stringify({
        '@acme/skills/kept@1.0.0': signatureOf(
          'kept',
          '1.0.0',
          'KEPT',
          intruder.privateKey
        ),
      })
    );
    expect(coded(errors(load('p.pcl', source)))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
  });

  it('refuses an unreadable signature file', () => {
    writeFileSync(sigFile(sha), '{ not json');
    const loaded = load('p.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
    expect(errors(loaded)[0]!.message).toContain('is not JSON');
  });

  it('refuses when the trusted key changes: the policy, not the lock, decides', () => {
    write('keys/acme-release.ed25519.pub', pem(intruder.publicKey));
    expect(coded(errors(load('p.pcl', source)))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
  });

  it('refuses a lock whose signer was hand-edited: the signer is derived, never believed', () => {
    const pinned = lock();
    pinned.skills.kept.signer = 'mallory';
    writeFileSync(join(project, 'pcl-lock.json'), JSON.stringify(pinned));
    const loaded = load('p.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'kept')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'records @acme/skills/kept@1.0.0 as signed by mallory'
    );
  });

  it('a pinned, cached, verified skill loads offline: the check reads no network', async () => {
    expect(
      await fetchSkillReferences(
        write('p.pcl', source),
        source,
        options({ openBackend: offline })
      )
    ).toEqual({ ok: true, fetched: [] });
    expect(errors(load('p.pcl', source))).toEqual([]);
  });

  it('hands hot reload the cached signature and the key files to watch', () => {
    const loaded = load('p.pcl', source);
    const watched = loaded.files
      .flatMap((file) => file.skillFiles)
      .map((path) => path.replace(/\\/g, '/'));
    const tail = (path: string) =>
      watched.some((entry) => entry.endsWith(path));
    expect(tail(`.pcl/skills/${sha}.sig`)).toBe(true);
    expect(tail('keys/acme-release.ed25519.pub')).toBe(true);
    expect(tail(`.pcl/skills/${sha}.md`)).toBe(true);
  });

  it('a deleted signature is fetched again by the next command, not left to the loader', async () => {
    rmSync(sigFile(sha));
    const outcome = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(outcome.ok).toBe(true);
    expect(existsSync(sigFile(sha))).toBe(true);
    expect(errors(load('p.pcl', source))).toEqual([]);
  });
});

describe('a policy added after the pin', () => {
  it('refuses the old pin at load, then the next command records the signer the policy derives', async () => {
    manifest(NO_POLICY);
    await publish('later', [
      {
        version: '1.0.0',
        text: 'L',
        signature: signatureOf('later', '1.0.0', 'L'),
      },
    ]);
    const source = SOURCE('later');
    expect(
      (await fetchSkillReferences(write('p.pcl', source), source, options())).ok
    ).toBe(true);
    expect(lock().skills.later.signer).toBeNull();

    manifest(POLICY);
    const refused = load('p.pcl', source);
    expect(coded(errors(refused))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'later')],
    ]);

    // --locked refuses to change the pin's signer.
    const locked = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options({ locked: true })
    );
    expect(!locked.ok && locked.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_226',
    ]);
    expect(lock().skills.later.signer).toBeNull();

    const kinds: string[] = [];
    const again = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options({ report: (line, kind) => kinds.push(kind) })
    );
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(lock().skills.later.signer).toBe('acme-release');
    expect(kinds).toEqual(['trust']);
    expect(errors(load('p.pcl', source))).toEqual([]);
  });

  it('refuses at load an unsigned pin of an organisation the policy now lists', async () => {
    manifest(NO_POLICY);
    await publish('unsigned', [{ version: '1.0.0', text: 'U' }]);
    const source = SOURCE('unsigned');
    expect(
      (await fetchSkillReferences(write('p.pcl', source), source, options())).ok
    ).toBe(true);
    manifest(POLICY);
    expect(coded(errors(load('p.pcl', source)))).toEqual([
      ['E_SEMANTIC_230', ...at(source, 'unsigned')],
    ]);
    const again = await fetchSkillReferences(
      write('p.pcl', source),
      source,
      options()
    );
    expect(!again.ok && again.problems.map((p) => p.code)).toEqual([
      'E_SEMANTIC_230',
    ]);
  });
});

describe('a SQLite or PostgreSQL backend refuses a version signature it cannot store', () => {
  it('refuses rather than drops (ADR-012 D6)', async () => {
    const { SQLiteBackend } =
      await import('../../src/registry/backends/sqlite');
    const sqlite = new SQLiteBackend({ filename: ':memory:' });
    const created = await sqlite.createVersion({
      artifactId: 'any',
      version: '1.0.0',
      source: 'x',
      published: true,
      signature: signatureOf('x', '1.0.0', 'x'),
    });
    expect(!created.ok && created.error.code).toBe('NOT_IMPLEMENTED');
    const { PostgreSQLBackend } =
      await import('../../src/registry/backends/postgresql');
    const postgres = new PostgreSQLBackend({
      host: 'localhost',
      port: 5432,
      database: 'r',
      user: 'u',
    } as never);
    const refused = await postgres.createVersion({
      artifactId: 'any',
      version: '1.0.0',
      source: 'x',
      published: true,
      signature: signatureOf('x', '1.0.0', 'x'),
    });
    expect(!refused.ok && refused.error.code).toBe('NOT_IMPLEMENTED');
  });
});
