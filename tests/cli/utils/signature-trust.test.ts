/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — the signatures a command-line host hands its runtime
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `openSignatureTrust` is the one reader `pcl run`, `pcl serve`, `pcl repl`
 * and `pcl cmd` share. Every refusal below is all-or-nothing: one bad file
 * or key and no trust is built, never a partial one. A private key is
 * refused, and its content is never echoed.
 */

import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openSignatureTrust } from '../../../src/cli/utils/signature-trust';
import {
  algorithmAvailable,
  generateSigningKey,
  type DetachedSignature,
} from '../../../src/security/signature';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');

const ENTRY: DetachedSignature = {
  signer: 'release',
  signatures: { ed25519: 'AAAA' },
  manifest: {
    schema: 'pcl.signature.v1',
    astVersion: '1',
    persona: 'Payer',
    components: [{ kind: 'persona', name: 'Payer', digest: 'abc' }],
  } as unknown as DetachedSignature['manifest'],
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-signature-trust-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, content: string): string {
  writeFileSync(join(dir, name), content);
  return name;
}

function pem(key: KeyObject, kind: 'pkcs8' | 'spki'): string {
  return key.export({ type: kind, format: 'pem' }).toString();
}

function keyPair(name: string, algorithm: 'ed25519' | 'ml-dsa-65' = 'ed25519') {
  const pair = generateSigningKey(algorithm);
  return {
    pub: write(`${name}.pub`, pem(pair.publicKey, 'spki')),
    key: write(`${name}.key`, pem(pair.privateKey, 'pkcs8')),
  };
}

const sigFile = (name: string, entries: Record<string, unknown>) =>
  write(name, JSON.stringify(entries));

describe('openSignatureTrust — nothing given', () => {
  it('builds no trust and refuses nothing', () => {
    expect(openSignatureTrust({}, dir)).toEqual({ trust: null });
  });
});

describe('openSignatureTrust — the relations between the flags', () => {
  it('refuses --signatures without --trusted-signer', () => {
    const result = openSignatureTrust(
      { signatures: [sigFile('a.sig', { Payer: ENTRY })] },
      dir
    );
    expect(result).toEqual({
      error: expect.stringContaining(
        '--signatures needs --trusted-signer <label>=<public-key.pem>'
      ),
    });
  });

  it('refuses --trusted-signer without --signatures', () => {
    const { pub } = keyPair('k');
    const result = openSignatureTrust(
      { trustedSigners: [`release=${pub}`] },
      dir
    );
    expect(result).toEqual({
      error: expect.stringContaining('and none is given'),
    });
  });

  it('refuses --require-hybrid without --signatures', () => {
    expect(openSignatureTrust({ requireHybrid: true }, dir)).toEqual({
      error: expect.stringContaining('--require-hybrid applies'),
    });
  });
});

describe('openSignatureTrust — the trusted keys', () => {
  const signed = () => [sigFile('a.sig', { Payer: ENTRY })];

  it('refuses a --trusted-signer without <label>=<path>', () => {
    for (const entry of ['release', '=k.pub', 'release=']) {
      const result = openSignatureTrust(
        { signatures: signed(), trustedSigners: [entry] },
        dir
      );
      expect(result, entry).toEqual({
        error: expect.stringContaining('expected <label>=<public-key.pem>'),
      });
    }
  });

  it('refuses a private key, naming its path and never its content', () => {
    const { key } = keyPair('k');
    const result = openSignatureTrust(
      { signatures: signed(), trustedSigners: [`release=${key}`] },
      dir
    );
    expect('error' in result && result.error).toContain('holds a private key');
    expect('error' in result && result.error).not.toContain('BEGIN');
  });

  it('refuses a key of an algorithm a signature is not verified with', () => {
    const { publicKey } = generateKeyPairSync('x25519');
    const file = write('x.pub', pem(publicKey, 'spki'));
    const result = openSignatureTrust(
      { signatures: signed(), trustedSigners: [`release=${file}`] },
      dir
    );
    expect('error' in result && result.error).toContain('is a x25519 key');
  });

  it('refuses a file that is not a key, and one that does not exist', () => {
    const junk = write('junk.pub', 'not a key');
    for (const path of [junk, 'missing.pub']) {
      const result = openSignatureTrust(
        { signatures: signed(), trustedSigners: [`release=${path}`] },
        dir
      );
      expect('error' in result, path).toBe(true);
    }
  });

  it('refuses one label given two keys of one algorithm', () => {
    const a = keyPair('a');
    const b = keyPair('b');
    const result = openSignatureTrust(
      {
        signatures: signed(),
        trustedSigners: [`release=${a.pub}`, `release=${b.pub}`],
      },
      dir
    );
    expect('error' in result && result.error).toContain(
      'is given two ed25519 keys'
    );
  });
});

describe('openSignatureTrust — the signature files', () => {
  it('refuses a persona signed in two files', () => {
    const { pub } = keyPair('k');
    const result = openSignatureTrust(
      {
        signatures: [
          sigFile('a.sig', { Payer: ENTRY }),
          sigFile('b.sig', { Payer: ENTRY }),
        ],
        trustedSigners: [`release=${pub}`],
      },
      dir
    );
    expect('error' in result && result.error).toContain(
      'signs "Payer" twice, in a.sig and b.sig'
    );
  });

  it('refuses an entry that is not a detached signature, and a file that is not one', () => {
    const { pub } = keyPair('k');
    const cases = [
      sigFile('entry.sig', { Payer: { signer: 'release' } }),
      write('array.sig', '[]'),
      write('broken.sig', '{'),
      'missing.sig',
    ];
    for (const file of cases) {
      const result = openSignatureTrust(
        { signatures: [file], trustedSigners: [`release=${pub}`] },
        dir
      );
      expect('error' in result, file).toBe(true);
      expect('error' in result && result.error, file).toContain(
        `--signatures ${file}`
      );
    }
  });

  it('reads own properties only: a persona named "constructor" is not Object.prototype’s', () => {
    const { pub } = keyPair('k');
    const result = openSignatureTrust(
      {
        signatures: [sigFile('a.sig', { Payer: ENTRY })],
        trustedSigners: [`release=${pub}`],
      },
      dir
    );
    expect(
      'trust' in result && result.trust?.signatures.has('constructor')
    ).toBe(false);
  });
});

describe('openSignatureTrust — what it builds', () => {
  it('turns verification on for every persona, grouping keys by label', () => {
    const ed = keyPair('ed');
    const ml = HAS_ML_DSA ? keyPair('ml', 'ml-dsa-65') : null;
    const other = keyPair('other');
    const result = openSignatureTrust(
      {
        signatures: [
          sigFile('a.sig', { Payer: ENTRY }),
          sigFile('b.sig', {
            Auditor: {
              ...ENTRY,
              manifest: { ...ENTRY.manifest, persona: 'Auditor' },
            },
          }),
        ],
        trustedSigners: [
          `release=${ed.pub}`,
          ...(ml ? [`release=${ml.pub}`] : []),
          `ops=${other.pub}`,
        ],
        requireHybrid: true,
      },
      dir
    );

    expect('trust' in result).toBe(true);
    const trust = 'trust' in result ? result.trust! : null;
    expect(trust!.requireSignatures).toBe(true);
    expect(trust!.requireHybridSignatures).toBe(true);
    expect([...trust!.signatures.keys()]).toEqual(['Payer', 'Auditor']);
    expect(
      trust!.trustedSigners.map((signer) => [
        signer.signer,
        Object.keys(signer.keys),
      ])
    ).toEqual([
      ['release', ml ? ['ed25519', 'ml-dsa-65'] : ['ed25519']],
      ['ops', ['ed25519']],
    ]);
  });
});
