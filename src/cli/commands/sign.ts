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
 * `pcl sign --migrate` re-signs a signature taken under a superseded AST
 * version with the original signer's keys, over what the file is now — and
 * refuses unless the old signature verifies under those keys and every
 * component it covered is unchanged (`migrateSignature`).
 *
 * @module @pcl/cli/commands/sign
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import type * as AST from '../../ast';
import { parse } from '../../parser';
import { analyze } from '../../semantic';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../../capabilities/analysis-resolver';
import { resolveEffectivePersona } from '../../compose/persona-inheritance';
import { parameterManifest } from '../../compose/persona-params';
import { programAsLoaded } from '../../compose/loaded-program';
import { lookupsFromProgram } from '../../compose/capability-desugar';
import type { CapabilityLookups } from '../../compose/capability-identity';
import {
  algorithmAvailable,
  buildManifest,
  describeAstVersion,
  describeFailure,
  generateSigningKey,
  migrateSignature,
  migrationCommand,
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
  /** Where to write. Defaults to `<file>.sig`, or the signature migrated. */
  readonly out?: string;
  readonly json?: boolean;
  /**
   * Re-sign the existing signature under this runtime's AST version, with
   * the original signer's keys, instead of approving afresh.
   */
  readonly migrate?: boolean;
  /** `--migrate`: where to read the signature. Defaults to `<file>.sig`. */
  readonly signature?: string;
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
  if (options.migrate === true) return migrateCommand(file, options);
  if (options.signature !== undefined) {
    report(options.json, {
      ok: false,
      error:
        '--signature names the signature --migrate reads; pcl sign writes to --out',
    });
    return SIGN_EXIT.USAGE;
  }

  const personas = personasOf(file);
  if (!personas.ok) return personas.code;

  const loaded = readKeys(options.keys, 'private', options.json);
  if (!loaded.ok) return loaded.code;
  const keys = loaded.value;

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
  const stored = readSignatures(path, options.json);
  if (!stored.ok) return SIGN_EXIT.FAILED;

  const publicKeys = readKeys(options.keys, 'public', options.json);
  if (!publicKeys.ok) return publicKeys.code;
  const trusted: readonly TrustedSigner[] = [
    { signer: options.signer, keys: publicKeys.value },
  ];

  const results: Record<string, unknown> = {};
  let failed = false;

  for (const persona of personas.value) {
    const signature = stored.value[persona.name];
    if (!signature) {
      // "No signature" is never "nothing to check".
      results[persona.name] = { ok: false, reasons: ['no signature'] };
      failed = true;
      continue;
    }
    if (!isDetachedSignature(signature)) {
      results[persona.name] = {
        ok: false,
        reasons: [
          'the signature entry is not a pcl.signature.v1 detached signature',
        ],
      };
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
        ...outcome.failures.map((failure) =>
          failure.kind === 'ast-version'
            ? describeAstVersion(
                failure,
                migrationCommand(
                  algorithmsOf(signature),
                  file,
                  signature.signer
                )
              )
            : describeFailure(failure)
        ),
        ...(hybridShortfall
          ? ['the post-quantum half is required and was not signed']
          : []),
      ],
    };
  }

  report(options.json, { ok: !failed, personas: results });
  return failed ? SIGN_EXIT.FAILED : SIGN_EXIT.OK;
}

/**
 * `pcl sign <file> --migrate` — every signature of the file re-signed under
 * this runtime's AST version, or none.
 *
 * All or nothing: a file half migrated would hold signatures of two versions,
 * and the one that failed would be hidden behind the ones that passed.
 */
function migrateCommand(file: string, options: SignOptions): number {
  const personas = personasOf(file);
  if (!personas.ok) return personas.code;

  const loaded = readKeys(options.keys, 'private', options.json);
  if (!loaded.ok) return loaded.code;

  const path = options.signature ?? `${file}.sig`;
  const stored = readSignatures(path, options.json);
  if (!stored.ok) return SIGN_EXIT.FAILED;

  const declared = new Set(personas.value.map((persona) => persona.name));
  const results: Record<string, unknown> = {};
  const migrated: Record<string, DetachedSignature> = {};
  let refused = false;
  let changed = false;

  for (const name of Object.keys(stored.value)) {
    if (declared.has(name)) continue;
    refused = true;
    results[name] = {
      status: 'refused',
      reasons: [`${name} is signed, and ${file} no longer declares it`],
    };
  }

  for (const persona of personas.value) {
    const old = stored.value[persona.name];
    if (old === undefined || !isDetachedSignature(old)) {
      refused = true;
      results[persona.name] = {
        status: 'refused',
        reasons: [
          old === undefined
            ? 'no signature to migrate: approve it with `pcl sign`'
            : 'the signature entry is not a pcl.signature.v1 detached signature',
        ],
      };
      continue;
    }

    const outcome = migrateSignature(
      old,
      manifestFor(persona, personas.value),
      options.signer,
      loaded.value
    );
    if (outcome.status === 'refused') {
      refused = true;
      results[persona.name] = outcome;
      continue;
    }
    if (outcome.status === 'current') {
      migrated[persona.name] = old;
      results[persona.name] = { status: 'current' };
      continue;
    }
    changed = true;
    migrated[persona.name] = outcome.signature;
    results[persona.name] = {
      status: 'migrated',
      from: outcome.from,
      to: outcome.signature.manifest.astVersion,
      algorithms: algorithmsOf(outcome.signature),
      // Never covered by the old signature: the signer attests them now.
      newlyCovered: outcome.newlyCovered,
    };
  }

  if (refused) {
    report(options.json, {
      ok: false,
      error: `nothing was written: ${path} is migrated whole or not at all`,
      personas: results,
    });
    return SIGN_EXIT.FAILED;
  }

  const out = options.out ?? path;
  const write = changed || out !== path;
  if (write) writeAtomically(out, `${JSON.stringify(migrated, null, 2)}\n`);
  report(options.json, {
    ok: true,
    out: write ? out : null,
    personas: results,
  });
  return SIGN_EXIT.OK;
}

/** Written beside, then renamed: a crash leaves the old file, never half. */
function writeAtomically(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function algorithmsOf(signature: DetachedSignature): SignatureAlgorithm[] {
  return SIGNATURE_ALGORITHMS.filter(
    (algorithm) => signature.signatures[algorithm] !== undefined
  );
}

/**
 * The keys named on the command line, each checked to be the kind and the
 * algorithm its flag says. A key that does not load is an error, never a
 * skip; and an Ed25519 key passed as `--key-ml-dsa-65` would sign under a
 * label it does not hold, so it is refused before anything is signed.
 */
function readKeys(
  paths: Readonly<Partial<Record<SignatureAlgorithm, string>>>,
  kind: 'private' | 'public',
  json: boolean | undefined
):
  | { ok: true; value: Partial<Record<SignatureAlgorithm, KeyObject>> }
  | { ok: false; code: number } {
  const keys: Partial<Record<SignatureAlgorithm, KeyObject>> = {};
  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const path = paths[algorithm];
    if (!path) continue;
    const key = loadKey(path, algorithm, kind, json);
    if (key === null) return { ok: false, code: SIGN_EXIT.FAILED };
    keys[algorithm] = key;
  }
  if (kind === 'private' && Object.keys(keys).length === 0) {
    report(json, {
      ok: false,
      error: `no signing key: pass --key-ed25519 and/or --key-ml-dsa-65`,
    });
    return { ok: false, code: SIGN_EXIT.USAGE };
  }
  return { ok: true, value: keys };
}

function loadKey(
  path: string,
  algorithm: SignatureAlgorithm,
  kind: 'private' | 'public',
  json: boolean | undefined
): KeyObject | null {
  let key: KeyObject;
  try {
    const pem = readFileSync(path, 'utf8');
    key = kind === 'private' ? createPrivateKey(pem) : createPublicKey(pem);
  } catch (error) {
    report(json, {
      ok: false,
      error: `cannot load the ${algorithm} ${kind} key at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return null;
  }
  if (key.asymmetricKeyType !== algorithm) {
    report(json, {
      ok: false,
      error: `the key at ${path} is a ${key.asymmetricKeyType ?? 'non-asymmetric'} key, and --key-${algorithm} takes a ${algorithm} key`,
    });
    return null;
  }
  return key;
}

/** A signature file: a JSON object of persona name to signature entry. */
function readSignatures(
  path: string,
  json: boolean | undefined
): { ok: true; value: Readonly<Record<string, unknown>> } | { ok: false } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    report(json, {
      ok: false,
      error: `cannot read the signature at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { ok: false };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    report(json, {
      ok: false,
      error: `${path} is not a signature file: expected an object of persona name to signature`,
    });
    return { ok: false };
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
function isDetachedSignature(value: unknown): value is DetachedSignature {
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

interface LoadedPersona {
  readonly name: string;
  readonly declaration: AST.PersonaDeclaration;
  /** The file's parents, interfaces and capabilities (ADR-040). */
  readonly lookups: CapabilityLookups;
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
    ...projectAnalysisOptions(implementations),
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
  const loadedProgram = programAsLoaded(parsed.value.program);
  const lookups = lookupsFromProgram(loadedProgram);
  const personas = loadedProgram.statements
    .filter((statement) => statement.kind === 'PersonaDeclaration')
    .map((statement) => {
      const declaration = statement as AST.PersonaDeclaration;
      return { name: declaration.id.name, declaration, lookups };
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

  const effective = resolveEffectivePersona(
    persona.declaration,
    persona.lookups
  );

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
    // Every capability it may invoke, by key — an interface's `fn`s and an
    // override included — as the runtime builds the same manifest (ADR-040).
    capabilities: effective.capabilities.flatMap((capability) =>
      capability.declaration
        ? [{ name: capability.key, declaration: capability.declaration }]
        : []
    ),
    // Each parameter's class and the variant count, as the runtime builds
    // the same manifest (ADR-043 D10).
    parameters: parameterManifest(effective),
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
