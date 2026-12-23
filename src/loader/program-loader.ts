/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A file and everything it imports, analysed and loaded as one program
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-037. `import { A } from "./lib.pcl"` used to bind `A` to nothing. This
 * module is the one resolver every surface uses — `pcl check`, `gen`, `build`,
 * `run`, `serve`, the session, hot reload and the LSP — so an import means the
 * same file, with the same refusals, wherever it is read:
 *
 * - the path is relative to the importing file, `.pcl` only, and confined to
 *   the project by `confineToProject` — the confinement capability
 *   implementations already use (ADR-026 D7), not a copy of it;
 * - each file is parsed and analysed for itself, with its own imports, and its
 *   diagnostics carry its own name (D4); a file imported twice is loaded once;
 * - a cycle is refused at the import that closes it (D3), by the stack of files
 *   being loaded — never by recursing into it;
 * - the program handed to the runtime and the targets is every declaration of
 *   the closure, dependencies first, imports removed (D7): one namespace, so a
 *   name declared in two files of it is refused.
 *
 * Synchronous, like the analyzer it feeds: an `import` is resolved while the
 * importing file is being analysed.
 *
 * @module @pcl/loader/program-loader
 */

import { realpathSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import type * as AST from '../ast';
import {
  implementationsFrom,
  projectAnalysisOptions,
  type AnalysisImplementations,
} from '../capabilities/analysis-resolver';
import { derivedProgram } from '../compose/analysed';
import { programAsLoaded } from '../compose/loaded-program';
import {
  analyze,
  Scope,
  type ImportedFile,
  type ImportResolution,
  type ResolvedSkillSource,
  type Symbol as AnalyzedSymbol,
  type SymbolTable,
} from '../semantic';
import { ErrorCode, PROJECT_FILE_LIMITS, type PCLError } from '../types';
import { parseSource } from './index';
import {
  composeSkillItems,
  expandSkillSources,
} from '../compose/skill-sources';
import {
  skillContextFor,
  skillSourcesFor,
  type SkillSourceContext,
} from './skill-source';
import { LOCK_FILE } from '../build/lock-file';
import { confinedPath, projectRootOf, readBounded } from './project-file';
import { textSourcesFor } from './text-source';
import { expandTextSources } from '../compose/text-sources';

/** One file of a loaded program, as it was read and what was found in it. */
export interface LoadedFile {
  /** Real path; the entry's resolved path when it is not on disk (an editor buffer). */
  readonly file: string;
  /** How diagnostics name it: the entry as given, an import as written from it. */
  readonly display: string;
  readonly source: string;
  /** Null when the source could not be parsed at all. */
  readonly program: AST.Program | null;
  readonly errors: readonly PCLError[];
  readonly warnings: readonly PCLError[];
  /** Real paths of the files it imports, resolved. */
  readonly imports: readonly string[];
  /**
   * False when the file was not analysed: it did not parse, or its project's
   * manifest is unusable. Its errors are then the reason, and nothing else.
   */
  readonly analysed: boolean;
  /** The file's symbol table, when it was analysed — what the LSP navigates. */
  readonly symbols: SymbolTable | null;
  /**
   * Each `skill X from "…"` of the file the loader could read, by reference
   * (ADR-053): what the loaded program composes, and what the LSP shows.
   */
  readonly skillSources: ReadonlyMap<string, ResolvedSkillSource>;
  /** Real paths of the SKILL.md files it read — what hot reload watches. */
  readonly skillFiles: readonly string[];
  /**
   * Real paths of the texts its `const X from "…"` read (ADR-066 D7) — what
   * hot reload watches too.
   */
  readonly textFiles: readonly string[];
}

export interface LoadedProgram {
  readonly entry: LoadedFile;
  /** Every file of the closure, dependencies first, the entry last. */
  readonly files: readonly LoadedFile[];
  /** True when no file has an error. */
  readonly ok: boolean;
  /**
   * The program the runtime loads and the targets emit (D7): every file's
   * declarations, dependencies first, imports removed, `fn` and `export`
   * normalised, named values folded (`programAsLoaded`), each
   * `skill X from "…"` given the body of the SKILL.md it read (ADR-053 D5),
   * and each `skills { }` path it could read composed as a skill (A2).
   * Only meaningful when `ok`.
   */
  readonly program: AST.Program;
  /**
   * The same closure before its named values are folded (ADR-042 D8): what
   * the JSON and YAML targets write, so a document carries its constants
   * and templates rather than the literals they fold to — and its skill
   * references rather than the text they read (ADR-053 D5).
   */
  readonly declared: AST.Program;
  /**
   * The lock whose `skills` section the load read (ADR-081 D11): the
   * entry's `pcl-lock.json` when its `pcl.json` configures remote skills,
   * null otherwise — what hot reload watches with the cache files read.
   */
  readonly skillLock: string | null;
}

export interface LoadOptions {
  /**
   * Text to use for a file instead of the disk — an editor's open buffer.
   * Undefined reads the disk.
   */
  readonly read?: (realPath: string) => string | undefined;
  /** How diagnostics name the entry. Default: `file` as given. */
  readonly display?: string;
}

interface Unit extends LoadedFile {
  readonly errors: PCLError[];
  /**
   * `program` with each `skills { }` path it could read composed as a skill
   * (ADR-053 A2), as the analysis saw it: what the runtime receives.
   */
  readonly composedProgram: AST.Program | null;
  /**
   * What an importer sees of it, built on the first import that asks: an
   * entry nobody imports never pays for its export table.
   */
  readonly imported: () => ImportedFile | null;
}

/**
 * Loads `file`, whose text is `source`, with everything it imports.
 *
 * Never throws for a defect of the sources: every refusal is a diagnostic of
 * the file it belongs to.
 */
export function loadProgramFile(
  file: string,
  source: string,
  options: LoadOptions = {}
): LoadedProgram {
  const entryPath = resolve(file);
  let real = entryPath;
  try {
    real = realpathSync(entryPath);
  } catch {
    // Not on disk — an unsaved editor buffer. It can still import: its
    // directory is where the editor says it is.
  }
  // ADR-081 R3: `skillSources`, the lock and the cache are read once, from
  // the entry's manifest, and hold for the whole closure — an imported file
  // under another pcl.json cannot widen the organisations it may name.
  const skillContext = skillContextFor(real);
  const loader = new ProgramLoader(options, skillContext);
  const entry = loader.load(real, options.display ?? file, source);
  const files = loader.ordered();
  loader.refuseCollisions(files);

  // Two merges of the same closure: as written, for the documents (a
  // `skill X from "…"` stays a reference and a `skills { }` path stays an
  // item, ADR-053 D5, A2), and with each reference replaced by the SKILL.md
  // it read, for the runtime and the targets that compose.
  const statements: AST.Statement[] = [];
  for (const unit of files) {
    if (!unit.program) continue;
    for (const statement of unit.program.statements) {
      if (statement.kind !== 'ImportDeclaration') statements.push(statement);
    }
  }
  const composed = composedStatements(files);
  const span = entry.program?.span ?? {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 1, offset: 0 },
  };
  // The merge carries the mark of every file it merges (ADR-076 C1,
  // closure): a file read past an error, or one that could not be read at
  // all, leaves the closure short of what its sources wrote.
  const readPastAnError = files.some(
    (unit) => unit.program === null || unit.program.recovered === true
  );
  const mark = readPastAnError ? { recovered: true as const } : {};
  const ok = files.every((unit) => unit.errors.length === 0);
  // Marked as accepted (ADR-080 D4) only when every file of the closure was
  // analysed without error, each one's program carrying its own mark: the
  // merge adds no declaration, it gathers the ones the analyses accepted.
  const merge = (
    sources: readonly (AST.Program | null)[],
    merged: readonly AST.Statement[]
  ): AST.Program => {
    const read = sources.filter(
      (program): program is AST.Program => program !== null
    );
    const fields = { comments: [], span, ...mark };
    return read.length === 0
      ? { kind: 'Program', statements: merged, ...fields }
      : derivedProgram(read, merged, {
          fields,
          covered: ok && read.length === sources.length,
        });
  };
  const merged = merge(
    files.map((unit) => unit.program),
    statements
  );

  return {
    entry,
    files,
    ok,
    program: loadedForm(
      merge(
        files.map((unit) => unit.composedProgram ?? unit.program),
        composed
      ),
      ok
    ),
    declared: merged,
    skillLock:
      skillContext.registry !== null && skillContext.root !== null
        ? join(skillContext.root, LOCK_FILE)
        : null,
  };
}

/**
 * The closure as it composes: each file's program with its `skills { }`
 * paths composed and every `skill X from "…"` given its SKILL.md's body,
 * imports removed. A path composed in two files is one skill, named by the
 * file it read (ADR-053 A2): it is declared once.
 */
function composedStatements(files: readonly Unit[]): AST.Statement[] {
  const composed: AST.Statement[] = [];
  const declared = new Set<string>();
  for (const unit of files) {
    const program = unit.composedProgram ?? unit.program;
    if (!program) continue;
    for (const statement of expandSkillSources(program, unit.skillSources)
      .statements) {
      if (statement.kind === 'ImportDeclaration') continue;
      const key = composedSkillKey(statement);
      if (key !== null) {
        if (declared.has(key)) continue;
        declared.add(key);
      }
      composed.push(statement);
    }
  }
  return composed;
}

/** A skill read from a file, by name and file; null for anything else. */
function composedSkillKey(statement: AST.Statement): string | null {
  if (statement.kind !== 'SkillDeclaration') return null;
  const source = (statement as AST.SkillDeclaration).source;
  if (source === null || source.file === null) return null;
  return `${(statement as AST.SkillDeclaration).id.name}\u0000${source.file}`;
}

/**
 * The closure as the runtime loads it. One with diagnostics is still
 * normalised where it can be — the editor navigates it — but a step that
 * refuses (a form ADR-039 refuses, a path in a value that names no enum
 * member) refuses what a diagnostic of the closure already reports: the
 * program is then returned as merged, since this loader never throws for a
 * defect of the sources. A refusal from a closure with none is a defect of
 * the pipeline, and propagates.
 */
function loadedForm(merged: AST.Program, ok: boolean): AST.Program {
  if (ok) return programAsLoaded(merged);
  try {
    return programAsLoaded(merged);
  } catch {
    return merged;
  }
}

class ProgramLoader {
  private readonly units = new Map<string, Unit>();
  private readonly order: Unit[] = [];
  /** Files being loaded, outermost first: an import of one of them is a cycle. */
  private readonly stack: { real: string; display: string }[] = [];
  private readonly implementations = new Map<string, AnalysisImplementations>();

  constructor(
    private readonly options: LoadOptions,
    private readonly skillContext: SkillSourceContext
  ) {}

  ordered(): readonly Unit[] {
    return this.order;
  }

  load(real: string, display: string, source: string): Unit {
    const known = this.units.get(real);
    if (known) return known;

    const parsed = parseSource(source, { file: display });
    if (!parsed.ok) {
      return this.record({
        file: real,
        display,
        source,
        program: null,
        errors: [...parsed.error],
        warnings: [],
        imports: [],
        analysed: false,
        symbols: null,
        skillSources: new Map(),
        skillFiles: [],
        textFiles: [],
        composedProgram: null,
        imported: () => null,
      });
    }
    const { program } = parsed.value;
    if (parsed.value.errors.length > 0) {
      // As `pcl check`: the parser drops what it could not read, so analysing
      // the rest would only add misleading follow-ups.
      return this.record({
        file: real,
        display,
        source,
        program,
        errors: [...parsed.value.errors],
        warnings: [...parsed.value.warnings],
        imports: [],
        analysed: false,
        symbols: null,
        skillSources: new Map(),
        skillFiles: [],
        textFiles: [],
        composedProgram: null,
        imported: () => null,
      });
    }

    const implementations = this.implementationsOf(dirname(real));
    if (!implementations.ok) {
      return this.record({
        file: real,
        display,
        source,
        program,
        errors: [{ code: ErrorCode.IO_ERROR, message: implementations.error }],
        warnings: [...parsed.value.warnings],
        imports: [],
        analysed: false,
        symbols: null,
        skillSources: new Map(),
        skillFiles: [],
        textFiles: [],
        composedProgram: null,
        imported: () => null,
      });
    }

    const imports: string[] = [];
    // `skill X from "…"` is read here, by the host, never by the analyzer
    // (ADR-053 D3): an open editor buffer wins over the disk, as for imports.
    const skills = skillSourcesFor(real, {
      read: this.options.read,
      context: this.skillContext,
    });
    // `const X from "…"` likewise (ADR-066 D3): one resolver for the analysis
    // and for the program the runtime receives, so both see the same text.
    const texts = textSourcesFor(real, { read: this.options.read });
    this.stack.push({ real, display });
    let analysis;
    try {
      analysis = analyze(program, {
        source: display,
        ...projectAnalysisOptions(implementations),
        skillSources: skills.resolver,
        textSources: texts.resolver,
        imports: {
          resolve: (specifier) => {
            const resolution = this.resolveImport(real, display, specifier);
            if (resolution.ok) imports.push(resolution.real);
            return resolution.ok
              ? { ok: true, file: resolution.file }
              : resolution;
          },
        },
      });
    } finally {
      this.stack.pop();
    }
    const errors = analysis.ok
      ? [...analysis.value.errors]
      : [...analysis.error];
    const warnings = [
      ...parsed.value.warnings,
      ...(analysis.ok ? analysis.value.warnings : []),
    ];
    const unit: Unit = {
      file: real,
      display,
      source,
      // Each `const … from` with the text the analysis read (the resolver
      // answers from its cache): what the runtime and the targets receive.
      program: expandTextSources(program, texts.resolver).program,
      // The same resolvers, the same answers: the program the analysis
      // checked, with each `skills { }` path it could read composed.
      composedProgram: expandTextSources(
        composeSkillItems(program, skills.resolver).program,
        texts.resolver
      ).program,
      errors,
      warnings,
      imports,
      analysed: true,
      symbols: analysis.ok ? analysis.value.symbols : null,
      skillSources: skills.resolved,
      skillFiles: skills.files(),
      textFiles: texts.files(),
      imported: once(() =>
        analysis.ok
          ? this.importedView(
              display,
              analysis.value.symbols.getGlobalScope(),
              imports,
              errors
            )
          : null
      ),
    };
    return this.record(unit);
  }

  /** What an importer sees of a file: its scope, its exports, its closure (D5, D6). */
  private importedView(
    display: string,
    scope: ImportedFile['scope'],
    imports: readonly string[],
    errors: readonly PCLError[]
  ): ImportedFile {
    const exports = new Set<string>();
    const closure = new Map<string, AnalyzedSymbol>();
    for (const real of imports) {
      const dependency = this.units.get(real)?.imported();
      if (!dependency) continue;
      for (const [name, symbol] of dependency.closure)
        closure.set(name, symbol);
    }
    for (const [name, symbol] of scope.symbols) {
      if (!symbol.declaration) continue; // a built-in type
      closure.set(name, symbol);
      if (symbol.exported) exports.add(name);
    }
    return {
      display,
      scope,
      exports,
      closure,
      failed: errors.length > 0,
    };
  }

  private record(unit: Unit): Unit {
    this.units.set(unit.file, unit);
    this.order.push(unit);
    return unit;
  }

  private implementationsOf(directory: string): AnalysisImplementations {
    let known = this.implementations.get(directory);
    if (!known) {
      known = implementationsFrom(directory);
      this.implementations.set(directory, known);
    }
    return known;
  }

  private resolveImport(
    importer: string,
    importerDisplay: string,
    specifier: string
  ):
    | { readonly ok: true; readonly real: string; readonly file: ImportedFile }
    | Extract<ImportResolution, { ok: false }> {
    const refuse = (
      code: (typeof ErrorCode)[keyof typeof ErrorCode],
      message: string,
      suggestion: string
    ) => ({ ok: false as const, code, message, suggestion });

    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      return refuse(
        ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
        `"${specifier}" is not a relative path`,
        'An import names a file of the project relative to the importing file: "./lib.pcl", "../shared/roles.pcl"'
      );
    }
    if (extname(specifier) !== '.pcl') {
      return refuse(
        ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
        `"${specifier}" is not a .pcl file`,
        'Only .pcl files are imported: a YAML, JSON or Markdown persona has no export, and stands on its own (ADR-037 D2)'
      );
    }

    // The shared steps for a `.pcl` read (ADR-066 R5, C3): a project with a
    // pcl.json, confinement, one name only, no swap while opened, 1 MiB.
    const rooted = projectRootOf(dirname(importer));
    if (!rooted.ok) {
      return refuse(
        ErrorCode.SEMANTIC_IMPORT_OUTSIDE_PROJECT,
        `"${specifier}" cannot be imported: ${rooted.message}`,
        rooted.suggestion
      );
    }
    const root = rooted.root;

    // Named as written from the importer, in the importer's own spelling, so
    // `pcl check main.pcl` reports `lib/roles.pcl` rather than a real path.
    const display = join(dirname(importerDisplay), specifier);
    const confined = confinedPath(
      root,
      resolve(dirname(importer), specifier),
      `"${specifier}"`
    );
    if (!confined.ok) {
      return refuse(
        confined.missing === true || confined.kind === 'unresolved'
          ? ErrorCode.SEMANTIC_IMPORT_UNRESOLVED
          : ErrorCode.SEMANTIC_IMPORT_OUTSIDE_PROJECT,
        confined.missing === true
          ? `"${specifier}" does not exist (from ${importerDisplay})`
          : confined.message,
        confined.missing === true
          ? `Create ${display}, or correct the path`
          : confined.suggestion
      );
    }
    const real = confined.real;
    const buffered = this.options.read?.(real);
    const opened = readBounded(real, `"${specifier}"`, {
      maxBytes: PROJECT_FILE_LIMITS.maxSourceBytes,
      singleLink: true,
      checkOnly: buffered !== undefined,
    });
    if (!opened.ok) {
      return refuse(
        opened.kind === 'forbidden'
          ? ErrorCode.SEMANTIC_IMPORT_OUTSIDE_PROJECT
          : ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
        opened.message,
        opened.suggestion
      );
    }
    if (
      buffered !== undefined &&
      Buffer.byteLength(buffered, 'utf8') > PROJECT_FILE_LIMITS.maxSourceBytes
    ) {
      return refuse(
        ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
        `"${specifier}" is larger than ${PROJECT_FILE_LIMITS.maxSourceBytes / 1024} KiB`,
        'Split it into files that import each other'
      );
    }

    const open = this.stack.findIndex((entry) => entry.real === real);
    if (open >= 0) {
      const chain = [
        ...this.stack.slice(open).map((entry) => entry.display),
        this.stack[open]!.display,
      ];
      return refuse(
        ErrorCode.SEMANTIC_IMPORT_CYCLE,
        `Import cycle: ${chain.join(' → ')}`,
        'Move what both files need into a third file that imports neither'
      );
    }

    let unit = this.units.get(real);
    if (!unit) {
      unit = this.load(
        real,
        display,
        buffered ?? opened.bytes.toString('utf8')
      );
    }
    const imported = unit.imported();
    if (!imported) {
      // It did not parse, or its project's manifest is unusable: its own
      // diagnostics say why, and nothing of it can be bound here.
      return {
        ok: true,
        real,
        file: {
          display: unit.display,
          scope: new Scope('Global', null),
          exports: new Set(),
          closure: new Map(),
          failed: true,
        },
      };
    }
    return { ok: true, real, file: imported };
  }

  /**
   * One namespace (D7): a top-level name declared in two files of the
   * closure is refused at the second, in load order. A name the file imports
   * is bound, not declared, and a local declaration of it is already the
   * analyzer's duplicate (`E_SEMANTIC_104`).
   */
  refuseCollisions(files: readonly Unit[]): void {
    const owners = new Map<string, string>();
    for (const unit of files) {
      if (!unit.program) continue;
      const imported = importedNames(unit.program);
      for (const { name, span } of topLevelNames(unit.program)) {
        const owner = owners.get(name);
        if (
          owner !== undefined &&
          owner !== unit.display &&
          !imported.has(name)
        ) {
          unit.errors.push({
            code: ErrorCode.SEMANTIC_IMPORT_NAME_COLLISION,
            message:
              `'${name}' is declared in ${owner} and in ${unit.display}, which are loaded together` +
              `\n\nSuggestion: A loaded program has one namespace (ADR-037 D7): rename one of the two declarations`,
            span,
            details: { file: unit.display },
          });
          continue;
        }
        if (owner === undefined) owners.set(name, unit.display);
      }
    }
  }
}

function once<T>(compute: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = compute();
      done = true;
    }
    return value;
  };
}

/** The names a file's `import` statements bind. */
function importedNames(program: AST.Program): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of program.statements) {
    if (statement.kind !== 'ImportDeclaration') continue;
    for (const spec of (statement as AST.ImportDeclaration).specifiers) {
      names.add(spec.local.name);
    }
  }
  return names;
}

/** The top-level names a file declares, `export` unwrapped. */
function topLevelNames(
  program: AST.Program
): readonly { name: string; span: AST.ASTNode['span'] }[] {
  const names: { name: string; span: AST.ASTNode['span'] }[] = [];
  for (const statement of program.statements) {
    const declaration =
      statement.kind === 'ExportDeclaration'
        ? (statement as AST.ExportDeclaration).declaration
        : statement;
    if (!declaration || !('id' in declaration) || !declaration.id) continue;
    // A module's name is one identifier like any other (ADR-041 D7).
    const id = declaration.id as AST.Identifier;
    names.push({ name: id.name, span: id.span });
  }
  return names;
}
