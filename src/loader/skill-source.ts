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
 *   that declares it (D2). Nothing else: no registry, no URL, no absolute
 *   path — loading a program never touches the network or the machine
 *   outside the project;
 * - the path is confined by `confineToProject`, the confinement `import` and
 *   capability implementations use (real path, links, exact case), not a copy;
 * - what the SKILL.md declares and PCL does not apply is reported, or refused
 *   when dropping it could remove a guard (`hooks`) (D4);
 * - `expandSkillSources` gives the loaded program a skill whose body is the
 *   SKILL.md's, so the runtime and the targets see an ordinary fragment (D5).
 *
 * Synchronous, like the analyzer the resolver is handed to.
 *
 * @module @pcl/loader/skill-source
 */

import { readdirSync, statSync } from 'node:fs';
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
import type * as AST from '../ast';
import {
  projectRootOf,
  readProjectText,
  type ProjectFileRefusalKind,
} from './project-file';
import type {
  ResolvedSkillSource,
  SkillSourceResolution,
  SkillSourceResolver,
} from '../semantic';
import { parseSkillMd } from '../skills/skill-loader';
import { ErrorCode, type ErrorCodeType } from '../types';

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

/** An Agent Skills name: lowercase letters and digits joined by single hyphens. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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
  const reals = new Map<string, string>();
  const answers = new Map<string, SkillSourceResolution>();
  return {
    resolver: {
      resolve(specifier) {
        const known = answers.get(specifier);
        if (known) return known;
        const answer = resolveSkillSource(fromFile, specifier, options);
        const resolution: SkillSourceResolution = answer.ok
          ? { ok: true, skill: answer.skill }
          : answer;
        if (answer.ok) {
          resolved.set(specifier, answer.skill);
          reals.set(specifier, answer.real);
        }
        answers.set(specifier, resolution);
        return resolution;
      },
    },
    resolved,
    files: () => [...new Set(reals.values())],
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

/** Reads the SKILL.md `specifier` names from `fromFile` (D2, D3, D4). */
export function resolveSkillSource(
  fromFile: string,
  specifier: string,
  options: SkillSourceOptions = {}
):
  | {
      readonly ok: true;
      readonly skill: ResolvedSkillSource;
      readonly real: string;
    }
  | Refusal {
  const form = referenceForm(specifier);
  if (form.kind === 'refused') return form.refusal;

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
      return refuse(
        ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
        `No skill at ${shown}`,
        form.kind === 'name'
          ? `Install it — pcl skill install ${specifier} — or correct the name. Installed skills live in ${INSTALLED_SKILLS_DIR.split(sep).join('/')}/<name>/${SKILL_FILE}`
          : `Create ${specifier}, or correct the path (relative to the file declaring the skill)`
      );
    }
    return refuse(SKILL_CODE_OF[read.kind], read.message, read.suggestion);
  }
  const real = read.real;
  const text = read.text;

  const parsedSkill = readSkillText(text, shown);
  if (!parsedSkill.ok) return parsedSkill;
  const { skill, frontmatter } = parsedSkill;

  if (form.kind === 'name' && skill.name !== specifier) {
    return refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
      `${shown} names itself "${skill.name}", not "${specifier}"`,
      'An installed skill is filed under its own name: reinstall it, or reference the name its frontmatter declares'
    );
  }

  const notApplied: string[] = [];
  for (const [key, sentence] of NOT_APPLIED_KEYS) {
    if (frontmatter[key] !== undefined && frontmatter[key] !== null) {
      notApplied.push(`${key}: ${sentence}`);
    }
  }
  if (
    frontmatter.dependencies === undefined &&
    (skill.dependencies?.length ?? 0) > 0
  ) {
    notApplied.push(`dependencies: ${NOT_APPLIED_KEYS.get('dependencies')!}`);
  }
  if (basename(real) === SKILL_FILE) {
    const beside = besideFiles(dirname(real));
    if (beside.length > 0) {
      notApplied.push(
        `it sits beside ${beside.length} file(s) PCL does not load (${beside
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
    },
  };
}

type Form =
  | { readonly kind: 'name' }
  | { readonly kind: 'path' }
  | { readonly kind: 'refused'; readonly refusal: Refusal };

/** Which of the two accepted forms a reference is, or why it is neither (D2). */
function referenceForm(specifier: string): Form {
  const refused = (message: string, suggestion: string): Form => ({
    kind: 'refused',
    refusal: refuse(
      ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
      message,
      suggestion
    ),
  });
  if (SKILL_NAME.test(specifier)) {
    return specifier.length <= 64
      ? { kind: 'name' }
      : refused(
          `"${specifier.slice(0, 20)}…" is longer than the 64 characters a skill name may have`,
          'Reference the skill by its installed name'
        );
  }
  if (specifier.startsWith('@')) {
    const name = specifier.split('/').pop()?.replace(/@.*$/, '') ?? 'name';
    return refused(
      `"${specifier}" is a registry reference, and loading a program reads no registry`,
      `Install it first — pcl skill install ${specifier} — then write from "${name}"`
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
    `"${specifier}" is neither an installed skill name nor a relative path`,
    'Write an installed name (lowercase letters, digits and single hyphens: "code-review") or a path relative to this file starting with ./ or ../ and using /'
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
      readonly frontmatter: Record<string, unknown>;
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
  if (fields.hooks !== undefined && fields.hooks !== null) {
    return invalid(
      `${shown} declares hooks, which PCL never runs`,
      'Composing the skill without them could remove a guard its author relies on. Remove the hooks from the copy in this project, or keep the skill out of PCL'
    );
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
  return { ok: true, skill, frontmatter: fields };
}

/** The entries beside a SKILL.md, sorted — what PCL does not load. */
function besideFiles(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((entry) => entry !== SKILL_FILE)
      .sort();
  } catch {
    return [];
  }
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
      if (!SKILL_NAME.test(entry) || entry.length > 64) return false;
      try {
        return statSync(join(directory, entry, SKILL_FILE)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

/**
 * The program with each `skill X from "…"` it could resolve given the body
 * its SKILL.md holds (D5): `description`, `instructions`, and `tools` when it
 * declares `allowed-tools`. `source` is kept, with `file` set, so `explain`,
 * the hover and the document targets still see where the text came from.
 *
 * A reference absent from `resolved` is left as written: the analyzer has
 * already refused it, and every consumer refuses it again (`file: null`).
 */
export function expandSkillSources(
  program: AST.Program,
  resolved: ReadonlyMap<string, ResolvedSkillSource>
): AST.Program {
  if (resolved.size === 0) return program;
  const statements = expandStatements(program.statements, resolved);
  return statements === program.statements
    ? program
    : { ...program, statements };
}

function expandStatements(
  statements: readonly AST.Statement[],
  resolved: ReadonlyMap<string, ResolvedSkillSource>
): AST.Statement[] {
  let changed = false;
  const out = statements.map((statement) => {
    const next = expandStatement(statement, resolved);
    if (next !== statement) changed = true;
    return next;
  });
  return changed ? out : (statements as AST.Statement[]);
}

function expandStatement(
  statement: AST.Statement,
  resolved: ReadonlyMap<string, ResolvedSkillSource>
): AST.Statement {
  switch (statement.kind) {
    case 'SkillDeclaration':
      return expandSkill(statement as AST.SkillDeclaration, resolved);
    case 'ExportDeclaration': {
      const exported = statement as AST.ExportDeclaration;
      if (!exported.declaration) return statement;
      const inner = expandStatement(exported.declaration, resolved);
      return inner === exported.declaration
        ? statement
        : { ...exported, declaration: inner };
    }
    case 'ModuleDeclaration': {
      const module = statement as AST.ModuleDeclaration;
      const body = expandStatements(module.body, resolved);
      return body === module.body ? statement : { ...module, body };
    }
    default:
      return statement;
  }
}

function expandSkill(
  decl: AST.SkillDeclaration,
  resolved: ReadonlyMap<string, ResolvedSkillSource>
): AST.SkillDeclaration {
  const source = decl.source;
  if (source === null || source.file !== null) return decl;
  const skill = resolved.get(source.specifier.value);
  if (!skill) return decl;

  const span = source.specifier.span;
  const text = (value: string): AST.StringLiteral => ({
    kind: 'StringLiteral',
    value,
    raw: JSON.stringify(value),
    span,
  });
  const members: AST.SkillMember[] = [
    {
      kind: 'PropertyDeclaration',
      decorators: [],
      modifiers: [],
      name: { kind: 'Identifier', name: 'description', span },
      optional: false,
      type: null,
      initializer: text(skill.description),
      span,
    },
    {
      kind: 'SkillInstructionsDeclaration',
      instructions: text(skill.instructions),
      span,
    },
  ];
  if (skill.tools.length > 0) {
    members.push({
      kind: 'SkillToolsDeclaration',
      tools: skill.tools.map(text),
      span,
    });
  }
  return {
    ...decl,
    body: { kind: 'SkillBody', members, span },
    source: { ...source, file: skill.file },
  };
}
