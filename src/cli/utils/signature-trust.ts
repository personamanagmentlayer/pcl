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
import type { KeyObject } from 'node:crypto';

import { publicKeyFromPem } from '../../security/public-key';
import {
  isDetachedSignature,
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

  const trusted = loadTrustedSigners(signers, cwd);
  if ('error' in trusted) return trusted;

  return {
    trust: {
      requireSignatures: true,
      signatures,
      trustedSigners: trusted.keys,
      requireHybridSignatures: flags.requireHybrid === true,
    },
  };
}

/**
 * `--trusted-signer <label>=<public-key.pem>` entries, as keys: one per
 * algorithm per signer, a private key refused. What a run verifies persona
 * signatures against. A remote skill is verified against its organisation's
 * keys in `pcl.json` `skillSources.registry.signers` instead (ADR-081), read
 * through the same `publicKeyFromPem`.
 */
export function loadTrustedSigners(
  signers: readonly string[],
  cwd: string
): { readonly keys: readonly TrustedSigner[] } | { readonly error: string } {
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
    keys: [...trusted].map(([signer, keys]) => ({ signer, keys })),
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
  // One reading of a key for a run and for a project's skill signers
  // (ADR-081): named by its path only, the key itself never echoed.
  return publicKeyFromPem(pem, path);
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
