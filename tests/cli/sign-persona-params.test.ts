/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a signed persona with parameters (ADR-043 D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl sign` and `Runtime.load` build one manifest: for a persona with
 * parameters it carries a `parameters` component — each parameter's enum,
 * default and class, and the variant count — so a signature covers what the
 * persona can be asked to become. These probes sign with the CLI and load
 * with a runtime that requires signatures: the signature verifies for every
 * variant; an edit that changes a parameter's default, its enum or its class
 * is refused at load; a persona without parameters keeps the manifest it had.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  keygenCommand,
  SIGN_EXIT,
  signCommand,
} from '../../src/cli/commands/sign';
import { createRuntime } from '../../src/runtime';
import {
  algorithmAvailable,
  type DetachedSignature,
  type TrustedSigner,
} from '../../src/security/signature';
import { parseAnalysed } from '../helpers/analysed';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');

const SOURCE = `enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code with \${rigor}\`
}
persona PyReviewer extends Reviewer {
  const language = Language.Python
}
persona Plain { intent: "no parameter" }
`;

let workspace: string;
let file: string;
let prefix: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-sign-params-'));
  file = join(workspace, 'personas.pcl');
  prefix = join(workspace, 'key');
  writeFileSync(file, SOURCE, 'utf8');
  expect(keygenCommand(prefix, { json: true })).toBe(SIGN_EXIT.OK);
  expect(
    signCommand(file, {
      keys: {
        ed25519: `${prefix}.ed25519.key`,
        ...(HAS_ML_DSA ? { 'ml-dsa-65': `${prefix}.ml-dsa-65.key` } : {}),
      },
      signer: 'release',
      json: true,
    })
  ).toBe(SIGN_EXIT.OK);
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function trusted(): readonly TrustedSigner[] {
  const key = (algorithm: string) =>
    createPublicKey(readFileSync(`${prefix}.${algorithm}.pub`, 'utf8'));
  return [
    {
      signer: 'release',
      keys: {
        ed25519: key('ed25519'),
        ...(HAS_ML_DSA ? { 'ml-dsa-65': key('ml-dsa-65') } : {}),
      },
    },
  ];
}

function signatures(): Map<string, DetachedSignature> {
  return new Map(
    Object.entries(
      JSON.parse(readFileSync(`${file}.sig`, 'utf8')) as Record<
        string,
        DetachedSignature
      >
    )
  );
}

/** Loads `source` under the signatures `pcl sign` wrote for SOURCE. */
function load(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const runtime = createRuntime({
    requireSignatures: true,
    signatures: signatures(),
    trustedSigners: trusted(),
  });
  return () => {
    runtime.load(parsed.value.program);
    return runtime;
  };
}

describe('pcl sign and Runtime.load agree on a persona with parameters', () => {
  it('signs each declared persona once — never a variant key', () => {
    expect([...signatures().keys()].sort()).toEqual([
      'Plain',
      'PyReviewer',
      'Reviewer',
    ]);
  });

  it('loads every variant under the signature of the declared persona', () => {
    const runtime = load(SOURCE)();
    expect(
      runtime
        .getPersonaInstances('Reviewer')
        .map((i) => i.getState().name)
        .sort()
    ).toEqual([
      'Reviewer[language=Python,rigor=Audit]',
      'Reviewer[language=Python,rigor=Quick]',
      'Reviewer[language=TypeScript,rigor=Audit]',
      'Reviewer[language=TypeScript,rigor=Quick]',
    ]);
    expect(runtime.getPersonaInstances('PyReviewer')).toHaveLength(2);
  });

  it('refuses a changed default', () => {
    const edited = SOURCE.replace(
      'param rigor: Rigor = Rigor.Quick',
      'param rigor: Rigor = Rigor.Audit'
    );
    expect(load(edited)).toThrow(/Reviewer" failed signature verification/);
  });

  it('refuses an enum that gained a member — one more variant the signer never saw', () => {
    const edited = SOURCE.replace(
      'Python = "Python" }',
      'Python = "Python", Go = "Go" }'
    );
    expect(load(edited)).toThrow(/failed signature verification/);
  });

  it('refuses a descendant whose fixed member changed', () => {
    const edited = SOURCE.replace(
      'const language = Language.Python',
      'const language = Language.TypeScript'
    );
    expect(load(edited)).toThrow(/PyReviewer" failed signature verification/);
  });

  it('a persona without parameters carries no parameters component, and still verifies', () => {
    const kinds = (name: string) =>
      signatures()
        .get(name)!
        .manifest.components.map((component) => component.kind);
    expect(kinds('Reviewer')).toContain('parameters');
    expect(kinds('PyReviewer')).toContain('parameters');
    expect(kinds('Plain')).not.toContain('parameters');
    expect(load(SOURCE)().getPersona('Plain')).toBeDefined();
  });
});
