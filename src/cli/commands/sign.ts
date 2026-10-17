/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl sign` and `pcl verify` (ADR-012, ROADMAP 11.2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The CLI owns the files and the keys, which is the whole reason signing lives
 * here and not in a session: a private key read by a long-running runtime would
 * let that runtime mint the very approval it is meant to be checked against
 * (ADR-012 D8). `security sign` refuses for exactly that reason and points
 * here.
 *
 * What is signed is a **manifest** — the persona's own declaration, its
 * ancestors nearest-first, and the fragments it composes — because a parent
 * carries values, constraints and an ARAL boundary, and changing one changes
 * the child while its own file stays byte-identical (ADR-012 D1).
 *
 * @module @pcl/cli/commands/sign
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createPrivateKey, createPublicKey } from 'node:crypto';

import type * as AST from '../../ast';
import { parse } from '../../parser';
import { analyze } from '../../semantic';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import { resolveEffectivePersona } from '../../compose/persona-inheritance';
import { desugarCapabilities } from '../../compose/capability-desugar';
import {
  algorithmAvailable,
  buildManifest,
  describeFailure,
  generateSigningKey,
  signManifest,
  verifySignature,
  SIGNATURE_ALGORITHMS,
  type DetachedSignature,
  type SignatureAlgorithm,
  type TrustedSigner,
} from '../../security/signature';

/** Exit codes, so a script can tell a bad signature from a bad invocation. */
export const SIGN_EXIT = {
  OK: 0,
  /** The artefact does not verify, or could not be signed. */
  FAILED: 1,
  /** The command was used wrongly. */
  USAGE: 2,
} as const;

export interface SignOptions {
  /** Private key files, one per algorithm. At least one is required. */
  readonly keys: Readonly<Partial<Record<SignatureAlgorithm, string>>>;
  /** The label recorded in the signature and matched against trusted keys. */
  readonly signer: string;
  /** Where to write. Defaults to `<file>.sig`. */
  readonly out?: string;
  readonly json?: boolean;
}

export interface VerifyOptions {
  /** Public key files, one per algorithm. */
  readonly keys: Readonly<Partial<Record<SignatureAlgorithm, string>>>;
  readonly signer: string;
  /** Where to read the signature from. Defaults to `<file>.sig`. */
  readonly signature?: string;
  /** Fail unless the post-quantum half verifies too (ADR-012 D3). */
  readonly requireHybrid?: boolean;
  readonly json?: boolean;
}

/** `pcl keygen` — a key pair per algorithm, written as PEM. */
export function keygenCommand(
  prefix: string,
  options: { readonly json?: boolean } = {}
): number {
  const written: string[] = [];

  for (const algorithm of SIGNATURE_ALGORITHMS) {
    if (!algorithmAvailable(algorithm)) {
      // Named, never skipped silently: a host that ends up with only half a key
      // pair must know which half, and why.
      report(options.json, {
        ok: false,
        error: `this runtime cannot generate a ${algorithm} key (ML-DSA needs OpenSSL 3.5: Node 24+ has it, Node 22 does not)`,
      });
      continue;
    }
    const pair = generateSigningKey(algorithm);
    const priv = `${prefix}.${algorithm}.key`;
    const pub = `${prefix}.${algorithm}.pub`;
    writeFileSync(
      priv,
      pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      { mode: 0o600 }
    );
    writeFileSync(
      pub,
      pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    );
    written.push(priv, pub);
  }

  if (written.length === 0) return SIGN_EXIT.FAILED;
  report(options.json, { ok: true, written });
  return SIGN_EXIT.OK;
}

/** `pcl sign <file>` — one detached signature per persona in the file. */
export function signCommand(file: string, options: SignOptions): number {
  const personas = personasOf(file);
  if (!personas.ok) return personas.code;

  const keys: Partial<
    Record<SignatureAlgorithm, ReturnType<typeof createPrivateKey>>
  > = {};
  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const path = options.keys[algorithm];
    if (!path) continue;
    keys[algorithm] = createPrivateKey(readFileSync(path, 'utf8'));
  }
  if (Object.keys(keys).length === 0) {
    report(options.json, {
      ok: false,
      error: `no signing key: pass --key-ed25519 and/or --key-ml-dsa-65`,
    });
    return SIGN_EXIT.USAGE;
  }

  const signatures: Record<string, DetachedSignature> = {};
  for (const persona of personas.value) {
    signatures[persona.name] = signManifest(
      manifestFor(persona, personas.value),
      options.signer,
      keys
    );
  }

  const out = options.out ?? `${file}.sig`;
  writeFileSync(out, `${JSON.stringify(signatures, null, 2)}\n`);

  const algorithms = Object.keys(keys);
  report(options.json, {
    ok: true,
    out,
    signed: Object.keys(signatures),
    algorithms,
    // Said plainly rather than left for a reader to infer from the key list: a
    // classical-only signature carries no post-quantum protection.
    hybrid: SIGNATURE_ALGORITHMS.every((a) => algorithms.includes(a)),
  });
  return SIGN_EXIT.OK;
}

/** `pcl verify <file>` — does every persona in it match its signature? */
export function verifyCommand(file: string, options: VerifyOptions): number {
  const personas = personasOf(file);
  if (!personas.ok) return personas.code;

  const path = options.signature ?? `${file}.sig`;
  let stored: Record<string, DetachedSignature>;
  try {
    stored = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      DetachedSignature
    >;
  } catch (error) {
    report(options.json, {
      ok: false,
      error: `cannot read the signature at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return SIGN_EXIT.FAILED;
  }

  const trusted: readonly TrustedSigner[] = [
    {
      signer: options.signer,
      keys: Object.fromEntries(
        SIGNATURE_ALGORITHMS.flatMap((algorithm) => {
          const keyPath = options.keys[algorithm];
          return keyPath
            ? [[algorithm, createPublicKey(readFileSync(keyPath, 'utf8'))]]
            : [];
        })
      ),
    },
  ];

  const results: Record<string, unknown> = {};
  let failed = false;

  for (const persona of personas.value) {
    const signature = stored[persona.name];
    if (!signature) {
      // "No signature" is never "nothing to check".
      results[persona.name] = { ok: false, reasons: ['no signature'] };
      failed = true;
      continue;
    }

    const outcome = verifySignature(
      signature,
      manifestFor(persona, personas.value),
      trusted
    );
    const hybridShortfall = options.requireHybrid === true && !outcome.hybrid;
    if (!outcome.ok || hybridShortfall) failed = true;

    results[persona.name] = {
      ok: outcome.ok && !hybridShortfall,
      verified: outcome.verified,
      hybrid: outcome.hybrid,
      reasons: [
        ...outcome.failures.map(describeFailure),
        ...(hybridShortfall
          ? ['the post-quantum half is required and was not signed']
          : []),
      ],
    };
  }

  report(options.json, { ok: !failed, personas: results });
  return failed ? SIGN_EXIT.FAILED : SIGN_EXIT.OK;
}

interface LoadedPersona {
  readonly name: string;
  readonly declaration: AST.PersonaDeclaration;
}

/**
 * The personas of a file, **after `pcl check`**.
 *
 * Signing a file that does not compile would authenticate something that
 * cannot run — an approval of nothing. The analyzer runs first for the same
 * reason hot reload runs it before swapping.
 */
function personasOf(
  file: string
): { ok: true; value: readonly LoadedPersona[] } | { ok: false; code: number } {
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch (error) {
    console.error(
      `Error: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`
    );
    return { ok: false, code: SIGN_EXIT.USAGE };
  }

  const parsed = parse(source, { source: file });
  if (!parsed.ok || parsed.value.errors.length > 0) {
    const first = parsed.ok
      ? parsed.value.errors[0]?.message
      : String(parsed.error);
    console.error(`Error: ${file} does not parse: ${first ?? 'unknown error'}`);
    return { ok: false, code: SIGN_EXIT.FAILED };
  }

  const implementations = implementationsFrom(dirname(resolve(file)));
  if (!implementations.ok) {
    console.error(`Error: ${file}: ${implementations.error}`);
    return { ok: false, code: SIGN_EXIT.FAILED };
  }
  const analysis = analyze(parsed.value.program, {
    source: file,
    capabilityImplementations: implementations.resolver,
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) {
    console.error(
      `Error: ${file} does not pass pcl check: ${errors[0]?.message ?? ''}`
    );
    return { ok: false, code: SIGN_EXIT.FAILED };
  }

  // Signed as the runtime loads them: a persona's `fn` is a capability grant
  // (ADR-026 D3), and a manifest over the raw parse would authenticate a
  // persona whose grants are not the ones that run.
  const personas = desugarCapabilities(parsed.value.program)
    .program.statements.filter(
      (statement) => statement.kind === 'PersonaDeclaration'
    )
    .map((statement) => {
      const declaration = statement as AST.PersonaDeclaration;
      return { name: declaration.id.name, declaration };
    });

  if (personas.length === 0) {
    console.error(`Error: ${file} declares no persona to sign`);
    return { ok: false, code: SIGN_EXIT.USAGE };
  }

  return { ok: true, value: personas };
}

/** The manifest of one persona, ancestors resolved within the same file. */
function manifestFor(
  persona: LoadedPersona,
  all: readonly LoadedPersona[]
): ReturnType<typeof buildManifest> {
  const lookup = (name: string): AST.PersonaDeclaration | null =>
    all.find((entry) => entry.name === name)?.declaration ?? null;

  const effective = resolveEffectivePersona(persona.declaration, lookup);

  return buildManifest({
    persona: persona.name,
    own: persona.declaration,
    ancestors: effective.ancestry.flatMap((name) => {
      const declaration = lookup(name);
      return declaration ? [{ name, declaration }] : [];
    }),
    // Fragments come from the host at run time (ADR-009 D7), so a file-level
    // signature covers the ones the file itself declares. A fragment the host
    // injects is outside what this file can attest to, and the runtime's
    // verification — which sees them — is where that is caught.
    fragments: [],
  });
}

function report(json: boolean | undefined, payload: object): void {
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const record = payload as Record<string, unknown>;
  if (record.ok === false && typeof record.error === 'string') {
    console.error(`Error: ${record.error}`);
    return;
  }
  console.log(JSON.stringify(payload, null, 2));
}
