/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — skills read from a SKILL.md: the program with each one composed (ADR-053)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Steps, all pure — the resolver reads, nothing here touches a disk, which is
 * why `compile()` can use them as the loader does:
 *
 * - `composeSkillPaths` (A2): a `skills { }` item spelled like a path —
 *   `"stdlib/languages/python-expert"`, `"./skills/review/SKILL.md"` — that
 *   the resolver can read becomes what an author writes by hand,
 *   `skill <path> from "<path>"` plus `requires(<path>)`, so it is analysed,
 *   attributed, held to the tool policy and inherited exactly as a declared
 *   skill is. One the resolver cannot read stays a label, reported as a
 *   warning (E_SEMANTIC_201): the build goes on, and nobody is left believing
 *   a skill was composed. The analyzer calls it, and so does every host that
 *   builds the program a runtime loads, with the same resolver. Only
 *   path-shaped strings: a label and an identifier item are untouched.
 * - `composeSkillReferences` (ADR-081 D3): each `skills: [ … ]` reference —
 *   a bare name, a quoted name, a path, `stdlib/…`, `@org/…` — that the
 *   resolver reads becomes the same desugaring, `skill <provenance> from
 *   "<specifier>"` plus `requires(<provenance>)`. Unlike a brace path, a
 *   reference nothing reads is an **error** (E_SEMANTIC_165/166/167, or the
 *   resolver's own code), and a string that is no reference at all is
 *   refused (E_SEMANTIC_222). A brace description that names a resolvable
 *   skill is said (E_SEMANTIC_229).
 * - `composeSkillItems`: both, in that order — what the analyzer, the
 *   loader, the eval harness and `compile()` call, so no host can compose
 *   one form and forget the other.
 * - `expandSkillSources` (D5): each `skill X from "…"` resolved is given the
 *   body of its SKILL.md, so the runtime and the targets see an ordinary
 *   fragment.
 *
 * A composed skill is named by its path — the specifier for the standard
 * library, the project-relative file otherwise. No identifier can be spelled
 * that way, so it never collides with a declared name, and the attribution
 * the model reads names the file the text came from.
 *
 * @module @pcl/compose/skill-sources
 */

import * as AST from '../ast';
import type { ResolvedSkillSource, SkillSourceResolver } from '../semantic';
import { ErrorCode, type ErrorCodeType, type Span } from '../types';
import { derivedProgram } from './analysed';

export interface SkillPathProblem {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
  /**
   * A brace path left a label is a warning (A2); a bracket reference
   * nothing resolves is an error (ADR-081 D2). Absent reads as a warning.
   */
  readonly severity?: 'error' | 'warning';
}

export interface ComposedSkillPaths {
  /** The program, each readable path item composed as a skill. */
  readonly program: AST.Program;
  /** Every path item left as a label, and why. Warnings, all of them. */
  readonly problems: readonly SkillPathProblem[];
}

/** The skill a path item composes is named by what it read (see the module note). */
function composedName(specifier: string, skill: ResolvedSkillSource): string {
  return specifier.startsWith('stdlib/') ? specifier : skill.provenance;
}

/**
 * `program` with every `skills { }` item spelled like a path that `resolver`
 * reads composed as a skill (A2). Without a resolver nothing can be read,
 * and every such item is reported.
 */
export function composeSkillPaths(
  program: AST.Program,
  resolver: SkillSourceResolver | undefined
): ComposedSkillPaths {
  const problems: SkillPathProblem[] = [];
  const statements = composeStatements(program.statements, resolver, problems);
  return {
    program:
      // A path composed into the SKILL.md the analysis's resolver read.
      statements === program.statements
        ? program
        : derivedProgram(program, statements),
    problems,
  };
}

/** Which items a pass composes: brace paths (A2) or bracket references (ADR-081). */
type ItemComposer = (
  item: AST.SkillItem,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[]
) => AST.SkillDeclaration | null;

function composeStatements(
  statements: readonly AST.Statement[],
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[],
  compose: ItemComposer = composeItem
): AST.Statement[] {
  const out: AST.Statement[] = [];
  // A skill an earlier pass already declared (a brace path composed before
  // the references are) is not declared a second time.
  const declared = new Set<string>(
    statements
      .filter((statement) => statement.kind === 'SkillDeclaration')
      .map((statement) => (statement as AST.SkillDeclaration).id.name)
  );
  let changed = false;
  for (const statement of statements) {
    const next = composeStatement(statement, resolver, problems, compose);
    for (const skill of next.skills) {
      if (declared.has(skill.id.name)) continue;
      declared.add(skill.id.name);
      out.push(skill);
      changed = true;
    }
    if (next.statement !== statement) changed = true;
    out.push(next.statement);
  }
  return changed ? out : (statements as AST.Statement[]);
}

interface ComposedStatement {
  readonly statement: AST.Statement;
  /** The skills it now requires, to declare beside it. */
  readonly skills: readonly AST.SkillDeclaration[];
}

function composeStatement(
  statement: AST.Statement,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[],
  compose: ItemComposer
): ComposedStatement {
  switch (statement.kind) {
    case 'PersonaDeclaration':
      return composePersona(
        statement as AST.PersonaDeclaration,
        resolver,
        problems,
        compose
      );
    case 'ExportDeclaration': {
      const exported = statement as AST.ExportDeclaration;
      if (!exported.declaration) return { statement, skills: [] };
      const inner = composeStatement(
        exported.declaration,
        resolver,
        problems,
        compose
      );
      return inner.statement === exported.declaration
        ? { statement, skills: inner.skills }
        : {
            statement: { ...exported, declaration: inner.statement },
            skills: inner.skills,
          };
    }
    case 'ModuleDeclaration': {
      const module = statement as AST.ModuleDeclaration;
      const body = composeStatements(module.body, resolver, problems, compose);
      return {
        statement: body === module.body ? statement : { ...module, body },
        skills: [],
      };
    }
    default:
      return { statement, skills: [] };
  }
}

function composePersona(
  decl: AST.PersonaDeclaration,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[],
  compose: ItemComposer
): ComposedStatement {
  // In written order, repeats kept: `skills: [a, a]` composes `a` twice, and
  // the analysis refuses it (E_SEMANTIC_227) with both spans.
  const skills: AST.SkillDeclaration[] = [];
  let changed = false;
  const members: AST.PersonaMember[] = [];
  for (const member of decl.body.members) {
    if (member.kind !== 'SkillBlock') {
      members.push(member);
      continue;
    }
    const items = member.items.filter((item) => {
      const composed = compose(item, resolver, problems);
      if (composed === null) return true;
      skills.push(composed);
      return false;
    });
    if (items.length === member.items.length) {
      members.push(member);
      continue;
    }
    changed = true;
    // Blocks are unioned under inheritance: an emptied block adds nothing.
    if (items.length > 0) members.push({ ...member, items });
  }
  if (!changed) return { statement: decl, skills: [] };

  const requires = [...decl.requires];
  const declaredOnce = new Map<string, AST.SkillDeclaration>();
  for (const skill of skills) {
    // A brace path composed twice in one persona was always one skill (A2);
    // a bracket reference repeated is a refusal the analysis makes on the
    // two `requires` entries it leaves (ADR-081 D9).
    if (!isReferenceSkill(skill) && declaredOnce.has(skill.id.name)) continue;
    if (
      !isReferenceSkill(skill) &&
      requires.some((entry) => referenceName(entry) === skill.id.name)
    ) {
      continue;
    }
    if (!declaredOnce.has(skill.id.name))
      declaredOnce.set(skill.id.name, skill);
    requires.push({
      kind: 'TypeReference',
      typeName: {
        kind: 'QualifiedIdentifier',
        parts: [skill.id],
        span: skill.span,
      },
      typeArguments: [],
      span: skill.span,
    });
  }
  return {
    statement: {
      ...decl,
      requires,
      body: { ...decl.body, members },
    },
    skills: [...declaredOnce.values()],
  };
}

/** Skills desugared from a `skills: [ … ]` reference carry this mark (ADR-081 D3). */
const FROM_REFERENCE = new WeakMap<AST.SkillDeclaration, string>();

function isReferenceSkill(skill: AST.SkillDeclaration): boolean {
  return FROM_REFERENCE.has(skill);
}

/**
 * The `skills: [ … ]` item a desugared skill came from, as written
 * (`python-basics`, `"stdlib/c/n"`), or null for any other skill — what a
 * diagnostic names when it tells the author to remove it from the list.
 */
export function writtenSkillReference(
  skill: AST.SkillDeclaration
): string | null {
  return FROM_REFERENCE.get(skill) ?? null;
}

/** The skill a path item composes, or null when it stays a label. */
function composeItem(
  item: AST.SkillItem,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[]
): AST.SkillDeclaration | null {
  if (item.kind !== 'StringSkill' || !AST.isSkillPathText(item.value)) {
    return null;
  }
  const specifier = item.value;
  const label =
    'It stays an expertise label — its words reach the prompt, and the skill’s text does not';
  const asWords =
    'or, if no skill was meant, write the label as words ("Python expertise")';
  if (resolver === undefined) {
    problems.push({
      code: ErrorCode.SEMANTIC_SKILL_PATH_UNRESOLVED,
      message: `"${specifier}" reads like a path to a skill, and this program has no project to read it from. ${label}`,
      suggestion: `Check or run the file from its project (pcl check, pcl run) so the skill is composed; ${asWords}`,
      span: item.span,
    });
    return null;
  }
  const resolution = resolver.resolve(specifier, { from: item.span.source });
  if (!resolution.ok) {
    problems.push({
      code: ErrorCode.SEMANTIC_SKILL_PATH_UNRESOLVED,
      message: `"${specifier}" reads like a path to a skill, and it was not read: ${resolution.message}. ${label}`,
      suggestion: `${resolution.suggestion}; ${asWords}`,
      span: item.span,
    });
    return null;
  }
  const id: AST.Identifier = {
    kind: 'Identifier',
    name: composedName(specifier, resolution.skill),
    span: item.span,
  };
  return {
    kind: 'SkillDeclaration',
    decorators: [],
    modifiers: [],
    id,
    typeParameters: [],
    body: { kind: 'SkillBody', members: [], span: item.span },
    source: {
      kind: 'SkillSource',
      specifier: {
        kind: 'StringLiteral',
        value: specifier,
        raw: JSON.stringify(specifier),
        span: item.span,
      },
      file: null,
      span: item.span,
    },
    span: item.span,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                     ADR-081 — `skills: [ … ]` references
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `program` with every `skills: [ … ]` reference the resolver reads
 * desugared into `skill <provenance> from "<specifier>"` +
 * `requires(<provenance>)` (ADR-081 D3), and every brace description that
 * names a skill the resolver could compose reported (E_SEMANTIC_229, a
 * warning). A reference that is not read is an error, and stays in the
 * program — every consumer refuses it again (`assertNoSkillReference`).
 */
export function composeSkillReferences(
  program: AST.Program,
  resolver: SkillSourceResolver | undefined
): ComposedSkillPaths {
  const problems: SkillPathProblem[] = [];
  const statements = composeStatements(
    program.statements,
    resolver,
    problems,
    composeReference
  );
  return {
    program:
      statements === program.statements
        ? program
        : derivedProgram(program, statements),
    problems,
  };
}

/**
 * Both compositions, in order: brace paths (A2), then bracket references
 * (ADR-081). The one entry point the analyzer, the loader, the eval harness
 * and `compile()` share, with one resolver, so the compiled prompt is the
 * executed prompt.
 */
export function composeSkillItems(
  program: AST.Program,
  resolver: SkillSourceResolver | undefined
): ComposedSkillPaths {
  const paths = composeSkillPaths(program, resolver);
  const references = composeSkillReferences(paths.program, resolver);
  return {
    program: references.program,
    problems: [...paths.problems, ...references.problems],
  };
}

/** The skill a bracket reference composes, or null when it is refused. */
function composeReference(
  item: AST.SkillItem,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[]
): AST.SkillDeclaration | null {
  if (item.kind === 'StringSkill') {
    labelNamingSkill(item, resolver, problems);
    return null;
  }
  if (item.kind !== 'SkillReference') return null;
  const specifier = item.specifier;
  const written = item.quoted ? JSON.stringify(specifier) : specifier;
  const error = (code: ErrorCodeType, message: string, suggestion: string) => {
    problems.push({
      code,
      message,
      suggestion,
      span: item.span,
      severity: 'error',
    });
    return null;
  };
  if (item.quoted && AST.skillReferenceShape(specifier) === 'description') {
    return error(
      ErrorCode.SEMANTIC_SKILL_LIST_DESCRIPTION,
      `${written} in skills: [ … ] is not a skill reference: the brackets list references, and a description is written skills { ${written} }`,
      `Move it into a description block — skills { ${written} } — or write the skill's name (lowercase letters and hyphens: python-basics), a path ("./skills/review/SKILL.md") or "stdlib/<category>/<name>"`
    );
  }
  if (resolver === undefined) {
    return error(
      ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
      `skills: [ ${written} ] names a skill, and this program has no project to read it from`,
      'A skill reference is resolved from the project the file sits in: check or run the file from its project (pcl check, pcl run), or pass compile(source, { skillSources })'
    );
  }
  const resolution = resolver.resolve(specifier, { from: item.span.source });
  if (!resolution.ok) {
    return error(resolution.code, resolution.message, resolution.suggestion);
  }
  const declaration = sourcedSkill(
    resolution.skill.provenance,
    specifier,
    item.span
  );
  FROM_REFERENCE.set(declaration, written);
  return declaration;
}

/**
 * `skills { "python-basics" }` (ADR-081 D2): braces describe, so the words
 * stay words — and when they are exactly a skill the project resolves, the
 * author is told how to compose it instead.
 */
function labelNamingSkill(
  item: Extract<AST.SkillItem, { kind: 'StringSkill' }>,
  resolver: SkillSourceResolver | undefined,
  problems: SkillPathProblem[]
): void {
  if (
    resolver === undefined ||
    AST.skillReferenceShape(item.value) !== 'name'
  ) {
    return;
  }
  const resolution = resolver.resolve(item.value, { from: item.span.source });
  if (!resolution.ok) return;
  problems.push({
    code: ErrorCode.SEMANTIC_SKILL_LABEL_NAMES_INSTALLED,
    message: `skills { "${item.value}" } is a description, and "${item.value}" is also a skill this project resolves (${resolution.skill.provenance}): its words reach the prompt, its text does not`,
    suggestion: `To compose the skill, write skills: [${item.value}]; to keep a description, write words ("Python basics")`,
    span: item.span,
    severity: 'warning',
  });
}

/** `skill <name> from "<specifier>"`, spanned at the item that asked for it. */
function sourcedSkill(
  name: string,
  specifier: string,
  span: Span
): AST.SkillDeclaration {
  return {
    kind: 'SkillDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name, span },
    typeParameters: [],
    body: { kind: 'SkillBody', members: [], span },
    source: {
      kind: 'SkillSource',
      specifier: {
        kind: 'StringLiteral',
        value: specifier,
        raw: JSON.stringify(specifier),
        span,
      },
      file: null,
      span,
    },
    span,
  };
}

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/**
 * How `resolvedSkillSources` keys a reference: an `on_demand` read also
 * holds its directory's files, so the two reads of one specifier differ.
 */
export function skillSourceKey(specifier: string, onDemand: boolean): string {
  return onDemand ? `\u0000on_demand:${specifier}` : specifier;
}

/**
 * Every `skill X from "…"` of `program` the resolver reads, by reference —
 * what `expandSkillSources` needs from a host that kept no record of its
 * reads (`compile`). The resolver answers from its own cache.
 */
export function resolvedSkillSources(
  program: AST.Program,
  resolver: SkillSourceResolver
): ReadonlyMap<string, ResolvedSkillSource> {
  const resolved = new Map<string, ResolvedSkillSource>();
  const visit = (statements: readonly AST.Statement[]): void => {
    for (const statement of statements) {
      const declaration =
        statement.kind === 'ExportDeclaration'
          ? (statement as AST.ExportDeclaration).declaration
          : statement;
      if (!declaration) continue;
      if (declaration.kind === 'ModuleDeclaration') {
        visit((declaration as AST.ModuleDeclaration).body);
        continue;
      }
      if (declaration.kind !== 'SkillDeclaration') continue;
      const source = (declaration as AST.SkillDeclaration).source;
      if (source === null || source.file !== null) continue;
      const specifier = source.specifier.value;
      const onDemand = (declaration as AST.SkillDeclaration).onDemand === true;
      const key = skillSourceKey(specifier, onDemand);
      if (resolved.has(key)) continue;
      const resolution = resolver.resolve(specifier, {
        onDemand,
        from: declaration.span.source,
      });
      if (resolution.ok) resolved.set(key, resolution.skill);
    }
  };
  visit(program.statements);
  return resolved;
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
  // Each reference given the body the analysis's resolver read (ADR-080 C3).
  return statements === program.statements
    ? program
    : derivedProgram(program, statements);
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
  const skill = resolved.get(
    skillSourceKey(source.specifier.value, decl.onDemand === true)
  );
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
    source: {
      ...source,
      file: skill.file,
      ...(skill.bundled !== undefined ? { bundled: skill.bundled } : {}),
      skillDigest: skill.digest,
      // The identity read when the file does not say it — a remote skill's
      // `@org/package/name@version`, whose file is only its cache — for the
      // hover, `explain` and the Markdown target. A project or standard
      // library file says it already, and carries nothing more.
      ...(skill.file.startsWith(skill.provenance)
        ? {}
        : { skillProvenance: skill.provenance }),
    },
  };
}
