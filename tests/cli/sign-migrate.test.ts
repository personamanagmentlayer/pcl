/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl sign --migrate`: AST version 1 signatures under version 2 (ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-040 raised `AST_DIGEST_VERSION` to 2 because an edited interface could
 * change a signed persona while its signature still verified. Every version 1
 * signature therefore fails — as "re-sign", never as tampering, and never
 * accepted. The user asked for both: keep the break, and a path out of it.
 *
 * `fixtures/signature-v1/` is a real version 1 artefact: `personas.pcl.sig`
 * was written by `signCommand` at commit cf5b349 (AST version 1), hybrid, from
 * a worktree of that commit on 2026-12-07. Only the public keys are kept —
 * a private key does not belong in a repository — so the migrations below sign
 * their own version 1 signatures with fresh keys, by the rule cf5b349 used;
 * the first test proves that rule reproduces the fixture's manifests exactly.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  keygenCommand,
  signCommand,
  verifyCommand,
  SIGN_EXIT,
} from '../../src/cli/commands/sign';
import {
  algorithmAvailable,
  signManifest,
  type DetachedSignature,
  type SignatureAlgorithm,
} from '../../src/security/signature';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures/signature-v1'
);

let workspace: string;
let file: string;
let output: string[];

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-migrate-'));
  file = join(workspace, 'personas.pcl');
  copyFileSync(join(FIXTURE, 'personas.pcl'), file);
  output = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    output.push(String(line));
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    output.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});

/** The last JSON report a command printed. */
function lastReport(): Record<string, unknown> {
  return JSON.parse(output[output.length - 1]!) as Record<string, unknown>;
}

function keyPair(prefix: string): {
  readonly private: Partial<Record<SignatureAlgorithm, string>>;
  readonly public: Partial<Record<SignatureAlgorithm, string>>;
} {
  expect(keygenCommand(join(workspace, prefix), { json: true })).toBe(
    SIGN_EXIT.OK
  );
  const path = (algorithm: string, ext: string) =>
    join(workspace, `${prefix}.${algorithm}.${ext}`);
  return {
    private: {
      ed25519: path('ed25519', 'key'),
      ...(HAS_ML_DSA ? { 'ml-dsa-65': path('ml-dsa-65', 'key') } : {}),
    },
    public: {
      ed25519: path('ed25519', 'pub'),
      ...(HAS_ML_DSA ? { 'ml-dsa-65': path('ml-dsa-65', 'pub') } : {}),
    },
  };
}

/**
 * A version 1 signature of `file`, as cf5b349 wrote it: the same manifest
 * without the `capability` components it did not have, astVersion "1", signed
 * by the same keys. Produced by signing with today's command, then rewriting.
 */
function signAsVersion1(
  keys: Partial<Record<SignatureAlgorithm, string>>,
  signer = 'release'
): Record<string, DetachedSignature> {
  expect(signCommand(file, { keys, signer, json: true })).toBe(SIGN_EXIT.OK);
  const current = JSON.parse(readFileSync(`${file}.sig`, 'utf8')) as Record<
    string,
    DetachedSignature
  >;
  const privateKeys = Object.fromEntries(
    Object.entries(keys).map(([algorithm, path]) => [
      algorithm,
      createPrivateKey(readFileSync(path, 'utf8')),
    ])
  );
  const v1 = Object.fromEntries(
    Object.entries(current).map(([name, signature]) => [
      name,
      signManifest(
        {
          ...signature.manifest,
          astVersion: '1',
          components: signature.manifest.components.filter(
            (component) => component.kind !== 'capability'
          ),
        },
        signer,
        privateKeys
      ),
    ])
  );
  writeFileSync(`${file}.sig`, `${JSON.stringify(v1, null, 2)}\n`);
  return v1;
}

describe('a version 1 signature under version 2', () => {
  it('is the artefact cf5b349 wrote: the rule above reproduces its manifests', () => {
    const fixture = JSON.parse(
      readFileSync(join(FIXTURE, 'personas.pcl.sig'), 'utf8')
    ) as Record<string, DetachedSignature>;
    const crafted = signAsVersion1(keyPair('k').private);

    expect(Object.keys(crafted).sort()).toEqual(Object.keys(fixture).sort());
    for (const name of Object.keys(fixture)) {
      expect(crafted[name]!.manifest).toEqual(fixture[name]!.manifest);
      expect(fixture[name]!.manifest.astVersion).toBe('1');
    }
  });

  it.runIf(HAS_ML_DSA)(
    'fails verification as "re-sign", naming both versions and the exact command — not as tampering',
    () => {
      copyFileSync(join(FIXTURE, 'personas.pcl.sig'), `${file}.sig`);

      expect(
        verifyCommand(file, {
          keys: {
            ed25519: join(FIXTURE, 'release.ed25519.pub'),
            'ml-dsa-65': join(FIXTURE, 'release.ml-dsa-65.pub'),
          },
          signer: 'release',
          json: true,
        })
      ).toBe(SIGN_EXIT.FAILED);

      const personas = lastReport().personas as Record<
        string,
        { ok: boolean; reasons: string[] }
      >;
      expect(Object.keys(personas).sort()).toEqual(['Auditor', 'Base']);
      for (const verdict of Object.values(personas)) {
        expect(verdict.ok).toBe(false);
        // One reason: a version mismatch, and nothing that reads as an edit.
        expect(verdict.reasons).toHaveLength(1);
        expect(verdict.reasons[0]).toContain(
          'signed against AST version 1, this runtime reads 2 — not tampering'
        );
        expect(verdict.reasons[0]).toContain(
          `\`pcl sign ${file} --migrate --signer release --key-ed25519 <ed25519 private key> --key-ml-dsa-65 <ml-dsa-65 private key>\``
        );
        expect(verdict.reasons[0]).not.toContain('changed since it was signed');
      }
    }
  );
});

describe('pcl sign --migrate', () => {
  it('re-signs version 1 as version 2 with the same keys, and the result verifies', () => {
    const keys = keyPair('k');
    signAsVersion1(keys.private);

    expect(
      signCommand(file, {
        keys: keys.private,
        signer: 'release',
        migrate: true,
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
    const report = lastReport();
    expect(report.ok).toBe(true);
    expect(report.out).toBe(`${file}.sig`);
    expect(report.personas).toMatchObject({
      Auditor: { status: 'migrated', from: '1', to: '2', newlyCovered: [] },
      Base: { status: 'migrated', from: '1', to: '2', newlyCovered: [] },
    });

    const migrated = JSON.parse(readFileSync(`${file}.sig`, 'utf8')) as Record<
      string,
      DetachedSignature
    >;
    expect(migrated.Auditor!.manifest.astVersion).toBe('2');
    expect(migrated.Auditor!.signer).toBe('release');

    expect(
      verifyCommand(file, { keys: keys.public, signer: 'release', json: true })
    ).toBe(SIGN_EXIT.OK);
  });

  it('lists the capabilities version 2 signs for the first time (newlyCovered)', () => {
    writeFileSync(
      file,
      `interface Searchable {
  fn search(q: String) -> { hits: Array<String> }
}
persona Librarian implements Searchable { intent: "lend books" }
`
    );
    // A project, so `pcl sign`'s check finds capabilities/Searchable/search.ts:
    // its root holds a pcl.json (ADR-066 R3 — a .pcl/ folder alone is not one).
    writeFileSync(
      join(workspace, 'pcl.json'),
      '{"name":"w","version":"0.0.1"}'
    );
    mkdirSync(join(workspace, '.pcl'));
    mkdirSync(join(workspace, 'capabilities/Searchable'), { recursive: true });
    writeFileSync(
      join(workspace, 'capabilities/Searchable/search.ts'),
      'export default async () => ({ hits: [] });\n'
    );
    const keys = keyPair('k');
    signAsVersion1(keys.private);

    expect(
      signCommand(file, {
        keys: keys.private,
        signer: 'release',
        migrate: true,
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
    expect(lastReport().personas).toMatchObject({
      Librarian: {
        status: 'migrated',
        newlyCovered: [{ kind: 'capability', name: 'Searchable::search' }],
      },
    });
    expect(
      verifyCommand(file, { keys: keys.public, signer: 'release', json: true })
    ).toBe(SIGN_EXIT.OK);
  });

  it('leaves a version 2 signature as it is and writes nothing', () => {
    const keys = keyPair('k');
    expect(
      signCommand(file, { keys: keys.private, signer: 'release', json: true })
    ).toBe(SIGN_EXIT.OK);
    const before = readFileSync(`${file}.sig`, 'utf8');

    expect(
      signCommand(file, {
        keys: keys.private,
        signer: 'release',
        migrate: true,
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
    expect(lastReport()).toMatchObject({
      ok: true,
      out: null,
      personas: { Auditor: { status: 'current' }, Base: { status: 'current' } },
    });
    expect(readFileSync(`${file}.sig`, 'utf8')).toBe(before);
  });
});

describe('pcl sign --migrate fails closed, and writes nothing', () => {
  /** Runs a migration expected to be refused; the signature file is untouched. */
  function refused(
    options: Parameters<typeof signCommand>[1],
    exit: number = SIGN_EXIT.FAILED
  ): Record<string, unknown> {
    const before = readFileSync(`${file}.sig`, 'utf8');
    expect(signCommand(file, { ...options, migrate: true, json: true })).toBe(
      exit
    );
    expect(readFileSync(`${file}.sig`, 'utf8')).toBe(before);
    const report = lastReport();
    expect(report.ok).toBe(false);
    return report;
  }

  const reasonsOf = (
    report: Record<string, unknown>,
    persona: string
  ): string[] =>
    (report.personas as Record<string, { reasons: string[] }>)[persona]!
      .reasons;

  it('refuses with no signing key at all', () => {
    signAsVersion1(keyPair('k').private);
    const report = refused({ keys: {}, signer: 'release' }, SIGN_EXIT.USAGE);
    expect(report.error).toContain('no signing key');
  });

  it('refuses a key file that cannot be read', () => {
    signAsVersion1(keyPair('k').private);
    const report = refused({
      keys: { ed25519: join(workspace, 'absent.key') },
      signer: 'release',
    });
    expect(report.error).toContain('cannot load the ed25519 private key');
  });

  it('refuses a public key where the private one is needed', () => {
    const keys = keyPair('k');
    signAsVersion1(keys.private);
    const report = refused({ keys: keys.public, signer: 'release' });
    expect(report.error).toContain('cannot load the ed25519 private key');
  });

  it('refuses a key that did not make the original signature: a re-sign, never a re-attribution', () => {
    signAsVersion1(keyPair('original').private);
    const other = keyPair('other');
    const report = refused({ keys: other.private, signer: 'release' });
    expect(reasonsOf(report, 'Auditor')).toContain(
      "the ed25519 key supplied did not produce the original signature: a migration re-signs with the original signer's key, it never re-attributes a signature"
    );
  });

  it('refuses another signer label than the one recorded', () => {
    const keys = keyPair('k');
    signAsVersion1(keys.private);
    const report = refused({ keys: keys.private, signer: 'someone-else' });
    expect(reasonsOf(report, 'Auditor')).toContain(
      'the signature was made by "release", and --signer is "someone-else": a migration keeps the original signer'
    );
  });

  it.runIf(HAS_ML_DSA)(
    'refuses to drop the post-quantum half of a hybrid signature',
    () => {
      const keys = keyPair('k');
      signAsVersion1(keys.private);
      const report = refused({
        keys: { ed25519: keys.private.ed25519! },
        signer: 'release',
      });
      expect(reasonsOf(report, 'Auditor')[0]).toContain(
        'the original signature carries ml-dsa-65, and no ml-dsa-65 private key was supplied'
      );
    }
  );

  it.runIf(HAS_ML_DSA)(
    'refuses to add a half the original signature did not carry',
    () => {
      const keys = keyPair('k');
      signAsVersion1({ ed25519: keys.private.ed25519! });
      const report = refused({ keys: keys.private, signer: 'release' });
      expect(reasonsOf(report, 'Auditor')[0]).toContain(
        'the original signature carries no ml-dsa-65 half'
      );
    }
  );

  it('refuses a persona edited since it was signed: an approval is carried, never made', () => {
    const keys = keyPair('k');
    signAsVersion1(keys.private);
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('tone: formal', 'tone: casual')
    );
    const report = refused({ keys: keys.private, signer: 'release' });
    // Base changed: its own declaration, and Auditor's ancestor.
    expect(reasonsOf(report, 'Base')[0]).toContain(
      'the own "Base" is not what was signed'
    );
    expect(reasonsOf(report, 'Auditor')[0]).toContain(
      'the ancestor "Base" is not what was signed'
    );
    expect(reasonsOf(report, 'Auditor')).toContain(
      'a migration only carries an approval to a new format; review the persona and approve it again with `pcl sign`'
    );
  });

  it('refuses a parent added since signing, rather than reporting it as newly covered', () => {
    writeFileSync(file, 'persona Auditor { intent: "review a diff" }\n');
    const keys = keyPair('k');
    signAsVersion1(keys.private);
    writeFileSync(
      file,
      'persona Base { intent: "base" }\npersona Auditor extends Base { intent: "review a diff" }\n'
    );
    const report = refused({ keys: keys.private, signer: 'release' });
    expect(reasonsOf(report, 'Base')).toEqual([
      'no signature to migrate: approve it with `pcl sign`',
    ]);
  });

  it.each([
    ['an unknown later version', '99'],
    ['a prototype name posing as a version', 'constructor'],
  ])('refuses %s', (_, version) => {
    const keys = keyPair('k');
    const v1 = signAsVersion1(keys.private);
    const privateKeys = Object.fromEntries(
      Object.entries(keys.private).map(([algorithm, path]) => [
        algorithm,
        createPrivateKey(readFileSync(path, 'utf8')),
      ])
    );
    const odd = Object.fromEntries(
      Object.entries(v1).map(([name, signature]) => [
        name,
        signManifest(
          { ...signature.manifest, astVersion: version },
          'release',
          privateKeys
        ),
      ])
    );
    writeFileSync(`${file}.sig`, JSON.stringify(odd));
    const report = refused({ keys: keys.private, signer: 'release' });
    expect(reasonsOf(report, 'Auditor')[0]).toContain(
      `signed under AST version ${version}, which this runtime (version 2) cannot migrate from — it migrates 1`
    );
  });

  it('refuses a malformed signature entry', () => {
    const keys = keyPair('k');
    signAsVersion1(keys.private);
    const stored = JSON.parse(readFileSync(`${file}.sig`, 'utf8'));
    stored.Auditor = { manifest: 'not a manifest' };
    writeFileSync(`${file}.sig`, JSON.stringify(stored));
    const report = refused({ keys: keys.private, signer: 'release' });
    expect(reasonsOf(report, 'Auditor')).toEqual([
      'the signature entry is not a pcl.signature.v1 detached signature',
    ]);
  });
});
