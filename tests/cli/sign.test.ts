/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl keygen`, `pcl sign`, `pcl verify` end to end (ADR-012, 11.2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Driven through the real command functions with real keys and real files,
 * because the point of this phase is an artefact a second process can check: a
 * signature that only verified inside the process that made it would be worth
 * nothing.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  keygenCommand,
  signCommand,
  verifyCommand,
  SIGN_EXIT,
} from '../../src/cli/commands/sign';
import { algorithmAvailable } from '../../src/security/signature';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');

const SOURCE = `persona Base { intent: "base" tone: formal }
persona Auditor extends Base { intent: "review a diff" }
`;

let workspace: string;
let file: string;
let prefix: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-sign-'));
  file = join(workspace, 'personas.pcl');
  prefix = join(workspace, 'key');
  writeFileSync(file, SOURCE, 'utf8');
  expect(keygenCommand(prefix, { json: true })).toBe(SIGN_EXIT.OK);
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function keys(): { ed25519: string; 'ml-dsa-65'?: string } {
  return {
    ed25519: `${prefix}.ed25519.key`,
    ...(HAS_ML_DSA ? { 'ml-dsa-65': `${prefix}.ml-dsa-65.key` } : {}),
  };
}

function publicKeys(): { ed25519: string; 'ml-dsa-65'?: string } {
  return {
    ed25519: `${prefix}.ed25519.pub`,
    ...(HAS_ML_DSA ? { 'ml-dsa-65': `${prefix}.ml-dsa-65.pub` } : {}),
  };
}

describe('sign then verify', () => {
  it('signs every persona in the file and verifies them', () => {
    expect(
      signCommand(file, { keys: keys(), signer: 'release', json: true })
    ).toBe(SIGN_EXIT.OK);

    const stored = JSON.parse(readFileSync(`${file}.sig`, 'utf8'));
    expect(Object.keys(stored).sort()).toEqual(['Auditor', 'Base']);

    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
  });

  it('refuses after a single value changed', () => {
    signCommand(file, { keys: keys(), signer: 'release', json: true });

    writeFileSync(
      file,
      SOURCE.replace('review a diff', 'review a design'),
      'utf8'
    );

    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.FAILED);
  });

  it('refuses when the parent changed and the child did not', () => {
    signCommand(file, { keys: keys(), signer: 'release', json: true });

    // Only `Base` is edited. `Auditor`'s own declaration is byte-identical, and
    // a per-file signature would have passed it (ADR-012 D1).
    writeFileSync(file, SOURCE.replace('tone: formal', 'tone: casual'), 'utf8');

    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.FAILED);
  });

  it('accepts the same file reformatted', () => {
    signCommand(file, { keys: keys(), signer: 'release', json: true });

    writeFileSync(
      file,
      `
persona Base {
  intent: "base"
  tone: formal
}

persona Auditor extends Base {
  intent: "review a diff"
}
`,
      'utf8'
    );

    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
  });

  it('refuses a verification against the wrong signer label', () => {
    signCommand(file, { keys: keys(), signer: 'release', json: true });

    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'someone-else',
        json: true,
      })
    ).toBe(SIGN_EXIT.FAILED);
  });

  it.runIf(HAS_ML_DSA)(
    'refuses a classical-only signature under --require-hybrid',
    () => {
      signCommand(file, {
        keys: { ed25519: `${prefix}.ed25519.key` },
        signer: 'release',
        json: true,
      });

      expect(
        verifyCommand(file, {
          keys: publicKeys(),
          signer: 'release',
          requireHybrid: true,
          json: true,
        })
      ).toBe(SIGN_EXIT.FAILED);
    }
  );

  it('refuses a missing signature file rather than passing', () => {
    expect(
      verifyCommand(file, {
        keys: publicKeys(),
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.FAILED);
  });
});

describe('what signing refuses to do', () => {
  it('refuses a file that does not pass pcl check', () => {
    // Signing a file that cannot run would authenticate nothing — an approval
    // of something with no behaviour.
    writeFileSync(
      file,
      'persona Broken { intent: "x" tone: nonsense }',
      'utf8'
    );

    expect(
      signCommand(file, { keys: keys(), signer: 'release', json: true })
    ).toBe(SIGN_EXIT.FAILED);
  });

  it('refuses a file with no persona', () => {
    writeFileSync(file, 'skill Review { }', 'utf8');

    expect(
      signCommand(file, { keys: keys(), signer: 'release', json: true })
    ).toBe(SIGN_EXIT.USAGE);
  });

  it('refuses with no key at all', () => {
    expect(signCommand(file, { keys: {}, signer: 'release', json: true })).toBe(
      SIGN_EXIT.USAGE
    );
  });

  describe('keys and signature files that do not load', () => {
    let printed: string[];
    beforeEach(() => {
      printed = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        printed.push(String(line));
      });
    });
    afterEach(() => vi.restoreAllMocks());
    const lastError = (): string =>
      (JSON.parse(printed[printed.length - 1]!) as { error: string }).error;

    it('refuses a key file that cannot be read, instead of throwing', () => {
      expect(
        signCommand(file, {
          keys: { ed25519: join(workspace, 'absent.key') },
          signer: 'release',
          json: true,
        })
      ).toBe(SIGN_EXIT.FAILED);
      expect(lastError()).toContain('cannot load the ed25519 private key');
    });

    it.runIf(HAS_ML_DSA)(
      'refuses a key of another algorithm than its flag names',
      () => {
        expect(
          signCommand(file, {
            keys: { 'ml-dsa-65': `${prefix}.ed25519.key` },
            signer: 'release',
            json: true,
          })
        ).toBe(SIGN_EXIT.FAILED);
        expect(lastError()).toContain(
          'is a ed25519 key, and --key-ml-dsa-65 takes a ml-dsa-65 key'
        );
      }
    );

    it('refuses --signature on a plain sign, which writes to --out', () => {
      expect(
        signCommand(file, {
          keys: keys(),
          signer: 'release',
          signature: `${file}.sig`,
          json: true,
        })
      ).toBe(SIGN_EXIT.USAGE);
    });

    it('refuses a malformed signature entry at verification', () => {
      signCommand(file, { keys: keys(), signer: 'release', json: true });
      const stored = JSON.parse(readFileSync(`${file}.sig`, 'utf8'));
      stored.Auditor = { signer: 'release' };
      writeFileSync(`${file}.sig`, JSON.stringify(stored));

      expect(
        verifyCommand(file, {
          keys: publicKeys(),
          signer: 'release',
          json: true,
        })
      ).toBe(SIGN_EXIT.FAILED);
      const report = JSON.parse(printed[printed.length - 1]!) as {
        personas: Record<string, { reasons: string[] }>;
      };
      expect(report.personas.Auditor!.reasons).toEqual([
        'the signature entry is not a pcl.signature.v1 detached signature',
      ]);
    });
  });
});
