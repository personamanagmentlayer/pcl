/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — fetching remote skills: an asynchronous step of a typed command,
 * never of the compiler (ADR-081 D8, R1–R4, R7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The resolver every surface hands the analyzer is synchronous and touches no
 * network (D4): it reads the project, the standard library and the cache the
 * lock pins. This module is the only place a skill is fetched, and only:
 *
 * - from a command the user typed, once, before it loads anything (`pcl
 *   check`, `gen`, `build`, `run`, `serve`, `session`, `sign`, `eval`,
 *   `install`) — never from a reload, the LSP, the engine, HTTP or
 *   `compile()` (R2). An import-graph test holds this: the module is imported
 *   from `src/cli/commands/**` only, and never exported by `src/index.ts`;
 * - when the entry's `pcl.json` configures `skillSources.registry`, from that
 *   backend of the user's **global** configuration (R1), under one scope for
 *   bare names and the project's closed `orgs` list for `@org/…` (D6, R3);
 * - with every byte pinned: a first use (TOFU) checks what `resolveRegistry`
 *   checks — exact slug, a skill, a claimed organisation, published, not
 *   yanked, an exact version, the `name` it declares — and the reader's own
 *   checks, then writes the canonical text to `.pcl/skills/<sha256>.md` and
 *   the pin to `pcl-lock.json` under its exclusive lock (R4). A pinned entry
 *   is fetched at exactly its version, and refused if its digest differs;
 * - within a timeout, failing closed (R2.4): a fetch reads first and writes
 *   only after one commit the timer excludes, so a fetch whose time ran out
 *   writes, pins, says and counts nothing — even when its registry answers
 *   later (RA1). Each fetch is said on stderr and counted as a download (D8).
 *   `--offline` fetches nothing; `--locked` refuses any new or changed pin,
 *   and a missing lock (R4.6);
 * - under the project's signature policy (`skillSources.registry.signers`,
 *   `./skill-signature`): for an organisation it lists, the signature frozen
 *   with the version fetched must verify against that organisation's keys,
 *   or nothing is written (`E_SEMANTIC_230`); it is kept beside the cache,
 *   `.pcl/skills/<sha256>.sig`, where the resolver verifies it again at every
 *   load. For one it does not list, trust on first use as before.
 *
 * Every string a registry supplies — a frontmatter name, a version, a
 * signer, a yank reason, a backend error — is checked against its grammar or
 * stripped of controls and ANSI sequences before it reaches a diagnostic or
 * stderr (R7.2); a backend's own error never is (R7.1).
 *
 * TOFU's residual risk is accepted by the user and stated in ADR-081 for the
 * organisations no signature policy covers: a registry compromised at the
 * exact moment of a first fetch can inject text once, which the lock then
 * freezes. `--locked` in CI, the first-trust line on stderr (set apart by the
 * CLI) and the lock diff in review, the download count and the `orgs` list
 * mitigate it; listing the organisation in `signers` closes it.
 *
 * @module @pcl/loader/skill-remote
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type * as AST from '../ast';
import {
  LOCK_FILE,
  LOCK_FORMAT_VERSION,
  LockFileError,
  UNDECLARED_PACKAGE_VERSION,
  updateLockFile,
} from '../build/lock-file';
import {
  parseLockSource,
  parseRemoteSkillSpecifier,
  type SkillLock,
  type SkillRegistrySource,
} from '../build/skill-sources';
import {
  backendLocation,
  loadGlobalBackend,
  RegistryConfigError,
  redactedDriverMessage,
  SkillSourcesConfigError,
  type GlobalBackend,
} from '../cli/config/registry';
import { parse } from '../parser';
import type { DetachedSignature } from '../security/signature';
import { SkillResolver } from '../skills/skill-resolver';
import {
  ErrorCode,
  EXACT_VERSION,
  isSkillName,
  type ErrorCodeType,
} from '../types';
import { confinedPath, readPclSource, textDigest } from './project-file';
import {
  checkFetchedSkillText,
  INSTALLED_SKILLS_DIR,
  SKILL_FILE,
  skillContextFor,
  type SkillSourceContext,
} from './skill-source';
import {
  organisationOf,
  PINNED_CACHE_DIR,
  pinnedSignatureProblem,
  readCachedSignatures,
  signatureCovering,
  signatureFailure,
  signatureFileOf,
  skillVersionIdentity,
} from './skill-signature';

/** The most references one command fetches (D8). */
export const MAX_FETCHED_REFERENCES = 256;

/** How long one fetch may take before it fails closed (R2.4). */
export const SKILL_FETCH_TIMEOUT_MS = 20_000;

/** The most files of an import closure the step parses to collect references. */
const MAX_CLOSURE_FILES = 512;

/**
 * What a fetch says on stderr, and in which register — the CLI sets each
 * apart (UI/UX condition 2 of ADR-081): the first trust is the one moment a
 * human reading the output is the defence, so it must not read as routine.
 */
export type SkillFetchReportKind =
  /** A remote text trusted and pinned now, or a pin's signer recorded anew. */
  | 'trust'
  /** A pinned entry fetched again, its digest equal to the pin. */
  | 'verified'
  /** Said and not refused: a signature no policy verifies. */
  | 'note'
  /** Went wrong after the skill was pinned: a download not counted. */
  | 'warning';

export interface SkillFetchOptions {
  /** `--offline` / `PCL_OFFLINE=1`: nothing is fetched. */
  readonly offline?: boolean;
  /** `--locked`: any new or changed pin is refused, and so is a missing lock. */
  readonly locked?: boolean;
  /** Per-fetch timeout. */
  readonly timeoutMs?: number;
  /** Where the "fetched … pinned" lines go, with their register. Default: stderr, as they are. */
  readonly report?: (line: string, kind: SkillFetchReportKind) => void;
  /**
   * Opens the backend: `loadGlobalBackend` unless a test supplies its own.
   * Kept on this module's options only — never on `LoadOptions`, the engine
   * or HTTP (R3.2).
   */
  readonly openBackend?: (
    name: string,
    projectRoot: string
  ) => Promise<Pick<GlobalBackend, 'registry' | 'backend' | 'config'>>;
}

export interface SkillFetchProblem {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
  /** The reference as written, when the problem is one reference's. */
  readonly reference?: string;
}

export type SkillFetchOutcome =
  | { readonly ok: true; readonly fetched: readonly FetchedSkill[] }
  | { readonly ok: false; readonly problems: readonly SkillFetchProblem[] };

export interface FetchedSkill {
  readonly reference: string;
  readonly identity: string;
  readonly sha256: string;
  readonly signer: string | null;
}

/** One reference that asks for the remote step. */
interface Wanted {
  /** The lock key: the bare name, or the explicit specifier as written. */
  readonly key: string;
  /** `@org/package/name`. */
  readonly slug: string;
  readonly name: string;
  /** The version written in an explicit reference, or null. */
  readonly version: string | null;
}

/**
 * Fetches what the program at `entryFile` (text `source`) and its imports
 * need from the configured registry, before the command loads it. Without
 * `skillSources.registry` it reads nothing more and returns at once.
 */
export async function fetchSkillReferences(
  entryFile: string,
  source: string,
  options: SkillFetchOptions = {}
): Promise<SkillFetchOutcome> {
  const context = skillContextFor(resolve(entryFile));
  if (context.problem !== null) return refusedWith(context.problem);
  if (context.registry === null || context.root === null) {
    return { ok: true, fetched: [] };
  }
  const collected = collectReferences(resolve(entryFile), source, context);
  if (!collected.ok) return collected;
  return fetchWanted(collected.wanted, context, options);
}

/**
 * `pcl install` (D8): every `skills` entry of the lock materialised in the
 * cache — fetched at exactly its version, its digest checked — plus what the
 * manifest's `main` program needs, when it names one.
 */
export async function materializeLockedSkills(
  projectRoot: string,
  main: { readonly file: string; readonly source: string } | null,
  options: SkillFetchOptions = {}
): Promise<SkillFetchOutcome> {
  const context = skillContextFor(join(projectRoot, 'pcl.json'));
  if (context.problem !== null) return refusedWith(context.problem);
  if (context.registry === null) return { ok: true, fetched: [] };
  const wanted = new Map<string, Wanted>();
  for (const [key, pin] of context.lock) {
    const source = parseLockSource(pin.source);
    if (source === null) continue; // refused by the lock read already
    const explicit = parseRemoteSkillSpecifier(key);
    wanted.set(key, {
      key,
      slug: source.slug,
      name: explicit?.name ?? key,
      version: explicit?.version ?? null,
    });
  }
  if (main !== null) {
    const collected = collectReferences(main.file, main.source, context);
    if (!collected.ok) return collected;
    for (const entry of collected.wanted) wanted.set(entry.key, entry);
  }
  return fetchWanted([...wanted.values()], context, options);
}

function refusedWith(problem: {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
}): SkillFetchOutcome {
  return {
    ok: false,
    problems: [
      {
        code: problem.code,
        message: problem.message,
        suggestion: problem.suggestion,
      },
    ],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//              Collection: parsed, never analysed; imports followed
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The references of the closure that ask for the remote step: a name the
 * project (around the file naming it) and the standard library do not hold,
 * or an explicit `@org/…`. Imports are followed by the loader's rule —
 * relative `.pcl`, confined to the project — and parsed only: analysis is
 * the loader's, after this step.
 */
function collectReferences(
  entryFile: string,
  source: string,
  context: SkillSourceContext
):
  | { readonly ok: true; readonly wanted: readonly Wanted[] }
  | { readonly ok: false; readonly problems: readonly SkillFetchProblem[] } {
  const registry = context.registry!;
  const root = context.root!;
  const wanted = new Map<string, Wanted>();
  const problems: SkillFetchProblem[] = [];
  const visited = new Set<string>();
  const queue: { file: string; text: string }[] = [
    { file: entryFile, text: source },
  ];
  while (queue.length > 0) {
    const { file, text } = queue.shift()!;
    if (visited.has(file) || visited.size >= MAX_CLOSURE_FILES) continue;
    visited.add(file);
    const parsed = parse(text, { source: file });
    // A file that does not parse fetches nothing: the loader reports it.
    if (!parsed.ok) continue;
    for (const specifier of referencesOf(parsed.value.program)) {
      const entry = wantedFor(specifier, file, registry, context, problems);
      if (entry !== null) wanted.set(entry.key, entry);
    }
    for (const imported of importsOf(parsed.value.program)) {
      const next = importedFile(root, file, imported);
      if (next !== null && !visited.has(next.file)) queue.push(next);
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  if (wanted.size > MAX_FETCHED_REFERENCES) {
    return {
      ok: false,
      problems: [
        {
          code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
          message: `The program names ${wanted.size} remote skills; one command fetches at most ${MAX_FETCHED_REFERENCES}`,
          suggestion:
            'Split the program, or install the skills into the project (pcl skill install)',
        },
      ],
    };
  }
  return { ok: true, wanted: [...wanted.values()] };
}

/** Every `skills: [ … ]` reference and `skill X from "…"` specifier of a program. */
function referencesOf(program: AST.Program): string[] {
  const out: string[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (
      record.kind === 'SkillReference' &&
      typeof record.specifier === 'string'
    ) {
      out.push(record.specifier);
      return;
    }
    if (record.kind === 'SkillSource') {
      const specifier = (record.specifier as AST.StringLiteral | undefined)
        ?.value;
      if (typeof specifier === 'string') out.push(specifier);
      return;
    }
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'span') visit(value);
    }
  };
  visit(program.statements);
  return out;
}

function importsOf(program: AST.Program): string[] {
  const out: string[] = [];
  const visit = (statements: readonly AST.Statement[]): void => {
    for (const statement of statements) {
      if (statement.kind === 'ImportDeclaration') {
        out.push((statement as AST.ImportDeclaration).source.value);
      } else if (statement.kind === 'ModuleDeclaration') {
        visit((statement as AST.ModuleDeclaration).body);
      }
    }
  };
  visit(program.statements);
  return out;
}

function importedFile(
  root: string,
  from: string,
  specifier: string
): { file: string; text: string } | null {
  if (!(specifier.startsWith('./') || specifier.startsWith('../'))) return null;
  if (!specifier.endsWith('.pcl')) return null;
  const confined = confinedPath(
    root,
    resolve(dirname(from), specifier),
    specifier
  );
  if (!confined.ok) return null;
  const read = readPclSource(confined.real, specifier);
  return read.ok ? { file: confined.real, text: read.text } : null;
}

/**
 * Whether `specifier`, named from `file`, asks for the remote step. An
 * explicit reference outside `orgs`, or with a version range, is refused
 * here already — before any network (D6).
 */
function wantedFor(
  specifier: string,
  file: string,
  registry: SkillRegistrySource,
  context: SkillSourceContext,
  problems: SkillFetchProblem[]
): Wanted | null {
  if (isSkillName(specifier)) {
    if (installedLocally(file, specifier)) return null;
    if ((context.stdlib().get(specifier) ?? []).length > 0) return null;
    return {
      key: specifier,
      slug: `${registry.scope}/${specifier}`,
      name: specifier,
      version: null,
    };
  }
  const remote = parseRemoteSkillSpecifier(specifier);
  if (remote === null) return null;
  if (!registry.orgs.has(remote.org)) {
    problems.push({
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message: `"${specifier}" names @${remote.org}, which this project does not accept`,
      suggestion: `Add "@${remote.org}" to skillSources.registry.orgs in pcl.json`,
      reference: specifier,
    });
    return null;
  }
  if (remote.version !== null && !EXACT_VERSION.test(remote.version)) {
    problems.push({
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message: `"${specifier}" asks for a version range; a pin is one exact version`,
      suggestion: `Write ${remote.slug}@1.2.0`,
      reference: specifier,
    });
    return null;
  }
  return {
    key: specifier,
    slug: remote.slug,
    name: remote.name,
    version: remote.version,
  };
}

/** Whether the project around `file` installs `name` — what step 1 of D5 reads. */
function installedLocally(file: string, name: string): boolean {
  let dir = dirname(file);
  for (;;) {
    if (existsSync(join(dir, 'pcl.json'))) {
      return existsSync(join(dir, INSTALLED_SKILLS_DIR, name, SKILL_FILE));
    }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//                         Fetching, checking, pinning
// ─────────────────────────────────────────────────────────────────────────────

async function fetchWanted(
  wanted: readonly Wanted[],
  context: SkillSourceContext,
  options: SkillFetchOptions
): Promise<SkillFetchOutcome> {
  const root = context.root!;
  const registry = context.registry!;
  const offline = options.offline === true || context.offline;
  if (options.locked === true && !existsSync(join(root, LOCK_FILE))) {
    return refusedWith({
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message:
        '--locked is given and the project has no pcl-lock.json: nothing is pinned, so nothing may be fetched',
      suggestion:
        'Run the command once without --locked to pin the remote skills, commit pcl-lock.json, then use --locked',
    });
  }
  const todo = wanted.filter((entry) => !cachedAndPinned(entry, context, root));
  if (todo.length === 0 || offline) return { ok: true, fetched: [] };

  const problems: SkillFetchProblem[] = [];
  for (const entry of todo) {
    if (context.lock.has(entry.key) || options.locked !== true) continue;
    problems.push({
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message: `"${entry.key}" is not pinned in pcl-lock.json, and --locked refuses a new pin`,
      suggestion:
        'Pin it with a command run without --locked, and commit pcl-lock.json',
      reference: entry.key,
    });
  }
  if (problems.length > 0) return { ok: false, problems };

  let opened: Pick<GlobalBackend, 'registry' | 'backend' | 'config'>;
  try {
    opened = await (options.openBackend ?? loadGlobalBackend)(
      registry.backend,
      root
    );
  } catch (error) {
    return refusedWith(backendRefusal(error, registry.backend));
  }
  const fetched: FetchedSkill[] = [];
  try {
    const url = backendLocation(opened.config);
    const ms = options.timeoutMs ?? SKILL_FETCH_TIMEOUT_MS;
    for (const entry of todo) {
      const one = await withDeadline(
        (deadline) => fetchOne(entry, context, opened, url, options, deadline),
        ms,
        entry
      );
      if ('problem' in one) problems.push(one.problem);
      else fetched.push(one.fetched);
    }
  } finally {
    try {
      await opened.backend.disconnect();
    } catch {
      // closing after a fetch: nothing more to do
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, fetched };
}

function backendRefusal(error: unknown, name: string): SkillFetchProblem {
  if (error instanceof SkillSourcesConfigError) {
    return {
      code: ErrorCode.SEMANTIC_SKILL_SOURCES_CONFIG_INVALID,
      message: error.message,
      suggestion: `Define backend "${name}" in ~/.pcl/config.json only (pcl registry init --name ${name})`,
    };
  }
  return {
    code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
    // Only a refusal PCL worded is shown; a driver's never is (R7.1).
    message:
      error instanceof RegistryConfigError
        ? error.message
        : `The registry backend "${name}" is unreachable: it did not connect`,
    suggestion:
      'Check the backend in ~/.pcl/config.json and that it is running, or run with --offline to use what is already pinned',
  };
}

/**
 * True when `entry` is pinned, its cache file holds exactly the pinned text,
 * and it passes the signature policy as the resolver will judge it — the
 * same check (`pinnedSignatureProblem`), not a second one. A pinned skill
 * whose organisation now requires a signature, or whose cached signature is
 * missing, is fetched again rather than refused later by the loader.
 */
function cachedAndPinned(
  entry: Wanted,
  context: SkillSourceContext,
  root: string
): boolean {
  const pin = context.lock.get(entry.key);
  if (pin === undefined) return false;
  const source = parseLockSource(pin.source);
  if (source === null) return false;
  const path = join(root, ...PINNED_CACHE_DIR.split('/'), `${pin.sha256}.md`);
  const read = readPclSource(path, `${PINNED_CACHE_DIR}/${pin.sha256}.md`);
  if (!read.ok || textDigest(read.text) !== pin.sha256) return false;
  return (
    pinnedSignatureProblem({
      root,
      registry: context.registry!,
      signerKeys: context.signerKeys,
      slug: source.slug,
      version: source.version,
      digest: pin.sha256,
      recorded: pin.signer,
    }) === null
  );
}

/** A duration as a refusal says it: milliseconds below a second, never "0 s". */
export function spokenDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const seconds = Math.round(ms / 100) / 10;
  return `${Number.isInteger(seconds) ? seconds.toFixed(0) : seconds.toFixed(1)} s`;
}

/**
 * The time one fetch has, and the one moment it commits (RA1). Before the
 * commit, a fetch only reads — the registry, the version, its signature;
 * every write — the cache, the signature beside it, the pin, the line on
 * stderr, the download count — comes after it. The timer and the commit
 * exclude each other: either the time runs out first, the command reports
 * the timeout and the abandoned fetch, whenever it resumes, finds the
 * commit refused and writes nothing; or the fetch commits first, the timer
 * can no longer refuse it, and only local writes remain.
 */
interface Deadline {
  /** Aborted when the time ran out before the fetch committed. */
  readonly signal: AbortSignal;
  /** True when the fetch may now write; false when its time already ran out. */
  commit(): boolean;
}

async function withDeadline<T>(
  work: (deadline: Deadline) => Promise<T>,
  ms: number,
  entry: Wanted
): Promise<T | { problem: SkillFetchProblem }> {
  const controller = new AbortController();
  let state: 'running' | 'committed' | 'expired' = 'running';
  const deadline: Deadline = {
    signal: controller.signal,
    commit: () => {
      if (state !== 'running') return false;
      state = 'committed';
      return true;
    },
  };
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<{ problem: SkillFetchProblem }>((done) => {
    timer = setTimeout(() => {
      // Committed: only local writes remain, and they finish.
      if (state !== 'running') return;
      state = 'expired';
      controller.abort();
      done({
        problem: {
          code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
          message: `Fetching ${entry.slug} took longer than ${spokenDuration(ms)}: nothing was written`,
          suggestion:
            'Run the command again, or with --offline to use what is already pinned',
          reference: entry.key,
        },
      });
    }, ms);
  });
  try {
    return await Promise.race([work(deadline), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a fetch whose time ran out answers — never seen: the timeout was reported. */
function abandoned(entry: Wanted): { problem: SkillFetchProblem } {
  return {
    problem: {
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message: `Fetching ${entry.slug} was abandoned: its time ran out, nothing was written`,
      suggestion: 'Run the command again',
      reference: entry.key,
    },
  };
}

/** Where a fetch's lines go: the caller's reporter, or stderr as they are. */
function reporterOf(
  options: SkillFetchOptions
): (line: string, kind: SkillFetchReportKind) => void {
  return (
    options.report ?? ((line: string) => process.stderr.write(`${line}\n`))
  );
}

/**
 * One reference: resolved by `SkillResolver`'s exact registry resolution (the
 * only one — no second implementation of its checks), its text checked, its
 * signature judged by the project's policy, then — once committed — cached,
 * its signature kept beside it, pinned, said and counted.
 */
async function fetchOne(
  entry: Wanted,
  context: SkillSourceContext,
  opened: Pick<GlobalBackend, 'registry' | 'backend' | 'config'>,
  url: string | null,
  options: SkillFetchOptions,
  deadline: Deadline
): Promise<{ fetched: FetchedSkill } | { problem: SkillFetchProblem }> {
  const pin = context.lock.get(entry.key);
  const read = await readVersion(entry, pin, context, opened);
  if ('problem' in read) return read;
  // Not a guard — the commit is — only no further registry read once the
  // time ran out.
  if (deadline.signal.aborted) return abandoned(entry);
  const signed = await signatureOf(
    entry,
    read.version,
    read.checked.digest,
    read.artifactId,
    opened,
    context
  );
  if ('problem' in signed) return signed;
  const resigned = pin !== undefined && pin.signer !== signed.signer;
  if (resigned && options.locked === true) {
    return lockedResign(entry, read.version, pin.signer, signed.signer);
  }
  // ── The commit: from here on, local writes only, and the timer can no
  // longer refuse them. A fetch whose time already ran out stops here. ──
  if (!deadline.commit()) return abandoned(entry);
  return committed(
    entry,
    { ...read, pin, signed, url, resigned },
    context,
    opened,
    options
  );
}

/** `--locked` and a pin whose recorded signer the policy now derives otherwise: a changed pin, refused. */
function lockedResign(
  entry: Wanted,
  version: string,
  recorded: string | null,
  derived: string | null
): { problem: SkillFetchProblem } {
  const who = (signer: string | null) => signer ?? 'nobody (null)';
  return {
    problem: {
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message: `pcl-lock.json records ${entry.slug}@${version} as signed by ${who(recorded)}, the project's signature policy derives ${who(derived)}, and --locked refuses a changed pin`,
      suggestion:
        'Run the command once without --locked to record the signer the policy derives, and commit pcl-lock.json',
      reference: entry.key,
    },
  };
}

/** The version a fetch read: its number, its checked text, its artefact. */
interface ReadVersion {
  readonly version: string;
  readonly checked: { readonly text: string; readonly digest: string };
  readonly artifactId: string | undefined;
}

/**
 * Reads `entry` — at its pinned version when it has one — through the one
 * registry resolution, and checks what came back: the slug and an exact
 * version, the text a reader accepts, the digest the pin records.
 */
async function readVersion(
  entry: Wanted,
  pin: SkillLock | undefined,
  context: SkillSourceContext,
  opened: Pick<GlobalBackend, 'registry'>
): Promise<ReadVersion | { problem: SkillFetchProblem }> {
  const refused = (message: string, suggestion: string) => ({
    problem: {
      code: ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      message,
      suggestion,
      reference: entry.key,
    },
  });
  const resolution = await resolved(
    entry,
    pin?.version ?? entry.version,
    opened
  );
  if (resolution === null) {
    return refused(
      `The registry backend "${context.registry!.backend}" failed while resolving ${entry.slug}`,
      'Run the command again, or with --offline to use what is already pinned'
    );
  }
  if (!resolution.ok) {
    return refused(
      `${entry.slug} cannot be fetched: ${registryText(resolution.error.message, 400)}`,
      pin === undefined
        ? 'Correct the reference, or publish the skill under that exact name'
        : 'The pinned version is no longer served: restore it in the registry, or run pcl install --update to pin another'
    );
  }
  const result = resolution.value;
  const identity = result.identity ?? '';
  const pinned = parseLockSource(identity);
  if (
    pinned === null ||
    pinned.slug !== entry.slug ||
    result.document === undefined
  ) {
    return refused(
      `${entry.slug} was answered with something else (${registryText(identity, 120)})`,
      'Check the registry: a reference resolves to exactly one artefact'
    );
  }
  const checked = checkFetchedSkillText(
    result.document,
    `${entry.slug}@${pinned.version}`,
    entry.name
  );
  if (!checked.ok) return { problem: { ...checked, reference: entry.key } };
  return pin !== undefined && checked.digest !== pin.sha256
    ? servedOtherwise(entry, pinned.version, checked.digest, pin.sha256)
    : { version: pinned.version, checked, artifactId: result.artifactId };
}

/** A pinned version served with another text: refused, nothing written (E_SEMANTIC_225). */
function servedOtherwise(
  entry: Wanted,
  version: string,
  served: string,
  pinned: string
): { problem: SkillFetchProblem } {
  return {
    problem: {
      code: ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
      message: `${entry.slug}@${version} is served with sha256 ${served.slice(0, 12)}…, and pcl-lock.json pins ${pinned.slice(0, 12)}…: nothing was written`,
      suggestion:
        'The registry changed a published version. Investigate before accepting it; pcl install --update pins the new text deliberately',
      reference: entry.key,
    },
  };
}

/** `SkillResolver`'s answer for `entry` at `version` (or its head); null when the backend threw. */
async function resolved(
  entry: Wanted,
  version: string | null,
  opened: Pick<GlobalBackend, 'registry'>
): Promise<Awaited<ReturnType<SkillResolver['resolve']>> | null> {
  const resolver = new SkillResolver({
    registry: opened.registry,
    cache: false,
  });
  try {
    return await resolver.resolve(
      version === null ? entry.slug : `${entry.slug}@${version}`
    );
  } catch {
    return null;
  }
}

/** What a fetch read and judged, handed to its commit. */
interface FetchVerdict extends ReadVersion {
  readonly pin: SkillLock | undefined;
  readonly signed: SignatureVerdict;
  readonly url: string | null;
  /** A pinned entry whose recorded signer the policy now derives otherwise. */
  readonly resigned: boolean;
}

/**
 * The writes of a committed fetch, in the order the resolver reads them: the
 * text, the signature beside it, then the pin — and only then the line on
 * stderr and the download count.
 */
async function committed(
  entry: Wanted,
  verdict: FetchVerdict,
  context: SkillSourceContext,
  opened: Pick<GlobalBackend, 'registry'>,
  options: SkillFetchOptions
): Promise<{ fetched: FetchedSkill } | { problem: SkillFetchProblem }> {
  const root = context.root!;
  const { pin, version, checked, signed } = verdict;
  const unwritable = (message: string) => ({
    problem: {
      code: ErrorCode.SEMANTIC_SKILL_SOURCE_OUTSIDE_PROJECT,
      message,
      suggestion:
        'Check that .pcl/skills is a folder of the project, not a link',
      reference: entry.key,
    },
  });
  const written = await writeCache(
    root,
    `${checked.digest}.md`,
    checked.text,
    checked.digest
  );
  if (written !== null) return unwritable(written);
  if (signed.signature !== null) {
    const kept = await keepSignature(
      root,
      checked.digest,
      skillVersionIdentity(entry.slug, version),
      signed.signature
    );
    if (kept !== null) return unwritable(kept);
  }
  if (pin === undefined || verdict.resigned) {
    const lock: SkillLock = {
      source: `registry:${entry.slug}@${version}`,
      version,
      sha256: checked.digest,
      signer: signed.signer,
      url: verdict.url,
    };
    const pinnedNow = await pinInLock(root, entry.key, lock, verdict.resigned);
    if (pinnedNow !== null)
      return { problem: { ...pinnedNow, reference: entry.key } };
  }
  reportFetch(entry, verdict, options);
  if (verdict.artifactId !== undefined) {
    await countDownload(entry, verdict.artifactId, opened, options);
  }
  return {
    fetched: {
      reference: entry.key,
      identity: `${entry.slug}@${version}`,
      sha256: checked.digest,
      signer: signed.signer,
    },
  };
}

/**
 * Says a committed fetch (D8): its notes, then one line — in the `trust`
 * register for a first pin or a signer recorded anew, the moment a human
 * reading stderr is the defence; `verified` for a pin fetched again.
 */
function reportFetch(
  entry: Wanted,
  verdict: FetchVerdict,
  options: SkillFetchOptions
): void {
  const { pin, version, checked, signed } = verdict;
  const report = reporterOf(options);
  for (const note of signed.notes) report(note, 'note');
  const signedBy =
    signed.signer === null
      ? ''
      : `, signed by ${signed.signer} (verified against skillSources.registry.signers)`;
  const head = `fetched ${entry.slug}@${version} (sha256 ${checked.digest.slice(0, 12)}…) — `;
  if (pin === undefined) {
    report(`${head}pinned in pcl-lock.json${signedBy}`, 'trust');
  } else if (verdict.resigned) {
    report(
      `${head}matches pcl-lock.json; signer recorded: ${signed.signer ?? 'none (null)'}`,
      'trust'
    );
  } else {
    report(`${head}matches pcl-lock.json${signedBy}`, 'verified');
  }
}

/**
 * Counts the download (D8), bounded by its own timer: after the commit the
 * fetch's deadline no longer runs, and a registry that stops answering here
 * must not hold the command. A count that fails or times out is said, never
 * a refusal — the skill is already pinned.
 */
async function countDownload(
  entry: Wanted,
  artifactId: string,
  opened: Pick<GlobalBackend, 'registry'>,
  options: SkillFetchOptions
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((done) => {
    timer = setTimeout(
      () => done('late'),
      options.timeoutMs ?? SKILL_FETCH_TIMEOUT_MS
    );
  });
  let counted: boolean;
  try {
    const outcome = await Promise.race([
      opened.registry.recordAccess(artifactId, 'download'),
      late,
    ]);
    counted = outcome !== 'late' && outcome.ok;
  } catch {
    counted = false;
  } finally {
    clearTimeout(timer);
  }
  if (!counted) {
    reporterOf(options)(
      `warning: ${entry.slug} was fetched, and the download was not counted`,
      'warning'
    );
  }
}

/** What the signature policy made of a fetched version. */
interface SignatureVerdict {
  /** The label whose signature verified against the organisation's keys; null without a policy. */
  readonly signer: string | null;
  /** The signature to keep beside the cache, or null when none was served. */
  readonly signature: DetachedSignature | null;
  /** Lines said and not refused. */
  readonly notes: readonly string[];
}

/**
 * The project's signature policy applied to the version fetched (ADR-081,
 * reinforced signatures). The signature is the one frozen with **this
 * version** in the registry — the head's only for a version recorded before
 * versions kept theirs, and only when the head is that very version. For an
 * organisation `signers` lists: absent is refused, it must cover this
 * version and text and verify against that organisation's keys, and its
 * signer is what the lock records. For one it does not list: absent is no
 * refusal, a present one must still cover this text (a signature present and
 * invalid is refused), and nothing is verified — the lock records null.
 */
async function signatureOf(
  entry: Wanted,
  version: string,
  digest: string,
  artifactId: string | undefined,
  opened: Pick<GlobalBackend, 'registry'>,
  context: SkillSourceContext
): Promise<SignatureVerdict | { problem: SkillFetchProblem }> {
  const identity = skillVersionIdentity(entry.slug, version);
  const org = organisationOf(entry.slug) ?? '';
  const policy = context.registry!.signers.get(org);
  const refused = (
    message: string,
    suggestion: string,
    code: ErrorCodeType
  ) => ({
    problem: { code, message, suggestion, reference: entry.key },
  });
  const published = await publishedSignature(
    entry.slug,
    version,
    artifactId,
    opened
  );
  if (published === 'failed') {
    return refused(
      `The registry backend "${context.registry!.backend}" failed while reading the signature of ${identity}: nothing was written`,
      'Run the command again, or with --offline to use what is already pinned',
      ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED
    );
  }
  if (published === undefined) {
    if (policy === undefined)
      return { signer: null, signature: null, notes: [] };
    return refused(
      `${identity} is served without a signature, and skillSources.registry.signers requires one for @${org}: nothing was written`,
      `Ask its publisher to sign this version — a component named ${identity} with the SHA-256 of its text — or remove @${org} from skillSources.registry.signers`,
      ErrorCode.SEMANTIC_SKILL_SIGNATURE_REFUSED
    );
  }
  const covering = signatureCovering(published, entry.slug, version, digest);
  if (!covering.ok) {
    return refused(
      `${covering.reason}: nothing was written`,
      'A signature present and invalid is refused: ask the publisher to sign the published text of this version',
      policy === undefined
        ? ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED
        : ErrorCode.SEMANTIC_SKILL_SIGNATURE_REFUSED
    );
  }
  if (policy === undefined) {
    return {
      signer: null,
      signature: covering.signature,
      notes: [
        `note: ${identity} is signed by ${covering.signature.signer}; skillSources.registry.signers lists no key for @${org}, so it is not verified and is pinned with signer: null`,
      ],
    };
  }
  const keys = context.signerKeys(org);
  if (!keys.ok) {
    return refused(
      keys.message,
      'Name a public key file of the project for each signer: <label>=<path relative to pcl.json> (pcl keygen writes <prefix>.<algorithm>.pub)',
      ErrorCode.SEMANTIC_SKILL_SOURCES_CONFIG_INVALID
    );
  }
  const failure = signatureFailure(covering.signature, keys.signers);
  if (failure !== null) {
    return refused(
      `${identity} carries a signature by ${covering.signature.signer} that does not verify against @${org}'s keys in skillSources.registry.signers (${failure}): nothing was written`,
      `Investigate the artefact, or trust the signer's key for @${org} in skillSources.registry.signers`,
      ErrorCode.SEMANTIC_SKILL_SIGNATURE_REFUSED
    );
  }
  return {
    signer: covering.signature.signer,
    signature: covering.signature,
    notes: [],
  };
}

/**
 * The signature the registry holds for exactly `slug@version`: the one
 * frozen with that version; for a version recorded before versions kept
 * theirs, the head's, only when the head is that version. `undefined` when
 * there is none, `'failed'` when the registry could not say.
 */
async function publishedSignature(
  slug: string,
  version: string,
  artifactId: string | undefined,
  opened: Pick<GlobalBackend, 'registry'>
): Promise<unknown> {
  try {
    if (artifactId !== undefined) {
      const recorded = await opened.registry.getVersion(artifactId, version);
      if (!recorded.ok) return 'failed';
      if (recorded.value?.signature !== undefined)
        return recorded.value.signature;
    }
    const head = await opened.registry.readBySlug(slug);
    if (!head.ok) return 'failed';
    if (head.value === null || head.value.metadata.version !== version)
      return undefined;
    return head.value.signature;
  } catch {
    return 'failed';
  }
}

/**
 * Checks that `.pcl/skills` under `root` is a real folder of the project —
 * no link anywhere on it — and returns its real path, or why it is not.
 */
function cacheFolder(
  root: string
): { readonly real: string } | { readonly refused: string } {
  const folder = join(root, ...PINNED_CACHE_DIR.split('/'));
  mkdirSync(folder, { recursive: true });
  let walked = root;
  for (const segment of PINNED_CACHE_DIR.split('/')) {
    walked = join(walked, segment);
    if (lstatSync(walked).isSymbolicLink()) {
      return {
        refused: `${PINNED_CACHE_DIR} is a link: the cache is written inside the project only`,
      };
    }
  }
  const real = realpathSync(folder);
  const rel = relative(realpathSync(root), real);
  if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).length !== 2) {
    return { refused: `${PINNED_CACHE_DIR} leaves the project` };
  }
  return { real };
}

/** Writes `text` to `real/name` through a temporary file of unique name renamed into place. */
async function writeAtomically(
  real: string,
  name: string,
  text: string
): Promise<void> {
  const temporary = join(
    real,
    `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  try {
    await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, join(real, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes the canonical text to `.pcl/skills/<sha256>.md` under `root`:
 * content addressed, no slug or version in the path (R4.1). A file already
 * there with this very text is kept; one whose text differs (tampered,
 * truncated) is replaced, atomically.
 */
async function writeCache(
  root: string,
  name: string,
  text: string,
  digest: string
): Promise<string | null> {
  try {
    const folder = cacheFolder(root);
    if ('refused' in folder) return folder.refused;
    const target = join(folder.real, name);
    if (existsSync(target)) {
      const present = readPclSource(target, `${PINNED_CACHE_DIR}/${name}`);
      if (present.ok && textDigest(present.text) === digest) return null;
    }
    await writeAtomically(folder.real, name, text);
    return null;
  } catch {
    return `${PINNED_CACHE_DIR} cannot be written`;
  }
}

/**
 * Keeps `signature` under `identity` in `.pcl/skills/<sha256>.sig` — the file
 * the resolver verifies at every load. Entries for other versions of the
 * same text are kept; an unreadable file is replaced whole (it verified
 * nothing). Atomic, like the cache.
 */
async function keepSignature(
  root: string,
  digest: string,
  identity: string,
  signature: DetachedSignature
): Promise<string | null> {
  try {
    const folder = cacheFolder(root);
    if ('refused' in folder) return folder.refused;
    const present = readCachedSignatures(root, digest);
    const entries: Record<string, unknown> =
      present.kind === 'read' ? { ...present.entries } : {};
    entries[identity] = signature;
    await writeAtomically(
      folder.real,
      `${digest}.sig`,
      `${JSON.stringify(entries, null, 2)}\n`
    );
    return null;
  } catch {
    return `${signatureFileOf(digest)} cannot be written`;
  }
}

/**
 * Records `lock` under `key` in `pcl-lock.json`, every other section and
 * entry kept, under the exclusive lock (R4.7). Another writer that pinned the
 * same key meanwhile to another text is a refusal, never an overwrite. With
 * `resign`, an entry of the same text has its signer replaced by the one the
 * policy derived — never its digest.
 */
async function pinInLock(
  root: string,
  key: string,
  lock: SkillLock,
  resign: boolean
): Promise<SkillFetchProblem | null> {
  let conflict: SkillLock | null = null;
  try {
    await updateLockFile(root, (current) => {
      const existing = current?.skills?.[key];
      if (existing !== undefined) {
        if (existing.sha256 !== lock.sha256) {
          conflict = existing;
          return null;
        }
        if (!resign || existing.signer === lock.signer) return null;
        return {
          ...current!,
          skills: {
            ...current!.skills,
            [key]: { ...existing, signer: lock.signer },
          },
        };
      }
      if (current !== null) {
        return { ...current, skills: { ...current.skills, [key]: lock } };
      }
      return {
        version: LOCK_FORMAT_VERSION,
        packageVersion: manifestVersion(root),
        lockfileVersion: 1,
        skills: { [key]: lock },
      };
    });
  } catch (error) {
    return {
      code: ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
      message:
        error instanceof LockFileError
          ? error.message
          : 'pcl-lock.json cannot be written',
      suggestion: 'Fix pcl-lock.json, then run the command again',
    };
  }
  if (conflict !== null) {
    return {
      code: ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
      message: `"${key}" was pinned meanwhile by another command to sha256 ${(conflict as SkillLock).sha256.slice(0, 12)}…, and this fetch read ${lock.sha256.slice(0, 12)}…`,
      suggestion:
        'Run the command again: the pin already in pcl-lock.json is the one used',
    };
  }
  return null;
}

/** The `version` of the project's `pcl.json`, as a new lock records it. */
function manifestVersion(root: string): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(root, 'pcl.json'), 'utf8')
    ) as {
      version?: unknown;
    };
    const declared = manifest.version;
    return typeof declared === 'string' ? declared : UNDECLARED_PACKAGE_VERSION;
  } catch {
    return UNDECLARED_PACKAGE_VERSION;
  }
}

/**
 * A string a registry supplied, as a diagnostic may show it (R7.2): control
 * characters (C0, C1) and ANSI escape sequences removed, credentials in a
 * URL redacted, bounded.
 */
export function registryText(text: string, max: number): string {
  const clean = redactedDriverMessage(text);
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
