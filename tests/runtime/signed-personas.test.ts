/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — a persona does not load unless it is the approved one (ADR-012)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Verification runs **before** the persona is built, so nothing
 * half-authenticated ever reaches a provider. The manifest is rebuilt from the
 * runtime's own resolution, which is what makes an edited **parent** fail even
 * though the child's file is byte-identical — the hole a per-file signature
 * leaves (ADR-012 D1).
 *
 * The default-off position is asserted too, because it is the honest limit of
 * this feature and not a detail: a runtime that has not turned signatures on
 * has no guarantee, and that must be visible in a test rather than only in a
 * document.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRuntime } from '../../src/runtime';
import {
  algorithmAvailable,
  buildManifest,
  generateSigningKey,
  signManifest,
  type DetachedSignature,
  type TrustedSigner,
} from '../../src/security/signature';
import type * as AST from '../../src/ast';
import type { Program } from '../../src/ast';
import { parseAnalysed } from '../helpers/analysed';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');
const ed = generateSigningKey('ed25519');
const ml = HAS_ML_DSA ? generateSigningKey('ml-dsa-65') : null;

const TRUSTED: readonly TrustedSigner[] = [
  {
    signer: 'release',
    keys: {
      ed25519: ed.publicKey,
      ...(ml ? { 'ml-dsa-65': ml.publicKey } : {}),
    },
  },
];

function program(source: string): Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function personaIn(source: Program, name: string): AST.PersonaDeclaration {
  const found = source.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`no persona ${name}`);
  return found as AST.PersonaDeclaration;
}

/** Signs `name` as the program currently declares it, ancestors included. */
function sign(
  source: Program,
  name: string,
  ancestors: readonly string[] = [],
  algorithms: 'hybrid' | 'classical' = 'hybrid'
): DetachedSignature {
  const manifest = buildManifest({
    persona: name,
    own: personaIn(source, name),
    ancestors: ancestors.map((ancestor) => ({
      name: ancestor,
      declaration: personaIn(source, ancestor),
    })),
    fragments: [],
    capabilities: [],
  });

  return signManifest(manifest, 'release', {
    ed25519: ed.privateKey,
    ...(algorithms === 'hybrid' && ml ? { 'ml-dsa-65': ml.privateKey } : {}),
  });
}

const SOURCE = 'persona A { intent: "review a diff" tone: formal }';

describe('with verification required', () => {
  function runtimeFor(
    source: Program,
    signatures: Record<string, DetachedSignature>,
    extra: Record<string, unknown> = {}
  ) {
    return createRuntime({
      requireSignatures: true,
      trustedSigners: TRUSTED,
      signatures: new Map(Object.entries(signatures)),
      ...extra,
    });
  }

  it('loads a persona whose signature verifies', () => {
    const source = program(SOURCE);
    const runtime = runtimeFor(source, { A: sign(source, 'A') });

    expect(() => runtime.load(source)).not.toThrow();
    expect(runtime.getPersona('A')).toBeDefined();
  });

  it('refuses an unsigned persona', () => {
    const source = program(SOURCE);
    const runtime = runtimeFor(source, {});

    // "No signature" is not "a passing signature".
    expect(() => runtime.load(source)).toThrow(
      /is not signed, and this runtime requires signatures/
    );
  });

  it('refuses an AST version 1 signature at load as "re-sign", naming the migration (ADR-040)', () => {
    const source = program(SOURCE);
    const current = sign(source, 'A');
    const v1 = signManifest(
      { ...current.manifest, astVersion: '1' },
      'release',
      {
        ed25519: ed.privateKey,
        ...(ml ? { 'ml-dsa-65': ml.privateKey } : {}),
      }
    );
    const runtime = runtimeFor(source, { A: v1 });

    expect(() => runtime.load(source)).toThrow(
      /Persona "A" failed signature verification: signed against AST version 1, this runtime reads 2 — not tampering: .*`pcl sign <file> --migrate --signer <label> --key-ed25519 <ed25519 private key>`/
    );
  });

  it('refuses when the host trusts no key, instead of passing', () => {
    const source = program(SOURCE);
    const runtime = createRuntime({
      requireSignatures: true,
      signatures: new Map([['A', sign(source, 'A')]]),
    });

    expect(() => runtime.load(source)).toThrow(
      /trusts no key, so no signature can be checked/
    );
  });

  it('refuses a persona edited after it was signed', () => {
    const signature = sign(program(SOURCE), 'A');
    const edited = program(
      'persona A { intent: "review a diff" tone: casual }'
    );
    const runtime = runtimeFor(edited, { A: signature });

    expect(() => runtime.load(edited)).toThrow(
      /the own "A" changed since it was signed/
    );
  });

  it('accepts the same persona reformatted', () => {
    // Spans are excluded from the digest, so a reformat is not a change — or
    // people would stop signing.
    const signature = sign(program(SOURCE), 'A');
    const reformatted = program(`

persona A {
  intent: "review a diff"
  tone: formal
}
`);
    const runtime = runtimeFor(reformatted, { A: signature });

    expect(() => runtime.load(reformatted)).not.toThrow();
  });

  it('refuses a signature from a signer it does not trust', () => {
    const source = program(SOURCE);
    const rogue = generateSigningKey('ed25519');
    const manifest = buildManifest({
      persona: 'A',
      own: personaIn(source, 'A'),
      ancestors: [],
      fragments: [],
      capabilities: [],
    });
    const runtime = runtimeFor(source, {
      A: signManifest(manifest, 'attacker', { ed25519: rogue.privateKey }),
    });

    expect(() => runtime.load(source)).toThrow(/is not in the trusted set/);
  });

  it('refuses a classical-only signature when hybrid is required', () => {
    const source = program(SOURCE);
    const runtime = runtimeFor(
      source,
      { A: sign(source, 'A', [], 'classical') },
      { requireHybridSignatures: true }
    );

    expect(() => runtime.load(source)).toThrow(
      /classical-only signature.*requires the post-quantum half/s
    );
  });

  it.runIf(HAS_ML_DSA)(
    'accepts a hybrid signature when hybrid is required',
    () => {
      const source = program(SOURCE);
      const runtime = runtimeFor(
        source,
        { A: sign(source, 'A') },
        { requireHybridSignatures: true }
      );

      expect(() => runtime.load(source)).not.toThrow();
    }
  );
});

describe('the hole a per-file signature would leave', () => {
  const PROGRAM = `persona Base { intent: "base" tone: formal }
persona Child extends Base { intent: "child" }`;

  it('refuses a child whose parent changed, though the child did not', () => {
    const original = program(PROGRAM);
    const signature = sign(original, 'Child', ['Base']);

    const edited = program(`persona Base { intent: "base" tone: casual }
persona Child extends Base { intent: "child" }`);

    const runtime = createRuntime({
      requireSignatures: true,
      trustedSigners: TRUSTED,
      signatures: new Map([
        ['Child', signature],
        ['Base', sign(edited, 'Base')],
      ]),
    });

    // The child's own declaration is byte-identical. A parent carries values,
    // constraints and an ARAL boundary, so the persona that would run is not
    // the one that was approved.
    expect(() => runtime.load(edited)).toThrow(
      /the ancestor "Base" changed since it was signed/
    );
  });

  it('loads when both the parent and the child are re-signed together', () => {
    const edited = program(`persona Base { intent: "base" tone: casual }
persona Child extends Base { intent: "child" }`);

    const runtime = createRuntime({
      requireSignatures: true,
      trustedSigners: TRUSTED,
      signatures: new Map([
        ['Base', sign(edited, 'Base')],
        ['Child', sign(edited, 'Child', ['Base'])],
      ]),
    });

    expect(() => runtime.load(edited)).not.toThrow();
  });
});

describe('with verification off, which is the default', () => {
  it('loads an unsigned persona', () => {
    // The honest limit of this feature, asserted rather than only documented: a
    // runtime that has not turned signatures on has no guarantee at all.
    const source = program(SOURCE);
    const runtime = createRuntime({});

    expect(() => runtime.load(source)).not.toThrow();
    expect(runtime.getPersona('A')).toBeDefined();
  });

  it('ignores a signature that would not have verified', () => {
    const signature = sign(program(SOURCE), 'A');
    const edited = program(
      'persona A { intent: "review a diff" tone: casual }'
    );
    const runtime = createRuntime({
      signatures: new Map([['A', signature]]),
      trustedSigners: TRUSTED,
    });

    // Off means off: the signature is not checked, rather than checked and
    // waved through. A host that supplies signatures and forgets the flag gets
    // no guarantee, which is why the flag is named for what it does.
    expect(() => runtime.load(edited)).not.toThrow();
  });
});
