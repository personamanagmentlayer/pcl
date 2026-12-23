/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — signatures of remote skills: an opt-in policy that authenticates
 * origin, re-verified at every load (ADR-081, reinforced signatures)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Trust on first use pins a remote SKILL.md by its SHA-256; it says nothing
 * about who wrote it. A project that wants to know lists, in `pcl.json`
 * `skillSources.registry.signers`, the public keys each organisation signs
 * with (ADR-012's keys, the `--trusted-signer` spelling). For an organisation
 * listed there — and only there:
 *
 * - a skill without a signature is refused (`E_SEMANTIC_230`), at the fetch
 *   and at every load;
 * - a signature covers **one version**: a manifest component named
 *   `@org/package/name@version` whose digest is the canonical SHA-256 of that
 *   version's text. A signature of the head, of another version, or of other
 *   text does not cover what was fetched;
 * - it must verify against **that organisation's** keys — a key trusted for
 *   one organisation attests nothing for another;
 * - it is kept beside the cache, `.pcl/skills/<sha256>.sig` (an object of
 *   `@org/package/name@version` to detached signature, the shape `pcl sign`
 *   writes), and the synchronous resolver verifies it **every time the skill
 *   is loaded** — a pinned, cached skill is never trusted from a lock claim;
 * - `pcl-lock.json`'s `signer` is a record of what verified when the pin was
 *   written, for a reviewer's diff. The resolver derives the signer again
 *   and refuses a lock that says otherwise — never believes it.
 *
 * An organisation the policy does not list keeps trust on first use and its
 * SHA-256 pin: a signature it carries is informational, its lock `signer`
 * must be null (nothing verifies anything else).
 *
 * The cryptography is ADR-012's own (`verifyBytes`, `canonicalBytes`); the
 * key reading is `publicKeyFromPem`'s. Nothing here touches the network.
 *
 * @module @pcl/loader/skill-signature
 */

import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';

import {
  parseRemoteSkillSpecifier,
  SIGNER_LABEL,
  type SkillRegistrySource,
  type SkillSignerKey,
} from '../build/skill-sources';
import { publicKeyFromPem } from '../security/public-key';
import {
  canonicalBytes,
  describeFailure,
  isDetachedSignature,
  verifyBytes,
  type DetachedSignature,
  type SignatureAlgorithm,
  type TrustedSigner,
} from '../security/signature';
import { ErrorCode, type ErrorCodeType } from '../types';
import { confinedPath, decodeText, readBounded } from './project-file';

/** Where pinned remote skills are cached, under the entry's root (R4.1). */
export const PINNED_CACHE_DIR = '.pcl/skills';

/** The largest signature file read: several hybrid signatures fit well under it. */
const MAX_SIGNATURE_FILE_BYTES = 256 * 1024;

/** The largest public key file read (an ML-DSA-65 public key is under 3 KiB of PEM). */
const MAX_KEY_FILE_BYTES = 16 * 1024;

/** A problem with a remote skill's signature, as a refusal says it. */
export interface SignatureProblem {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
}

/** `@org/package/name@version`: what a skill signature's component names. */
export function skillVersionIdentity(slug: string, version: string): string {
  return `${slug}@${version}`;
}

/** The cached signature file of the text whose digest is `digest`, project-relative. */
export function signatureFileOf(digest: string): string {
  return `${PINNED_CACHE_DIR}/${digest}.sig`;
}

/** The organisation (without `@`) a slug belongs to; null when it is no slug. */
export function organisationOf(slug: string): string | null {
  return parseRemoteSkillSpecifier(slug)?.org ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                     What a signature must be to cover a version
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `value` as a signature of exactly `slug@version` with text `digest`, or why
 * it is not: the shape `pcl sign` writes, a printable signer label (R7.2 —
 * a registry supplies it), and a component naming that version whose digest
 * is that text's. The cryptography is `verifySkillSignature`'s.
 */
export function signatureCovering(
  value: unknown,
  slug: string,
  version: string,
  digest: string
):
  | { readonly ok: true; readonly signature: DetachedSignature }
  | { readonly ok: false; readonly reason: string } {
  const identity = skillVersionIdentity(slug, version);
  if (!isDetachedSignature(value)) {
    return {
      ok: false,
      reason: `the signature of ${identity} is not a pcl.signature.v1 detached signature`,
    };
  }
  if (!SIGNER_LABEL.test(value.signer)) {
    return {
      ok: false,
      reason: `${identity} carries a signature whose signer is not a signer label`,
    };
  }
  const covers = value.manifest.components.some(
    (component) => component.name === identity && component.digest === digest
  );
  if (!covers) {
    return {
      ok: false,
      reason: `${identity} carries a signature by ${value.signer} that does not cover this text at this version`,
    };
  }
  return { ok: true, signature: value };
}

/**
 * ADR-012's verification of `signature` against `trusted` — an untrusted
 * signer, a missing key, an algorithm this runtime cannot check and a
 * signature claiming nothing are failures, never skips. Null when it
 * verifies; otherwise why not.
 */
export function signatureFailure(
  signature: DetachedSignature,
  trusted: readonly TrustedSigner[]
): string | null {
  const verified = verifyBytes(
    canonicalBytes(signature.manifest),
    signature.signer,
    signature.signatures,
    trusted
  );
  if (verified.ok) return null;
  return verified.failures.map(describeFailure).join('; ');
}

// ─────────────────────────────────────────────────────────────────────────────
//                 Reading the keys and the cached signatures (sync)
// ─────────────────────────────────────────────────────────────────────────────

export type SignerKeysReading =
  | { readonly ok: true; readonly signers: readonly TrustedSigner[] }
  | { readonly ok: false; readonly message: string };

/**
 * The keys one organisation's policy names, read from the project — each
 * file confined to `root` (no link out, no hard link), bounded, UTF-8, a
 * public key of an ADR-012 algorithm, a private key refused — grouped by
 * signer label, one key per algorithm per label. One unreadable key refuses
 * them all: a policy half read would verify against less than it says.
 */
export function readSignerKeys(
  root: string,
  org: string,
  keys: readonly SkillSignerKey[]
): SignerKeysReading {
  const grouped = new Map<
    string,
    Partial<Record<SignatureAlgorithm, KeyObject>>
  >();
  for (const { label, path } of keys) {
    const read = readKeyText(root, path);
    if (typeof read !== 'string') {
      return {
        ok: false,
        message: `skillSources.registry.signers.@${org}: ${read.message}`,
      };
    }
    const key = publicKeyFromPem(read, path);
    if ('error' in key) {
      return {
        ok: false,
        message: `skillSources.registry.signers.@${org}: ${key.error}`,
      };
    }
    const held = grouped.get(label) ?? {};
    if (held[key.algorithm] !== undefined) {
      return {
        ok: false,
        message: `skillSources.registry.signers.@${org} gives ${label} two ${key.algorithm} keys: one signer holds one key per algorithm`,
      };
    }
    held[key.algorithm] = key.key;
    grouped.set(label, held);
  }
  return {
    ok: true,
    signers: [...grouped].map(([signer, held]) => ({ signer, keys: held })),
  };
}

function readKeyText(
  root: string,
  path: string
): string | { readonly message: string } {
  const confined = confinedPath(root, join(root, ...path.split('/')), path);
  if (!confined.ok) return { message: confined.message };
  const bytes = readBounded(confined.real, path, {
    maxBytes: MAX_KEY_FILE_BYTES,
    singleLink: true,
  });
  if (!bytes.ok) return { message: bytes.message };
  const decoded = decodeText(bytes.bytes, path);
  return decoded.ok ? decoded.text : { message: decoded.message };
}

export type CachedSignatures =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'read';
      readonly entries: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'refused'; readonly message: string };

/**
 * `.pcl/skills/<digest>.sig` under `root`: an object of
 * `@org/package/name@version` to signature, read confined and bounded, its
 * own properties only (a version named `constructor` finds nothing of
 * `Object.prototype`). Absent is said apart from unreadable.
 */
export function readCachedSignatures(
  root: string,
  digest: string
): CachedSignatures {
  const rel = signatureFileOf(digest);
  const confined = confinedPath(root, join(root, ...rel.split('/')), rel);
  if (!confined.ok) {
    return 'missing' in confined && confined.missing === true
      ? { kind: 'absent' }
      : { kind: 'refused', message: confined.message };
  }
  const bytes = readBounded(confined.real, rel, {
    maxBytes: MAX_SIGNATURE_FILE_BYTES,
    singleLink: true,
  });
  if (!bytes.ok) return { kind: 'refused', message: bytes.message };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.bytes.toString('utf8'));
  } catch {
    return { kind: 'refused', message: `${rel} is not JSON` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      kind: 'refused',
      message: `${rel} is not an object of skill version to signature`,
    };
  }
  return {
    kind: 'read',
    entries: Object.assign(Object.create(null) as object, parsed) as Record<
      string,
      unknown
    >,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                The check the resolver makes at every load
// ─────────────────────────────────────────────────────────────────────────────

/** What the load-time check reads: the entry's root and configuration, and the pin. */
export interface PinnedSignatureInput {
  readonly root: string;
  readonly registry: SkillRegistrySource;
  /** One organisation's keys, read once per load. */
  readonly signerKeys: (org: string) => SignerKeysReading;
  readonly slug: string;
  readonly version: string;
  /** The canonical SHA-256 of the cached text, already equal to the pin's. */
  readonly digest: string;
  /** `signer` as `pcl-lock.json` records it — a claim, compared, never believed. */
  readonly recorded: string | null;
}

/**
 * Null when the pinned skill passes the project's signature policy as it is
 * **now**; otherwise the refusal. For an organisation `signers` lists: the
 * cached signature of exactly this version and text, verified against that
 * organisation's keys, its signer equal to the lock's. For one it does not
 * list: nothing is required, and a lock claiming a signer is refused — no
 * verification stands behind it.
 */
export function pinnedSignatureProblem(
  input: PinnedSignatureInput
): SignatureProblem | null {
  const identity = skillVersionIdentity(input.slug, input.version);
  const org = organisationOf(input.slug) ?? '';
  const policy = input.registry.signers.get(org);
  if (policy === undefined) {
    return input.recorded === null
      ? null
      : refused(
          `pcl-lock.json records ${identity} as signed by ${input.recorded}, and skillSources.registry.signers lists no key for @${org}: nothing verifies that claim`,
          `Add @${org}'s keys to skillSources.registry.signers in pcl.json to require its signature, or set this entry's "signer" to null`
        );
  }
  const keys = input.signerKeys(org);
  if (!keys.ok) {
    return {
      code: ErrorCode.SEMANTIC_SKILL_SOURCES_CONFIG_INVALID,
      message: keys.message,
      suggestion:
        'Name a public key file of the project for each signer: <label>=<path relative to pcl.json> (pcl keygen writes <prefix>.<algorithm>.pub)',
    };
  }
  const file = signatureFileOf(input.digest);
  const cached = readCachedSignatures(input.root, input.digest);
  if (cached.kind === 'refused') {
    return refused(
      `${identity} requires a signature (skillSources.registry.signers lists @${org}), and ${cached.message}`,
      `Delete ${file} and run pcl check or pcl install to fetch the signature again`
    );
  }
  const entry = cached.kind === 'read' ? cached.entries[identity] : undefined;
  if (entry === undefined) {
    return refused(
      `${identity} requires a signature (skillSources.registry.signers lists @${org}), and none is cached in ${file}`,
      `Run pcl check or pcl install to fetch it with the skill — a registry that serves none is refused — or remove @${org} from skillSources.registry.signers`
    );
  }
  return verifiedAgainstPolicy(entry, input, keys.signers, org);
}

function verifiedAgainstPolicy(
  entry: unknown,
  input: PinnedSignatureInput,
  signers: readonly TrustedSigner[],
  org: string
): SignatureProblem | null {
  const identity = skillVersionIdentity(input.slug, input.version);
  const covering = signatureCovering(
    entry,
    input.slug,
    input.version,
    input.digest
  );
  if (!covering.ok) {
    return refused(
      `${covering.reason} (${signatureFileOf(input.digest)})`,
      'Delete the cached signature and run pcl check or pcl install to fetch the published one'
    );
  }
  const failure = signatureFailure(covering.signature, signers);
  if (failure !== null) {
    return refused(
      `${identity} carries a signature by ${covering.signature.signer} that does not verify against @${org}'s keys in skillSources.registry.signers: ${failure}`,
      `Investigate the artefact, or trust the signer's key for @${org} in skillSources.registry.signers`
    );
  }
  if (covering.signature.signer !== input.recorded) {
    return refused(
      `pcl-lock.json records ${identity} as signed by ${input.recorded ?? 'nobody (null)'}, and its signature verifies for ${covering.signature.signer}`,
      'Run pcl check or pcl install to record the signer again: pcl-lock.json\'s "signer" is derived from the verification, never trusted'
    );
  }
  return null;
}

/**
 * What the load-time check of a pinned skill read, for hot reload to watch
 * (ADR-081 D11): its cached signature and its organisation's key files, when
 * the policy lists that organisation; nothing otherwise. Absolute paths.
 */
export function signatureWatchFiles(
  root: string,
  registry: SkillRegistrySource,
  slug: string,
  digest: string
): string[] {
  const policy = registry.signers.get(organisationOf(slug) ?? '');
  if (policy === undefined) return [];
  return [signatureFileOf(digest), ...policy.map((key) => key.path)].map(
    (rel) => join(root, ...rel.split('/'))
  );
}

function refused(message: string, suggestion: string): SignatureProblem {
  return {
    code: ErrorCode.SEMANTIC_SKILL_SIGNATURE_REFUSED,
    message,
    suggestion,
  };
}
