/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — signed persona identity (ADR-012, ROADMAP phase 11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `security sign` refused from ADR-007 D6 until this landed, on the grounds that
 * "a signature that means nothing is worse than none". These tests are what
 * makes the signature mean something, and each one covers a way it could have
 * been decoration:
 *
 *   - a signature over the persona's own declaration only, which an edited
 *     **parent** or **fragment** would pass (ADR-012 D1, threat 2);
 *   - a hybrid signature accepted on the strength of its classical half alone,
 *     which silently downgrades the guarantee hybrid mode exists to give (D3);
 *   - a missing key read as "nothing to check" rather than as an error (D4);
 *   - a parser upgrade mistaken for tampering, or waved through (D2).
 *
 * Real keys, real signatures: this machine runs Node 26 / OpenSSL 3.5.7, so
 * `ml-dsa-65` is native. The ML-DSA assertions skip themselves where it is not
 * available rather than silently passing — a skipped test says so, a passing
 * one would lie.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import {
  algorithmAvailable,
  AST_DIGEST_VERSION,
  buildManifest,
  canonicalBytes,
  describeFailure,
  digestDeclaration,
  generateSigningKey,
  signManifest,
  verifySignature,
  type SignatureManifest,
  type TrustedSigner,
} from '../../src/security/signature';
import type * as AST from '../../src/ast';

const HAS_ML_DSA = algorithmAvailable('ml-dsa-65');

function personaOf(source: string, name: string): AST.PersonaDeclaration {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const found = parsed.value.program.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`no persona ${name}`);
  return found as AST.PersonaDeclaration;
}

const ed = generateSigningKey('ed25519');
const ml = HAS_ML_DSA ? generateSigningKey('ml-dsa-65') : null;

function trustedSet(): readonly TrustedSigner[] {
  return [
    {
      signer: 'release-engineering',
      keys: {
        ed25519: ed.publicKey,
        ...(ml ? { 'ml-dsa-65': ml.publicKey } : {}),
      },
    },
  ];
}

function keys() {
  return {
    ed25519: ed.privateKey,
    ...(ml ? { 'ml-dsa-65': ml.privateKey } : {}),
  };
}

function manifestOf(persona: AST.PersonaDeclaration): SignatureManifest {
  return buildManifest({
    persona: persona.id.name,
    own: persona,
    ancestors: [],
    fragments: [],
    capabilities: [],
  });
}

describe('the digest is over the compiled shape, not the file', () => {
  it('ignores reformatting', () => {
    // Spans are excluded, so moving a declaration or changing its whitespace
    // does not break its signature. A digest that changed on a reformat would
    // mean "this file was touched", and people would stop signing.
    const tight = personaOf('persona A { intent: "x" tone: formal }', 'A');
    const loose = personaOf(
      `

persona A {
  intent: "x"
  tone: formal
}
`,
      'A'
    );

    expect(digestDeclaration(tight)).toBe(digestDeclaration(loose));
  });

  it('changes when a single declared value changes', () => {
    const before = personaOf('persona A { intent: "x" tone: formal }', 'A');
    const after = personaOf('persona A { intent: "x" tone: casual }', 'A');

    expect(digestDeclaration(before)).not.toBe(digestDeclaration(after));
  });

  it('serialises a manifest canonically, whatever the key order', () => {
    const a: SignatureManifest = {
      schema: 'pcl.signature.v1',
      astVersion: AST_DIGEST_VERSION,
      persona: 'A',
      components: [{ kind: 'own', name: 'A', digest: 'd' }],
    };
    const b = {
      components: [{ digest: 'd', name: 'A', kind: 'own' as const }],
      persona: 'A',
      astVersion: AST_DIGEST_VERSION,
      schema: 'pcl.signature.v1' as const,
    };

    expect(canonicalBytes(a).toString()).toBe(canonicalBytes(b).toString());
  });
});

describe('a valid signature verifies', () => {
  it('accepts an unchanged persona', () => {
    const persona = personaOf('persona A { intent: "x" }', 'A');
    const manifest = manifestOf(persona);

    const signature = signManifest(manifest, 'release-engineering', keys());
    const result = verifySignature(signature, manifest, trustedSet());

    expect(result.failures.map(describeFailure)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.verified).toContain('ed25519');
  });

  it.runIf(HAS_ML_DSA)('reports hybrid when both halves verify', () => {
    const persona = personaOf('persona A { intent: "x" }', 'A');
    const manifest = manifestOf(persona);

    const result = verifySignature(
      signManifest(manifest, 'release-engineering', keys()),
      manifest,
      trustedSet()
    );

    expect(result.verified).toEqual(['ed25519', 'ml-dsa-65']);
    // A caller that requires post-quantum protection reads `hybrid`, never
    // `ok`: a classical-only signature is also `ok`.
    expect(result.hybrid).toBe(true);
  });

  it('is not hybrid when only the classical half was signed', () => {
    const persona = personaOf('persona A { intent: "x" }', 'A');
    const manifest = manifestOf(persona);

    const result = verifySignature(
      signManifest(manifest, 'release-engineering', {
        ed25519: ed.privateKey,
      }),
      manifest,
      trustedSet()
    );

    // Allowed, because a host on Node 22 has no other option — but it must be
    // an explicit choice, so `hybrid` says what it is.
    expect(result.ok).toBe(true);
    expect(result.hybrid).toBe(false);
  });
});

describe('what a signature over the declaration alone would have missed', () => {
  const PROGRAM = `persona Base { intent: "base" tone: formal }
persona Child extends Base { intent: "child" }`;

  function childManifest(program: string): SignatureManifest {
    return buildManifest({
      persona: 'Child',
      own: personaOf(program, 'Child'),
      ancestors: [{ name: 'Base', declaration: personaOf(program, 'Base') }],
      fragments: [],
      capabilities: [],
    });
  }

  it('fails when the parent changed and the child did not', () => {
    const signature = signManifest(
      childManifest(PROGRAM),
      'release-engineering',
      keys()
    );

    // The child's own file is byte-identical. A per-file signature would pass
    // here, and the persona that runs is not the one that was approved: a
    // parent carries values, constraints and an ARAL boundary.
    const edited = `persona Base { intent: "base" tone: casual }
persona Child extends Base { intent: "child" }`;
    const result = verifySignature(
      signature,
      childManifest(edited),
      trustedSet()
    );

    expect(result.ok).toBe(false);
    expect(result.failures.map(describeFailure)).toEqual([
      'the ancestor "Base" changed since it was signed',
    ]);
  });

  it('fails when a composed fragment changed', () => {
    const fragment = (text: string) => ({ kind: 'Skill', body: text });
    const manifest = buildManifest({
      persona: 'A',
      own: personaOf('persona A { intent: "x" }', 'A'),
      ancestors: [],
      fragments: [{ name: 'Review', declaration: fragment('verify secrets') }],
      capabilities: [],
    });
    const signature = signManifest(manifest, 'release-engineering', keys());

    const changed = buildManifest({
      persona: 'A',
      own: personaOf('persona A { intent: "x" }', 'A'),
      ancestors: [],
      fragments: [{ name: 'Review', declaration: fragment('verify nothing') }],
      capabilities: [],
    });

    expect(verifySignature(signature, changed, trustedSet()).ok).toBe(false);
  });

  it('fails when a component disappeared, naming it', () => {
    const signature = signManifest(
      childManifest(PROGRAM),
      'release-engineering',
      keys()
    );

    const orphaned = buildManifest({
      persona: 'Child',
      own: personaOf(PROGRAM, 'Child'),
      ancestors: [],
      fragments: [],
      capabilities: [],
    });
    const result = verifySignature(signature, orphaned, trustedSet());

    expect(result.ok).toBe(false);
    expect(result.failures.map(describeFailure)).toContain(
      'the ancestor "Base" is no longer part of this persona'
    );
  });
});

describe('fail closed, in every direction', () => {
  const persona = personaOf('persona A { intent: "x" }', 'A');

  it('refuses a signer the host does not trust', () => {
    const manifest = manifestOf(persona);
    const result = verifySignature(
      signManifest(manifest, 'someone-else', keys()),
      manifest,
      trustedSet()
    );

    expect(result.ok).toBe(false);
    expect(result.failures.map(describeFailure)).toContain(
      'signer "someone-else" is not in the trusted set; a signature from an unknown key is not a signature'
    );
  });

  it('refuses when the trusted signer has no key for a claimed algorithm', () => {
    const manifest = manifestOf(persona);
    const result = verifySignature(
      signManifest(manifest, 'release-engineering', keys()),
      manifest,
      // Trusted, but with no key at all: "nothing to check" is not a pass.
      [{ signer: 'release-engineering', keys: {} }]
    );

    expect(result.ok).toBe(false);
    expect(result.verified).toEqual([]);
  });

  it('refuses a tampered signature', () => {
    const manifest = manifestOf(persona);
    const signature = signManifest(manifest, 'release-engineering', keys());
    const forged = {
      ...signature,
      signatures: {
        ...signature.signatures,
        ed25519: Buffer.alloc(64).toString('base64'),
      },
    };

    const result = verifySignature(forged, manifest, trustedSet());

    expect(result.ok).toBe(false);
    expect(result.failures.map(describeFailure)).toContain(
      'the ed25519 signature does not verify'
    );
  });

  it('refuses a signature with no algorithm at all', () => {
    const manifest = manifestOf(persona);
    const result = verifySignature(
      { manifest, signer: 'release-engineering', signatures: {} },
      manifest,
      trustedSet()
    );

    expect(result.ok).toBe(false);
    expect(result.failures.map(describeFailure)).toContain(
      'the signature carries no algorithm at all'
    );
  });

  it('refuses a signature produced against another AST version', () => {
    const manifest = manifestOf(persona);
    const signature = signManifest(manifest, 'release-engineering', keys());
    const result = verifySignature(
      signature,
      { ...manifest, astVersion: '99' },
      trustedSet()
    );

    expect(result.ok).toBe(false);
    // Named as "re-sign": a parser upgrade must not look like tampering, and
    // must not be waved through either.
    expect(result.failures.map(describeFailure)[0]).toContain('re-sign');
  });

  it('reports a superseded version as that alone — no component reads as edited — with the migration command', () => {
    const own = personaOf('persona A { intent: "x" }', 'A');
    const current = buildManifest({
      persona: 'A',
      own,
      ancestors: [],
      fragments: [],
      capabilities: [{ name: 'search', declaration: { kind: 'x' } }],
    });
    const v1 = signManifest(
      {
        ...current,
        astVersion: '1',
        components: current.components.filter((c) => c.kind !== 'capability'),
      },
      'release-engineering',
      keys()
    );

    const result = verifySignature(v1, current, trustedSet());

    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([
      { kind: 'ast-version', signed: '1', runtime: AST_DIGEST_VERSION },
    ]);
    const reason = describeFailure(result.failures[0]!);
    expect(reason).toContain(
      'signed against AST version 1, this runtime reads 2 — not tampering'
    );
    expect(reason).toContain(
      '`pcl sign <file> --migrate --signer <label> --key-ed25519 <ed25519 private key>`'
    );
  });

  it('still checks the cryptography of an old signature: a forged one is not merely old', () => {
    const manifest = { ...manifestOf(persona), astVersion: '1' };
    const forged = {
      ...signManifest(manifest, 'release-engineering', keys()),
      manifest: { ...manifest, persona: 'Forged' },
    };

    const result = verifySignature(forged, manifestOf(persona), trustedSet());

    expect(result.failures.map((failure) => failure.kind)).toEqual([
      'ast-version',
      'bad-signature',
      ...(ml ? ['bad-signature'] : []),
    ]);
  });

  it('refuses to sign with no key', () => {
    expect(() =>
      signManifest(manifestOf(persona), 'release-engineering', {})
    ).toThrow(/No signing key supplied/);
  });
});
