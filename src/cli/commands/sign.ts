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
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import type * as AST from '../../ast';
import { loadProgramFile } from '../../loader/program-loader';
import type { SkillFragment } from '../../runtime';
import { skillFragmentsOf } from '../../runtime/skill-fragments';
import {
  requireName,
  resolveEffectivePersona,
  type EffectiveRequire,
} from '../../compose/persona-inheritance';
import { parameterManifest } from '../../compose/persona-params';
import { lookupsFromProgram } from '../../compose/capability-desugar';
import type { CapabilityLookups } from '../../compose/capability-identity';
import {
  algorithmAvailable,
  buildDeclarationManifest,
  buildManifest,
  describeAstVersion,
  describeFailure,
  generateSigningKey,
  migrateSignature,
  migrationCommand,
  signManifest,
  verifySignature,
  isDetachedSignature,
  SIGNATURE_ALGORITHMS,
  type DetachedSignature,
  type SignedEntity,
  type SignatureAlgorithm,
  type TrustedSigner,
} from '../../security/signature';
import { readSignatureFile } from '../utils/signature-trust';
import { readSourceText } from '../../loader/project-file';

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
      manifestFor(persona),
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

    const outcome = verifySignature(signature, manifestFor(persona), trusted);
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
      manifestFor(persona),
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

/** A signature file, read by the one reader every host shares. */
function readSignatures(
  path: string,
  json: boolean | undefined
): { ok: true; value: Readonly<Record<string, unknown>> } | { ok: false } {
  const read = readSignatureFile(path);
  if (!read.ok) {
    report(json, { ok: false, error: read.error });
    return { ok: false };
  }
  return read;
}

/**
 * One signed declaration of the file: a persona, or a team or an experiment,
 * whose members, weights, shares, seed and pinned tables are attested like a
 * persona's identity (ADR-067 U5).
 */
type LoadedPersona =
  | {
      readonly entity: 'persona';
      readonly name: string;
      readonly declaration: AST.PersonaDeclaration;
      /** The file's parents, interfaces and capabilities (ADR-040). */
      readonly lookups: CapabilityLookups;
      /**
       * The fragment a `requires(...)` entry composes, resolved where the
       * clause is written (ADR-041 D3), as the runtime composes it; null when
       * the loaded program declares none.
       */
      readonly fragmentOf: (entry: EffectiveRequire) => SkillFragment | null;
    }
  | {
      readonly entity: SignedEntity;
      readonly name: string;
      readonly declaration: AST.TeamDeclaration | AST.ExperimentDeclaration;
      readonly lookups: CapabilityLookups;
    };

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
    source = readSourceText(file);
  } catch (error) {
    console.error(
      `Error: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`
    );
    return { ok: false, code: SIGN_EXIT.USAGE };
  }

  // `pcl run`'s own loader: imports resolved, each `skill X from "…"` given
  // the SKILL.md it reads, `fn` read as a capability grant (ADR-026 D3),
  // every file analysed against its project. The manifest is then built
  // over what the runtime loads, never over the raw parse: a signature over
  // anything else would authenticate a persona that is not the one that runs.
  const loaded = loadProgramFile(file, source, { display: file });
  const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
  if (!loaded.ok || errors.length > 0) {
    console.error(
      `Error: ${file} does not pass pcl check: ${errors[0]?.message ?? 'it does not load'}`
    );
    return { ok: false, code: SIGN_EXIT.FAILED };
  }

  const loadedProgram = loaded.program;
  const lookups = lookupsFromProgram(loadedProgram);
  const fragments = skillFragmentsOf(loadedProgram.statements);
  // The declarations of the file itself, modules included, by the key the
  // runtime checks a signature under (`M::P`); an imported one is signed with
  // its own file.
  const own = new Set(
    signableOf(loaded.entry.program?.statements ?? []).map(
      ({ key, statement }) => `${statement.kind}\u0000${key}`
    )
  );
  // The key the effective resolution gave the entry, through `lookups`:
  // resolved where its clause is written (ADR-041 D3).
  const fragmentOf = (entry: EffectiveRequire): SkillFragment | null =>
    entry.key === null ? null : (fragments.get(entry.key) ?? null);
  const personas: LoadedPersona[] = signableOf(
    loadedProgram.statements
  ).flatMap(({ key, statement }): LoadedPersona[] => {
    if (!own.has(`${statement.kind}\u0000${key}`)) return [];
    if (statement.kind === 'PersonaDeclaration') {
      return [
        {
          entity: 'persona',
          name: key,
          declaration: statement as AST.PersonaDeclaration,
          lookups,
          fragmentOf,
        },
      ];
    }
    return [
      {
        entity: statement.kind === 'TeamDeclaration' ? 'team' : 'experiment',
        name: key,
        declaration: statement as
          | AST.TeamDeclaration
          | AST.ExperimentDeclaration,
        lookups,
      },
    ];
  });

  if (personas.length === 0) {
    console.error(
      `Error: ${file} declares no persona, team or experiment to sign`
    );
    return { ok: false, code: SIGN_EXIT.USAGE };
  }

  return { ok: true, value: personas };
}

/**
 * Every persona, team and experiment of `statements`, module members
 * included, with the key the runtime loads it under (`M::P`) — a
 * declaration in a module is signable like a top-level one.
 */
function signableOf(
  statements: readonly AST.Statement[],
  namespace = ''
): { key: string; statement: AST.Statement }[] {
  return statements.flatMap((written) => {
    // As written, `export persona X` wraps its declaration.
    const statement =
      written.kind === 'ExportDeclaration'
        ? ((written as AST.ExportDeclaration).declaration ?? written)
        : written;
    if (!('id' in statement)) return [];
    const name = (statement as { id: AST.Identifier }).id.name;
    const key = namespace === '' ? name : `${namespace}::${name}`;
    switch (statement.kind) {
      case 'PersonaDeclaration':
      case 'TeamDeclaration':
      case 'ExperimentDeclaration':
        return [{ key, statement }];
      case 'ModuleDeclaration':
        return signableOf((statement as AST.ModuleDeclaration).body, key);
      default:
        return [];
    }
  });
}

/**
 * The manifest of one persona, as the runtime builds it for the same
 * program (`signatureManifestOf`): its own declaration, its ancestors
 * nearest-first, the fragments it composes, its capabilities, its parameters.
 */
function manifestFor(persona: LoadedPersona): ReturnType<typeof buildManifest> {
  // A team or an experiment signs its own declaration (ADR-067 U5).
  if (persona.entity !== 'persona') {
    return buildDeclarationManifest({
      entity: persona.entity,
      name: persona.name,
      own: persona.declaration,
    });
  }

  const effective = resolveEffectivePersona(
    persona.declaration,
    persona.lookups
  );

  return buildManifest({
    persona: persona.name,
    own: persona.declaration,
    // The declarations the inheritance merged, nearest first, as the runtime
    // digests them — never the names looked up again at the top level, which
    // missed a parent declared in a module.
    ancestors: effective.ancestors.map((declaration, index) => ({
      name: effective.ancestry[index]!,
      declaration,
    })),
    // Every fragment it composes, built by the reading the runtime composes
    // and digests (`skillFragmentsOf`): its instructions, tools, constraints,
    // contracts — and, for an on-demand skill, what it serves on request. A
    // signature that left one out would pass while the fragment's text is
    // not the one signed (ADR-012 D1, ADR-053).
    fragments: effective.requires.reduce<
      { name: string; declaration: SkillFragment }[]
    >((signed, entry) => {
      const fragment = persona.fragmentOf(entry);
      if (fragment === null) {
        // Refused rather than signed short.
        throw new Error(
          `persona ${persona.name} composes skill ${requireName(entry)}, which the loaded program does not declare`
        );
      }
      // `requires(A, A)` composes A once, so it is signed once.
      return signed.some((item) => item.name === fragment.name)
        ? signed
        : [...signed, { name: fragment.name, declaration: fragment }];
    }, []),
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
