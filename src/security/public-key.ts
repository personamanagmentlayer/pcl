/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading a trusted public key (ADR-012 D3, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One reading of a PEM public key for every place PCL is handed one: the
 * `--trusted-signer <label>=<key.pem>` flags of a run, and the
 * `skillSources.registry.signers` policy of a project (ADR-081). The
 * algorithm is read from the key itself — one of ADR-012's algorithms — and
 * a private key is refused: a verifier is given public keys only, so it can
 * never mint the signature it checks (D8). Nothing here reads a file: each
 * caller reads the text its own way (a run from its working directory, the
 * loader confined to the project) and hands it in.
 *
 * @module @pcl/security/public-key
 */

import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import { SIGNATURE_ALGORITHMS, type SignatureAlgorithm } from './signature';

/** A public key and the ADR-012 algorithm it verifies, or why it is none. */
export type PublicKeyReading =
  | { readonly key: KeyObject; readonly algorithm: SignatureAlgorithm }
  | { readonly error: string };

/**
 * The public key `pem` holds. `shown` names where it was read (a path), never
 * the key: neither a private key nor a public one is ever echoed.
 */
export function publicKeyFromPem(pem: string, shown: string): PublicKeyReading {
  if (isPrivateKey(pem)) {
    return {
      error: `${shown} holds a private key; a verifier is given the public key only (pcl keygen writes it as <prefix>.<algorithm>.pub), so it can never sign what it checks (ADR-012 D8)`,
    };
  }
  let key: KeyObject;
  try {
    key = createPublicKey(pem);
  } catch {
    return { error: `${shown} is not a public key in PEM form` };
  }
  const algorithm = SIGNATURE_ALGORITHMS.find(
    (candidate) => candidate === key.asymmetricKeyType
  );
  if (algorithm === undefined) {
    return {
      error: `${shown} is a ${key.asymmetricKeyType ?? 'non-asymmetric'} key, and a signature is verified with ${SIGNATURE_ALGORITHMS.join(' or ')}`,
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
