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
import type { PersonaDeclaration, Program } from '../ast';
import type { GeneratorTarget } from '../codegen';
import type { PCLError } from '../types';
import { color, setColorEnabled } from './utils/colors';
import { formatDiagnostic, reportDiagnostics } from './utils/diagnostics';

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

const HELP = `
Usage: pcl <command> [options] [file]

Commands:
  parse <file>       Parse a PCL file and show AST
  lex <file>         Tokenize a PCL file
  check <file>       Type check a PCL file (semantic analysis)
  fmt <file>         Format a PCL file (auto-formatting with standard style)
  gen <file>         Generate code from a PCL file
  run <file>         Run a workflow with a provider from the environment
  eval <suite.json>  Run an offline evaluation suite (--json for the full report)
  keygen [prefix]    Generate signing key pairs (Ed25519 and ML-DSA-65)
  sign <file>        Sign every persona in a file, detached (--signer required)
  verify <file>      Check a file against its signature (--signer required)
  repl [file]        Start an interactive session (commands and PCL source)
                     --watch reloads the file on every save
  cmd <command>      Run one command and exit (exit 1 if it is refused)
  /persona <...>     Same thing, written as the command itself

  Project Commands:
  init               Initialize a new PCL project
  build              Build PCL project according to pcl.json
  install [packages] Install dependencies

  Registry Commands:
  registry init              Initialize a new registry database
  registry create <file>     Create artifact from PCL file
  registry search <query>    Search for artifacts
  registry list              List all artifacts
  registry info <id|slug>    Show artifact details
  registry publish <id|slug> Publish an artifact
  registry delete <id|slug>  Delete an artifact
  registry export <file>     Export registry data to file
  registry import <file>     Import registry data from file

  Skill Commands:
  skill import <source>      Import skill(s) from SKILL.md format
  skill export <source>      Export skill to SKILL.md format
  skill validate <source>    Validate skill against specification
  skill list                 List all discovered skills
  skill info <name|path>     Show detailed skill information
  skill wizard               Interactive skill creation wizard
  skill lint <file>          Lint skill for best practices and quality

  Shell Commands:
  completion                 Generate shell completion script
  completion --shell <type>  Generate for specific shell (bash, zsh, fish, powershell)

  version            Show version information
  help               Show this help message

Options:
  -o, --output <file>    Output file
  -f, --format <format>  Output format (json, yaml, table, pretty)
  -t, --target <target>  Generation target (prompt, typescript, json, markdown)
  -q, --quiet            Suppress output
  -v, --verbose          Verbose output
  --no-color             Disable colored output
  --strict               Treat warnings as errors
  --json                 Machine-readable output (eval, run)
  --signer <label>       Who signs, and whose key a verification matches
  --key-ed25519 <file>   Ed25519 key (private to sign, public to verify)
  --key-ml-dsa-65 <file> ML-DSA-65 key; needs OpenSSL 3.5 (Node 24+)
  --require-hybrid       Fail unless the post-quantum half verifies too
  --out <file>           Where pcl sign writes (default <file>.sig)
  --signature <file>     Where pcl verify reads (default <file>.sig)

  Session Options (repl, cmd):
  --file <path>          Program to load before the first command
  --watch                Hot-reload that file on every save (repl)
  --json                 Print the whole CommandResult (cmd)
                         Exit codes: 0 done, 1 refused, 2 usage/configuration.

  Run Options:
  --workflow <name>      Workflow to run (required if the file declares several)
  --input <text>         Workflow input
  --input-file <path>    Read the workflow input from a file
  --provider <name>      anthropic or openai (default: the one whose API key is set)
  --model <model>        Default model of the provider
  --tier <tier>=<model>  Map a persona tier to a model (repeatable)
  --verifiers <path>     JSON verifier configuration for gate(...) steps
  --workspace <dir>      Directory handed to verifiers (default: current directory)
                         API keys come only from ANTHROPIC_API_KEY or OPENAI_API_KEY.
                         Exit codes: 0 done, 1 failed, 2 usage/configuration, 130 cancelled.

  Registry Options:
  --backend <type>       Backend to use (memory, json-file, sqlite, postgres)
  --db <path>            Database path (SQLite or JSON file)
  --publish              Publish after creation
  --force                Force operation without confirmation
  --purge                Permanently delete (use with delete)

  Skill Options:
  --spec <spec>          Specification to validate against (agentskills, claude-code)
  --recursive            Recursively process directories
  --format <format>      Output format (agentskills, claude-code, pcl)

  Completion Options:
  --shell <type>         Shell type (bash, zsh, fish, powershell)

  Project Options:
  --config <path>        Path to pcl.json (default: ./pcl.json)
  --watch                Watch for file changes and rebuild
  --save                 Save package to dependencies
  --save-dev             Save package to devDependencies
  --production           Skip devDependencies installation

Examples:
  pcl parse main.pcl
  pcl lex main.pcl --format json
  pcl check src/**/*.pcl --strict
  pcl gen main.pcl --target typescript -o output.ts
  pcl gen main.pcl --target prompt
  pcl fmt main.pcl -o formatted.pcl
  pcl run main.pcl --input "Review this patch" --tier fast=claude-haiku-4-5
  pcl run main.pcl --workflow Release --verifiers verifiers.json --json
  pcl repl team.pcl
  pcl cmd "/persona status" --file team.pcl
  pcl "/persona workflow run Review with 'a diff'" --file team.pcl --json

  pcl init
  pcl build
  pcl build --target prompt --verbose
  pcl install
  pcl install @pcl/stdlib --save
  pcl install my-persona --save-dev

  pcl registry init --backend sqlite
  pcl registry create ./personas/expert.pcl --publish
  pcl registry search "python expert" --type persona
  pcl registry list --format table
  pcl registry info code-reviewer
  pcl registry publish code-reviewer
  pcl registry delete old-persona --purge
  pcl registry export backup.json --compress
  pcl registry import backup.json --merge

  pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/
  pcl skill import ~/.claude/skills/ -o ./skills/ --recursive
  pcl skill export ./skills/python-expert/SKILL.md --format claude-code
  pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills
  pcl skill list --verbose
  pcl skill info python-expert

  pcl completion --shell bash
  pcl completion --shell zsh > ~/.zshrc
  pcl completion --shell fish > ~/.config/fish/completions/pcl.fish
  pcl completion --shell powershell | Out-String | Invoke-Expression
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

interface CommandOptions {
  // Signing (ADR-012): key paths, the signer label a verifier matches, and
  // where the detached signature is read or written.
  keyEd25519?: string;
  keyMlDsa?: string;
  signer?: string;
  out?: string;
  signature?: string;
  requireHybrid?: boolean;
  output?: string;
  format?:
    | 'json'
    | 'yaml'
    | 'pretty'
    | 'table'
    | 'list'
    | 'agentskills'
    | 'claude-code'
    | 'pcl';
  target?: GeneratorTarget;
  quiet?: boolean;
  verbose?: boolean;
  strict?: boolean;
  // Registry options
  backend?: 'memory' | 'json-file' | 'sqlite' | 'postgres';
  publish?: boolean;
  force?: boolean;
  registry?: string;
  // Import/Export options
  compress?: boolean;
  pretty?: boolean;
  includeVersions?: boolean;
  includeDeleted?: boolean;
  merge?: boolean;
  skipDuplicates?: boolean;
  compressed?: boolean;
  purge?: boolean;
  dryRun?: boolean;
  db?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  // Skill options
  spec?: 'agentskills' | 'claude-code';
  recursive?: boolean;
  // Build system options
  config?: string;
  watch?: boolean;
  save?: boolean;
  saveDev?: boolean;
  production?: boolean;
  // Completion options
  shell?: 'bash' | 'zsh' | 'fish' | 'powershell';
  /** Machine-readable output (pcl eval, pcl run). */
  json?: boolean;
  // Run options
  workflow?: string;
  input?: string;
  inputFile?: string;
  provider?: string;
  model?: string;
  tiers?: string[];
  verifiers?: string;
  workspace?: string;
  /** Program a session loads before its first command (`pcl cmd`, `pcl repl`). */
  file?: string;
}

/** Options of `pcl run` that take a value. */
const RUN_VALUE_OPTIONS = {
  '--workflow': 'workflow',
  '--input': 'input',
  '--input-file': 'inputFile',
  '--provider': 'provider',
  '--model': 'model',
  '--verifiers': 'verifiers',
  '--workspace': 'workspace',
  '--file': 'file',
} as const satisfies Record<string, keyof CommandOptions>;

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

/**
 * Gen command - generate code from a PCL file
 */
async function commandGen(
  file: string,
  options: CommandOptions
): Promise<number> {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');
  const { parse } = await import('../parser/index.js');
  const parseResult = parse(source, { source: file });

  if (!parseResult.ok) {
    for (const error of parseResult.error) {
      console.error(formatError(error, source, file));
    }
    return 1;
  }

  // The parser drops invalid declarations: never generate from a partial program
  if (parseResult.value.errors.length > 0) {
    reportDiagnostics(parseResult.value, source, file);
    return 1;
  }

  const target = options.target || 'prompt';

  const {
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
        // Find first persona and generate prompt
        const persona = parseResult.value.program.statements.find(
          (s: any) => s.kind === 'PersonaDeclaration'
        );
        if (persona) {
          output = generatePrompt(persona as PersonaDeclaration);
        } else {
          console.error(color('red', 'No persona found in file'));
          return 1;
        }
        break;
      }
      case 'json':
        output = generateJSON(parseResult.value.program);
        break;
      case 'typescript':
      case 'javascript':
        output = generateTypeScript(parseResult.value.program);
        break;
      case 'markdown':
        output = generateMarkdown(parseResult.value.program);
        break;
      default:
        output = generate(parseResult.value.program, { target });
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

function formatAST(
  program: Program,
  format?:
    | 'json'
    | 'yaml'
    | 'pretty'
    | 'table'
    | 'list'
    | 'agentskills'
    | 'claude-code'
    | 'pcl'
): string {
  // Default to pretty format for non-AST formats
  if (
    !format ||
    !['json', 'yaml', 'pretty', 'table', 'list'].includes(format)
  ) {
    format = 'pretty';
  }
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

  const args = process.argv.slice(2);

  // Parse options
  const options: CommandOptions = {};
  const positional: string[] = [];
  // Anything starting with "-" never becomes the command, so the long forms
  // are captured here: `-v` stays `--verbose`, as the help says.
  let showVersion = false;
  let showHelp = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--version') {
      showVersion = true;
    } else if (arg === '-h' || arg === '--help') {
      showHelp = true;
    } else if (arg === '--no-color') {
      setColorEnabled(false);
    } else if (arg === '-o' || arg === '--output') {
      options.output = args[++i];
    } else if (arg === '-f' || arg === '--format') {
      options.format = args[++i] as any;
    } else if (arg === '-t' || arg === '--target') {
      options.target = args[++i] as any;
    } else if (arg === '-q' || arg === '--quiet') {
      options.quiet = true;
    } else if (arg === '-v' || arg === '--verbose') {
      options.verbose = true;
    } else if (arg === '--strict') {
      options.strict = true;
    } else if (arg === '--backend') {
      options.backend = args[++i] as any;
    } else if (arg === '--publish') {
      options.publish = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--purge') {
      options.purge = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--db') {
      options.db = args[++i];
    } else if (arg === '--host') {
      options.host = args[++i];
    } else if (arg === '--port') {
      options.port = parseInt(args[++i], 10);
    } else if (arg === '--database') {
      options.database = args[++i];
    } else if (arg === '--user') {
      options.user = args[++i];
    } else if (arg === '--password') {
      options.password = args[++i];
    } else if (arg === '--spec') {
      options.spec = args[++i] as any;
    } else if (arg === '--recursive') {
      options.recursive = true;
    } else if (arg === '--config') {
      options.config = args[++i];
    } else if (arg === '--watch') {
      options.watch = true;
    } else if (arg === '--save') {
      options.save = true;
    } else if (arg === '--save-dev') {
      options.saveDev = true;
    } else if (arg === '--production') {
      options.production = true;
    } else if (arg === '--shell') {
      options.shell = args[++i] as any;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--key-ed25519') {
      options.keyEd25519 = args[++i];
    } else if (arg === '--key-ml-dsa-65') {
      options.keyMlDsa = args[++i];
    } else if (arg === '--signer') {
      options.signer = args[++i];
    } else if (arg === '--out') {
      options.out = args[++i];
    } else if (arg === '--signature') {
      options.signature = args[++i];
    } else if (arg === '--require-hybrid') {
      options.requireHybrid = true;
    } else if (arg in RUN_VALUE_OPTIONS || arg === '--tier') {
      const value = args[++i];
      if (value === undefined) {
        console.error(color('red', `Error: ${arg} requires a value`));
        // The one constant shared with `pcl run`, imported rather than copied:
        // a second spelling of "usage error" is a second thing to keep right.
        return (await import('./commands/run.js')).RUN_EXIT.USAGE;
      }
      if (arg === '--tier') {
        options.tiers = [...(options.tiers ?? []), value];
      } else {
        options[RUN_VALUE_OPTIONS[arg as keyof typeof RUN_VALUE_OPTIONS]] =
          value;
      }
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  /** The key files a signing sub-command was given, by algorithm. */
  const signingKeys = (
    opts: CommandOptions
  ): Partial<Record<'ed25519' | 'ml-dsa-65', string>> => ({
    ...(opts.keyEd25519 ? { ed25519: opts.keyEd25519 } : {}),
    ...(opts.keyMlDsa ? { 'ml-dsa-65': opts.keyMlDsa } : {}),
  });

  const command = positional[0];
  const file = positional[1];

  if (showVersion && !command) {
    console.log(`PCL ${VERSION}`);
    return 0;
  }
  if (showHelp && !command) {
    console.log(BANNER);
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case 'parse':
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return 1;
      }
      return commandParse(resolve(file), options);

    case 'lex':
    case 'tokenize':
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return 1;
      }
      return commandLex(resolve(file), options);

    case 'check':
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return 1;
      }
      return commandCheck(resolve(file), options);

    case 'gen':
    case 'generate':
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return 1;
      }
      return commandGen(resolve(file), options);

    case 'run': {
      const { RUN_EXIT, runCommand } = await import('./commands/run.js');
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return RUN_EXIT.USAGE;
      }
      return runCommand(file, {
        workflow: options.workflow,
        input: options.input,
        inputFile: options.inputFile,
        provider: options.provider,
        model: options.model,
        tiers: options.tiers,
        verifiers: options.verifiers,
        workspace: options.workspace,
        json: options.json,
        quiet: options.quiet,
        strict: options.strict,
      });
    }

    case 'eval': {
      if (!file) {
        console.error(color('red', 'Error: No evaluation suite specified'));
        return 2;
      }
      const { evalCommand } = await import('./commands/eval.js');
      return evalCommand(resolve(file), { json: options.json });
    }

    case 'fmt':
    case 'format':
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return 1;
      }
      return commandFmt(resolve(file), options);

    case 'repl': {
      const { replCommand } = await import('./commands/session.js');
      return replCommand(
        sessionOptions(options, positional[1] ?? options.file)
      );
    }

    case 'cmd': {
      const line = positional.slice(1).join(' ');
      if (line === '') {
        console.error(
          color(
            'red',
            'Error: pcl cmd needs a command, e.g. pcl cmd "/persona status"'
          )
        );
        return 2;
      }
      const { commandCommand } = await import('./commands/session.js');
      return commandCommand(line, sessionOptions(options, options.file));
    }

    case 'init': {
      const buildOptions: any = {};
      if (options.config) buildOptions.config = options.config;
      if (options.verbose) buildOptions.verbose = options.verbose;
      if (options.force) buildOptions.force = options.force;

      // Additional options from positional args
      if (positional[1]) buildOptions.name = positional[1];

      const { initCommand: projectInitCommand } =
        await import('./commands/init.js');
      await projectInitCommand(buildOptions);
      return 0;
    }

    case 'build': {
      const buildOptions: any = {};
      if (options.config) buildOptions.config = options.config;
      if (options.watch) buildOptions.watch = options.watch;
      if (options.verbose) buildOptions.verbose = options.verbose;
      if (options.target) buildOptions.target = options.target;

      const { buildCommand: projectBuildCommand } =
        await import('./commands/build.js');
      await projectBuildCommand(buildOptions);
      return 0;
    }

    case 'install': {
      const installOptions: any = {};
      if (options.config) installOptions.config = options.config;
      if (options.save) installOptions.save = options.save;
      if (options.saveDev) installOptions.saveDev = options.saveDev;
      if (options.production) installOptions.production = options.production;
      if (options.verbose) installOptions.verbose = options.verbose;

      // Collect packages to install (everything after 'install')
      const packages = positional.slice(1);

      const { installCommand: projectInstallCommand } =
        await import('./commands/install.js');
      await projectInstallCommand(packages, installOptions);
      return 0;
    }

    case 'registry': {
      const {
        createCommand,
        searchCommand,
        listCommand,
        infoCommand,
        publishCommand,
        deleteCommand,
        initCommand,
        exportCommand: registryExportCommand,
        importCommand: registryImportCommand,
      } = await import('./commands/registry/index.js');
      const subcommand = positional[1];
      const registryArg = positional[2];

      // Build registry options from CLI args
      const registryOptions: any = {};
      if (options.backend) registryOptions.backend = options.backend;
      if (options.publish) registryOptions.publish = options.publish;
      if (options.force) registryOptions.force = options.force;
      if (options.purge) registryOptions.purge = options.purge;
      if (options.dryRun) registryOptions.dryRun = options.dryRun;
      if (options.format) registryOptions.format = options.format;
      if (options.db) registryOptions.db = options.db;
      if (options.host) registryOptions.host = options.host;
      if (options.port) registryOptions.port = options.port;
      if (options.database) registryOptions.database = options.database;
      if (options.user) registryOptions.user = options.user;
      if (options.password) registryOptions.password = options.password;

      switch (subcommand) {
        case 'init':
          if (!options.backend) {
            console.error(color('red', 'Error: --backend option required'));
            return 1;
          }
          await initCommand({ ...registryOptions, backend: options.backend });
          return 0;

        case 'create':
          if (!registryArg) {
            console.error(color('red', 'Error: No file specified'));
            return 1;
          }
          await createCommand(resolve(registryArg), registryOptions);
          return 0;

        case 'search':
          await searchCommand(registryArg || '', registryOptions);
          return 0;

        case 'list':
          await listCommand(registryOptions);
          return 0;

        case 'info':
          if (!registryArg) {
            console.error(
              color('red', 'Error: No artifact ID or slug specified')
            );
            return 1;
          }
          await infoCommand(registryArg, registryOptions);
          return 0;

        case 'publish':
          if (!registryArg) {
            console.error(
              color('red', 'Error: No artifact ID or slug specified')
            );
            return 1;
          }
          await publishCommand(registryArg, registryOptions);
          return 0;

        case 'delete':
          if (!registryArg) {
            console.error(
              color('red', 'Error: No artifact ID or slug specified')
            );
            return 1;
          }
          await deleteCommand(registryArg, registryOptions);
          return 0;

        case 'export':
          if (!registryArg) {
            console.error(color('red', 'Error: No output file specified'));
            return 1;
          }
          registryOptions.output = registryArg;
          if (options.compress !== undefined)
            registryOptions.compress = options.compress;
          if (options.pretty !== undefined)
            registryOptions.pretty = options.pretty;
          if (options.includeVersions !== undefined)
            registryOptions.includeVersions = options.includeVersions;
          if (options.includeDeleted !== undefined)
            registryOptions.includeDeleted = options.includeDeleted;
          if (options.registry) registryOptions.registry = options.registry;
          await registryExportCommand.handler(registryOptions as any);
          return 0;

        case 'import':
          if (!registryArg) {
            console.error(color('red', 'Error: No input file specified'));
            return 1;
          }
          registryOptions.input = registryArg;
          if (options.merge !== undefined)
            registryOptions.merge = options.merge;
          if (options.skipDuplicates !== undefined)
            registryOptions.skipDuplicates = options.skipDuplicates;
          if (options.compressed !== undefined)
            registryOptions.compressed = options.compressed;
          if (options.registry) registryOptions.registry = options.registry;
          await registryImportCommand.handler(registryOptions as any);
          return 0;

        default:
          console.error(
            color(
              'red',
              `Error: Unknown registry subcommand: ${subcommand || '(none)'}`
            )
          );
          console.log(
            'Available registry commands: init, create, search, list, info, publish, delete, export, import'
          );
          return 1;
      }
    }

    case 'skill': {
      const {
        importCommand: skillImportCommand,
        exportCommand: skillExportCommand,
        validateCommand: skillValidateCommand,
        listCommand: skillListCommand,
        infoCommand: skillInfoCommand,
      } = await import('./commands/skills.js');
      const subcommand = positional[1];
      const skillArg = positional[2];

      // Build skill options from CLI args
      const skillOptions: any = {};
      if (options.output) skillOptions.output = options.output;
      if (options.format) skillOptions.format = options.format;
      if (options.spec) skillOptions.spec = options.spec;
      if (options.recursive) skillOptions.recursive = options.recursive;
      if (options.verbose) skillOptions.verbose = options.verbose;
      if (options.force) skillOptions.force = options.force;

      switch (subcommand) {
        case 'import':
          if (!skillArg) {
            console.error(color('red', 'Error: No source specified'));
            return 1;
          }
          await skillImportCommand(skillArg, skillOptions);
          return 0;

        case 'export':
          if (!skillArg) {
            console.error(color('red', 'Error: No source specified'));
            return 1;
          }
          await skillExportCommand(skillArg, skillOptions);
          return 0;

        case 'validate':
          if (!skillArg) {
            console.error(color('red', 'Error: No source specified'));
            return 1;
          }
          await skillValidateCommand(skillArg, skillOptions);
          return 0;

        case 'list':
          await skillListCommand(skillOptions);
          return 0;

        case 'info':
          if (!skillArg) {
            console.error(
              color('red', 'Error: No skill name or path specified')
            );
            return 1;
          }
          await skillInfoCommand(skillArg, skillOptions);
          return 0;

        case 'wizard': {
          const { skillWizardCommand } =
            await import('./commands/skills/wizard.js');
          await skillWizardCommand();
          return 0;
        }

        case 'lint': {
          if (!skillArg) {
            console.error(color('red', 'Error: No skill file specified'));
            return 1;
          }
          if (options.strict) skillOptions.strict = options.strict;
          const { skillLintCommand } =
            await import('./commands/skills/lint.js');
          await skillLintCommand(skillArg, skillOptions);
          return 0;
        }

        default:
          console.error(
            color(
              'red',
              `Error: Unknown skill subcommand: ${subcommand || '(none)'}`
            )
          );
          console.log(
            'Available skill commands: import, export, validate, list, info, wizard, lint'
          );
          return 1;
      }
    }

    case 'completion': {
      const completionOptions: any = {};
      if (options.shell) completionOptions.shell = options.shell;
      if (options.verbose) completionOptions.verbose = options.verbose;

      const { completionCommand } = await import('./commands/completion.js');
      await completionCommand(completionOptions);
      return 0;
    }

    case 'keygen': {
      const { keygenCommand } = await import('./commands/sign.js');
      return keygenCommand(file ?? 'pcl-signing', { json: options.json });
    }

    case 'sign': {
      const { signCommand, SIGN_EXIT } = await import('./commands/sign.js');
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return SIGN_EXIT.USAGE;
      }
      if (!options.signer) {
        console.error(
          color(
            'red',
            'Error: --signer is required: it is the label a verifier matches against a trusted key'
          )
        );
        return SIGN_EXIT.USAGE;
      }
      return signCommand(resolve(file), {
        keys: signingKeys(options),
        signer: options.signer,
        ...(options.out ? { out: options.out } : {}),
        json: options.json,
      });
    }

    case 'verify': {
      const { verifyCommand, SIGN_EXIT } = await import('./commands/sign.js');
      if (!file) {
        console.error(color('red', 'Error: No file specified'));
        return SIGN_EXIT.USAGE;
      }
      if (!options.signer) {
        console.error(color('red', 'Error: --signer is required'));
        return SIGN_EXIT.USAGE;
      }
      return verifyCommand(resolve(file), {
        keys: signingKeys(options),
        signer: options.signer,
        ...(options.signature ? { signature: options.signature } : {}),
        ...(options.requireHybrid ? { requireHybrid: true } : {}),
        json: options.json,
      });
    }

    case 'version':
      console.log(`PCL ${VERSION}`);
      return 0;

    case 'help':
    case '--help':
      console.log(BANNER);
      console.log(HELP);
      return 0;

    default:
      if (!command) {
        console.log(BANNER);
        console.log(HELP);
        return 0;
      }
      // `pcl /persona status`, `pcl +Auditor --file team.pcl`: a line that
      // starts like a command is one (ADR-007 D2 names this surface
      // `pcl <command>`, and an operator types the command, not a wrapper).
      if (/^[/@+-]/.test(command) && !command.startsWith('--')) {
        const { commandCommand } = await import('./commands/session.js');
        return commandCommand(
          positional.join(' '),
          sessionOptions(options, options.file)
        );
      }
      console.error(color('red', `Error: Unknown command: ${command}`));
      console.log(HELP);
      return 1;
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
} {
  return {
    ...(file ? { file } : {}),
    ...(options.verifiers ? { verifiers: options.verifiers } : {}),
    ...(options.tiers ? { tiers: options.tiers } : {}),
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.json ? { json: options.json } : {}),
    ...(options.quiet ? { quiet: options.quiet } : {}),
    ...(options.watch ? { watch: options.watch } : {}),
  };
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(color('red', `Fatal error: ${error.message}`));
    process.exit(1);
  });
