/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.json` `skillSources` and the `skills` section of `pcl-lock.json`
 * (ADR-081 D7, R1, R3, R4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two shapes, each read here once and refused whole when malformed — never
 * half-used, never "treated as absent":
 *
 * - `skillSources.registry { backend, scope, orgs, signers }`: where a skill
 *   name the project cannot resolve locally is looked up. `backend` names an
 *   entry of the user's **global** configuration (R1), `scope` is the one
 *   `@org/package` a bare name lives under (no search, no second scope —
 *   CWE-427/829), `orgs` the closed list of organisations an explicit
 *   `@org/…` reference may name (D6), `signers` the opt-in signature policy:
 *   for each organisation it lists, the public keys a skill from it must be
 *   signed with — each written `<label>=<project-relative key file>`, the
 *   spelling `--trusted-signer` uses (ADR-012's keys, no second format).
 * - `skills { <reference>: { source, version, sha256, signer, url } }`: each
 *   remote skill pinned on first use. `source` is the slug identity alone
 *   (`registry:@org/package/name@version`); `sha256` is the canonical digest
 *   (BOM removed, CRLF → LF) of the SKILL.md text — **the pin**. `signer` is
 *   the label whose signature verified against `signers` when the fetch
 *   pinned it: a record a reviewer reads in the diff, re-derived and compared
 *   by the resolver at every load, never believed. `url` is
 *   where it was fetched, credentials stripped, or null when the backend has
 *   no network location: provenance for a reviewer, never a trust anchor. A
 *   different `url` for the same slug and digest is not a refusal; the
 *   digest is what is verified.
 *
 * Nothing here reads a file or the network: the loader, the fetch step and
 * `pcl install` hand the parsed JSON in.
 *
 * @module @pcl/build/skill-sources
 */

import { EXACT_VERSION, isSkillName } from '../types';
import { parsePackageScope, SCOPED_SEGMENT } from '../registry/scope';

/** `pcl.json` `skillSources`, as written. */
export interface SkillSourcesConfig {
  registry?: {
    backend: string;
    scope: string;
    orgs?: string[];
    /** Organisation (`@acme`) → `<label>=<key file>` entries: the signature policy. */
    signers?: Record<string, string[]>;
  };
}

/** One remote skill pinned in `pcl-lock.json` (ADR-081 D7, R4). */
export interface SkillLock {
  /** `registry:@org/package/name@version` — the slug identity, never a URI, host or path. */
  source: string;
  version: string;
  /** SHA-256 (hex) of the canonical SKILL.md text: the pin. */
  sha256: string;
  /**
   * The label whose signature verified against the organisation's
   * `skillSources.registry.signers` when this pin was written; null when the
   * organisation has no signature policy. Never trusted from the file: the
   * resolver verifies the cached signature at every load and refuses a lock
   * whose `signer` differs from what that verification derives.
   */
  signer: string | null;
  /**
   * Where the text was fetched, credentials stripped (`postgres://host:5432/db`),
   * or null when the backend has no network location. Provenance only: a
   * changed `url` for the same slug and digest is never a refusal.
   */
  url: string | null;
}

/** `skillSources.registry`, validated. */
export interface SkillRegistrySource {
  /** The backend's name in the user's global configuration. */
  readonly backend: string;
  /** `@org/package`, as written. */
  readonly scope: string;
  readonly scopeOrg: string;
  readonly scopePackage: string;
  /** Organisations (without `@`) an `@org/…` reference may name — the scope's included. */
  readonly orgs: ReadonlySet<string>;
  /**
   * The signature policy: organisation (without `@`) → the keys a skill from
   * it must be signed with. An organisation absent here is trusted on first
   * use with its SHA-256 pinned, as before; one present refuses a skill
   * without a signature that verifies against these keys.
   */
  readonly signers: ReadonlyMap<string, readonly SkillSignerKey[]>;
}

/** One trusted key of a signature policy: the signer label and its public key file. */
export interface SkillSignerKey {
  /** The label `pcl sign --signer` records. */
  readonly label: string;
  /** The public key file, relative to the project root, `/`-separated. */
  readonly path: string;
}

export type SkillSourcesReading =
  | { readonly ok: true; readonly registry: SkillRegistrySource | null }
  | { readonly ok: false; readonly message: string };

/** The most organisations `orgs` may list. */
export const MAX_SKILL_ORGS = 64;

/** The most keys `signers` may list for one organisation. */
export const MAX_SKILL_SIGNER_KEYS = 16;

/** A backend name, as `pcl registry init --name` writes one. */
const BACKEND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A signer label as `pcl sign --signer` records it, bounded and printable. */
export const SIGNER_LABEL = /^[A-Za-z0-9][A-Za-z0-9._@:+-]{0,127}$/;

/** One segment of a key file path a manifest may name: no `..`, no `.` alone, no separator. */
const KEY_PATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unknownKeys(
  value: Record<string, unknown>,
  known: readonly string[]
): string[] {
  return Object.keys(value).filter((key) => !known.includes(key));
}

/**
 * `pcl.json` `skillSources`, validated whole. Absent (`undefined`) is no
 * remote step; anything malformed — an unknown key, a backend name that is no
 * name, a scope that is not `@org/package`, an organisation list that is not
 * a list of `@org` — is refused (`E_SEMANTIC_228`), never partially used.
 */
export function readSkillSourcesConfig(raw: unknown): SkillSourcesReading {
  if (raw === undefined) return { ok: true, registry: null };
  const invalid = (message: string): SkillSourcesReading => ({
    ok: false,
    message: `pcl.json skillSources ${message}`,
  });
  if (!isRecord(raw)) {
    return invalid(
      'must be an object: { "registry": { "backend", "scope", "orgs" } }'
    );
  }
  const extra = unknownKeys(raw, ['registry']);
  if (extra.length > 0) {
    return invalid(
      `has unknown key(s) ${extra.map((k) => JSON.stringify(k)).join(', ')}: only "registry" is read`
    );
  }
  if (raw.registry === undefined) return { ok: true, registry: null };
  const registry = raw.registry;
  if (!isRecord(registry)) {
    return invalid(
      '.registry must be an object: { "backend": "<name>", "scope": "@org/package", "orgs": ["@org"] }'
    );
  }
  const extraRegistry = unknownKeys(registry, [
    'backend',
    'scope',
    'orgs',
    'signers',
  ]);
  if (extraRegistry.length > 0) {
    return invalid(
      `.registry has unknown key(s) ${extraRegistry.map((k) => JSON.stringify(k)).join(', ')}: only "backend", "scope", "orgs" and "signers" are read`
    );
  }
  const { backend, scope, orgs, signers } = registry;
  if (typeof backend !== 'string' || !BACKEND_NAME.test(backend)) {
    return invalid(
      '.registry.backend must name a backend of your global configuration (~/.pcl/config.json registry.backends): letters, digits, ".", "_" and "-", at most 64 characters'
    );
  }
  const scoped = typeof scope === 'string' ? parsePackageScope(scope) : null;
  if (typeof scope !== 'string' || scoped === null) {
    return invalid(
      '.registry.scope must be one "@org/package" — a bare name x is looked up as exactly @org/package/x'
    );
  }
  const accepted = new Set<string>([scoped.org]);
  if (orgs !== undefined) {
    if (!Array.isArray(orgs) || orgs.length > MAX_SKILL_ORGS) {
      return invalid(
        `.registry.orgs must be a list of at most ${MAX_SKILL_ORGS} organisations, as "@acme"`
      );
    }
    const seen = new Set<string>();
    for (const org of orgs as unknown[]) {
      if (
        typeof org !== 'string' ||
        !org.startsWith('@') ||
        !SCOPED_SEGMENT.test(org.slice(1))
      ) {
        return invalid(
          `.registry.orgs lists ${JSON.stringify(org).slice(0, 70)}, which is not an organisation: write "@acme" — lowercase letters, digits and hyphens`
        );
      }
      if (seen.has(org)) return invalid(`.registry.orgs lists ${org} twice`);
      seen.add(org);
      accepted.add(org.slice(1));
    }
  }
  const policy = readSignerPolicy(signers, accepted);
  if (typeof policy === 'string') return invalid(policy);
  return {
    ok: true,
    registry: {
      backend,
      scope,
      scopeOrg: scoped.org,
      scopePackage: scoped.package,
      orgs: accepted,
      signers: policy,
    },
  };
}

/**
 * `.registry.signers`, validated whole — no file is read here: the loader
 * reads the keys, confined to the project. Absent is no policy. Each key is
 * an organisation the project accepts (a policy for one no reference may
 * name would protect nothing, and reads as if it did), each value a
 * non-empty list of `<label>=<key file>`. Returns the policy, or what is
 * wrong.
 */
function readSignerPolicy(
  raw: unknown,
  accepted: ReadonlySet<string>
): ReadonlyMap<string, readonly SkillSignerKey[]> | string {
  const policy = new Map<string, readonly SkillSignerKey[]>();
  if (raw === undefined) return policy;
  if (!isRecord(raw)) {
    return '.registry.signers must be an object: { "@acme": ["<signer label>=<public key file>"] }';
  }
  for (const [org, entries] of Object.entries(raw)) {
    const keys = signerKeysOf(org, entries, accepted);
    if (typeof keys === 'string') return keys;
    policy.set(org.slice(1), keys);
  }
  return policy;
}

/** One organisation's entry of `signers`, or what is wrong with it. */
function signerKeysOf(
  org: string,
  entries: unknown,
  accepted: ReadonlySet<string>
): readonly SkillSignerKey[] | string {
  const named = signerOrganisationProblem(org, accepted);
  if (named !== null) return named;
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.length > MAX_SKILL_SIGNER_KEYS
  ) {
    return `.registry.signers.${org} must list 1 to ${MAX_SKILL_SIGNER_KEYS} keys, each "<signer label>=<public key file>"`;
  }
  const keys: SkillSignerKey[] = [];
  for (const entry of entries as unknown[]) {
    const key = typeof entry === 'string' ? signerKeyOf(entry) : null;
    if (key === null) {
      return `.registry.signers.${org} lists ${JSON.stringify(entry).slice(0, 70)}: write "<signer label>=<public key file>" — the label pcl sign --signer records, and a key file relative to the project root, as --trusted-signer takes it`;
    }
    if (
      keys.some((known) => known.label === key.label && known.path === key.path)
    ) {
      return `.registry.signers.${org} lists ${key.label}=${key.path} twice`;
    }
    keys.push(key);
  }
  return keys;
}

/** Why `org` cannot key a signature policy, or null. */
function signerOrganisationProblem(
  org: string,
  accepted: ReadonlySet<string>
): string | null {
  if (!org.startsWith('@') || !SCOPED_SEGMENT.test(org.slice(1))) {
    return `.registry.signers names ${JSON.stringify(org).slice(0, 70)}, which is not an organisation: write "@acme"`;
  }
  if (!accepted.has(org.slice(1))) {
    return `.registry.signers names ${org}, which neither scope nor orgs accepts: add it to .registry.orgs first`;
  }
  return null;
}

/** `<label>=<relative/key/file>`, or null when it is not that. */
function signerKeyOf(entry: string): SkillSignerKey | null {
  const separator = entry.indexOf('=');
  if (separator < 0) return null;
  const label = entry.slice(0, separator);
  const path = entry.slice(separator + 1);
  if (!SIGNER_LABEL.test(label) || path.length === 0 || path.length > 256)
    return null;
  if (!path.split('/').every((segment) => KEY_PATH_SEGMENT.test(segment)))
    return null;
  return { label, path };
}

/** `@org/package/name` and an optional exact `@version`, as an explicit reference writes it. */
export interface RemoteSkillSpecifier {
  readonly org: string;
  readonly package: string;
  readonly name: string;
  /** As written; checked against `EXACT_VERSION` by the caller that must refuse a range. */
  readonly version: string | null;
  /** `@org/package/name`. */
  readonly slug: string;
}

/**
 * `@org/package/name[@version]` split, or null when it is not that shape —
 * each segment a scoped segment and the leaf a skill name. The version is
 * returned as written (a range is the caller's refusal, with its own words).
 */
export function parseRemoteSkillSpecifier(
  specifier: string
): RemoteSkillSpecifier | null {
  const match = /^@([^/@]+)\/([^/@]+)\/([^/@]+)(?:@([^/@]+))?$/.exec(specifier);
  if (match === null) return null;
  const [, org, pkg, name, version] = match as unknown as [
    string,
    string,
    string,
    string,
    string | undefined,
  ];
  if (
    !SCOPED_SEGMENT.test(org) ||
    !SCOPED_SEGMENT.test(pkg) ||
    !isSkillName(name)
  ) {
    return null;
  }
  return {
    org,
    package: pkg,
    name,
    version: version ?? null,
    slug: `@${org}/${pkg}/${name}`,
  };
}

/** The slug a reference designates under `registry` — a bare name under the scope, an explicit one as written. */
export function slugOfReference(
  reference: string,
  registry: SkillRegistrySource
): string | null {
  if (isSkillName(reference)) return `${registry.scope}/${reference}`;
  return parseRemoteSkillSpecifier(reference)?.slug ?? null;
}

/** `registry:@org/package/name@version` split, or null. */
export function parseLockSource(
  source: string
): { readonly slug: string; readonly version: string } | null {
  const match = /^registry:(@[^@]+)@([^@]+)$/.exec(source);
  if (match === null) return null;
  const [, slug, version] = match as unknown as [string, string, string];
  const parsed = parseRemoteSkillSpecifier(slug);
  if (
    parsed === null ||
    parsed.version !== null ||
    !EXACT_VERSION.test(version)
  ) {
    return null;
  }
  return { slug, version };
}

export type SkillLockReading =
  | { readonly ok: true; readonly skills: ReadonlyMap<string, SkillLock> }
  | { readonly ok: false; readonly message: string };

/**
 * The `skills` section of a lock, every entry checked (R4): a key that is a
 * skill name or an explicit `@org/package/name[@exact]`, a `source` that is
 * the slug identity of that key, an exact `version` equal to the source's, a
 * SHA-256, a printable signer or null, a credential-free URL or null. One
 * malformed entry refuses the section — a hard refusal, never "absent, so
 * pin it again on first use".
 */
export function readSkillLockSection(raw: unknown): SkillLockReading {
  const skills = new Map<string, SkillLock>();
  if (raw === undefined) return { ok: true, skills };
  if (!isRecord(raw)) {
    return {
      ok: false,
      message: 'pcl-lock.json "skills" is not an object of pinned skills',
    };
  }
  for (const [key, value] of Object.entries(raw)) {
    const problem = skillLockEntryProblem(key, value);
    if (problem !== null) {
      return {
        ok: false,
        message: `pcl-lock.json pins ${JSON.stringify(key).slice(0, 90)} with a malformed entry: ${problem}`,
      };
    }
    skills.set(key, value as SkillLock);
  }
  return { ok: true, skills };
}

function skillLockEntryProblem(key: string, value: unknown): string | null {
  const explicit = parseRemoteSkillSpecifier(key);
  if (!isSkillName(key) && explicit === null) {
    return 'its key is neither a skill name nor @org/package/name[@version]';
  }
  if (explicit?.version != null && !EXACT_VERSION.test(explicit.version)) {
    return 'its key asks for a version range; a pin is one exact version';
  }
  if (!isRecord(value)) return 'it is not an object';
  const extra = unknownKeys(value, [
    'source',
    'version',
    'sha256',
    'signer',
    'url',
  ]);
  if (extra.length > 0) return `it has unknown key(s) ${extra.join(', ')}`;
  const { source, version, sha256, signer, url } = value;
  const parsed = typeof source === 'string' ? parseLockSource(source) : null;
  if (parsed === null) {
    return '"source" is not registry:@org/package/name@<exact version>';
  }
  const leaf = parsed.slug.slice(parsed.slug.lastIndexOf('/') + 1);
  if (explicit === null ? leaf !== key : parsed.slug !== explicit.slug) {
    return `"source" pins ${parsed.slug}, which is not what the key names`;
  }
  if (explicit?.version != null && explicit.version !== parsed.version) {
    return `"source" pins version ${parsed.version}, and the key asks for ${explicit.version}`;
  }
  if (typeof version !== 'string' || version !== parsed.version) {
    return '"version" is not the version "source" pins';
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    return '"sha256" is not a SHA-256 in lowercase hex';
  }
  if (
    signer !== null &&
    (typeof signer !== 'string' || !SIGNER_LABEL.test(signer))
  ) {
    return '"signer" is neither null nor a signer label';
  }
  if (
    url !== null &&
    (typeof url !== 'string' || credentialFreeUrl(url) !== url)
  ) {
    return '"url" is neither null nor a URL free of credentials, query and fragment';
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
//               Locations written to a committed lock: never a credential
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Substrings that look like a credential in a location: user information in
 * a URL, a password, token, key or secret parameter, a bearer token. A lock
 * is committed and read by anyone with access to the repository, so a
 * location holding one is never written — the same leak R7 closes for
 * diagnostics.
 */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /\/\/[^/?#\s]*@/, // scheme://user[:password]@host
  /(?:^|[?&;\s])(?:password|passwd|pwd|pass|token|access_token|auth|authorization|api[-_]?key|apikey|secret|client_secret|sig|signature|credential)s?=/i,
  /\bbearer\s+[A-Za-z0-9._~+/-]+=*/i,
];

/** True when `text` holds something shaped like a credential. */
export function holdsCredential(text: string): boolean {
  return CREDENTIAL_SHAPES.some((shape) => shape.test(text));
}

/** The schemes a backend location may be written with. */
const LOCATION_SCHEMES = new Set([
  'postgres:',
  'postgresql:',
  'mongodb:',
  'mongodb+srv:',
  'http:',
  'https:',
]);

/**
 * `raw` reduced to what locates a backend — scheme, host, port and path —
 * with user information, query and fragment removed; null when it is no URL
 * of a network scheme, or when what is left still looks like a credential.
 * Total: never throws.
 */
export function credentialFreeUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!LOCATION_SCHEMES.has(url.protocol) || url.hostname === '') return null;
  const host = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`;
  const path = url.pathname === '/' ? '' : url.pathname;
  const located = `${url.protocol}//${host}${path}`;
  // A control character in a location is refused, as in any text written to
  // a committed file.
  if (
    holdsCredential(located) ||
    // eslint-disable-next-line no-control-regex
    /[\s\u0000-\u001f\u007f-\u009f]/.test(located)
  ) {
    return null;
  }
  return located;
}
