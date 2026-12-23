/**
 * ADR-081 R4 — `pcl-lock.json` read and written one way, on a real disk.
 *
 * - an unreadable lock, or a malformed `skills` entry, is a refusal — never
 *   "no lock";
 * - a write is a read-modify-write under an exclusive `pcl-lock.json.lock`,
 *   through a temporary file of unique name: concurrent writers lose nothing;
 * - `skillSources` and the lock's `skills` section are validated whole.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  LockFileError,
  parseLockText,
  readLockFileSync,
  updateLockFile,
} from '../../src/build/lock-file';
import {
  credentialFreeUrl,
  holdsCredential,
  parseRemoteSkillSpecifier,
  readSkillLockSection,
  readSkillSourcesConfig,
} from '../../src/build/skill-sources';
import { validatePackage } from '../../src/build/package-format';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-adr081-lock-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ENTRY = {
  source: 'registry:@acme/skills/x@1.0.0',
  version: '1.0.0',
  sha256: 'a'.repeat(64),
  signer: null,
  url: null,
};

describe('reading the lock', () => {
  it('reads no lock as null, and a valid one as itself', () => {
    expect(readLockFileSync(root)).toEqual({ ok: true, lock: null });
    writeFileSync(
      join(root, 'pcl-lock.json'),
      JSON.stringify({ version: '1.0.0', skills: { x: ENTRY } })
    );
    const read = readLockFileSync(root);
    expect(read.ok && read.lock?.skills?.x).toEqual(ENTRY);
  });

  it('refuses text that is not JSON — never "no lock"', () => {
    expect(parseLockText('{ broken')).toEqual({
      ok: false,
      message: expect.stringContaining('is not valid JSON'),
    });
    expect(parseLockText('[]').ok).toBe(false);
  });

  it.each([
    [
      'a source that is a URL',
      { ...ENTRY, source: 'https://evil.example/x.md' },
      'registry:@org/package/name@<exact version>',
    ],
    [
      'a source naming another skill',
      { ...ENTRY, source: 'registry:@acme/skills/y@1.0.0' },
      'not what the key names',
    ],
    [
      'a version other than the source’s',
      { ...ENTRY, version: '2.0.0' },
      'not the version',
    ],
    ['a digest that is not SHA-256', { ...ENTRY, sha256: 'xyz' }, 'SHA-256'],
    [
      'a signer with control characters',
      { ...ENTRY, signer: 'a\u001b[2Jb' },
      'signer',
    ],
    [
      'a url with credentials',
      { ...ENTRY, url: 'https://u:p@h.example/r' },
      'url',
    ],
    [
      'a url with a query',
      { ...ENTRY, url: 'https://h.example/r?token=1' },
      'url',
    ],
    ['an unknown key', { ...ENTRY, extra: 1 }, 'unknown key'],
  ])('refuses %s in a skills entry', (_what, entry, words) => {
    const read = readSkillLockSection({ x: entry });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toContain(words);
  });

  it('refuses a key that is neither a name nor an explicit reference, or a range', () => {
    expect(readSkillLockSection({ 'Not A Name': ENTRY }).ok).toBe(false);
    expect(
      readSkillLockSection({ '@acme/skills/x@^1.0.0': { ...ENTRY } }).ok
    ).toBe(false);
  });

  it('accepts an explicit key whose version is the source’s', () => {
    expect(readSkillLockSection({ '@acme/skills/x@1.0.0': ENTRY }).ok).toBe(
      true
    );
    expect(readSkillLockSection({ '@acme/skills/x': ENTRY }).ok).toBe(true);
  });
});

describe('writing the lock (R4.7)', () => {
  it('keeps every section another writer owns', async () => {
    writeFileSync(
      join(root, 'pcl-lock.json'),
      JSON.stringify({
        version: '1.0.0',
        dependencies: { a: { version: '1.0.0' } },
        skills: { x: ENTRY },
      })
    );
    await updateLockFile(root, (current) => ({
      ...current!,
      devDependencies: {},
    }));
    const written = JSON.parse(
      readFileSync(join(root, 'pcl-lock.json'), 'utf8')
    );
    expect(written.skills).toEqual({ x: ENTRY });
    expect(written.dependencies).toEqual({ a: { version: '1.0.0' } });
  });

  it('loses no update when many writers run at once, and leaves no temporary file', async () => {
    writeFileSync(
      join(root, 'pcl-lock.json'),
      JSON.stringify({ version: '1.0.0' })
    );
    const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
    await Promise.all(
      keys.map((key) =>
        updateLockFile(root, (current) => ({
          ...current!,
          skills: {
            ...current!.skills,
            [key]: { ...ENTRY, source: `registry:@acme/skills/${key}@1.0.0` },
          },
        }))
      )
    );
    const written = JSON.parse(
      readFileSync(join(root, 'pcl-lock.json'), 'utf8')
    );
    expect(Object.keys(written.skills).sort()).toEqual([...keys].sort());
    expect(readdirSync(root).sort()).toEqual(['pcl-lock.json']);
  });

  it('refuses to write over an unreadable lock, and leaves it as it was', async () => {
    writeFileSync(join(root, 'pcl-lock.json'), '{ broken');
    await expect(
      updateLockFile(root, () => ({ version: '1.0.0' }) as never)
    ).rejects.toThrow(LockFileError);
    expect(readFileSync(join(root, 'pcl-lock.json'), 'utf8')).toBe('{ broken');
    expect(existsSync(join(root, 'pcl-lock.json.lock'))).toBe(false);
  });

  it('waits for, then refuses past, a lock another writer holds — writing nothing', async () => {
    writeFileSync(join(root, 'pcl-lock.json.lock'), '999\n');
    await expect(
      updateLockFile(root, () => ({ version: '1.0.0' }) as never, {
        waitMs: 60,
      })
    ).rejects.toThrow(/being written by another pcl command/);
    expect(existsSync(join(root, 'pcl-lock.json'))).toBe(false);
  });

  it('writes nothing when the update returns null', async () => {
    await updateLockFile(root, () => null);
    expect(readdirSync(root)).toEqual([]);
  });
});

describe('pcl.json skillSources (D7)', () => {
  it('reads absent as no remote step, and a valid one with the scope’s org implied', () => {
    expect(readSkillSourcesConfig(undefined)).toEqual({
      ok: true,
      registry: null,
    });
    expect(readSkillSourcesConfig({})).toEqual({ ok: true, registry: null });
    const read = readSkillSourcesConfig({
      registry: { backend: 'acme', scope: '@acme/skills', orgs: ['@partner'] },
    });
    expect(read.ok && read.registry && [...read.registry.orgs].sort()).toEqual([
      'acme',
      'partner',
    ]);
  });

  it.each([
    [{ registery: {} }, 'unknown key'],
    [
      { registry: { backend: 'acme', scope: '@acme/skills', host: 'x' } },
      'unknown key',
    ],
    [{ registry: { backend: '../x', scope: '@acme/skills' } }, 'backend'],
    [{ registry: { backend: 'acme', scope: 'acme/skills' } }, 'scope'],
    [{ registry: { backend: 'acme', scope: '@acme/skills/extra' } }, 'scope'],
    [
      { registry: { backend: 'acme', scope: '@acme/skills', orgs: ['acme'] } },
      'not an organisation',
    ],
    [
      {
        registry: {
          backend: 'acme',
          scope: '@acme/skills',
          orgs: ['@a', '@a'],
        },
      },
      'twice',
    ],
    [
      {
        registry: {
          backend: 'acme',
          scope: '@acme/skills',
          orgs: Array.from({ length: 65 }, (_, i) => `@o${i}`),
        },
      },
      'at most 64',
    ],
    ['registry', 'must be an object'],
  ])('refuses %o', (raw, words) => {
    const read = readSkillSourcesConfig(raw);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toContain(words);
  });

  it('is refused by pcl.json validation too (pcl build, pcl install)', () => {
    const result = validatePackage({
      name: 'p',
      version: '1.0.0',
      skillSources: { nope: 1 },
    } as never);
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toContain('skillSources');
  });
});

describe('locations and explicit references', () => {
  it('reduces a URL to scheme, host, port and path — credentials, query, fragment gone', () => {
    expect(
      credentialFreeUrl('postgres://u:p@db.example:5432/reg?sslmode=require#x')
    ).toBe('postgres://db.example:5432/reg');
    expect(credentialFreeUrl('file:///etc/passwd')).toBeNull();
    expect(credentialFreeUrl('not a url')).toBeNull();
  });

  it('recognises what looks like a credential', () => {
    for (const text of [
      'https://u:p@h/x',
      'a?token=x',
      'password=hunter2',
      'Bearer abc.def',
      'x;apikey=1',
    ]) {
      expect(holdsCredential(text), text).toBe(true);
    }
    expect(holdsCredential('postgres://db.example:5432/reg')).toBe(false);
  });

  it('splits @org/package/name[@version]', () => {
    expect(parseRemoteSkillSpecifier('@acme/skills/x@1.2.0')).toEqual({
      org: 'acme',
      package: 'skills',
      name: 'x',
      version: '1.2.0',
      slug: '@acme/skills/x',
    });
    expect(parseRemoteSkillSpecifier('@acme/skills/X')).toBeNull();
    expect(parseRemoteSkillSpecifier('@acme/skills')).toBeNull();
  });
});
