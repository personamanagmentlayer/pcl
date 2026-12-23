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
  createPublicKey,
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
 *
 * `2` (ADR-040): a capability declaration carries its origin, an override is
 * granted by its implementation key, and the manifest gained `capability`
 * components.
 *
 * ADR-043 changed no tree a declaration already produced, so the version
 * stands: a capability field gained `bound`, which the digest omits when it
 * is null (`digestDeclaration`) — every field signed before hashes as it did
 * — and a parameter, a bound argument and the `parameters` component exist
 * only in declarations no earlier version could sign.
 *
 * ADR-085 leaves it standing for the same reason: `meta { }` is a member
 * kind of its own, present only in declarations that write it, and digested
 * with the rest of the declaration it describes.
 */
export const AST_DIGEST_VERSION = '2';

/**
 * The earlier AST versions a signature may be **migrated** from, each with
 * what changed since — the reason a verifier gives and the migration guide
 * explains. A version absent from here (a newer one, or an unknown one) is
 * never migrated: there is no rule to say what its digests meant.
 */
const SUPERSEDED_AST_DIGEST_VERSIONS: Readonly<
  Record<string, SupersededAstVersion>
> = {
  '1': {
    change:
      'version 2 also signs every capability the persona may invoke, interface fns included (ADR-040): under version 1 an edited interface changed a signed persona while its signature still verified',
    signedKinds: ['own', 'ancestor', 'fragment'],
  },
};

/**
 * The superseded version `version` names, if any. Read with `Object.hasOwn`:
 * the version comes from a signature file, and `"constructor"` must not find
 * `Object.prototype.constructor` and pass for a version this runtime knows.
 */
function supersededVersion(version: string): SupersededAstVersion | undefined {
  return Object.hasOwn(SUPERSEDED_AST_DIGEST_VERSIONS, version)
    ? SUPERSEDED_AST_DIGEST_VERSIONS[version]
    : undefined;
}

interface SupersededAstVersion {
  /** What the current version signs that this one did not, and why. */
  readonly change: string;
  /**
   * The component kinds this version signed. A component of one of these
   * kinds that the old signature lacks was added since; one of another kind
   * is newly covered, which only the format change explains.
   */
  readonly signedKinds: readonly ManifestComponent['kind'][];
}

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
  /**
   * `capability`: the declaration of one capability the persona may invoke,
   * by implementation key (ADR-040). An implementer's tools come from
   * interfaces no other component covers, so without it an edited interface
   * — a `fn` added, a shape widened — changed what a signed persona does
   * while its signature still verified.
   */
  readonly kind: 'own' | 'ancestor' | 'fragment' | 'capability' | 'parameters';
  readonly name: string;
  readonly digest: string;
}

/**
 * What a manifest signs besides a persona (ADR-067 U5): a team — its members,
 * merge, weights and any pinned table — or an experiment — its arms, shares
 * and seed. Absent for a persona, so a persona's manifest — and every
 * signature already written over one — is byte for byte what it was.
 */
export type SignedEntity = 'team' | 'experiment';

/** What gets signed: everything that decides what the persona does (D1). */
export interface SignatureManifest {
  readonly schema: typeof SIGNATURE_SCHEMA;
  readonly astVersion: string;
  /** The signed declaration's name — a persona's, or a team's or experiment's. */
  readonly persona: string;
  /** Absent for a persona. */
  readonly entity?: SignedEntity;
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
  /**
   * The signature is of another kind of declaration — a persona's presented
   * for a team of the same name, or the reverse (ADR-067 U5).
   */
  | {
      readonly kind: 'entity';
      readonly signed: SignedEntity | 'persona';
      readonly actual: SignedEntity | 'persona';
    }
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
      JSON.stringify(node, (key, value) =>
        key === 'span' ||
        // Lists of positions kept to report a repeated member in place
        // (`armsSpans`, ADR-067): positions, like `span`, and the file name
        // they carry differs between `pcl sign` and a host's load.
        (key.endsWith('Spans') && Array.isArray(value)) ||
        // A capability field that binds no parameter (ADR-043 D3) is the
        // field every earlier signature hashed: the key it gained is left
        // out, so no signature changes for a declaration that did not.
        (key === 'bound' && value === null) ||
        // A fragment composed immediately (ADR-053 A3): the key it gained is
        // left out, so no signature of a fragment that is not `on_demand`
        // changes. An on-demand one is digested whole — its tier-2 text and
        // each tier-3 file's path, size, SHA-256 and text (R1 D2).
        (key === 'onDemand' && value === null) ||
        // The SHA-256 and the identity of a SKILL.md the loader read
        // (ADR-081): derived from the text that is signed, as the fragment's
        // body, and added after signatures existed — left out so none changes.
        key === 'skillDigest' ||
        key === 'skillProvenance'
          ? undefined
          : value
      )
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

/**
 * Canonical bytes of any JSON value — sorted keys, no insignificant
 * whitespace, `undefined` fields dropped. What every PCL signature is taken
 * over: the persona manifest here, the audit log's anchors and purge records
 * (ADR-029), so there is one canonicalisation to trust, not two.
 */
export function canonicalJsonBytes(value: unknown): Buffer {
  return Buffer.from(canonicalJson(value), 'utf8');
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
  /**
   * Every capability the persona may invoke, by implementation key, in the
   * order `resolveEffectivePersona` reports them (ADR-040).
   */
  readonly capabilities: readonly {
    readonly name: string;
    readonly declaration: object;
  }[];
  /**
   * What the persona's parameters make of it (ADR-043 D10): each one's
   * class and the variant count. Null for a persona with none, which gains
   * no component.
   */
  readonly parameters?: object | null;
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
      ...input.capabilities.map((capability) => ({
        kind: 'capability' as const,
        name: capability.name,
        digest: digestDeclaration(capability.declaration),
      })),
      ...(input.parameters == null
        ? []
        : [
            {
              kind: 'parameters' as const,
              name: input.persona,
              digest: digestDeclaration(input.parameters),
            },
          ]),
    ],
  };
}

/**
 * Builds the manifest of a team or an experiment (ADR-067 U5): its own
 * declaration as loaded — every member, weight, share, seed and pinned
 * table's path and digest are in it. Its members are personas of their own,
 * each signed under its own manifest.
 */
export function buildDeclarationManifest(input: {
  readonly entity: SignedEntity;
  readonly name: string;
  readonly own: object;
}): SignatureManifest {
  return {
    schema: SIGNATURE_SCHEMA,
    astVersion: AST_DIGEST_VERSION,
    persona: input.name,
    entity: input.entity,
    components: [
      { kind: 'own', name: input.name, digest: digestDeclaration(input.own) },
    ],
  };
}

/**
 * Builds the manifest of one signed text identified by name, not by an AST
 * declaration (ADR-081, reinforced signatures): a remote skill version,
 * `@org/package/name@version`, and the canonical SHA-256 of the text fetched
 * under it (`canonicalSkillDigest`, `src/loader/skill-source.ts`). A skill is
 * Markdown, not a `PersonaDeclaration`, so `buildManifest` and
 * `buildDeclarationManifest` do not apply — this is the one other shape a
 * signature may cover, named here once so `pcl skill publish --sign` and
 * `pinnedSignatureProblem`'s `signatureCovering` agree on it without a second
 * manifest format.
 */
export function buildTextManifest(
  name: string,
  digest: string
): SignatureManifest {
  return {
    schema: SIGNATURE_SCHEMA,
    astVersion: AST_DIGEST_VERSION,
    persona: name,
    components: [{ kind: 'own', name, digest }],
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
  return {
    manifest,
    signer,
    signatures: signBytes(canonicalBytes(manifest), keys),
  };
}

/**
 * Signs `bytes` with every key supplied — the one signing primitive of PCL.
 *
 * `signManifest` signs a persona with it; the audit log's anchors and purge
 * records are signed with it too (ADR-029 D1), so the audit log adds no second
 * mechanism, no second key format and no second algorithm list.
 */
export function signBytes(
  bytes: Buffer,
  keys: Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>
): Partial<Record<SignatureAlgorithm, string>> {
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
  return signatures;
}

/** The cryptographic half of a verification: who signed, and did it verify. */
export interface BytesVerification {
  readonly ok: boolean;
  /** Algorithms that verified. Empty when `ok` is false. */
  readonly verified: readonly SignatureAlgorithm[];
  readonly failures: readonly VerificationFailure[];
  /** Both halves verified. */
  readonly hybrid: boolean;
}

/**
 * Verifies `signatures` over `bytes` for `signer` against the trusted keys,
 * with ADR-012's rules: an untrusted signer, a missing key, an algorithm this
 * runtime cannot check and a signature claiming nothing are failures, never
 * skips (D3, D4).
 */
export function verifyBytes(
  bytes: Buffer,
  signer: string,
  signatures: Readonly<Partial<Record<SignatureAlgorithm, string>>>,
  trusted: readonly TrustedSigner[]
): BytesVerification {
  const failures: VerificationFailure[] = [];
  const verified: SignatureAlgorithm[] = [];

  const signerEntry = trusted.find((entry) => entry.signer === signer);
  if (!signerEntry) {
    // An untrusted signer is a failure, not a reason to stop checking: the
    // caller gets every reason at once rather than one per run.
    failures.push({ kind: 'untrusted-signer', signer });
  }

  const claimed = SIGNATURE_ALGORITHMS.filter(
    (algorithm) => signatures[algorithm] !== undefined
  );
  if (claimed.length === 0) failures.push({ kind: 'no-algorithm' });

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
    const raw = Buffer.from(signatures[algorithm]!, 'base64');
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
 *
 * Across AST versions the components are not compared: their digests are
 * taken over different shapes, so every one would read "changed since it was
 * signed" — tampering, to a reader — when the one true statement is "signed
 * under another version: re-sign" (ADR-012 D2). The cryptography is still
 * checked, so a forged old signature is not reported as merely old.
 */
export function verifySignature(
  signature: DetachedSignature,
  actual: SignatureManifest,
  trusted: readonly TrustedSigner[]
): VerificationResult {
  const failures: VerificationFailure[] = [];

  const signedEntity = signature.manifest.entity ?? 'persona';
  const actualEntity = actual.entity ?? 'persona';
  if (signedEntity !== actualEntity) {
    failures.push({
      kind: 'entity',
      signed: signedEntity,
      actual: actualEntity,
    });
  }

  if (signature.manifest.astVersion !== actual.astVersion) {
    failures.push({
      kind: 'ast-version',
      signed: signature.manifest.astVersion,
      runtime: actual.astVersion,
    });
  } else {
    failures.push(...componentFailures(signature.manifest, actual));
  }

  const crypto = verifyBytes(
    canonicalBytes(signature.manifest),
    signature.signer,
    signature.signatures,
    trusted
  );
  failures.push(...crypto.failures);

  const ok = failures.length === 0 && crypto.ok;

  return {
    ok,
    verified: ok ? crypto.verified : [],
    failures,
    hybrid: ok && crypto.hybrid,
  };
}

/**
 * The manifest compared component by component, so a failure can name what
 * changed instead of saying "invalid" and sending a reader hunting.
 */
function componentFailures(
  signedManifest: SignatureManifest,
  actual: SignatureManifest
): VerificationFailure[] {
  const failures: VerificationFailure[] = [];
  const signed = signedManifest.components;
  if (signed.length !== actual.components.length) {
    failures.push({
      kind: 'component-count',
      signed: signed.length,
      actual: actual.components.length,
    });
  }
  const current = new Map(
    actual.components.map((entry) => [
      `${entry.kind}\u0000${entry.name}`,
      entry,
    ])
  );
  for (const component of signed) {
    const match = current.get(`${component.kind}\u0000${component.name}`);
    if (!match || match.digest !== component.digest) {
      failures.push({
        kind: 'component-changed',
        component,
        actual: match?.digest ?? null,
      });
    }
  }
  return failures;
}

/** What a migration was asked to do, and why it did or did not. */
export type SignatureMigration =
  /** Already signed under this runtime's AST version: nothing to migrate. */
  | { readonly status: 'current' }
  | {
      readonly status: 'migrated';
      readonly from: string;
      readonly signature: DetachedSignature;
      /**
       * Components the old version did not sign and the migrated signature
       * does — for version 1, every `capability`. The signer attests them by
       * migrating, so they are reported, never added in silence.
       */
      readonly newlyCovered: readonly ManifestComponent[];
    }
  | { readonly status: 'refused'; readonly reasons: readonly string[] };

/**
 * Re-signs a signature taken under a superseded AST version, as the **same
 * signer with the same keys**, over the manifest the program has now.
 *
 * A migration extends an approval across a format change; it never makes one.
 * So it refuses, naming why, unless all of this holds:
 *
 *   - the old version is one {@link SUPERSEDED_AST_DIGEST_VERSIONS} names;
 *   - the label is the one recorded, and a private key is supplied for every
 *     algorithm the old signature carries — and for no other, since a new
 *     half would carry no proof of continuity;
 *   - the old signature verifies under the public half of those very keys:
 *     whoever migrates holds the original signer's keys, so this is a
 *     re-sign, not a re-attribution;
 *   - every component the old version signed is in the program now with the
 *     same digest, and the program has no component of those kinds that was
 *     not signed: what was approved is what is there.
 *
 * The components the new version adds (`newlyCovered`) were, by definition,
 * never covered by the old signature; the caller reports them.
 */
export function migrateSignature(
  old: DetachedSignature,
  actual: SignatureManifest,
  signer: string,
  keys: Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>
): SignatureMigration {
  if (old.manifest.astVersion === actual.astVersion)
    return { status: 'current' };

  const reasons = [
    ...migrationFormatRefusals(old, actual, signer),
    ...migrationKeyRefusals(old, keys),
  ];
  if (reasons.length > 0) return { status: 'refused', reasons };

  const signedKinds = new Set(
    supersededVersion(old.manifest.astVersion)!.signedKinds
  );
  const continuity = continuityRefusals(old.manifest, actual, signedKinds);
  if (continuity.length > 0) return { status: 'refused', reasons: continuity };

  return {
    status: 'migrated',
    from: old.manifest.astVersion,
    signature: signManifest(actual, old.signer, keys),
    newlyCovered: actual.components.filter(
      (component) => !signedKinds.has(component.kind)
    ),
  };
}

function migrationFormatRefusals(
  old: DetachedSignature,
  actual: SignatureManifest,
  signer: string
): string[] {
  const reasons: string[] = [];
  const from = old.manifest.astVersion;
  if (supersededVersion(from) === undefined) {
    reasons.push(
      `signed under AST version ${from}, which this runtime (version ${actual.astVersion}) cannot migrate from — it migrates ${Object.keys(SUPERSEDED_AST_DIGEST_VERSIONS).join(', ')}. Verify it with the PCL that produced it, or approve the persona again with \`pcl sign\``
    );
  }
  if (old.manifest.schema !== SIGNATURE_SCHEMA) {
    reasons.push(
      `the signature's schema is "${String(old.manifest.schema)}", not ${SIGNATURE_SCHEMA}`
    );
  }
  if (old.manifest.persona !== actual.persona) {
    reasons.push(
      `the signature is for persona "${old.manifest.persona}", not "${actual.persona}"`
    );
  }
  if (old.signer !== signer) {
    reasons.push(
      `the signature was made by "${old.signer}", and --signer is "${signer}": a migration keeps the original signer`
    );
  }
  return reasons;
}

function migrationKeyRefusals(
  old: DetachedSignature,
  keys: Readonly<Partial<Record<SignatureAlgorithm, KeyObject>>>
): string[] {
  const reasons: string[] = [];
  const claimed = SIGNATURE_ALGORITHMS.filter(
    (a) => old.signatures[a] !== undefined
  );
  if (claimed.length === 0)
    return ['the signature carries no algorithm at all'];

  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const signedWith = claimed.includes(algorithm);
    const key = keys[algorithm];
    if (signedWith && !key) {
      reasons.push(
        `the original signature carries ${algorithm}, and no ${algorithm} private key was supplied: the migrated one must keep every half (--key-${algorithm})`
      );
    } else if (!signedWith && key) {
      reasons.push(
        `the original signature carries no ${algorithm} half, so a ${algorithm} key proves nothing about who signed it: migrate without it, then add it with \`pcl sign\``
      );
    } else if (key && key.type !== 'private') {
      reasons.push(
        `the ${algorithm} key supplied is a ${key.type} key; re-signing needs the private key`
      );
    }
  }
  if (reasons.length > 0) return reasons;

  // The old signature must verify under the public half of the keys supplied:
  // holding *a* key is not holding the signer's key.
  const publicKeys = Object.fromEntries(
    claimed.map((algorithm) => [algorithm, createPublicKey(keys[algorithm]!)])
  );
  const original = verifyBytes(
    canonicalBytes(old.manifest),
    old.signer,
    old.signatures,
    [{ signer: old.signer, keys: publicKeys }]
  );
  if (!original.ok) {
    return original.failures.map((failure) =>
      failure.kind === 'bad-signature'
        ? `the ${failure.algorithm} key supplied did not produce the original signature: a migration re-signs with the original signer's key, it never re-attributes a signature`
        : describeFailure(failure)
    );
  }
  return [];
}

function continuityRefusals(
  signedManifest: SignatureManifest,
  actual: SignatureManifest,
  signedKinds: ReadonlySet<ManifestComponent['kind']>
): string[] {
  const reasons: string[] = [];
  const current = new Map(
    actual.components.map((entry) => [
      `${entry.kind}\u0000${entry.name}`,
      entry,
    ])
  );
  const approved = new Set<string>();
  for (const component of signedManifest.components) {
    const id = `${component.kind}\u0000${component.name}`;
    approved.add(id);
    const match = current.get(id);
    if (!match) {
      reasons.push(
        `the ${component.kind} "${component.name}" was signed and is no longer part of this persona`
      );
    } else if (match.digest !== component.digest) {
      reasons.push(
        `the ${component.kind} "${component.name}" is not what was signed — it was edited, or its compiled form changed with the AST version (a fn that overrides an inherited one is keyed by its persona since version 2)`
      );
    }
  }
  for (const component of actual.components) {
    const id = `${component.kind}\u0000${component.name}`;
    if (signedKinds.has(component.kind) && !approved.has(id)) {
      reasons.push(
        `the ${component.kind} "${component.name}" is part of this persona and was not signed`
      );
    }
  }
  if (reasons.length > 0) {
    reasons.push(
      'a migration only carries an approval to a new format; review the persona and approve it again with `pcl sign`'
    );
  }
  return reasons;
}

/**
 * The command that migrates a signature, with the algorithms it carries —
 * `<file>`, `<label>` and the key paths are the reader's to fill.
 */
export function migrationCommand(
  algorithms: readonly SignatureAlgorithm[],
  file = '<file>',
  signer = '<label>'
): string {
  const keys = (algorithms.length > 0 ? algorithms : ['ed25519' as const])
    .map((algorithm) => `--key-${algorithm} <${algorithm} private key>`)
    .join(' ');
  return `pcl sign ${file} --migrate --signer ${signer} ${keys}`;
}

/**
 * An AST version mismatch, said as what it is — not tampering — with the
 * command that re-signs. A caller that knows the file, the signer and the
 * algorithms (the CLI) passes the exact command; `describeFailure` passes the
 * template.
 */
export function describeAstVersion(
  failure: Extract<VerificationFailure, { kind: 'ast-version' }>,
  command: string,
  note?: string
): string {
  const change = supersededVersion(failure.signed)?.change;
  if (change === undefined) {
    return `signed against AST version ${failure.signed}, which this runtime (version ${failure.runtime}) does not know: verify it with the PCL that produced it, or re-sign with \`pcl sign\` — a version mismatch is never read as tampering, nor accepted`;
  }
  return (
    `signed against AST version ${failure.signed}, this runtime reads ${failure.runtime} — not tampering: ${change}. ` +
    `Re-sign with the original signer's keys: \`${command}\`` +
    ` (${note === undefined ? '' : `${note}; `}docs/guides/SIGNATURE-MIGRATION.md)`
  );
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
      return describeAstVersion(
        failure,
        migrationCommand([]),
        'add --key-ml-dsa-65 if the signature is hybrid'
      );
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
    case 'entity':
      return `the signature is a ${failure.signed}'s, and it is presented for a ${failure.actual}: a signature attests one kind of declaration`;
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The shape `pcl sign` writes, checked before any field of a signature read
 * from a file or a registry is trusted: a signer label, a map of algorithm
 * to signature text, a manifest of named, digested components. One check for
 * every reader — a run's `--signatures`, `pcl sign --migrate`, and a remote
 * skill's cached signature (ADR-081).
 */
export function isDetachedSignature(
  value: unknown
): value is DetachedSignature {
  if (value === null || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.signer === 'string' &&
    isStringRecord(entry.signatures) &&
    isManifest(entry.manifest)
  );
}

function isStringRecord(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

function isManifest(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const manifest = value as Record<string, unknown>;
  return (
    typeof manifest.schema === 'string' &&
    typeof manifest.astVersion === 'string' &&
    typeof manifest.persona === 'string' &&
    Array.isArray(manifest.components) &&
    manifest.components.every((component: unknown) => {
      if (component === null || typeof component !== 'object') return false;
      const { kind, name, digest } = component as Record<string, unknown>;
      return (
        typeof kind === 'string' &&
        typeof name === 'string' &&
        typeof digest === 'string'
      );
    })
  );
}
