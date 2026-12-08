#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Command Line Interface
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import type {
  ModuleDeclaration,
  PersonaDeclaration,
  Program,
  Statement,
  WorkflowDeclaration,
} from '../ast';
import type { BuildTarget } from '../build/package-format';
import type { GeneratorTarget, PromptProvider } from '../codegen';
import type {
  ArtifactType,
  QuerySort,
  SearchCriteria,
} from '../registry/interfaces';
import type { SkillFormat } from '../skills/skill-formats';
import type { PCLError } from '../types';
import type { CompletionOptions } from './commands/completion';
import type { InitOptions as RegistryInitOptions } from './commands/registry/init';
import type { SkillCreateOptions } from './commands/skills/create';
import type { SkillSearchOptions } from './commands/skills/search';
import { COMMAND_HELP, HELP } from './help';
import {
  ARGV_EXIT_USAGE,
  parseArgv,
  type CommandName,
  type CommandOptions,
  type ParsedCommand,
} from './surface';
import { color, setColorEnabled } from './utils/colors';
import type { CliOutputFormat } from './utils/output';
import {
  formatDiagnostic,
  reportDiagnostics,
  reportLoadedDiagnostics,
} from './utils/diagnostics';

/**
 * Every sub-command below is loaded with `await import()` at the moment it
 * runs.
 *
 * Statically, this file imported the parser, the lexer, the code generator, the
 * loader, the registry, the runtime and the evaluation harness at the top —
 * so `pcl version` loaded the whole compiler to print a number, and the test
 * that asserts it does so timed out under load. The command language adds two
 * more sub-commands to the same file, which is why the fix belongs with it.
 *
 * `colors` and `diagnostics` stay static: both are a few dozen lines with no
 * dependencies, and every path uses them.
 */

// ═══════════════════════════════════════════════════════════════════════════════
//                              CLI CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The published version, read from the package manifest rather than pinned in
 * the source: a hardcoded copy drifts, and `pcl --version` is what a user
 * quotes in a bug report.
 */
const VERSION: string = readVersion();

function readVersion(): string {
  // dist/cli/index.js and src/cli/index.ts both sit two levels below the root.
  const manifest = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../package.json'
  );
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
    const version =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { version?: unknown }).version
        : undefined;
    return typeof version === 'string' && version.length > 0
      ? version
      : 'unknown';
  } catch {
    return 'unknown';
  }
}
const BANNER = `
╔═══════════════════════════════════════════════════════════════════════════════╗
║                                                                               ║
║   ██████╗  ██████╗██╗                                                         ║
║   ██╔══██╗██╔════╝██║         The World's First Programming Language          ║
║   ██████╔╝██║     ██║              for AI Persona Management                  ║
║   ██╔═══╝ ██║     ██║                                                         ║
║   ██║     ╚██████╗███████╗                                                    ║
║   ╚═╝      ╚═════╝╚══════╝    ${`v${VERSION}`.padEnd(48)}║
║                                                                               ║
╚═══════════════════════════════════════════════════════════════════════════════╝
`;

// ═══════════════════════════════════════════════════════════════════════════════
//                              COLOR UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

// Colour comes from `./utils/colors`, not from a second copy here: this file
// kept its own table and its own `useColors` flag, so `--no-color` called
// `setColorEnabled` on a module it never read from — and every line the CLI
// printed itself stayed coloured.

// ═══════════════════════════════════════════════════════════════════════════════
//                              ERROR FORMATTING
// ═══════════════════════════════════════════════════════════════════════════════

function formatError(
  error: PCLError,
  source: string,
  filename: string
): string {
  return formatDiagnostic(error, 'error', source, filename);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              COMMANDS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Parse command - parse a PCL file and display AST
 */
async function commandParse(
  file: string,
  options: CommandOptions
): Promise<number> {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');
  const { parse } = await import('../parser/index.js');
  const result = parse(source, { source: file });

  if (!result.ok) {
    for (const error of result.error) {
      console.error(formatError(error, source, file));
    }
    return 1;
  }

  // The parser drops invalid declarations: do not present a partial AST as a success
  if (result.value.errors.length > 0) {
    reportDiagnostics(result.value, source, file);
    return 1;
  }

  if (!options.quiet) {
    const output = formatAST(result.value.program, options.format ?? 'pretty');

    if (options.output) {
      writeFileSync(options.output, output);
      console.log(color('green', `✓ AST written to ${options.output}`));
    } else {
      console.log(output);
    }
  }

  console.log(
    color(
      'green',
      `✓ Parsed successfully: ${result.value.program.statements.length} statements`
    )
  );
  return 0;
}

/**
 * Lex command - tokenize a PCL file
 */
async function commandLex(
  file: string,
  options: CommandOptions
): Promise<number> {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');
  const { tokenize } = await import('../lexer/index.js');
  const result = tokenize(source, { source: file });

  if (!result.ok) {
    for (const error of result.error) {
      console.error(formatError(error, source, file));
    }
    return 1;
  }

  if (!options.quiet) {
    const tokens = result.value;

    if (options.format === 'json') {
      console.log(JSON.stringify(tokens, null, 2));
    } else {
      console.log(color('bold', `Tokens (${tokens.length}):\n`));

      for (const token of tokens) {
        const loc = `${token.span.start.line}:${token.span.start.column}`;
        const type = color('cyan', token.type.padEnd(20));
        const value =
          token.value.length > 40
            ? token.value.substring(0, 37) + '...'
            : token.value;
        console.log(
          `  ${loc.padEnd(10)} ${type} ${color('yellow', JSON.stringify(value))}`
        );
      }
    }
  }

  console.log(color('green', `✓ Tokenized: ${result.value.length} tokens`));
  return 0;
}

/**
 * Check command - parse and semantically analyze a PCL file
 */
async function commandCheck(
  file: string,
  options: CommandOptions
): Promise<number> {
  const { checkCommand } = await import('./commands/check.js');
  return checkCommand(file, { strict: options.strict });
}

/** A persona declared by a program, under the name a user would name it by. */
interface DeclaredPersona {
  /** Qualified name: `Auditor`, or `Audit::Auditor` inside a module. */
  name: string;
  declaration: PersonaDeclaration;
}

/**
 * Every persona a program declares, modules included, in declaration order,
 * each under its canonical key — the index `collectGenerationContext` and the
 * runtime use (ADR-041 D4), so `--persona` names exactly what runs.
 */
async function declaredPersonas(program: Program): Promise<DeclaredPersona[]> {
  const { canonicalDeclarations, indexProgramScopes } =
    await import('../compose/scope.js');
  return canonicalDeclarations(indexProgramScopes(program.statements))
    .filter(({ declaration }) => declaration.kind === 'PersonaDeclaration')
    .map(({ key, declaration }) => ({
      name: key,
      declaration: declaration as PersonaDeclaration,
    }));
}

/**
 * Gen command - generate code from a PCL file
 */
/**
 * Names what a document export leaves behind, on stderr.
 *
 * `PERSONA-FORMATS.md` said these members were "reported rather than dropped
 * quietly", and `unwritableMembers` was written to do exactly that — but
 * nothing in the CLI ever called it. A `fn` in a persona passed `✓`, vanished
 * from the generated YAML, and the re-import passed `✓` again: the silent loss
 * the paragraph next to it says ADR-006 fixed.
 *
 * JSON and YAML only: those two are **inputs** as well as outputs, so a loss
 * there is a persona that comes back different. The prompt, Markdown and
 * TypeScript targets are one-way renderings and lose a great deal by design.
 *
 * On stderr, never stdout: the output may be piped into a file or a tool.
 */
async function reportUnwritableMembers(
  program: Program,
  target: string
): Promise<void> {
  const { unwritableMembers, unwritableWorkflowMembers } =
    await import('../loader/index.js');
  const { programAsDeclared, programAsLoaded } =
    await import('../compose/loaded-program.js');

  // What the writers write (ADR-042 D8): a persona as declared — its
  // constants and templates travel — and a workflow folded, since its
  // properties have no spelling for a reference. The two programs align by
  // position, modules included, and a module's members are exported too.
  const pairs: { declared: Statement; folded: Statement }[] = [];
  const align = (
    declared: readonly Statement[],
    folded: readonly Statement[]
  ): void => {
    declared.forEach((statement, index) => {
      const counterpart = folded[index] ?? statement;
      if (statement.kind === 'ModuleDeclaration') {
        align(
          (statement as ModuleDeclaration).body,
          (counterpart as ModuleDeclaration).body
        );
        return;
      }
      pairs.push({ declared: statement, folded: counterpart });
    });
  };
  align(
    programAsDeclared(program).statements,
    programAsLoaded(program).statements
  );

  for (const { declared: statement, folded } of pairs) {
    // A workflow export loses what it has no spelling for — a property whose
    // value is an expression, a hook — and says so the same way.
    if (statement.kind === 'WorkflowDeclaration') {
      const workflow = folded as WorkflowDeclaration;
      const lost = unwritableWorkflowMembers(workflow);
      if (lost.length === 0) continue;
      console.error(
        color(
          'yellow',
          `warning: workflow ${workflow.id.name} declares ${lost.join(', ')}, which ${target.toUpperCase()} has no spelling for`
        )
      );
      console.error(
        color(
          'dim',
          `         The export omits ${lost.length > 1 ? 'them' : 'it'}; re-importing gives a different workflow. Keep this one in .pcl.`
        )
      );
      continue;
    }
    if (statement.kind !== 'PersonaDeclaration') continue;
    const persona = statement as PersonaDeclaration;
    const lost = unwritableMembers(persona);
    if (lost.length === 0) continue;

    console.error(
      color(
        'yellow',
        `warning: persona ${persona.id.name} declares ${lost.join(', ')}, which ${target.toUpperCase()} has no spelling for`
      )
    );
    console.error(
      color(
        'dim',
        `         The export omits ${lost.length > 1 ? 'them' : 'it'}; re-importing gives a different persona. Keep this one in .pcl.`
      )
    );
  }
}

async function commandGen(
  file: string,
  options: CommandOptions
): Promise<number> {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');
  // The format follows the extension, as for `pcl check` and `pcl run`
  // (ADR-006): `gen` read every file as PCL, so a `.yaml` that `check`
  // accepted failed here on its first colon. The loader is `pcl check`'s:
  // imports resolved and checked (ADR-037), `fn` against the project
  // (ADR-026 D5).
  //
  // Never generate from a program `pcl check` refuses. `pcl gen` parsed and
  // emitted without analysing, so a file with a `fn` body, an unknown team
  // member or a missing implementation produced an artefact anyway — the defect
  // `pcl build` had until 2026-10-16, left in its sibling.
  const { loadProgramFile } = await import('../loader/program-loader.js');
  const loaded = loadProgramFile(file, source);
  if (!loaded.ok) {
    reportLoadedDiagnostics(
      loaded.files.map((loadedFile) => ({ ...loadedFile, warnings: [] }))
    );
    return 1;
  }

  // What the targets emit: the loaded program — every file of the closure,
  // `fn` rewritten, `export` unwrapped (ADR-035, ADR-037 D7). A structured
  // target is a document that must read back on its own, so it carries the
  // declarations the entry imports; a team without its members would be an
  // orphan.
  const program = loaded.program;
  // The prompt target emits the entry's own personas (ADR-037 D8).
  const { programAsLoaded } = await import('../compose/loaded-program.js');
  const entryPersonas = new Set(
    loaded.entry.program
      ? (await declaredPersonas(programAsLoaded(loaded.entry.program))).map(
          (persona) => persona.name
        )
      : []
  );

  const target = (options.target ?? 'prompt') as GeneratorTarget;

  const {
    collectGenerationContext,
    generate,
    generateJSON,
    generateMarkdown,
    generatePrompt,
    generateTypeScript,
  } = await import('../codegen/index.js');

  try {
    let output: string;

    switch (target) {
      case 'prompt': {
        const everyPersona = await declaredPersonas(program);
        const personas = everyPersona.filter((persona) =>
          entryPersonas.has(persona.name)
        );

        if (personas.length === 0) {
          console.error(color('red', 'No persona found in file'));
          return 1;
        }

        // Without the program's other declarations, `requires(...)` and
        // `extends` resolve to nothing: the fragment's instructions and its
        // verified constraints were dropped from the prompt, silently and in
        // the direction that under-reports what the persona is governed by.
        const context = collectGenerationContext(program);

        // `--persona` may name one the entry imports: its prompt is the one
        // the runtime would apply, context and all. By the name it runs
        // under, and that one only (ADR-041 D1): `Critic` selecting
        // `Review::Critic` would be a second name for it.
        const selected = options.persona
          ? everyPersona.filter((p) => p.name === options.persona)
          : personas;

        if (selected.length === 0) {
          console.error(
            color(
              'red',
              `Error: No persona named ${options.persona} in ${file}`
            )
          );
          console.error('Declared in this file:');
          for (const { name } of personas) {
            console.error(`  ${name}`);
          }
          return 1;
        }

        // One prompt is emitted verbatim, so it can be piped into a provider
        // unchanged. Several are separated by a header, because the other four
        // targets emit every persona of the file and `pcl build --target
        // prompt` writes one file per persona: a prompt target that printed
        // the first persona and said nothing about the rest was the odd one
        // out, and the omission was invisible.
        // A style outside `PromptProvider` was refused by `parseArgv`.
        const promptOptions = {
          provider: (options.promptStyle ?? 'generic') as PromptProvider,
        };

        output =
          selected.length === 1
            ? generatePrompt(selected[0].declaration, promptOptions, context)
            : selected
                .map(
                  ({ name, declaration }) =>
                    `──────── persona ${name} ────────\n\n` +
                    generatePrompt(declaration, promptOptions, context)
                )
                .join('\n\n');

        if (selected.length > 1) {
          // On stderr: a note must not end up inside a redirected prompt.
          console.error(
            color(
              'dim',
              `${selected.length} personas emitted. Use --persona <name> for one of them.`
            )
          );
        }
        break;
      }
      // A document writes the closure as declared (ADR-042 D8): its
      // constants and templates travel, and re-read as themselves.
      case 'json':
        await reportUnwritableMembers(loaded.declared, target);
        output = generateJSON(loaded.declared);
        break;
      case 'typescript':
      case 'javascript':
        output = generateTypeScript(program);
        break;
      case 'markdown':
        output = generateMarkdown(program);
        break;
      default:
        if (target === 'yaml') {
          await reportUnwritableMembers(loaded.declared, target);
        }
        output = generate(target === 'yaml' ? loaded.declared : program, {
          target,
        });
    }

    if (options.output) {
      writeFileSync(options.output, output);
      console.log(
        color('green', `✓ Generated ${target} output to ${options.output}`)
      );
    } else {
      console.log(output);
    }

    return 0;
  } catch (error) {
    console.error(
      color(
        'red',
        `Generation error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    return 1;
  }
}

/**
 * Format command - format a PCL file
 */
async function commandFmt(
  file: string,
  options: CommandOptions
): Promise<number> {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');

  // Parse to check for errors
  const { parse } = await import('../parser/index.js');
  const result = parse(source, { source: file });

  if (!result.ok) {
    for (const error of result.error) {
      console.error(formatError(error, source, file));
    }
    return 1;
  }

  // Format the source
  try {
    const { format: formatCode, isFormatted } =
      await import('../formatter/index.js');
    const formatted = formatCode(source, {
      tabSize: 2,
      insertSpaces: true,
      maxLineLength: 100,
      trailingComma: true,
      spaceAfterColon: true,
    });

    // Check if already formatted
    if (formatted === source || formatted === source + '\n') {
      if (!options.quiet) {
        console.log(color('dim', `File already formatted: ${file}`));
      }
      return 0;
    }

    // Write formatted output
    if (options.output) {
      writeFileSync(options.output, formatted);
      console.log(
        color('green', `✓ Formatted output written to ${options.output}`)
      );
    } else {
      // In-place formatting
      writeFileSync(file, formatted);
      console.log(color('green', `✓ Formatted ${file}`));
    }

    return 0;
  } catch (error) {
    console.error(
      color(
        'red',
        `Formatting error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    return 1;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

/** `json` or `pretty`: `parseArgv` refuses any other `pcl parse -f`. */
function formatAST(program: Program, format: string): string {
  if (format === 'json') {
    return JSON.stringify(program, replacer, 2);
  }

  // Pretty format
  return prettyPrintAST(program);
}

function replacer(key: string, value: unknown): unknown {
  // Remove span information for cleaner output
  if (key === 'span') return undefined;
  return value;
}

function prettyPrintAST(node: unknown, indent: number = 0): string {
  const pad = '  '.repeat(indent);

  if (node === null || node === undefined) {
    return `${pad}${color('dim', 'null')}`;
  }

  if (typeof node === 'string') {
    return `${pad}${color('green', JSON.stringify(node))}`;
  }

  if (typeof node === 'number' || typeof node === 'boolean') {
    return `${pad}${color('yellow', String(node))}`;
  }

  if (Array.isArray(node)) {
    if (node.length === 0) return `${pad}[]`;
    const items = node
      .map((item) => prettyPrintAST(item, indent + 1))
      .join(',\n');
    return `${pad}[\n${items}\n${pad}]`;
  }

  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    const kind = obj['kind'];
    const entries = Object.entries(obj)
      .filter(([k]) => k !== 'span' && k !== 'kind')
      .map(
        ([k, v]) =>
          `${pad}  ${color('cyan', k)}: ${prettyPrintAST(v, indent + 1).trim()}`
      )
      .join(',\n');

    if (kind) {
      return `${pad}${color('magenta', String(kind))} {\n${entries}\n${pad}}`;
    }

    return `${pad}{\n${entries}\n${pad}}`;
  }

  return `${pad}${String(node)}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              MAIN
// ═══════════════════════════════════════════════════════════════════════════════

async function main(): Promise<number> {
  // Initialize observability for CLI
  if (process.env.TELEMETRY_ENABLED === 'true') {
    const { initTelemetry } = await import('../observability/telemetry.js');
    initTelemetry({
      serviceName: 'pcl-cli',
      environment: process.env.NODE_ENV || 'development',
      metrics: {
        enabled: false, // Disabled for CLI by default
      },
      tracing: {
        enabled: false, // Disabled for CLI by default
      },
      logging: {
        enabled: true,
        level:
          (process.env.LOG_LEVEL as 'debug' | 'info' | 'warn' | 'error') ||
          'warn',
      },
    });
  }

  const parsed = parseArgv(process.argv.slice(2));
  if (parsed.noColor) setColorEnabled(false);

  switch (parsed.kind) {
    case 'error':
      console.error(color('red', `Error: ${parsed.message}`));
      if (parsed.hint) console.error(parsed.hint);
      return ARGV_EXIT_USAGE;
    case 'version':
      console.log(`PCL ${VERSION}`);
      return 0;
    case 'banner':
      console.log(BANNER);
      console.log(HELP);
      return 0;
    case 'help': {
      // Before the dispatcher, and for **every** command: asking a tool what
      // it does may never run it, and three of these commands write files.
      const text =
        parsed.topic === undefined ? undefined : COMMAND_HELP[parsed.topic];
      if (text) {
        console.log(text);
      } else {
        console.log(BANNER);
        console.log(HELP);
      }
      return 0;
    }
    case 'command':
      return COMMAND_HANDLERS[parsed.command](parsed);
  }
}

type Handler = (parsed: ParsedCommand) => Promise<number> | number;
type SkillSpec = 'agentskills' | 'claude-code';

/** The key files a signing sub-command was given, by algorithm. */
function signingKeys(
  opts: CommandOptions
): Partial<Record<'ed25519' | 'ml-dsa-65', string>> {
  return {
    ...(opts.keyEd25519 ? { ed25519: opts.keyEd25519 } : {}),
    ...(opts.keyMlDsa ? { 'ml-dsa-65': opts.keyMlDsa } : {}),
  };
}

/**
 * One handler per command of `./surface.ts`. The table has already refused
 * every argument the command does not read, every missing argument and every
 * value outside its closed set: a handler only maps what it was given.
 */
const COMMAND_HANDLERS: Readonly<Record<CommandName, Handler>> = {
  parse: ({ positionals, options }) =>
    commandParse(resolve(positionals[0]!), options),
  lex: ({ positionals, options }) =>
    commandLex(resolve(positionals[0]!), options),
  check: async ({ positionals, options }) => {
    // Every file, not the first: `pcl check src/**/*.pcl` hands the shell's
    // expansion to the command, and the second file used to go unchecked.
    let worst = 0;
    for (const file of positionals) {
      worst = Math.max(worst, await commandCheck(resolve(file), options));
    }
    return worst;
  },
  gen: ({ positionals, options }) =>
    commandGen(resolve(positionals[0]!), options),
  fmt: ({ positionals, options }) =>
    commandFmt(resolve(positionals[0]!), options),
  run: async ({ positionals, options }) => {
    const { runCommand } = await import('./commands/run.js');
    return runCommand(positionals[0]!, {
      workflow: options.workflow,
      input: options.input,
      inputFile: options.inputFile,
      provider: options.provider,
      model: options.model,
      tiers: options.tiers,
      request: options.request,
      verifiers: options.verifiers,
      workspace: options.workspace,
      json: options.json,
      quiet: options.quiet,
      strict: options.strict,
      allowAutonomous: options.allowAutonomous,
      allowAgentApproval: options.allowAgentApproval,
      approverRoles: options.approverRoles,
      audit: options.audit,
    });
  },
  eval: async ({ positionals, options }) => {
    const { evalCommand } = await import('./commands/eval.js');
    return evalCommand(resolve(positionals[0]!), { json: options.json });
  },
  repl: async ({ positionals, options }) => {
    const { replCommand } = await import('./commands/session.js');
    return replCommand(sessionOptions(options, positionals[0] ?? options.file));
  },
  // `pcl cmd /persona status`, and `pcl /persona status`, `pcl -Auditor`: a
  // line that starts like a command is one (ADR-007 D2 names this surface
  // `pcl <command>`, and an operator types the command, not a wrapper).
  cmd: async ({ positionals, options }) => {
    const { commandCommand } = await import('./commands/session.js');
    return commandCommand(
      positionals.join(' '),
      sessionOptions(options, options.file)
    );
  },
  init: async ({ positionals, options }) => {
    const { initCommand } = await import('./commands/init.js');
    await initCommand({
      name: positionals[0],
      force: options.force,
      description: options.description,
      author: options.author,
      license: options.license,
    });
    return 0;
  },
  build: async ({ options }) => {
    const { buildCommand } = await import('./commands/build.js');
    await buildCommand({
      config: options.config,
      watch: options.watch,
      verbose: options.verbose,
      target: options.target as BuildTarget | undefined,
    });
    return 0;
  },
  install: async ({ positionals, options }) => {
    const { installCommand } = await import('./commands/install.js');
    await installCommand([...positionals], {
      config: options.config,
      save: options.save,
      saveDev: options.saveDev,
      production: options.production,
      verbose: options.verbose,
    });
    return 0;
  },
  registry: registryCommand,
  skill: skillCommand,
  serve: async ({ subcommand, positionals, options }) => {
    const { serveHttpCommand, serveMcpCommand } =
      await import('./commands/serve.js');
    if (subcommand === 'http') {
      return serveHttpCommand({ port: options.port, host: options.host });
    }
    return serveMcpCommand(
      positionals[0]!,
      {
        provider: options.provider,
        model: options.model,
        tiers: options.tiers,
        verifiers: options.verifiers,
        workspace: options.workspace,
        strict: options.strict,
      },
      { version: VERSION }
    );
  },
  completion: async ({ options }) => {
    const { completionCommand } = await import('./commands/completion.js');
    await completionCommand({
      shell: options.shell as CompletionOptions['shell'],
      verbose: options.verbose,
    });
    return 0;
  },
  // `pcl audit verify|seal|purge <dir>` (ADR-029): the CLI holds the keys.
  audit: async ({ subcommand, positionals, options }) => {
    const { auditCommand } = await import('./commands/audit.js');
    return auditCommand(subcommand, positionals[0], {
      keys: signingKeys(options),
      signer: options.signer,
      requireSealed: options.requireSealed,
      json: options.json,
    });
  },
  keygen: async ({ positionals, options }) => {
    const { keygenCommand } = await import('./commands/sign.js');
    return keygenCommand(positionals[0] ?? 'pcl-signing', {
      json: options.json,
    });
  },
  sign: async ({ positionals, options }) => {
    const { signCommand } = await import('./commands/sign.js');
    return signCommand(resolve(positionals[0]!), {
      keys: signingKeys(options),
      signer: options.signer!,
      out: options.out,
      json: options.json,
      migrate: options.migrate,
      signature: options.signature,
    });
  },
  verify: async ({ positionals, options }) => {
    const { verifyCommand } = await import('./commands/sign.js');
    return verifyCommand(resolve(positionals[0]!), {
      keys: signingKeys(options),
      signer: options.signer!,
      signature: options.signature,
      requireHybrid: options.requireHybrid,
      json: options.json,
    });
  },
  version: () => {
    console.log(`PCL ${VERSION}`);
    return 0;
  },
  help: () => {
    console.log(BANNER);
    console.log(HELP);
    return 0;
  },
};

/**
 * The JSON-file registry `registry export` reads and `registry import` writes:
 * `--db`, or the configured backend `--backend` names (the default one
 * without it). Those two sub-commands handed `undefined` to `resolve()` and
 * failed on every invocation, whatever was given.
 */
async function jsonRegistryFile(
  options: CommandOptions
): Promise<string | undefined> {
  if (options.db !== undefined) return options.db;
  const { getBackendConfig } = await import('./config/registry.js');
  const name = options.backend;
  const backend = getBackendConfig(name);
  if (backend === null) {
    console.error(
      color(
        'red',
        `Error: no registry backend ${name === undefined ? 'is configured' : `named "${name}" is configured`}`
      )
    );
    console.error('Run pcl registry init, or name the file with --db <path>.');
    return undefined;
  }
  if (backend.type !== 'json-file' || backend.filePath === undefined) {
    console.error(
      color(
        'red',
        `Error: export and import work on a JSON-file registry, and the backend is ${backend.type}`
      )
    );
    console.error('Name the JSON file with --db <path>.');
    return undefined;
  }
  return backend.filePath;
}

async function registryCommand({
  subcommand,
  positionals,
  options,
}: ParsedCommand): Promise<number> {
  const registry = await import('./commands/registry/index.js');
  const arg = positionals[0];
  const backend = options.backend;
  const format = options.format as CliOutputFormat | undefined;
  const type = options.type as ArtifactType | undefined;

  switch (subcommand) {
    case 'init':
      await registry.initCommand({
        backend: options.backend as RegistryInitOptions['backend'],
        scope: options.scope as RegistryInitOptions['scope'],
        db: options.db,
        host: options.host,
        port: options.port === undefined ? undefined : Number(options.port),
        database: options.database,
        user: options.user,
        poolSize: options.poolSize,
        force: options.force,
      });
      return 0;
    case 'create':
      await registry.createCommand(resolve(arg!), {
        backend,
        publish: options.publish,
        dryRun: options.dryRun,
        force: options.force,
      });
      return 0;
    case 'search':
      await registry.searchCommand(arg ?? '', {
        backend,
        type,
        tags: options.tags,
        author: options.author,
        fields: options.fields as SearchCriteria['fields'],
        published: options.published,
        limit: options.limit,
        offset: options.offset,
        format,
      });
      return 0;
    case 'list':
      await registry.listCommand({
        backend,
        type,
        published: options.published,
        sort: options.sort as QuerySort['field'] | undefined,
        order: options.order as QuerySort['order'] | undefined,
        limit: options.limit,
        offset: options.offset,
        format,
      });
      return 0;
    case 'info':
      await registry.infoCommand(arg!, {
        backend,
        version: options.artifactVersion,
        showSource: options.showSource,
        format,
      });
      return 0;
    case 'publish':
      await registry.publishCommand(arg!, { backend, force: options.force });
      return 0;
    case 'delete':
      await registry.deleteCommand(arg!, {
        backend,
        purge: options.purge,
        force: options.force,
      });
      return 0;
    case 'export': {
      const file = await jsonRegistryFile(options);
      if (file === undefined) return ARGV_EXIT_USAGE;
      await registry.exportCommand.handler({
        output: arg!,
        registry: file,
        includeVersions: options.includeVersions,
        includeDeleted: options.includeDeleted,
        compress: options.compress,
        pretty: options.pretty,
      });
      return 0;
    }
    default: {
      const file = await jsonRegistryFile(options);
      if (file === undefined) return ARGV_EXIT_USAGE;
      await registry.importCommand.handler({
        input: arg!,
        registry: file,
        merge: options.merge,
        skipDuplicates: options.skipDuplicates,
        compressed: options.compressed,
      });
      return 0;
    }
  }
}

async function skillCommand({
  subcommand,
  positionals,
  options,
}: ParsedCommand): Promise<number> {
  const arg = positionals[0]!;
  const rendering = options.format as CliOutputFormat | undefined;

  switch (subcommand) {
    case 'import':
    case 'export':
    case 'validate':
    case 'list':
    case 'info': {
      const skills = await import('./commands/skills.js');
      const common = {
        output: options.output,
        format: options.format as SkillFormat | undefined,
        spec: options.spec as SkillSpec | undefined,
        verbose: options.verbose,
      };
      if (subcommand === 'list') await skills.listCommand(common);
      else if (subcommand === 'import') await skills.importCommand(arg, common);
      else if (subcommand === 'export') await skills.exportCommand(arg, common);
      else if (subcommand === 'validate')
        await skills.validateCommand(arg, common);
      else await skills.infoCommand(arg, common);
      return 0;
    }
    case 'wizard': {
      const { skillWizardCommand } =
        await import('./commands/skills/wizard.js');
      await skillWizardCommand();
      return 0;
    }
    case 'lint': {
      const { skillLintCommand } = await import('./commands/skills/lint.js');
      await skillLintCommand(arg, { strict: options.strict });
      return 0;
    }
    case 'create': {
      const { skillCreateCommand } =
        await import('./commands/skills/create.js');
      await skillCreateCommand(arg, {
        template: options.template as SkillCreateOptions['template'],
        description: options.description,
        category: options.category,
        tools: options.tools,
        complexity: options.complexity as SkillCreateOptions['complexity'],
        author: options.author,
        output: options.output,
      });
      return 0;
    }
    case 'compile': {
      const { skillCompileCommand } =
        await import('./commands/skills/compile.js');
      await skillCompileCommand(arg, {
        output: options.output,
        format: rendering,
        verbose: options.verbose,
      });
      return 0;
    }
    case 'optimize': {
      const { skillOptimizeCommand } =
        await import('./commands/skills/optimize.js');
      await skillOptimizeCommand(arg, {
        output: options.output,
        aggressive: options.aggressive,
        dryRun: options.dryRun,
      });
      return 0;
    }
    case 'test': {
      const { skillTestCommand } = await import('./commands/skills/test.js');
      await skillTestCommand(arg, {
        example: options.example,
        verbose: options.verbose,
        composition: options.composition,
        benchmark: options.benchmark,
        directory: options.directory,
      });
      return 0;
    }
    case 'install': {
      const { skillInstallCommand } =
        await import('./commands/skills/install.js');
      await skillInstallCommand(arg, {
        backend: options.backend,
        directory: options.directory,
        force: options.force,
      });
      return 0;
    }
    case 'publish': {
      const { skillPublishCommand } =
        await import('./commands/skills/publish.js');
      await skillPublishCommand(arg, {
        backend: options.backend,
        public: options.public,
        tags: options.tags,
        author: options.author,
        license: options.license,
      });
      return 0;
    }
    default: {
      const { skillSearchCommand } =
        await import('./commands/skills/search.js');
      // The query is optional: no term lists every published skill the
      // filters allow, which is what `--category` alone is for.
      await skillSearchCommand(positionals[0] ?? '', {
        backend: options.backend,
        category: options.category as SkillSearchOptions['category'],
        tools: options.tools,
        complexity: options.complexity as SkillSearchOptions['complexity'],
        tags: options.tags,
        limit: options.limit,
        offset: options.offset,
        format: rendering,
      });
      return 0;
    }
  }
}

/** The session options both command surfaces take, from the parsed flags. */
function sessionOptions(
  options: CommandOptions,
  file: string | undefined
): {
  file?: string;
  verifiers?: string;
  tiers?: readonly string[];
  provider?: string;
  model?: string;
  json?: boolean;
  quiet?: boolean;
  watch?: boolean;
  approverRoles?: readonly string[];
  audit?: string;
  allowAgentApproval?: boolean;
} {
  return {
    ...(options.approverRoles ? { approverRoles: options.approverRoles } : {}),
    ...(options.audit ? { audit: options.audit } : {}),
    ...(file ? { file } : {}),
    ...(options.verifiers ? { verifiers: options.verifiers } : {}),
    ...(options.tiers ? { tiers: options.tiers } : {}),
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.json ? { json: options.json } : {}),
    ...(options.quiet ? { quiet: options.quiet } : {}),
    ...(options.watch ? { watch: options.watch } : {}),
    ...(options.allowAgentApproval
      ? { allowAgentApproval: options.allowAgentApproval }
      : {}),
  };
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(color('red', `Fatal error: ${error.message}`));
    process.exit(1);
  });
