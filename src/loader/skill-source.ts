/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `skill X from "…"`: the host reads a SKILL.md of the project (ADR-053)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The docs showed `skills: ["@claude-code/code-review"]` as an import of an
 * external skill, and nothing resolved it: the string reached the prompt as
 * written. A skill read from a SKILL.md is now a declaration,
 *
 *     skill CodeReview from "code-review"
 *     persona Reviewer requires(CodeReview) { intent: "review" }
 *
 * and this module is the one place its reference is read — by every surface
 * that loads a program (`loadProgramFile`, the `pcl eval` harness), never by
 * the compiler, which only receives the resolver (ADR-037's model for
 * `import`):
 *
 * - `"code-review"` is `<project>/.claude/skills/code-review/SKILL.md`, where
 *   `pcl skill install` writes it; `"./x/SKILL.md"` is relative to the file
 *   that declares it (D2); `"stdlib/languages/python-expert"` is a skill of
 *   the standard library this PCL installation carries (A2). Nothing else: no
 *   registry, no URL, no absolute path — loading a program never touches the
 *   network, nor the machine outside the project and the PCL installation;
 * - the path is confined by `confineToProject`, the confinement `import` and
 *   capability implementations use (real path, links, exact case), not a copy;
 * - what the SKILL.md declares and PCL does not apply is reported, or refused
 *   when dropping it could remove a guard (`hooks`) (D4);
 * - `expandSkillSources` (`compose/skill-sources`) then gives the loaded
 *   program a skill whose body is the SKILL.md's, so the runtime and the
 *   targets see an ordinary fragment (D5).
 *
 * Synchronous, like the analyzer the resolver is handed to.
 *
 * @module @pcl/loader/skill-source
 */

import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
  sep,
} from 'node:path';
import { parse as parseYAML } from 'yaml';
import {
  characterRefusal,
  confinedPath,
  decodeBuffer,
  decodeText,
  projectRootOf,
  readBounded,
  readProjectText,
  secretRefusal,
  textDigest,
  type ProjectFileRefusal,
  type ProjectFileRefusalKind,
} from './project-file';
import { readLockFileSync } from '../build/lock-file';
import {
  parseLockSource,
  parseRemoteSkillSpecifier,
  readSkillSourcesConfig,
  type SkillLock,
  type SkillRegistrySource,
} from '../build/skill-sources';
import type {
  ResolvedSkillSource,
  SkillSourceResolution,
  SkillSourceResolver,
} from '../semantic';
import { parseSkillMd } from '../skills/skill-loader';
import { skillSourceKey } from '../compose/skill-sources';
import { readSkillBundle, type SkillBundleContext } from './skill-bundle';
import {
  PINNED_CACHE_DIR,
  pinnedSignatureProblem,
  readSignerKeys,
  signatureWatchFiles,
  type SignerKeysReading,
} from './skill-signature';
import { defaultStdlibDir } from '../skills/skill-resolver';
import {
  ErrorCode,
  EXACT_VERSION,
  PROJECT_FILE_LIMITS,
  SKILL_NAME,
  SKILL_NAME_MAX_LENGTH,
  type ErrorCodeType,
} from '../types';

/** How a refusal of the shared prose reader reads as a skill reference (ADR-053). */
const SKILL_CODE_OF: Record<ProjectFileRefusalKind, ErrorCodeType> = {
  unresolved: ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
  forbidden: ErrorCode.SEMANTIC_SKILL_SOURCE_OUTSIDE_PROJECT,
  invalid: ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
};

/** Where `pcl skill install` writes, under the project root (ADR-053 D7). */
export const INSTALLED_SKILLS_DIR = join('.claude', 'skills');

/** The file a skill directory holds (Agent Skills, Claude Code). */
export const SKILL_FILE = 'SKILL.md';

/**
 * Where `pcl skill install` records what it installed: the pinned source
 * (`stdlib:…`, `registry:@org/package/name@version`, `file:…`) and the
 * SHA-256 of the SKILL.md it wrote.
 */
export const INSTALL_PIN_FILE = '.pcl-install.json';

export interface InstalledPin {
  readonly source: string;
  readonly sha256: string;
}

/** What a skill directory's install record says — never a throw (ADR-081 R5.5). */
export type InstalledPinReading =
  | { readonly kind: 'none' }
  | { readonly kind: 'pin'; readonly pin: InstalledPin }
  | { readonly kind: 'malformed'; readonly reason: string };

/** The largest install record read: two short fields. */
const MAX_PIN_BYTES = 4096;

const PIN_DIGEST = /^[0-9a-f]{64}$/;

/**
 * The install record of a skill directory (ADR-081 R5): none, the pin, or
 * why it cannot be one. The file is read as a project file is — a regular
 * file, one name only, bounded — and a symbolic link is refused (R5.4): a pin
 * that points elsewhere could make any text "match". A record that is not
 * `{ "source": "<text>", "sha256": "<64 hex>" }` is malformed (R5.5).
 */
export function readInstalledPin(directory: string): InstalledPinReading {
  const path = join(directory, INSTALL_PIN_FILE);
  try {
    if (lstatSync(path).isSymbolicLink()) {
      return { kind: 'malformed', reason: `${INSTALL_PIN_FILE} is a link` };
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'none' }
      : { kind: 'malformed', reason: `${INSTALL_PIN_FILE} cannot be read` };
  }
  const opened = readBounded(path, INSTALL_PIN_FILE, {
    maxBytes: MAX_PIN_BYTES,
    singleLink: true,
  });
  if (!opened.ok) {
    return { kind: 'malformed', reason: opened.message };
  }
  let value: unknown;
  try {
    value = JSON.parse(opened.bytes.toString('utf8'));
  } catch {
    return { kind: 'malformed', reason: `${INSTALL_PIN_FILE} is not JSON` };
  }
  const record = value as Partial<Record<string, unknown>> | null;
  if (
    record === null ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    typeof record.source !== 'string' ||
    typeof record.sha256 !== 'string' ||
    !PIN_DIGEST.test(record.sha256)
  ) {
    return {
      kind: 'malformed',
      reason: `${INSTALL_PIN_FILE} is not an install record { "source": "…", "sha256": "<64 hex digits>" }`,
    };
  }
  return { kind: 'pin', pin: { source: record.source, sha256: record.sha256 } };
}

/**
 * The digest a SKILL.md is pinned by (ADR-081 R5.1): SHA-256 of its
 * **canonical** text — a leading BOM removed, CRLF turned into LF — the text
 * the loader composes. Raw bytes would differ on every Windows checkout
 * (`core.autocrlf`), and the installer, the loader and the lock must agree.
 */
export function canonicalSkillDigest(text: string): string {
  const unbommed = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return textDigest(unbommed.replace(/\r\n/g, '\n'));
}

/**
 * Frontmatter keys PCL carries and does not apply (D4). Each changes how a
 * skill runs in Claude Code; composed into a persona's prompt, none of them
 * means anything, and the author is told so rather than left to assume.
 */
const NOT_APPLIED_KEYS: ReadonlyMap<string, string> = new Map([
  [
    'model',
    'its model is not applied: the persona composing it runs on its own',
  ],
  [
    'context',
    'its context (fork) is not applied: the text is composed into the persona, not run apart',
  ],
  ['agent', 'its agent is not applied: the text is composed into the persona'],
  [
    'dependencies',
    'its dependencies are not composed: declare and require each one it needs',
  ],
  [
    'conflicts',
    'its conflicts are not checked: PCL cannot read whether two texts contradict (ADR-009 D5)',
  ],
]);

/** How the note on a SKILL.md's unloaded neighbours opens. */
const BESIDE_NOTE = 'it sits beside ';

/** What a loader learns from resolving a file's references. */
export interface SkillSourceHost {
  /** Handed to `analyze` as `skillSources`. */
  readonly resolver: SkillSourceResolver;
  /** Every reference read successfully, by specifier. */
  readonly resolved: ReadonlyMap<string, ResolvedSkillSource>;
  /** Real paths of every SKILL.md read — what hot reload watches. */
  readonly files: () => readonly string[];
}

export interface SkillSourceOptions {
  /** An editor's open buffer for a real path; undefined reads the disk. */
  readonly read?: (realPath: string) => string | undefined;
  /**
   * `skill X from "…" on_demand` (ADR-053 A3): read the files of the skill's
   * directory too — tier 3, listed and served from memory.
   */
  readonly onDemand?: boolean;
  /**
   * The entry file's `skillSources`, lock and cache (ADR-081 R3), read once
   * by the loader for the whole closure. Absent: read from `fromFile`'s own
   * project — for a host that resolves one file alone (the eval harness).
   */
  readonly context?: SkillSourceContext;
}

/**
 * What the remote step of a name's resolution reads (ADR-081 D5, D7, R3):
 * the entry file's project root, its `skillSources.registry`, the `skills`
 * section of its `pcl-lock.json`. Read **once per load**, from the manifest
 * of the entry file, and applied to every file of the import closure — never
 * per imported file, never a `LoadOptions` field, never a parameter of the
 * engine or of HTTP: a file cannot widen the organisations it may name.
 */
export interface SkillSourceContext {
  /** The entry's project root; null when it is in no project. */
  readonly root: string | null;
  /** `skillSources.registry`, validated; null when not configured. */
  readonly registry: SkillRegistrySource | null;
  /** The pinned remote skills, by reference as written. Empty without a registry. */
  readonly lock: ReadonlyMap<string, SkillLock>;
  /**
   * Why the configuration cannot be used — `skillSources` malformed
   * (E_SEMANTIC_228) or the lock unreadable (E_SEMANTIC_225). Every
   * resolution that consults the configuration is refused with it: fail
   * closed, never "no registry".
   */
  readonly problem: Refusal | null;
  /** `PCL_OFFLINE=1` (`--offline`): said in a refusal, nothing else changes. */
  readonly offline: boolean;
  /** Standard library skills by name, each with its categories — built on first use. */
  readonly stdlib: () => ReadonlyMap<string, readonly string[]>;
  /**
   * One organisation's trusted keys under `skillSources.registry.signers`
   * (ADR-081, reinforced signatures), read from the project on first use and
   * kept for this load only — no key outlives the load that read it.
   */
  readonly signerKeys: (org: string) => SignerKeysReading;
}

/**
 * The context of a load whose entry is `entryFile` (ADR-081 R3). Reads the
 * entry's `pcl.json` and, only when it configures a registry, the lock.
 */
export function skillContextFor(entryFile: string): SkillSourceContext {
  const offline = process.env.PCL_OFFLINE === '1';
  const stdlib = stdlibIndex();
  const rooted = projectRootOf(dirname(entryFile));
  const bare = {
    registry: null,
    lock: new Map<string, SkillLock>(),
    problem: null,
    offline,
    stdlib,
    signerKeys: noSignerKeys,
  };
  if (!rooted.ok) return { root: null, ...bare };
  const root = rooted.root;
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(root, 'pcl.json'), 'utf8'));
  } catch {
    // An unreadable manifest is reported by the loader's own read of it
    // (capability implementations); there is nothing here to configure.
    return { root, ...bare };
  }
  const sources = readSkillSourcesConfig(
    manifest !== null && typeof manifest === 'object'
      ? (manifest as { skillSources?: unknown }).skillSources
      : undefined
  );
  if (!sources.ok) {
    return {
      root,
      ...bare,
      problem: refuse(
        ErrorCode.SEMANTIC_SKILL_SOURCES_CONFIG_INVALID,
        sources.message,
        'Write skillSources as { "registry": { "backend": "<a backend of ~/.pcl/config.json>", "scope": "@org/package", "orgs": ["@org"] } }, or remove it'
      ),
    };
  }
  if (sources.registry === null) return { root, ...bare };
  const signerKeys = signerKeysOf(root, sources.registry);
  const lock = readLockFileSync(root);
  if (!lock.ok) {
    return {
      root,
      ...bare,
      signerKeys,
      registry: sources.registry,
      problem: refuse(
        ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
        lock.message,
        'Restore pcl-lock.json from version control, or correct the entry it names: an unreadable lock is never read as "nothing pinned"'
      ),
    };
  }
  const skills = readSkillLockMap(lock.lock?.skills);
  return {
    root,
    ...bare,
    signerKeys,
    registry: sources.registry,
    lock: skills,
  };
}

/** Without a registry no organisation has a policy, so no key is ever asked for. */
function noSignerKeys(): SignerKeysReading {
  return { ok: true, signers: [] };
}

/** Each organisation's keys, read on first use and memoised for this context only. */
function signerKeysOf(
  root: string,
  registry: SkillRegistrySource
): (org: string) => SignerKeysReading {
  const read = new Map<string, SignerKeysReading>();
  return (org) => {
    const known = read.get(org);
    if (known !== undefined) return known;
    const reading = readSignerKeys(root, org, registry.signers.get(org) ?? []);
    read.set(org, reading);
    return reading;
  };
}

function readSkillLockMap(
  raw: Readonly<Record<string, SkillLock>> | undefined
): ReadonlyMap<string, SkillLock> {
  // `readLockFileSync` validated every entry already (R4.5).
  return new Map(Object.entries(raw ?? {}));
}

/** The standard library's skills by name, built once per context (no state across loads). */
function stdlibIndex(): () => ReadonlyMap<string, readonly string[]> {
  let index: Map<string, string[]> | null = null;
  return () => {
    if (index !== null) return index;
    index = new Map();
    const root = defaultStdlibDir();
    let categories: string[];
    try {
      categories = readdirSync(root);
    } catch {
      return index;
    }
    for (const category of categories.sort()) {
      if (!SKILL_NAME.test(category)) continue;
      let names: string[];
      try {
        names = readdirSync(join(root, category));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!SKILL_NAME.test(name) || name.length > SKILL_NAME_MAX_LENGTH)
          continue;
        try {
          if (!statSync(join(root, category, name, SKILL_FILE)).isFile())
            continue;
        } catch {
          continue;
        }
        index.set(name, [...(index.get(name) ?? []), category]);
      }
    }
    return index;
  };
}

/**
 * The resolver for the file at `fromFile` (a real path, or where an unsaved
 * buffer says it is). Each specifier is read once per host.
 */
export function skillSourcesFor(
  fromFile: string,
  options: SkillSourceOptions = {}
): SkillSourceHost {
  const resolved = new Map<string, ResolvedSkillSource>();
  const reals = new Map<string, readonly string[]>();
  const answers = new Map<string, SkillSourceResolution>();
  const context = options.context ?? skillContextFor(fromFile);
  return {
    resolver: {
      resolve(specifier, how) {
        const onDemand = how?.onDemand === true;
        const key = skillSourceKey(specifier, onDemand);
        const known = answers.get(key);
        if (known) return known;
        const answer = resolveSkillSource(fromFile, specifier, {
          ...options,
          onDemand,
          context,
        });
        const resolution: SkillSourceResolution = answer.ok
          ? { ok: true, skill: answer.skill }
          : answer;
        if (answer.ok) {
          resolved.set(key, answer.skill);
          reals.set(key, [answer.real, ...(answer.watched ?? [])]);
        }
        answers.set(key, resolution);
        return resolution;
      },
    },
    resolved,
    files: () => [...new Set([...reals.values()].flat())],
  };
}

type Refusal = Extract<SkillSourceResolution, { ok: false }>;

function refuse(
  code: Refusal['code'],
  message: string,
  suggestion: string
): Refusal {
  return { ok: false, code, message, suggestion };
}

/** A reference read: the skill, the SKILL.md's real path, and for an on-demand skill every file and directory hot reload watches. */
type Read =
  | {
      readonly ok: true;
      readonly skill: ResolvedSkillSource;
      readonly real: string;
      readonly watched?: readonly string[];
    }
  | Refusal;

/** Reads the SKILL.md `specifier` names from `fromFile` (D2, D3, D4). */
export function resolveSkillSource(
  fromFile: string,
  specifier: string,
  options: SkillSourceOptions = {}
): Read {
  const form = referenceForm(specifier);
  if (form.kind === 'refused') return form.refusal;
  if (form.kind === 'stdlib') {
    const read = resolveStdlibSkill(specifier, form);
    if (!read.ok || options.onDemand !== true) return read;
    const root = defaultStdlibDir();
    return withBundle(
      read,
      join(root, form.category, form.name),
      `${specifier}`,
      { kind: 'stdlib', root }
    );
  }

  const context = options.context ?? skillContextFor(fromFile);
  if (form.kind === 'name') {
    return resolveSkillName(fromFile, specifier, options, context);
  }
  if (form.kind === 'remote') {
    return resolveRemoteReference(specifier, form, options, context);
  }
  const read = resolveProjectSkill(fromFile, specifier, form, options);
  // Only an installed name reads as missing; a path's absence is refused there.
  return 'missing' in read
    ? refuse(
        ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
        `No skill at ${specifier}`,
        'Create it, or correct the path (relative to the file declaring the skill)'
      )
    : read;
}

/**
 * A SKILL.md of the project: an installed name's
 * `.claude/skills/<name>/SKILL.md`, whose install pin is checked (R5), or a
 * path relative to the declaring file. `{ missing: true }` when an installed
 * name has no file — the name's resolution goes on to the next source.
 */
function resolveProjectSkill(
  fromFile: string,
  specifier: string,
  form: Extract<Form, { kind: 'name' | 'path' }>,
  options: SkillSourceOptions
): Read | { readonly missing: true } {
  const dir = dirname(fromFile);
  const rooted = projectRootOf(dir);
  if (!rooted.ok) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_OUTSIDE_PROJECT,
      `"${specifier}" cannot be read: ${rooted.message}`,
      rooted.suggestion
    );
  }
  const root = rooted.root;
  const installed = `${INSTALLED_SKILLS_DIR.split(sep).join('/')}/${specifier}/${SKILL_FILE}`;
  const wanted =
    form.kind === 'name'
      ? join(root, INSTALLED_SKILLS_DIR, specifier, SKILL_FILE)
      : resolve(dir, specifier);
  const shown = form.kind === 'name' ? installed : specifier;

  // The steps every prose reader shares (ADR-066 D3, R5): confined, no
  // hidden location but the one installed path, nothing .gitignore excludes,
  // one name only, bounded, strict UTF-8, no invisible character, no secret.
  const read = readProjectText(dir, wanted, {
    ...(options.read === undefined ? {} : { read: options.read }),
    ...(form.kind === 'name' ? { allowedExact: installed } : {}),
  });
  if (!read.ok) {
    if (read.missing === true) {
      if (form.kind === 'name') return { missing: true };
      return refuse(
        ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
        `No skill at ${shown}`,
        `Create ${specifier}, or correct the path (relative to the file declaring the skill)`
      );
    }
    return refuse(SKILL_CODE_OF[read.kind], read.message, read.suggestion);
  }
  const digest = textDigest(read.text);
  // ADR-081 R5: an installed skill is the text its install recorded. Checked
  // on the canonical text the loader composes, before anything is composed;
  // a pin that cannot be read refuses the skill, it is never skipped.
  if (form.kind === 'name') {
    const pinned = checkInstallPin(
      dirname(read.real),
      shown,
      digest,
      specifier
    );
    if (pinned !== null) return pinned;
  }
  const composed = composedSkill(specifier, read.text, {
    shown,
    real: read.real,
    file: read.file,
    filedAs: form.kind === 'name' ? specifier : null,
    digest,
    provenance: read.file,
  });
  if (!composed.ok || options.onDemand !== true) return composed;
  const shownDir = shown.slice(0, shown.length - SKILL_FILE.length - 1);
  return withBundle(composed, dirname(wanted), shownDir, {
    kind: 'project',
    fromDir: dir,
    ...(form.kind === 'name'
      ? {
          allowedPrefix: `${INSTALLED_SKILLS_DIR.split(sep).join('/')}/${specifier}/`,
        }
      : {}),
  });
}

/**
 * An on-demand skill read with its directory's files (ADR-053 A3 D5): what is
 * not listed is counted in the E_SEMANTIC_168 note that replaces "files PCL
 * does not load", and anything refusable refuses the skill (E_SEMANTIC_167).
 */
function withBundle(
  read: Extract<Read, { ok: true }>,
  skillDir: string,
  shownDir: string,
  context: SkillBundleContext
): Read {
  const bundle = readSkillBundle(
    skillDir,
    shownDir,
    read.skill.instructions,
    context
  );
  if (!bundle.ok) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
      bundle.message,
      bundle.suggestion
    );
  }
  const notApplied = read.skill.notApplied.filter(
    (note) => !note.startsWith(BESIDE_NOTE)
  );
  if (bundle.skipped > 0) {
    notApplied.push(
      `${bundle.skipped} file(s) or link(s) beside it are not listed: hidden, ignored by .gitignore, binary, empty, or a link — never served to the model`
    );
  }
  return {
    ...read,
    skill: { ...read.skill, notApplied, bundled: bundle.files },
    watched: bundle.watched,
  };
}

/**
 * `"stdlib/<category>/<name>"` (ADR-053 A2): the SKILL.md of the standard
 * library this PCL installation carries, read with the steps every prose
 * reader shares — confined to the library root (real path, links), bounded,
 * strict UTF-8, no invisible character, no secret. The two segments are
 * Agent Skills names, so the reference cannot climb out of the library.
 */
function resolveStdlibSkill(
  specifier: string,
  form: Extract<Form, { kind: 'stdlib' }>
):
  | {
      readonly ok: true;
      readonly skill: ResolvedSkillSource;
      readonly real: string;
    }
  | Refusal {
  const file = `${specifier}/${SKILL_FILE}`;
  const root = defaultStdlibDir();
  const confined = confinedPath(
    root,
    join(root, form.category, form.name, SKILL_FILE),
    file
  );
  if (!confined.ok) {
    return confined.missing === true
      ? refuse(
          ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
          `No standard library skill at ${file} in this PCL installation`,
          'Correct the category or the name (stdlib/<category>/<name>, as the folders of the standard library are named), or install a PCL that ships the skill — the standard library is the one of the PCL running the program'
        )
      : stdlibRefusal(confined);
  }
  const opened = readBounded(confined.real, file, {
    maxBytes: PROJECT_FILE_LIMITS.maxTextBytes,
    // A package manager may hard-link an installed package's files.
    singleLink: false,
  });
  if (!opened.ok) return stdlibRefusal(opened);
  const decoded = decodeText(opened.bytes, file);
  if (!decoded.ok) return stdlibRefusal(decoded);
  const unreadable =
    characterRefusal(decoded.text, file) ?? secretRefusal(decoded.text, file);
  if (unreadable !== null) return stdlibRefusal(unreadable);
  return composedSkill(specifier, decoded.text, {
    shown: file,
    real: confined.real,
    file,
    filedAs: form.name,
    digest: textDigest(decoded.text),
    provenance: `stdlib/${form.category}/${form.name}`,
  });
}

function stdlibRefusal(refusal: ProjectFileRefusal): Refusal {
  return refuse(
    SKILL_CODE_OF[refusal.kind],
    refusal.message,
    refusal.suggestion
  );
}

interface ReadSkill {
  /** How messages name the file. */
  readonly shown: string;
  readonly real: string;
  /** What `ResolvedSkillSource.file` records. */
  readonly file: string;
  /** The name the frontmatter must declare, when the reference implies one. */
  readonly filedAs: string | null;
  /** SHA-256 of the canonical text (ADR-081 R5.1). */
  readonly digest: string;
  /** What was read, as the desugared skill is named (ADR-081 D3). */
  readonly provenance: string;
}

/** A SKILL.md text read, as the fragment PCL composes from it (D4). */
function composedSkill(
  specifier: string,
  text: string,
  read: ReadSkill
):
  | {
      readonly ok: true;
      readonly skill: ResolvedSkillSource;
      readonly real: string;
    }
  | Refusal {
  const { shown, real } = read;
  const parsedSkill = readSkillText(text, shown);
  if (!parsedSkill.ok) return parsedSkill;
  const { skill } = parsedSkill;

  if (read.filedAs !== null && skill.name !== read.filedAs) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
      `${shown} names itself "${skill.name}", not "${read.filedAs}"`,
      'An installed skill is filed under its own name: reinstall it, or reference the name its frontmatter declares'
    );
  }

  const notApplied: string[] = [];
  // Read off the skill, not the frontmatter: an Agent Skills SKILL.md carries
  // Claude Code's settings in its `metadata` map, and a SKILL.md exported
  // from a `.pcl` its PCL members in `pcl.exact`.
  const carried: Readonly<Record<string, unknown>> = {
    model: skill.config?.model,
    context: skill.config?.context,
    agent: skill.config?.agent,
    dependencies: skill.dependencies?.length ? skill.dependencies : undefined,
    conflicts: skill.conflicts?.length ? skill.conflicts : undefined,
  };
  for (const [key, sentence] of NOT_APPLIED_KEYS) {
    if (carried[key] !== undefined && carried[key] !== null) {
      notApplied.push(`${key}: ${sentence}`);
    }
  }
  const extra = Object.keys(skill.extraFrontmatter ?? {});
  if (extra.length > 0) {
    notApplied.push(
      `${extra.join(', ')}: frontmatter PCL has no name for, carried and not applied`
    );
  }
  if (skill.pclMembers?.length) {
    notApplied.push(
      `it carries ${skill.pclMembers.length} PCL member(s) (items, constraints, verify) from the .pcl it was exported from, which are not composed: declare the skill in a .pcl to bind them`
    );
  }
  if (basename(real) === SKILL_FILE) {
    const beside = besideFiles(dirname(real));
    if (beside.length > 0) {
      notApplied.push(
        `${BESIDE_NOTE}${beside.length} file(s) PCL does not load (${beside
          .slice(0, 5)
          .join(
            ', '
          )}${beside.length > 5 ? ', …' : ''}): only the SKILL.md text is composed, and nothing it names is run`
      );
    }
  }

  return {
    ok: true,
    real,
    skill: {
      specifier,
      file: read.file,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      tools: skill.tools ?? [],
      notApplied,
      digest: read.digest,
      provenance: read.provenance,
    },
  };
}

type Form =
  | { readonly kind: 'name' }
  | { readonly kind: 'path' }
  | {
      readonly kind: 'remote';
      readonly org: string;
      readonly package: string;
      readonly name: string;
      readonly version: string | null;
      readonly slug: string;
    }
  | {
      readonly kind: 'stdlib';
      readonly category: string;
      readonly name: string;
    }
  | { readonly kind: 'refused'; readonly refusal: Refusal };

const STDLIB_REFERENCE =
  /^stdlib\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/**
 * Which accepted form a reference is, or why it is none (ADR-053 D2, A2;
 * ADR-081 D1, D6) — the one decision for `skill X from "…"` and for a
 * `skills: [ … ]` item alike.
 */
export function referenceForm(specifier: string): Form {
  const refused = (message: string, suggestion: string): Form => ({
    kind: 'refused',
    refusal: refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
      message,
      suggestion
    ),
  });
  if (SKILL_NAME.test(specifier)) {
    return specifier.length <= SKILL_NAME_MAX_LENGTH
      ? { kind: 'name' }
      : refused(
          `"${specifier.slice(0, 20)}…" is longer than the 64 characters a skill name may have`,
          'Reference the skill by its installed name'
        );
  }
  const stdlib = STDLIB_REFERENCE.exec(specifier);
  if (stdlib !== null) {
    const [, category, name] = stdlib;
    return category!.length <= 64 && name!.length <= 64
      ? { kind: 'stdlib', category: category!, name: name! }
      : refused(
          `"${specifier.slice(0, 30)}…" names a category or a skill longer than 64 characters`,
          'Write stdlib/<category>/<name>, as the folders of the standard library are named'
        );
  }
  if (specifier.startsWith('stdlib/')) {
    return refused(
      `"${specifier}" is not a standard library reference`,
      'Write stdlib/<category>/<name> — two lowercase names joined by single hyphens, as "stdlib/languages/python-expert"'
    );
  }
  if (specifier.startsWith('@')) {
    const remote = parseRemoteSkillSpecifier(specifier);
    if (remote !== null) return { kind: 'remote', ...remote };
    return refused(
      `"${specifier}" is not a registry reference`,
      'Write @org/package/name or @org/package/name@1.2.0 — each segment lowercase letters, digits and hyphens, the name a skill name'
    );
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(specifier)) {
    return refused(
      `"${specifier}" is a URL, and loading a program downloads nothing`,
      'Install the skill into the project (pcl skill install), then reference it by name'
    );
  }
  if (isAbsolute(specifier) || /^[A-Za-z]:/.test(specifier)) {
    return refused(
      `"${specifier}" is an absolute path: a file that travels would name a file of whichever machine reads it`,
      'Write a path relative to the file declaring the skill — "./skills/review/SKILL.md" — or an installed name'
    );
  }
  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    !specifier.includes('\\')
  ) {
    return extname(specifier) === '.md'
      ? { kind: 'path' }
      : refused(
          `"${specifier}" is not a Markdown file`,
          'A skill is read from a SKILL.md: from "./skills/review/SKILL.md"'
        );
  }
  return refused(
    `"${specifier}" is neither an installed skill name, a standard library skill nor a relative path`,
    'Write a skill name (lowercase letters, digits and single hyphens: "code-review"), stdlib/<category>/<name>, @org/package/name, or a path relative to this file starting with ./ or ../ and using /'
  );
}

/** The SKILL.md as PCL composes it, or why it cannot be (D4). */
function readSkillText(
  text: string,
  shown: string
):
  | {
      readonly ok: true;
      readonly skill: ReturnType<typeof parseSkillMd>;
    }
  | Refusal {
  const invalid = (message: string, suggestion: string) =>
    refuse(ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID, message, suggestion);

  const split = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!split) {
    return invalid(
      `${shown} has no YAML frontmatter`,
      'A SKILL.md opens with ---, name: and description:, then ---, then its text'
    );
  }
  let frontmatter: unknown;
  try {
    frontmatter = parseYAML(split[1]!);
  } catch {
    return invalid(
      `${shown} has a frontmatter that is not valid YAML`,
      'Fix the YAML between the two --- lines'
    );
  }
  if (
    frontmatter === null ||
    typeof frontmatter !== 'object' ||
    Array.isArray(frontmatter)
  ) {
    return invalid(
      `${shown} has a frontmatter that is not a mapping`,
      'Write name: and description: between the two --- lines'
    );
  }
  const fields = frontmatter as Record<string, unknown>;
  const hooksRefusal = () =>
    invalid(
      `${shown} declares hooks, which PCL never runs`,
      'Composing the skill without them could remove a guard its author relies on. Remove the hooks from the copy in this project, or keep the skill out of PCL'
    );
  if (fields.hooks !== undefined && fields.hooks !== null) {
    return hooksRefusal();
  }

  let skill: ReturnType<typeof parseSkillMd>;
  try {
    skill = parseSkillMd(text);
  } catch (error) {
    return invalid(
      `${shown} is not a SKILL.md PCL can read: ${error instanceof Error ? error.message : String(error)}`,
      'A SKILL.md carries name: and description: in its frontmatter'
    );
  }
  // Hooks carried in an Agent Skills `metadata` map are hooks all the same.
  if (skill.config?.hooks !== undefined) return hooksRefusal();
  if (typeof skill.name !== 'string' || typeof skill.description !== 'string') {
    return invalid(
      `${shown} declares a name or a description that is not text`,
      'Write name: and description: as strings'
    );
  }
  if (skill.instructions.trim() === '') {
    return invalid(
      `${shown} has no text after its frontmatter: composing it would add nothing`,
      'Write the instructions the skill adds, below the frontmatter'
    );
  }
  return { ok: true, skill };
}

/** The entries beside a SKILL.md, sorted — what PCL does not load. */
function besideFiles(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((entry) => entry !== SKILL_FILE && entry !== INSTALL_PIN_FILE)
      .sort();
  } catch {
    return [];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//        ADR-081 — a name's resolution: project, standard library, pinned
// ─────────────────────────────────────────────────────────────────────────────

/** How messages name the install folder. */
const INSTALLED_SHOWN = INSTALLED_SKILLS_DIR.split(sep).join('/');

/**
 * R5: the SKILL.md under `.claude/skills/<name>/` is the text its install
 * recorded. Null when there is no pin, or when it matches; the refusal
 * otherwise — a mismatch, a pin that is a link, a pin that is no record.
 */
function checkInstallPin(
  skillDir: string,
  shown: string,
  digest: string,
  name: string
): Refusal | null {
  const reading = readInstalledPin(skillDir);
  if (reading.kind === 'none') return null;
  const pinShown = `${INSTALLED_SHOWN}/${name}/${INSTALL_PIN_FILE}`;
  if (reading.kind === 'malformed') {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
      `${shown} has an install pin that cannot be checked: ${reading.reason}`,
      `Reinstall the skill — pcl skill install ${name} --force — or delete ${pinShown} if the copy is yours to edit`
    );
  }
  if (reading.pin.sha256 === digest) return null;
  return refuse(
    ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
    `${shown} no longer matches its install pin: ${pinShown} records sha256 ${reading.pin.sha256.slice(0, 12)}…, the file is ${digest.slice(0, 12)}…`,
    `Reinstall it — pcl skill install ${name} --force — or, if you changed the copy on purpose, delete ${pinShown}`
  );
}

/** What a configured registry pins under `key`, or undefined. */
function pinOf(
  context: SkillSourceContext,
  key: string
): SkillLock | undefined {
  return context.registry === null ? undefined : context.lock.get(key);
}

/**
 * ADR-081 D5: a skill name has one meaning in a project. Looked up, in order,
 * in the project (`.claude/skills/<name>/SKILL.md`, its pin checked), in the
 * standard library (one category only), then — only when `pcl.json`
 * configures a registry — in the cache its `pcl-lock.json` entry pins. A name
 * found locally **and** pinned is ambiguous; one found nowhere is refused,
 * saying what was searched and why nothing remote was read.
 */
function resolveSkillName(
  fromFile: string,
  name: string,
  options: SkillSourceOptions,
  context: SkillSourceContext
): Read {
  const project = resolveProjectSkill(
    fromFile,
    name,
    { kind: 'name' },
    options
  );
  if (!('missing' in project) && !project.ok) return project;
  const local = 'missing' in project ? null : project;
  const categories = context.stdlib().get(name) ?? [];

  // Every name consults the configuration, so an unusable one refuses every
  // name — never read as "no registry" (fail closed).
  if (context.problem !== null) return context.problem;
  const pinned = pinOf(context, name);
  if (pinned !== undefined && (local !== null || categories.length > 0)) {
    const where =
      local !== null
        ? `${INSTALLED_SHOWN}/${name}/${SKILL_FILE}`
        : `stdlib/${categories[0]}/${name}`;
    return refuse(
      ErrorCode.SEMANTIC_SKILL_NAME_AMBIGUOUS,
      `"${name}" is both ${where} and the remote skill pcl-lock.json pins (${parseLockSource(pinned.source)?.slug ?? name}): a local copy never silently hides a pin`,
      local !== null
        ? `Remove ${INSTALLED_SHOWN}/${name}/, or remove "${name}" from the skills section of pcl-lock.json`
        : `Remove "${name}" from the skills section of pcl-lock.json, or reference the standard library skill as "stdlib/${categories[0]}/${name}"`
    );
  }

  if (local !== null) {
    return categories.length === 0
      ? local
      : withShadowWarning(local, name, categories);
  }
  if (categories.length > 1) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_NAME_AMBIGUOUS,
      `"${name}" names a skill in ${categories.length} categories of the standard library: ${categories.map((category) => `stdlib/${category}/${name}`).join(', ')}`,
      `Write the one you mean in full: skills: ["stdlib/${categories[0]}/${name}"]`
    );
  }
  if (categories.length === 1) {
    const category = categories[0]!;
    const stdlib = `stdlib/${category}/${name}`;
    const read = resolveSkillSource(fromFile, stdlib, { ...options, context });
    // The reference as written is the name; what was read is the provenance.
    return read.ok
      ? { ...read, skill: { ...read.skill, specifier: name } }
      : read;
  }
  if (pinned !== undefined) {
    return readPinnedSkill(
      name,
      name,
      pinned,
      `${context.registry!.scope}/${name}`,
      options,
      context
    );
  }
  return refuse(
    ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
    `No skill "${name}": searched ${INSTALLED_SHOWN}/${name}/${SKILL_FILE} and the standard library; ${unpinnedCause(context, `${context.registry?.scope ?? ''}/${name}`)}`,
    context.registry === null
      ? `Install it — pcl skill install ${name} — correct the name, or configure a registry in pcl.json (skillSources.registry) to fetch it`
      : `Run pcl check or pcl install to fetch and pin ${context.registry.scope}/${name}, or correct the name`
  );
}

/** Why nothing remote was read for `slug`, as a refusal says it. */
function unpinnedCause(context: SkillSourceContext, slug: string): string {
  if (context.registry === null) {
    return 'no remote registry is configured in pcl.json';
  }
  if (context.offline) {
    return `offline (PCL_OFFLINE): ${slug} was not fetched`;
  }
  return `not pinned: pcl check or pcl install fetches it from ${slug.slice(0, slug.lastIndexOf('/'))}`;
}

/**
 * R6b: a project skill hiding a standard library skill is said — unless its
 * install pin records the canonical digest of that very stdlib SKILL.md. The
 * pin's `source` text is never believed: the digest of the real file is.
 */
function withShadowWarning(
  local: Extract<Read, { ok: true }>,
  name: string,
  categories: readonly string[]
): Read {
  const reading = readInstalledPin(dirname(local.real));
  if (reading.kind === 'pin') {
    for (const category of categories) {
      const stdlib = resolveStdlibSkill(`stdlib/${category}/${name}`, {
        kind: 'stdlib',
        category,
        name,
      });
      if (stdlib.ok && stdlib.skill.digest === reading.pin.sha256) {
        return local;
      }
    }
  }
  const hidden = categories
    .map((category) => `stdlib/${category}/${name}`)
    .join(', ');
  return {
    ...local,
    skill: {
      ...local.skill,
      warnings: [
        ...(local.skill.warnings ?? []),
        {
          code: ErrorCode.SEMANTIC_SKILL_NAME_SHADOWS_STDLIB,
          message: `${INSTALLED_SHOWN}/${name}/${SKILL_FILE} hides the standard library skill ${hidden}`,
          suggestion: `Rename the project skill, or install the standard library one (pcl skill install ${name}) so its pin records that text`,
        },
      ],
    },
  };
}

/**
 * ADR-081 D6: `@org/package/name[@version]`, accepted only when `pcl.json`
 * configures a registry, the organisation is the scope's or one `orgs`
 * lists — re-checked here at every load, so removing it revokes its pins
 * (R3) — and the version, when written, is exact. Read from the cache its
 * lock entry pins (key: the specifier as written). The project and the
 * standard library are not consulted: the reference is explicit.
 */
function resolveRemoteReference(
  specifier: string,
  form: Extract<Form, { kind: 'remote' }>,
  options: SkillSourceOptions,
  context: SkillSourceContext
): Read {
  const refused = (message: string, suggestion: string): Refusal =>
    refuse(ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED, message, suggestion);
  if (context.problem !== null) return context.problem;
  if (context.registry === null) {
    return refused(
      `"${specifier}" is a registry reference, and pcl.json configures no registry`,
      'Configure one — "skillSources": { "registry": { "backend": "<a backend of ~/.pcl/config.json>", "scope": "@org/package", "orgs": ["@org"] } } — or install the skill (pcl skill install) and reference it by name'
    );
  }
  if (!context.registry.orgs.has(form.org)) {
    return refused(
      `"${specifier}" names @${form.org}, which this project does not accept`,
      `Add "@${form.org}" to skillSources.registry.orgs in pcl.json: only the project's manifest names the organisations a reference may come from`
    );
  }
  if (form.version !== null && !EXACT_VERSION.test(form.version)) {
    return refused(
      `"${specifier}" asks for "${form.version}", which is not one version`,
      `Write an exact version: ${form.slug}@1.2.0 — a pin is one version`
    );
  }
  const pinned = pinOf(context, specifier);
  if (pinned === undefined) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
      `"${specifier}" is ${unpinnedCause(context, form.slug)}`,
      `Run pcl check or pcl install to fetch and pin ${form.slug}`
    );
  }
  return readPinnedSkill(
    specifier,
    form.name,
    pinned,
    form.slug,
    options,
    context
  );
}

/**
 * The cached text of a pinned remote skill (ADR-081 D4, R4): content
 * addressed, `.pcl/skills/<sha256>.md` under the entry's root, read through
 * the one hidden-path exemption, its canonical digest equal to the lock's.
 * Its slug must be the one the reference designates now — a scope changed in
 * `pcl.json` revokes what the old scope pinned (R3). Only the SKILL.md is
 * composed: a remote skill has no `on_demand` directory (R4.9).
 */
function readPinnedSkill(
  specifier: string,
  name: string,
  pinned: SkillLock,
  slug: string,
  options: SkillSourceOptions,
  context: SkillSourceContext
): Read {
  const source = parseLockSource(pinned.source);
  if (source === null || source.slug !== slug) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_REMOTE_REFUSED,
      `pcl-lock.json pins "${specifier}" to ${source?.slug ?? 'another skill'}, and the project's skillSources designate ${slug}`,
      'Run pcl install --update to pin it again under the configured scope, or restore the previous skillSources'
    );
  }
  const identity = `${source.slug}@${source.version}`;
  if (options.onDemand === true) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
      `${identity} is a remote skill: only its SKILL.md is pinned, and on_demand reads a directory`,
      'Compose it immediately (remove on_demand), or install it into the project (pcl skill install) to serve its files'
    );
  }
  const root = context.root!;
  const rel = `${PINNED_CACHE_DIR}/${pinned.sha256}.md`;
  const read = readProjectText(root, join(root, ...rel.split('/')), {
    ...(options.read === undefined ? {} : { read: options.read }),
    allowedExact: rel,
  });
  if (!read.ok) {
    if (read.missing === true) {
      return refuse(
        ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
        `${identity} is pinned in pcl-lock.json and not in the cache (${rel})${context.offline ? '; offline (PCL_OFFLINE): nothing was fetched' : ''}`,
        'Run pcl install (or pcl check) to fetch the pinned version'
      );
    }
    // ADR-081 DevX item 4: the generic reader's suggestion ("commit it,
    // remove it from .gitignore, or move it") fits an author's own prose
    // file. This path is the resolver's own content-addressed cache, named
    // by the sha256 in pcl-lock.json: nothing is moved, and nothing needs
    // committing — only an exception for it.
    if (read.cause === 'gitignore') {
      return refuse(
        SKILL_CODE_OF[read.kind],
        read.message,
        `${PINNED_CACHE_DIR}/ holds the cache of pinned remote skills, rebuilt by "pcl install" or "pcl check" from pcl-lock.json: it never needs to be committed, only readable. If that .gitignore ignores the directory itself (a line such as "${PINNED_CACHE_DIR.split('/')[0]}/"), git never descends into it and a later "!" cannot bring a file back — list its contents instead, then except this one: "${PINNED_CACHE_DIR.split('/')[0]}/*" and "!${PINNED_CACHE_DIR}/". Then run pcl check again`
      );
    }
    return refuse(SKILL_CODE_OF[read.kind], read.message, read.suggestion);
  }
  const digest = textDigest(read.text);
  if (digest !== pinned.sha256) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_PIN_MISMATCH,
      `${rel} does not hold what pcl-lock.json pins for ${identity}: sha256 ${digest.slice(0, 12)}…, pinned ${pinned.sha256.slice(0, 12)}…`,
      'Delete the cached file and run pcl install to fetch the pinned version again'
    );
  }
  // The signature policy, verified now — at every load, from the cached
  // signature, never from the lock's `signer` claim (ADR-081, reinforced
  // signatures).
  const unsigned = pinnedSignatureProblem({
    root,
    registry: context.registry!,
    signerKeys: context.signerKeys,
    slug: source.slug,
    version: source.version,
    digest,
    recorded: pinned.signer,
  });
  if (unsigned !== null) {
    return refuse(unsigned.code, unsigned.message, unsigned.suggestion);
  }
  const composed = composedSkill(specifier, read.text, {
    shown: identity,
    real: read.real,
    file: rel,
    filedAs: name,
    digest,
    provenance: identity,
  });
  // Hot reload re-verifies when what the verification read changes: the
  // cached signature and the organisation's key files.
  const watched = signatureWatchFiles(
    root,
    context.registry!,
    source.slug,
    digest
  );
  return composed.ok && watched.length > 0
    ? { ...composed, watched }
    : composed;
}

/**
 * ADR-081 D8: what a SKILL.md fetched from a registry must pass before a
 * byte of it reaches the disk — the steps every prose reader applies (bounded,
 * well-formed UTF-8, one line ending, no invisible character, no secret —
 * named by rule and line, never quoted, R7.3) and a SKILL.md's own (a
 * frontmatter, no `hooks`, a `name` equal to the one referenced, a text).
 * Returns the canonical text — what is cached and pinned — or the refusal.
 */
export function checkFetchedSkillText(
  raw: string,
  shown: string,
  name: string
):
  | { readonly ok: true; readonly text: string; readonly digest: string }
  | Refusal {
  const decoded = decodeBuffer(raw, shown, PROJECT_FILE_LIMITS.maxTextBytes);
  if (!decoded.ok)
    return refuse(
      SKILL_CODE_OF[decoded.kind],
      decoded.message,
      decoded.suggestion
    );
  const text = decoded.text;
  const unreadable =
    characterRefusal(text, shown) ?? secretRefusal(text, shown);
  if (unreadable !== null) {
    return refuse(
      SKILL_CODE_OF[unreadable.kind],
      unreadable.message,
      unreadable.suggestion
    );
  }
  const digest = textDigest(text);
  const composed = composedSkill(name, text, {
    shown,
    real: shown,
    file: shown,
    filedAs: name,
    digest,
    provenance: shown,
  });
  return composed.ok ? { ok: true, text, digest } : composed;
}

/**
 * The names installed in the project around `fromDir`, sorted: each
 * `.claude/skills/<name>/SKILL.md` whose name is an Agent Skills name. What
 * the LSP offers after `from "`.
 */
export function installedSkillNames(fromDir: string): string[] {
  // The same root `skill X from` reads from (ADR-066 R3): a pcl.json.
  const rooted = projectRootOf(fromDir);
  if (!rooted.ok) return [];
  const root = rooted.root;
  const directory = join(root, INSTALLED_SKILLS_DIR);
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return [];
  }
  return entries
    .filter((entry) => {
      if (!SKILL_NAME.test(entry) || entry.length > SKILL_NAME_MAX_LENGTH)
        return false;
      try {
        return statSync(join(directory, entry, SKILL_FILE)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}
