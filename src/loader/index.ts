/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Multi-format front end
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parseSource` is `parse` for the four input formats (ADR-006). A `.pcl` file
 * goes to the PCL parser; `.yaml`, `.yml`, `.json`, `.md` go through the
 * document reader and the persona builder. All of them return the same
 * `Result<ParseResult, PCLError[]>`, so every caller — `pcl check`, the build,
 * the LSP, the tests — is unchanged.
 *
 * @module @pcl/loader
 */

import type * as AST from '../ast';
import { parse, type ParseResult } from '../parser';
import type { PCLError, Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import {
  FORMAT_EXTENSIONS,
  field,
  readDocument,
  type DocEntry,
  type DocMap,
  type DocValue,
  type DocumentFormat,
} from './document';
import { buildPersona, toIdentifier } from './persona-builder';
import { buildCapability, type CapabilityOwners } from './capability-builder';
import { buildInterface } from './interface-builder';
import { buildEnum, buildTypeAlias } from './type-builder';
import { buildSkill } from './skill-builder';
import { buildTeam } from './team-builder';
import { buildRouter } from './router-builder';
import { buildExperiment } from './experiment-builder';
import { buildStateMachine } from './state-machine-builder';
import { buildWorkflow } from './workflow-builder';
import { readConstants } from './named-value-builder';
import { qualifiedModuleRefusal } from '../compose/refused-forms';

export type SourceFormat = 'pcl' | DocumentFormat;

export interface ParseSourceOptions {
  /** Forced format. Otherwise taken from `file`, defaulting to `pcl`. */
  readonly format?: SourceFormat;
  /** Path, used to detect the format and to locate diagnostics. */
  readonly file?: string;
}

/** Extensions PCL reads as a persona definition, dot included. */
export const SOURCE_EXTENSIONS: readonly string[] = [
  '.pcl',
  '.yaml',
  '.yml',
  '.json',
  '.md',
  '.markdown',
];

/**
 * The format a path denotes, or null when the extension is not one PCL reads.
 *
 * Unknown extensions return null rather than defaulting to `pcl`: compiling a
 * `.txt` as PCL would produce a cascade of syntax errors instead of "this is
 * not a persona file".
 */
export function formatOf(file: string): SourceFormat | null {
  const dot = file.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = file.slice(dot + 1).toLowerCase();
  if (extension === 'pcl') return 'pcl';
  return FORMAT_EXTENSIONS.get(extension) ?? null;
}

/**
 * Keys a *program* document carries beside `personas` — the shape
 * `generateJSON` and `generateYAML` emit. Recognised so that what PCL writes is
 * what PCL reads (ADR-006 D6); without it the round trip would not exist.
 */
const PROGRAM_KEYS = new Set([
  'types',
  'enums',
  'constants',
  'personas',
  'interfaces',
  'capabilities',
  'teams',
  'routers',
  'experiments',
  'workflows',
  'state_machines',
  'skills',
  'modules',
  'version',
  '$schema',
]);

/** Program keys that are not a section of declarations. */
const PROGRAM_HEADER_KEYS: ReadonlySet<string> = new Set([
  'version',
  '$schema',
]);

/**
 * Parses a persona source in any supported format into the usual
 * {@link ParseResult}.
 *
 * Two document shapes are read:
 *
 * - a **standalone persona** — one persona per file, which is what a person
 *   writes and what Markdown frontmatter is;
 * - a **program document** — `{ personas: { Name: { … } } }`, which is what the
 *   JSON and YAML writers emit, so an export re-reads as itself.
 *
 * The shape is decided by the keys present, never guessed halfway: a document
 * whose only persona-ish key is `personas` is a program.
 */
export function parseSource(
  source: string,
  options: ParseSourceOptions = {}
): Result<ParseResult, PCLError[]> {
  const format =
    options.format ?? (options.file ? formatOf(options.file) : null) ?? 'pcl';

  // The file name travels on every span, as it did when `pcl gen` called
  // `parse` itself.
  if (format === 'pcl') {
    return parse(source, options.file ? { source: options.file } : undefined);
  }

  const document = readDocument(source, format, options.file);
  if (document.root === null) {
    return Ok(emptyResult(document.errors));
  }

  const errors: PCLError[] = [...document.errors];
  let statements: AST.Statement[];
  if (isProgramDocument(document.root)) {
    statements = readProgram(document.root, errors, options.file);
  } else {
    const built = buildPersona(document.root, {
      body: document.body,
      file: options.file,
    });
    errors.push(...built.errors);
    statements = built.persona ? [kept(built.persona, built.errors)] : [];
  }

  if (statements.length === 0) return Ok(emptyResult(errors));

  // A refusal no kept declaration carries — a constant, a section or a
  // module the reader set aside, a builder that returned nothing — marks the
  // program itself (ADR-076 C1, closure): no error of the read is loaded past.
  const program: AST.Program = {
    kind: 'Program',
    statements,
    comments: [],
    span: statements[0].span,
    ...(errors.length > 0 && { recovered: true as const }),
  };

  return Ok({ program, errors, warnings: [] });
}

/**
 * The declarations of a program mapping — a document root, or a module entry
 * (ADR-041 D10) — in the reader's order: types and enums, capabilities,
 * interfaces and skills before anything that names them, then the modules,
 * then personas, teams, routers and workflows. Resolution does not depend on
 * this order (ADR-041 D3); the order fixes the AST a document reads as, so a
 * read → write → read is a fixed point.
 */
function readProgram(
  map: DocMap,
  errors: PCLError[],
  file: string | undefined
): AST.Statement[] {
  const statements: AST.Statement[] = [];
  errors.push(...mappingOnlySectionErrors(map));

  // Types and enums before anything that names them. A document carried
  // none, so a workflow whose `input` named one re-imported as E_TYPE_002.
  for (const item of section(map, 'types')?.entries ?? []) {
    const built = buildTypeAlias(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.declaration)
      statements.push(kept(built.declaration, built.errors));
  }
  for (const item of section(map, 'enums')?.entries ?? []) {
    const built = buildEnum(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.declaration)
      statements.push(kept(built.declaration, built.errors));
  }
  // Constants after the enums a constant may read (ADR-042 D8). Resolution
  // does not depend on the order; the order fixes the AST a document reads as.
  const constants = section(map, 'constants');
  if (constants !== null) {
    statements.push(...readConstants(constants, 'constants', errors));
  }

  // Capability shapes come first, as `capability { }` declarations do in a
  // file: a persona's `capabilities: [...]` resolves against them, and a
  // document that carried the list without the shapes would re-import as a
  // program whose personas cannot be loaded at all (ADR-013 D1).
  const capabilities = section(map, 'capabilities');
  if (capabilities !== null) {
    // Who may own a key `Owner::name` (ADR-040): the personas and interfaces
    // of this mapping, by the names they are written under. In a module
    // entry the nesting says the module, so a key is relative to it.
    const owners = programOwners(map);
    for (const item of mappings(capabilities, 'capabilities', errors)) {
      const built = buildCapability(item.key, item.value, item.keySpan, owners);
      errors.push(...built.errors);
      if (built.capability)
        statements.push(kept(built.capability, built.errors));
    }
  }

  // Interfaces before the personas that implement them (ADR-040). The JSON
  // and YAML targets wrote `implements: [I]` and no interface, so a re-import
  // refused every implementer with E_SEMANTIC_036.
  for (const item of mappings(
    section(map, 'interfaces'),
    'interfaces',
    errors
  )) {
    const built = buildInterface(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.declaration)
      statements.push(kept(built.declaration, built.errors));
  }

  // Skill fragments next, for the same reason and before the personas that
  // compose them: a `requires(Careful)` that outlived the fragment it names
  // produced `E_SEMANTIC_027 Unknown skill: Careful` against a document that
  // declared `Careful` three lines further down, and took the fragment's
  // `verify { }` bindings with it — a governed persona re-imported as an
  // ungoverned one (ADR-006 D6, ADR-009 D3).
  for (const item of mappings(section(map, 'skills'), 'skills', errors)) {
    const built = buildSkill(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.skill) statements.push(kept(built.skill, built.errors));
  }

  // Modules after the skills and before the personas (ADR-041 D10): each
  // entry is read as this mapping is, and ends in its canonical export.
  statements.push(...readModules(section(map, 'modules'), errors, file));

  for (const item of mappings(section(map, 'personas'), 'personas', errors)) {
    // The key is the name: a program document does not repeat it inside.
    const named: DocMap = {
      kind: 'map',
      span: item.value.span,
      entries: [
        {
          key: 'name',
          keySpan: item.keySpan,
          value: { kind: 'scalar', value: item.key, span: item.keySpan },
        },
        ...item.value.entries.filter((field) => field.key !== 'name'),
      ],
    };

    const built = buildPersona(named, {
      file,
      // The key is the identity: it is what `requires`, `extends` and a team
      // member resolve against. Without this an ARAL persona was renamed by
      // its own `identity.canonical_name`, silently, and every reference to
      // the key it was written under dangled.
      nameIsFromKey: true,
    });
    errors.push(...built.errors);
    if (built.persona) statements.push(kept(built.persona, built.errors));
  }

  // Teams last: they arrange the personas above. `teams` was a program key
  // nothing read, so an export re-imported without a single team (ADR-028).
  for (const item of mappings(section(map, 'teams'), 'teams', errors)) {
    const built = buildTeam(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.team) statements.push(kept(built.team, built.errors));
  }

  // Routers after the personas and teams they dispatch to. `routers` was
  // written by both document targets and was not even a program key, so a
  // document carrying one was read as a standalone persona and refused.
  for (const item of mappings(section(map, 'routers'), 'routers', errors)) {
    const built = buildRouter(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.router) statements.push(kept(built.router, built.errors));
  }

  // Experiments beside the routers (ADR-067 D6): a router may target one,
  // and resolution does not depend on the order.
  for (const item of mappings(
    section(map, 'experiments'),
    'experiments',
    errors
  )) {
    const built = buildExperiment(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.experiment) statements.push(kept(built.experiment, built.errors));
  }

  // Workflows after the personas and teams their steps name. `workflows` was
  // in PROGRAM_KEYS and read by nothing: an export re-imported without a
  // single workflow, and said nothing.
  for (const item of mappings(section(map, 'workflows'), 'workflows', errors)) {
    const built = buildWorkflow(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.workflow) statements.push(kept(built.workflow, built.errors));
  }

  // State machines last: their states run the personas and workflows above
  // (ADR-054 D10). Resolution does not depend on the order; the order fixes
  // the AST a document reads as, so a read → write → read is a fixed point.
  for (const item of mappings(
    section(map, 'state_machines'),
    'state_machines',
    errors
  )) {
    const built = buildStateMachine(item.key, item.value, item.keySpan);
    errors.push(...built.errors);
    if (built.machine) statements.push(kept(built.machine, built.errors));
  }

  return statements;
}

/**
 * A declaration as a builder returned it, marked `recovered` when the
 * builder refused part of it (ADR-076 C1): what it holds is what was left
 * once the refused field was set aside — a router rule without its refused
 * value, a team without its refused clause. `Runtime.load` and the targets
 * refuse a marked declaration, as they do one the parser read past an error.
 */
function kept<T extends AST.Statement>(
  statement: T,
  errors: readonly PCLError[]
): T {
  if (errors.length > 0) (statement as { recovered?: true }).recovered = true;
  return statement;
}

/** A section of a program mapping that is itself a mapping, or null. */
function section(map: DocMap, key: string): DocMap | null {
  const value = field(map, key);
  return value === undefined || value.kind !== 'map' ? null : value;
}

/**
 * The entries of a section whose values are mappings; any other value is
 * refused with its place and left out.
 */
function mappings(
  map: DocMap | null,
  name: string,
  errors: PCLError[]
): readonly (DocEntry & { readonly value: DocMap })[] {
  const found: (DocEntry & { readonly value: DocMap })[] = [];
  for (const item of map?.entries ?? []) {
    if (item.value.kind !== 'map') {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"${name}.${item.key}" must be a mapping`,
        span: item.value.span,
      });
      continue;
    }
    found.push(item as DocEntry & { readonly value: DocMap });
  }
  return found;
}

/** What a module entry carries: the sections of a root, `modules`, `exports`. */
const MODULE_ENTRY_KEYS: ReadonlySet<string> = new Set([
  ...[...PROGRAM_KEYS].filter((key) => !PROGRAM_HEADER_KEYS.has(key)),
  'exports',
]);

/**
 * `modules: { Review: { exports: [Critic], personas: { … } } }` (ADR-041
 * D10). Each entry becomes `module Review { …sections…, export { … } }`, the
 * form `programAsLoaded` gives a module (D9), so the document is a fixed
 * point. A key is one identifier: `"a::b"` is refused as `module a::b` is
 * (E_SEMANTIC_136).
 */
function readModules(
  modules: DocMap | null,
  errors: PCLError[],
  file: string | undefined
): AST.ModuleDeclaration[] {
  const out: AST.ModuleDeclaration[] = [];
  for (const item of modules?.entries ?? []) {
    if (item.key.includes('::')) {
      const refusal = qualifiedModuleRefusal(
        item.key.split('::'),
        item.keySpan
      );
      errors.push({
        code: refusal.code,
        message: `"modules.${item.key}": ${refusal.message}\n\nSuggestion: ${refusal.suggestion}`,
        span: item.keySpan,
      });
      continue;
    }
    if (toIdentifier(item.key) === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"modules.${item.key}" is not a module name\n\nSuggestion: A module name is one identifier: letters, digits and underscores`,
        span: item.keySpan,
      });
      continue;
    }
    if (item.value.kind !== 'map') {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"modules.${item.key}" must be a mapping\n\nSuggestion: Write the module's sections under it, or {} for an empty module`,
        span: item.value.span,
      });
      continue;
    }
    const entry = item.value;
    let unknown = false;
    for (const key of entry.entries) {
      if (MODULE_ENTRY_KEYS.has(key.key)) continue;
      unknown = true;
      errors.push({
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: PROGRAM_HEADER_KEYS.has(key.key)
          ? `"modules.${item.key}.${key.key}": a module carries no ${key.key} — the document root does`
          : `Unknown field "modules.${item.key}.${key.key}"\n\nSuggestion: A module entry carries exports, modules and the sections of a document: ${[...MODULE_ENTRY_KEYS].join(', ')}`,
        span: key.keySpan,
      });
    }
    if (unknown) continue;

    const body = readProgram(
      { ...entry, entries: entry.entries.filter((e) => e.key !== 'exports') },
      errors,
      file
    );
    const exported = readExports(item.key, field(entry, 'exports'), errors);
    if (exported.length > 0) {
      body.push({
        kind: 'ExportDeclaration',
        declaration: null,
        specifiers: exported.map(({ name, span }) => {
          const id: AST.Identifier = { kind: 'Identifier', name, span };
          return { kind: 'ExportSpecifier', local: id, exported: id, span };
        }),
        source: null,
        default: false,
        span: field(entry, 'exports')!.span,
      });
    }
    out.push({
      kind: 'ModuleDeclaration',
      id: { kind: 'Identifier', name: item.key, span: item.keySpan },
      body,
      span: entry.span,
    });
  }
  return out;
}

/** `exports: [Critic, Inner]` — identifiers, each once. */
function readExports(
  module: string,
  value: DocValue | undefined,
  errors: PCLError[]
): readonly { readonly name: string; readonly span: AST.ASTNode['span'] }[] {
  if (value === undefined) return [];
  if (value.kind !== 'seq') {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"modules.${module}.exports" must be a list of names\n\nSuggestion: exports: [Critic, Helper]`,
      span: value.span,
    });
    return [];
  }
  const names: { name: string; span: AST.ASTNode['span'] }[] = [];
  for (const item of value.items) {
    const name =
      item.kind === 'scalar' && typeof item.value === 'string'
        ? toIdentifier(item.value)
        : null;
    if (name === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"modules.${module}.exports" lists something that is not a name\n\nSuggestion: Each entry is the name of a declaration of module ${module}`,
        span: item.span,
      });
      continue;
    }
    if (names.some((known) => known.name === name)) {
      errors.push({
        code: ErrorCode.PARSE_CONFLICTING_FIELD,
        message: `"modules.${module}.exports" lists ${name} twice`,
        span: item.span,
      });
      continue;
    }
    names.push({ name, span: item.span });
  }
  return names;
}

/**
 * Same as {@link parseSource}, but refuses a path whose extension PCL does not
 * read — the check a file-walking caller needs before it opens anything.
 */
export function parseFile(
  source: string,
  file: string
): Result<ParseResult, PCLError[]> {
  const format = formatOf(file);
  if (format === null) {
    return Err([
      {
        code: ErrorCode.PARSE_DOCUMENT_INVALID,
        message: `"${file}" is not a persona source.\nPCL reads ${SOURCE_EXTENSIONS.join(', ')}`,
      },
    ]);
  }
  return parseSource(source, { format, file });
}

/**
 * In a program document, a section written as anything but a mapping is
 * refused: it used to be skipped, and `teams: [Review]` re-imported a program
 * without its team. (`skills: [a]` without a mapping section beside it is a
 * standalone persona's list, and never reaches here.)
 */
function mappingOnlySectionErrors(root: DocMap): PCLError[] {
  const errors: PCLError[] = [];
  for (const { key, value: section } of root.entries) {
    if (PROGRAM_HEADER_KEYS.has(key) || section.kind === 'map') continue;
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"${key}" must be a mapping of names to declarations\n\nSuggestion: Key each declaration by its name, e.g. ${key}: { Name: … }`,
      span: section.span,
    });
  }
  return errors;
}

/** Every persona and interface name of a program document, and which it is. */
function programOwners(root: DocMap): CapabilityOwners {
  const owners = new Map<string, 'persona' | 'interface'>();
  for (const entry of section(root, 'personas')?.entries ?? []) {
    owners.set(entry.key, 'persona');
  }
  for (const entry of section(root, 'interfaces')?.entries ?? []) {
    owners.set(entry.key, 'interface');
  }
  return owners;
}

/**
 * True when the document is a program and not a standalone persona.
 *
 * Asked once, before any section is read: a document is a program only when
 * **every** key it declares is a program key. Without it a **standalone**
 * persona carrying the ARAL `capabilities:` **section** had that section read
 * as the program's capability shapes — `"capabilities.skills" must be a
 * mapping` for a persona whose source was legal — because the program reader
 * ran before anything knew which kind of document it was looking at.
 */
function isProgramDocument(root: DocMap): boolean {
  // At least one section is a mapping of declarations: a document holding
  // only `types:` or `interfaces:` is a program, and was read as a persona
  // with no name. One holding only lists (`skills: [a]`) stays a persona.
  return (
    root.entries.every((item) => PROGRAM_KEYS.has(item.key)) &&
    root.entries.some(
      (item) => !PROGRAM_HEADER_KEYS.has(item.key) && item.value.kind === 'map'
    )
  );
}

function emptyResult(errors: readonly PCLError[]): ParseResult {
  return {
    program: {
      kind: 'Program',
      statements: [],
      comments: [],
      span: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1, offset: 0 },
      },
      ...(errors.length > 0 && { recovered: true as const }),
    },
    errors: [...errors],
    warnings: [],
  };
}

export {
  readDocument,
  splitFrontmatter,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_DEPTH,
  ALIASES_SUPPORTED,
  type DocMap,
  type DocValue,
  type DocumentFormat,
} from './document';

export {
  personaToNative,
  personaToDocument,
  capabilityToNative,
  capabilityToDocument,
  capabilityTypeName,
  canRoundTrip,
  unwritableMembers,
  unwritableWorkflowMembers,
  workflowPropertiesToPlain,
  CONSTRAINT_BLOCK_KEY,
  CAPABILITY_LIST_KEY,
  type PlainObject,
  type PlainValue,
} from './writer';

export { buildSkill, SKILL_KEYS, type BuiltSkill } from './skill-builder';

export {
  buildCapability,
  CAPABILITY_KEYS,
  type BuiltCapability,
} from './capability-builder';

export {
  buildPersona,
  detectSchema,
  toIdentifier,
  NATIVE_PERSONA_KEYS,
  type BuildResult,
} from './persona-builder';

// ═══════════════════════════════════════════════════════════════════════════════
//                              HOT RELOAD
// ═══════════════════════════════════════════════════════════════════════════════

export {
  createHotReloader,
  HOT_RELOAD_DEBOUNCE_MS,
  type HotReloader,
  type HotReloadOptions,
  type HotReloadOutcome,
  type HotReloadRefusal,
} from './hot-reload';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROGRAM LOADING
// ═══════════════════════════════════════════════════════════════════════════════

// What the runtime's own refusals tell a library host to call: a program
// loaded with its imports and `skill X from` references resolved.
export {
  loadProgramFile,
  type LoadedFile,
  type LoadedProgram,
  type LoadOptions,
} from './program-loader';

export {
  skillSourcesFor,
  type SkillSourceHost,
  type SkillSourceOptions,
} from './skill-source';
