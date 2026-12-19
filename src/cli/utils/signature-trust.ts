/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the signatures a command-line host hands its runtime (ADR-012, ADR-030)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl sign` writes a detached signature per persona; a runtime verifies one
 * only when its host passes it with the public keys it trusts (ADR-012 D5) —
 * and a `risk: critical` persona does not load without one (ADR-030 D23).
 * `pcl run`, `pcl eval`, `pcl serve`, `pcl repl` and `pcl cmd` are such hosts, and read
 * them here, one way for all of them:
 *
 * - `--signatures <file.sig>` (repeatable) — what `pcl sign` wrote.
 * - `--trusted-signer <label>=<public-key.pem>` (repeatable) — a key the run
 *   trusts for the signer `label`; its algorithm is read from the key. Give
 *   the label twice to trust both halves of a hybrid pair.
 * - `--require-hybrid` — refuse a signature whose post-quantum half is absent.
 *
 * Giving signatures turns verification on for **every** persona the program
 * loads (`requireSignatures`): a signature handed to a run and then not
 * checked would be a guarantee the operator believes in and nothing holds.
 * A private key is refused: a run is given public keys only, so it can never
 * mint the approval it checks (ADR-012 D8).
 *
 * @module @pcl/cli/utils/signature-trust
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import {
  SIGNATURE_ALGORITHMS,
  type DetachedSignature,
  type SignatureAlgorithm,
  type TrustedSigner,
} from '../../security/signature';

export interface SignatureTrustFlags {
  /** `--signatures <file.sig>`, repeatable. */
  readonly signatures?: readonly string[];
  /** `--trusted-signer <label>=<public-key.pem>`, repeatable. */
  readonly trustedSigners?: readonly string[];
  /** `--require-hybrid`. */
  readonly requireHybrid?: boolean;
}

/** The `RuntimeConfig` keys this sets, spread as they are. */
export interface SignatureTrust {
  readonly requireSignatures: true;
  readonly signatures: ReadonlyMap<string, DetachedSignature>;
  readonly trustedSigners: readonly TrustedSigner[];
  readonly requireHybridSignatures: boolean;
}

/**
 * What the flags configure, `{ trust: null }` when none is given, or the
 * refusal — never a partial trust: one unreadable file or key refuses all.
 */
export function openSignatureTrust(
  flags: SignatureTrustFlags,
  cwd: string
): { readonly trust: SignatureTrust | null } | { readonly error: string } {
  const files = flags.signatures ?? [];
  const signers = flags.trustedSigners ?? [];
  if (files.length === 0 && signers.length === 0) {
    return flags.requireHybrid === true
      ? {
          error:
            '--require-hybrid applies to the signatures --signatures gives, and none is given',
        }
      : { trust: null };
  }
  if (files.length === 0) {
    return {
      error:
        '--trusted-signer trusts keys for the signatures --signatures gives, and none is given: pass --signatures <file.sig> (written by pcl sign)',
    };
  }
  if (signers.length === 0) {
    return {
      error:
        '--signatures needs --trusted-signer <label>=<public-key.pem>: a signature checked against no key proves nothing',
    };
  }

  const signatures = new Map<string, DetachedSignature>();
  const from = new Map<string, string>();
  for (const file of files) {
    const read = readSignatureFile(resolve(cwd, file));
    if (!read.ok) return { error: `--signatures ${file}: ${read.error}` };
    for (const [persona, entry] of Object.entries(read.value)) {
      if (!isDetachedSignature(entry)) {
        return {
          error: `--signatures ${file}: the entry for ${JSON.stringify(persona)} is not a pcl.signature.v1 detached signature`,
        };
      }
      const earlier = from.get(persona);
      if (earlier !== undefined) {
        return {
          error: `--signatures signs ${JSON.stringify(persona)} twice, in ${earlier} and ${file}: give one signature per persona`,
        };
      }
      from.set(persona, file);
      signatures.set(persona, entry);
    }
  }

  const trusted = new Map<
    string,
    Partial<Record<SignatureAlgorithm, KeyObject>>
  >();
  for (const entry of signers) {
    const separator = entry.indexOf('=');
    const label = separator < 0 ? '' : entry.slice(0, separator).trim();
    const path = separator < 0 ? '' : entry.slice(separator + 1).trim();
    if (label === '' || path === '') {
      return {
        error: `--trusted-signer ${JSON.stringify(entry).slice(0, 80)}: expected <label>=<public-key.pem>, the label pcl sign --signer recorded`,
      };
    }
    const key = loadPublicKey(resolve(cwd, path));
    if ('error' in key)
      return { error: `--trusted-signer ${label}: ${key.error}` };
    const keys = trusted.get(label) ?? {};
    if (keys[key.algorithm] !== undefined) {
      return {
        error: `--trusted-signer ${label} is given two ${key.algorithm} keys: one signer holds one key per algorithm`,
      };
    }
    keys[key.algorithm] = key.key;
    trusted.set(label, keys);
  }

  return {
    trust: {
      requireSignatures: true,
      signatures,
      trustedSigners: [...trusted].map(([signer, keys]) => ({ signer, keys })),
      requireHybridSignatures: flags.requireHybrid === true,
    },
  };
}

/** A public key file, its algorithm read from the key; a private key is refused. */
function loadPublicKey(
  path: string
):
  | { readonly key: KeyObject; readonly algorithm: SignatureAlgorithm }
  | { readonly error: string } {
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch (error) {
    return { error: `cannot read ${path}: ${describe(error)}` };
  }
  if (isPrivateKey(pem)) {
    // Named by its path only: the key itself is never echoed.
    return {
      error: `${path} holds a private key; a run is given the public key only (pcl keygen writes it as <prefix>.<algorithm>.pub), so it can never sign what it checks (ADR-012 D8)`,
    };
  }
  let key: KeyObject;
  try {
    key = createPublicKey(pem);
  } catch (error) {
    return { error: `${path} is not a public key: ${describe(error)}` };
  }
  const algorithm = SIGNATURE_ALGORITHMS.find(
    (candidate) => candidate === key.asymmetricKeyType
  );
  if (algorithm === undefined) {
    return {
      error: `${path} is a ${key.asymmetricKeyType ?? 'non-asymmetric'} key, and a signature is verified with ${SIGNATURE_ALGORITHMS.join(' or ')}`,
    };
  }
  return { key, algorithm };
}

function isPrivateKey(pem: string): boolean {
  try {
    createPrivateKey(pem);
    return true;
  } catch {
    return false;
  }
}

/** A signature file `pcl sign` writes: a JSON object of persona name to signature. */
export function readSignatureFile(
  path: string
):
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      error: `cannot read the signature at ${path}: ${describe(error)}`,
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: `${path} is not a signature file: expected an object of persona name to signature`,
    };
  }
  // Own properties only: a persona named "constructor" must not find
  // Object.prototype's and read it as its signature.
  return {
    ok: true,
    value: Object.assign(Object.create(null) as object, parsed) as Record<
      string,
      unknown
    >,
  };
}

/** The shape `pcl sign` writes, checked before any field of it is trusted. */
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
