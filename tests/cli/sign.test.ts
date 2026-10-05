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
});
