/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL HTTP — the certificate this server terminates TLS with (ADR-049 B7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The execution route spends a model budget on a bearer token: on the wire in
 * clear, the token is anyone's who can read the network. So beyond this
 * machine the server terminates TLS **itself**, TLS 1.3 only, and refuses to
 * start without a certificate. Credit given to a proxy in front — an
 * `X-Forwarded-Proto` header — is refused by design: the header is forgeable
 * by any caller that reaches the port, and the security would rest on a
 * component PCL does not see (ADR-033, ADR-049 « Alternatives écartées »).
 *
 * The certificate and its key are files the environment names, both or
 * neither; never their content in a variable, never a flag.
 *
 * @module @pcl/http/utils/tls
 */

import { readFileSync } from 'node:fs';

/** The variables naming the certificate chain and its private key (PEM). */
export const TLS_ENV = {
  cert: 'PCL_HTTP_TLS_CERT',
  key: 'PCL_HTTP_TLS_KEY',
} as const;

/** The oldest protocol version this server negotiates. */
export const TLS_MIN_VERSION = 'TLSv1.3' as const;

export type TlsConfiguration =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'configured';
      readonly cert: Buffer;
      readonly key: Buffer;
    }
  | {
      readonly kind: 'invalid';
      /** What is wrong, naming variables — never a value or a file's content. */
      readonly problem: string;
    };

/**
 * Read the certificate the environment designates: `absent` when neither
 * variable is set, `invalid` when one is missing or a file cannot be read.
 */
export function readTlsConfiguration(
  env: NodeJS.ProcessEnv = process.env
): TlsConfiguration {
  const certPath = env[TLS_ENV.cert]?.trim() ?? '';
  const keyPath = env[TLS_ENV.key]?.trim() ?? '';
  if (certPath === '' && keyPath === '') return { kind: 'absent' };
  if (certPath === '' || keyPath === '') {
    return {
      kind: 'invalid',
      problem: `is incomplete: ${certPath === '' ? TLS_ENV.cert : TLS_ENV.key} is not set`,
    };
  }
  try {
    return {
      kind: 'configured',
      cert: readFileSync(certPath),
      key: readFileSync(keyPath),
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'an error';
    return {
      kind: 'invalid',
      problem: `cannot be read (${code}): check the files ${TLS_ENV.cert} and ${TLS_ENV.key} name`,
    };
  }
}

/** True for an address only this machine reaches. */
export function isLoopbackHost(host: string): boolean {
  const normalised = host.trim().toLowerCase();
  return (
    normalised === '127.0.0.1' ||
    normalised === '::1' ||
    normalised === 'localhost' ||
    normalised === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(normalised)
  );
}
