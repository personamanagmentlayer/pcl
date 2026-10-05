/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Signed persona identity (ADR-012, ROADMAP phase 11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Everything else in this language governs what a persona **does**. This module
 * answers the prior question: **is the persona that loaded the one that was
 * approved?**
 *
 * Three decisions carry the whole design, and each exists because its absence
 * would make a signature decoration:
 *
 *   1. **What is signed is a manifest of digests**, not a file — the persona's
 *      own declaration *and* every ancestor *and* every composed fragment
 *      (ADR-012 D1). Signing the declaration alone would leave the hole that
 *      matters: a parent carries values, constraints and an ARAL boundary, a
 *      fragment carries verifiers, and changing either changes the child while
 *      its own file stays byte-identical.
 *   2. **Both signatures must verify** (D3). A runtime without ML-DSA fails
 *      rather than checking the classical half and reporting success — that
 *      silent downgrade is the exact failure hybrid mode exists to prevent.
 *   3. **A missing key is an error, never a skip** (D4). "Nothing to check" is
 *      not "nothing wrong".
 *
 * The digest is `declarationDigest`'s — SHA-256 of the AST with **spans
 * excluded** — so reformatting a file does not break its signature while
 * changing a single value does. It therefore binds the AST *shape*, which is
 * why the payload carries an `astVersion` and a mismatch is a named failure
 * (D2): a parser upgrade must not look like tampering, and must not be waved
 * through either.
 *
 * **What this does not do.** It authenticates an artefact, not its freshness: an
 * old, validly signed version substituted for a new one verifies. Replay is
 * **not** mitigated here, and the registry's approval record is where a version
 * is pinned (D7). Key custody beyond a file — a KMS, an HSM — is the host's.
 *
 * Pure: bytes and keys in, a result out. No file system, no clock, no network.
 *
 * @module @pcl/security/signature
 */

import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';

import type * as AST from '../ast';

/**
 * The AST shape a digest is taken over.
 *
 * Bumped when a parser change alters the tree a declaration produces. It is in
 * the signed payload so a mismatch is reported as "re-sign", never as
 * tampering and never silently accepted (ADR-012 D2).
 */
export const AST_DIGEST_VERSION = '1';

export const SIGNATURE_SCHEMA = 'pcl.signature.v1';

/** The signature algorithms this module understands. */
export const SIGNATURE_ALGORITHMS = ['ed25519', 'ml-dsa-65'] as const;
export type SignatureAlgorithm = (typeof SIGNATURE_ALGORITHMS)[number];

/** Node's name for each algorithm, for key generation and sign/verify. */
const NODE_ALGORITHM: Readonly<Record<SignatureAlgorithm, string>> = {
  ed25519: 'ed25519',
  'ml-dsa-65': 'ml-dsa-65',
};

/** One component of what a persona is. */
export interface ManifestComponent {
  readonly kind: 'own' | 'ancestor' | 'fragment';
  readonly name: string;
  readonly digest: string;
}

/** What gets signed: everything that decides what the persona does (D1). */
export interface SignatureManifest {
  readonly schema: typeof SIGNATURE_SCHEMA;
  readonly astVersion: string;
  readonly persona: string;
  readonly components: readonly ManifestComponent[];
}

/** A detached signature, as it is written next to an artefact (D5). */
export interface DetachedSignature {
  readonly manifest: SignatureManifest;
  /** Who produced it. An opaque label the host maps to a key. */
  readonly signer: string;
  /** Algorithm to base64 signature. Both are required for a hybrid artefact. */
  readonly signatures: Readonly<Partial<Record<SignatureAlgorithm, string>>>;
}

/** A public key the host trusts, per algorithm. */
export interface TrustedSigner {
  readonly signer: string;
  readonly keys: Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>;
}

export type VerificationFailure =
  /** The runtime cannot verify an algorithm the signature uses (D3). */
  | {
      readonly kind: 'algorithm-unavailable';
      readonly algorithm: SignatureAlgorithm;
    }
  /** The host trusts no key for this signer (D4) — an error, not a skip. */
  | { readonly kind: 'untrusted-signer'; readonly signer: string }
  /** The trusted signer has no key for an algorithm the signature uses. */
  | { readonly kind: 'missing-key'; readonly algorithm: SignatureAlgorithm }
  /** The signature does not cover this AST shape (D2). */
  | {
      readonly kind: 'ast-version';
      readonly signed: string;
      readonly runtime: string;
    }
  /** The manifest no longer matches the program: name the component (D1). */
  | {
      readonly kind: 'component-changed';
      readonly component: ManifestComponent;
      readonly actual: string | null;
    }
  /** A component the program has and the manifest does not, or the reverse. */
  | {
      readonly kind: 'component-count';
      readonly signed: number;
      readonly actual: number;
    }
  /** Cryptographic verification failed. */
  | { readonly kind: 'bad-signature'; readonly algorithm: SignatureAlgorithm }
  /** The signature claims no algorithm at all. */
  | { readonly kind: 'no-algorithm' };

export interface VerificationResult {
  readonly ok: boolean;
  /** Algorithms that verified. Empty when `ok` is false. */
  readonly verified: readonly SignatureAlgorithm[];
  readonly failures: readonly VerificationFailure[];
  /**
   * True when every algorithm of {@link SIGNATURE_ALGORITHMS} verified, so the
   * artefact carries post-quantum protection as well as classical. A caller
   * that requires hybrid reads **this**, never `ok`.
   */
  readonly hybrid: boolean;
}

/**
 * SHA-256 of a declaration, **spans excluded**.
 *
 * The same rule `declarationDigest` follows for hot-swap digests (ADR-008 D2):
 * reformatting a file moves every offset in it, and a digest that changed on a
 * reformat would mean "this file was touched" rather than "this declaration
 * differs".
 */
export function digestDeclaration(node: object): string {
  return createHash('sha256')
    .update(
      JSON.stringify(node, (key, value) => (key === 'span' ? undefined : value))
    )
    .digest('hex');
}

/**
 * Canonical bytes of a manifest: sorted keys, no insignificant whitespace.
 *
 * Signed and verified over exactly these bytes, so the same manifest always
 * produces the same signature regardless of how its object was built.
 */
export function canonicalBytes(manifest: SignatureManifest): Buffer {
  return Buffer.from(canonicalJson(manifest), 'utf8');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`;
}

/**
 * Builds the manifest of one persona: its own declaration, its ancestors
 * nearest-first, then its fragments in the order they are composed (D1).
 *
 * The caller supplies the ancestry and the fragments because resolving them is
 * the analyzer's and the runtime's job, through the single resolution of
 * ADR-010 D7 — this module must not acquire a second one.
 */
export function buildManifest(input: {
  readonly persona: string;
  readonly own: AST.PersonaDeclaration;
  readonly ancestors: readonly {
    readonly name: string;
    readonly declaration: AST.PersonaDeclaration;
  }[];
  readonly fragments: readonly {
    readonly name: string;
    readonly declaration: object;
  }[];
}): SignatureManifest {
  return {
    schema: SIGNATURE_SCHEMA,
    astVersion: AST_DIGEST_VERSION,
    persona: input.persona,
    components: [
      {
        kind: 'own',
        name: input.persona,
        digest: digestDeclaration(input.own),
      },
      ...input.ancestors.map((ancestor) => ({
        kind: 'ancestor' as const,
        name: ancestor.name,
        digest: digestDeclaration(ancestor.declaration),
      })),
      ...input.fragments.map((fragment) => ({
        kind: 'fragment' as const,
        name: fragment.name,
        digest: digestDeclaration(fragment.declaration),
      })),
    ],
  };
}

/** True when this runtime can sign and verify with `algorithm`. */
export function algorithmAvailable(algorithm: SignatureAlgorithm): boolean {
  try {
    generateKeyPairSync(NODE_ALGORITHM[algorithm] as 'ed25519');
    return true;
  } catch {
    return false;
  }
}

/** Generates a key pair for one algorithm, or throws naming what is missing. */
export function generateSigningKey(algorithm: SignatureAlgorithm): {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
} {
  try {
    return generateKeyPairSync(NODE_ALGORITHM[algorithm] as 'ed25519');
  } catch (cause) {
    throw new Error(
      `This runtime cannot generate a ${algorithm} key: ${describe(cause)}. ` +
        (algorithm === 'ml-dsa-65'
          ? 'ML-DSA needs OpenSSL 3.5, which Node 24+ ships and Node 22 does not.'
          : ''),
      { cause }
    );
  }
}

/**
 * Signs a manifest with every key supplied.
 *
 * Signing with one key is allowed and recorded as such, so a host that must run
 * on Node 22 can choose classical-only **explicitly** (D3). It is the verifier
 * that decides whether one algorithm is enough.
 */
export function signManifest(
  manifest: SignatureManifest,
  signer: string,
  keys: Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>
): DetachedSignature {
  const bytes = canonicalBytes(manifest);
  const signatures: Partial<Record<SignatureAlgorithm, string>> = {};

  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const key = keys[algorithm];
    if (!key) continue;
    signatures[algorithm] = cryptoSign(null, bytes, key).toString('base64');
  }

  if (Object.keys(signatures).length === 0) {
    throw new Error(
      `No signing key supplied: expected at least one of ${SIGNATURE_ALGORITHMS.join(', ')}`
    );
  }

  return { manifest, signer, signatures };
}

/**
 * Verifies a detached signature against the program as it is **now**.
 *
 * `actual` is the manifest rebuilt from the loaded program. Comparing manifests
 * rather than only checking the cryptography is what catches an edited parent:
 * the signature over the old manifest is perfectly valid, and the old manifest
 * is no longer what the program says.
 *
 * Fail closed throughout: an unavailable algorithm, an untrusted signer, a
 * missing key and an AST version mismatch are **failures**, never skips.
 */
export function verifySignature(
  signature: DetachedSignature,
  actual: SignatureManifest,
  trusted: readonly TrustedSigner[]
): VerificationResult {
  const failures: VerificationFailure[] = [];
  const verified: SignatureAlgorithm[] = [];

  if (signature.manifest.astVersion !== actual.astVersion) {
    failures.push({
      kind: 'ast-version',
      signed: signature.manifest.astVersion,
      runtime: actual.astVersion,
    });
  }

  // The manifest is compared component by component, so a failure can name what
  // changed instead of saying "invalid" and sending a reader hunting.
  const signed = signature.manifest.components;
  if (signed.length !== actual.components.length) {
    failures.push({
      kind: 'component-count',
      signed: signed.length,
      actual: actual.components.length,
    });
  }
  for (const component of signed) {
    const match = actual.components.find(
      (entry) => entry.kind === component.kind && entry.name === component.name
    );
    if (!match || match.digest !== component.digest) {
      failures.push({
        kind: 'component-changed',
        component,
        actual: match?.digest ?? null,
      });
    }
  }

  const signerEntry = trusted.find(
    (entry) => entry.signer === signature.signer
  );
  if (!signerEntry) {
    // An untrusted signer is a failure, not a reason to stop checking: the
    // caller gets every reason at once rather than one per run.
    failures.push({ kind: 'untrusted-signer', signer: signature.signer });
  }

  const claimed = SIGNATURE_ALGORITHMS.filter(
    (algorithm) => signature.signatures[algorithm] !== undefined
  );
  if (claimed.length === 0) failures.push({ kind: 'no-algorithm' });

  const bytes = canonicalBytes(signature.manifest);
  for (const algorithm of claimed) {
    if (!algorithmAvailable(algorithm)) {
      // Never "verify the other half and report success": that downgrade is
      // what hybrid mode exists to prevent (D3).
      failures.push({ kind: 'algorithm-unavailable', algorithm });
      continue;
    }
    const key = signerEntry?.keys[algorithm];
    if (!key) {
      if (signerEntry) failures.push({ kind: 'missing-key', algorithm });
      continue;
    }
    const raw = Buffer.from(signature.signatures[algorithm]!, 'base64');
    if (cryptoVerify(null, bytes, key, raw)) {
      verified.push(algorithm);
    } else {
      failures.push({ kind: 'bad-signature', algorithm });
    }
  }

  const ok = failures.length === 0 && verified.length === claimed.length;

  return {
    ok,
    verified: ok ? verified : [],
    failures,
    hybrid: ok && SIGNATURE_ALGORITHMS.every((a) => verified.includes(a)),
  };
}

/** A one-line reason per failure, for a message a reader can act on. */
export function describeFailure(failure: VerificationFailure): string {
  switch (failure.kind) {
    case 'algorithm-unavailable':
      return `this runtime cannot verify ${failure.algorithm} (ML-DSA needs OpenSSL 3.5: Node 24+ has it, Node 22 does not) — the classical half alone is never accepted`;
    case 'untrusted-signer':
      return `signer "${failure.signer}" is not in the trusted set; a signature from an unknown key is not a signature`;
    case 'missing-key':
      return `the trusted signer has no ${failure.algorithm} public key, so that half cannot be checked`;
    case 'ast-version':
      return `signed against AST version ${failure.signed}, this runtime reads ${failure.runtime}: re-sign rather than treat a parser upgrade as tampering`;
    case 'component-changed':
      return failure.actual === null
        ? `the ${failure.component.kind} "${failure.component.name}" is no longer part of this persona`
        : `the ${failure.component.kind} "${failure.component.name}" changed since it was signed`;
    case 'component-count':
      return `the persona is built from ${failure.actual} component(s) and ${failure.signed} were signed`;
    case 'bad-signature':
      return `the ${failure.algorithm} signature does not verify`;
    case 'no-algorithm':
      return 'the signature carries no algorithm at all';
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
