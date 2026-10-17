/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl repl` and `pcl <command>` (ADR-007 D2, ROADMAP 7.12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two surfaces, one executor. Both do exactly three things — parse a line,
 * hand it to `Runtime.execute`, print the result — so neither can acquire
 * behaviour of its own, which is the property ADR-007 D2 asks of them.
 *
 * Everything else about a session lives in the runtime and the command
 * language: this module holds no state, makes no decision, and knows nothing
 * about any family.
 *
 * @module @pcl/cli/commands/session
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseCommand } from '../../commands';
import { parseFile } from '../../loader';
import { analyze } from '../../semantic';
import { createRuntime, type Runtime } from '../../runtime';
import { color } from '../utils/colors';
import { openProjectCapabilities } from '../utils/project-capabilities';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import {
  createSdkProvider,
  loadVerifierConfig,
  parseTierModels,
  PROVIDER_API_KEY_ENV,
  selectProvider,
} from './run';

export const SESSION_EXIT = {
  OK: 0,
  /** The command was refused: a failed command is a failed run. */
  FAILED: 1,
  USAGE: 2,
} as const;

export interface SessionOptions {
  /** Program to load before the first command. */
  readonly file?: string;
  /** JSON verifier configuration, as `pcl run` takes it. */
  readonly verifiers?: string;
  /** `tier=model` mappings, repeatable, as `pcl run` takes them. */
  readonly tiers?: readonly string[];
  /** Provider to attach, for the commands that invoke a model. */
  readonly provider?: string;
  readonly model?: string;
  readonly json?: boolean;
  readonly quiet?: boolean;
  /**
   * Hot-reload the loaded program on every save (`pcl repl --watch`).
   *
   * Only meaningful with a file, and only in the REPL: a one-shot command has
   * nothing to reload into.
   */
  readonly watch?: boolean;
}

/**
 * Builds the runtime both surfaces drive.
 *
 * A provider is attached only when one is configured: most commands never
 * reach a model, and refusing to start a REPL because no API key is set would
 * make the whole command language unavailable for want of something it mostly
 * does not need. The commands that do need one fail with the provider's own
 * message.
 */
async function openSession(
  options: SessionOptions
): Promise<{ runtime: Runtime; projectDir: string } | { error: string }> {
  const cwd = process.cwd();
  // Where the session's implementations come from, and therefore where a line
  // typed at the prompt is checked from: one directory for both, or a line
  // could pass `pcl check` against one project and run against another.
  const projectDir =
    options.file === undefined ? cwd : dirname(resolve(cwd, options.file));

  let verifiers;
  if (options.verifiers !== undefined) {
    try {
      verifiers = loadVerifierConfig(resolve(cwd, options.verifiers));
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  let tierModels;
  if (options.tiers && options.tiers.length > 0) {
    try {
      tierModels = parseTierModels(options.tiers);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  // The project's capability implementations (ADR-026 D4). No program is known
  // yet — a session's file is loaded after the runtime exists, and may be
  // swapped — so the implementation folder itself is what is loaded: every
  // top-level file in it is an implementation by its own placement.
  const opened = await openProjectCapabilities({
    from: projectDir,
    log: (line) => console.error(color('gray', line)),
  });
  if ('error' in opened) return { error: opened.error };

  const runtime = createRuntime({
    ...(verifiers ? { verifiers } : {}),
    ...(tierModels ? { tierModels } : {}),
    ...(opened.capabilities.size > 0
      ? { capabilities: opened.capabilities }
      : {}),
  });

  const provider = await attachProvider(runtime, options);
  if (provider !== null) return { error: provider };

  if (options.file !== undefined) {
    const loaded = loadProgram(runtime, resolve(cwd, options.file));
    if (loaded !== null) return { error: loaded };
  }

  return { runtime, projectDir };
}

/** Attaches a provider when one is configured. Returns an error message, or null. */
async function attachProvider(
  runtime: Runtime,
  options: SessionOptions
): Promise<string | null> {
  const explicit = options.provider !== undefined;
  let name: 'anthropic' | 'openai';
  try {
    name = selectProvider(options.provider, process.env);
  } catch (error) {
    // Without a key, a session still starts: it simply cannot invoke a model.
    // Asked for one explicitly, the refusal is the caller's to see.
    return explicit
      ? error instanceof Error
        ? error.message
        : String(error)
      : null;
  }

  const apiKey = process.env[PROVIDER_API_KEY_ENV[name]]?.trim();
  if (!apiKey) return null;

  runtime.setDefaultProvider(
    createSdkProvider(name, {
      apiKey,
      ...(options.model ? { model: options.model } : {}),
    })
  );
  return null;
}

/** Parses, checks and loads a program. Returns an error message, or null. */
function loadProgram(runtime: Runtime, path: string): string | null {
  if (!existsSync(path)) return `File not found: ${path}`;

  const parsed = parseFile(readFileSync(path, 'utf8'), path);
  if (!parsed.ok) return parsed.error[0]?.message ?? 'The file does not parse';
  if (parsed.value.errors.length > 0) {
    return parsed.value.errors[0].message;
  }

  const implementations = implementationsFrom(dirname(path));
  if (!implementations.ok) return implementations.error;
  const analysis = analyze(parsed.value.program, {
    source: path,
    capabilityImplementations: implementations.resolver,
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) return errors[0].message;

  try {
    runtime.load(parsed.value.program);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
}

/** True when a line is a command rather than PCL source. */
export function isCommandLine(line: string): boolean {
  return /^[/@+-]/.test(line.trim());
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              pcl <command>
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Runs one command and exits. A refused command exits non-zero, so a script
 * can branch on it instead of grepping the output.
 */
export async function commandCommand(
  line: string,
  options: SessionOptions = {}
): Promise<number> {
  const parsed = parseCommand(line);
  if (!parsed.ok) {
    for (const error of parsed.error) {
      console.error(color('red', error.message));
    }
    return SESSION_EXIT.USAGE;
  }

  const session = await openSession(options);
  if ('error' in session) {
    console.error(color('red', session.error));
    return SESSION_EXIT.USAGE;
  }

  const result = await session.runtime.execute(parsed.value);

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    print(result, options.quiet ?? false);
  }

  return result.ok ? SESSION_EXIT.OK : SESSION_EXIT.FAILED;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              pcl repl
// ═══════════════════════════════════════════════════════════════════════════════

const REPL_HELP = `
  .help         Show this help
  .exit, .q     Leave
  .clear        Clear the screen
  .history      Lines typed in this session
  .load <file>  Load a PCL program into the session

A line starting with /, @, + or - is a command; write "/persona help" for the
list. Anything else is PCL source, parsed and loaded into the session.
`;

/**
 * The interactive surface. Everything it does with a command is
 * `Runtime.execute`; everything it does with PCL source is parse, check and
 * load — the same two operations `pcl check` performs, in the same order.
 */
export async function replCommand(
  options: SessionOptions = {}
): Promise<number> {
  const session = await openSession(options);
  if ('error' in session) {
    console.error(color('red', session.error));
    return SESSION_EXIT.USAGE;
  }
  const runtime = session.runtime;

  if (!options.quiet) {
    console.log(
      color(
        'dim',
        `PCL session. ${runtime.getAllPersonas().length} persona(s) loaded. ".help" for help, ".exit" to leave.`
      )
    );
  }

  // ROADMAP 8.4. The path comes from `--file`, i.e. from the operator's own
  // argument list — never from a command, which would make a session able to
  // watch an arbitrary file.
  let reloader: { stop(): void } | null = null;
  if (options.watch && options.file !== undefined) {
    const { createHotReloader } = await import('../../loader/hot-reload.js');
    reloader = createHotReloader({
      runtime,
      file: resolve(process.cwd(), options.file),
      onSwap: (swap) => {
        console.log(
          color(
            'green',
            `± ${swap.persona} reloaded` +
              (swap.changed.length > 0 ? `: ${swap.changed.join(', ')}` : '') +
              (swap.overridden.length > 0
                ? `; the file overrode ${swap.overridden.join(', ')}`
                : '') +
              (swap.preserved.length > 0
                ? `; kept ${swap.preserved.join(', ')}`
                : '') +
              `; ${swap.messagesKept} message(s) kept`
          )
        );
      },
      onRefused: (reason) => {
        // The old persona is still in place, and saying so is the point: a
        // refused reload that looked like a reload would leave an operator
        // debugging the wrong version of their file.
        console.log(
          color('red', `✗ not reloaded (${reason.stage}): ${reason.message}`)
        );
      },
    });
    if (!options.quiet) {
      console.log(
        color('dim', `Watching ${options.file}; a save reloads what changed.`)
      );
    }
  }

  const readline = await import('node:readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: color('cyan', 'pcl> '),
  });

  const history: string[] = [];

  // Iterated rather than driven by an event handler: `rl.on('line')` returns
  // before an asynchronous command finishes, so a piped session closed while
  // its commands were still running and printed nothing. `for await` waits.
  for await (const raw of rl) {
    const line = raw.trim();
    if (line === '') {
      rl.prompt();
      continue;
    }
    history.push(line);

    if (line === '.exit' || line === '.quit' || line === '.q') break;

    try {
      await handle(runtime, line, history, session.projectDir);
    } catch (error) {
      console.log(
        color(
          'red',
          `✗ ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
    rl.prompt();
  }

  rl.close();
  reloader?.stop();
  if (!options.quiet) console.log(color('dim', 'Goodbye.'));
  return SESSION_EXIT.OK;
}

/** One line of a session: a meta command, a command, or PCL source. */
async function handle(
  runtime: Runtime,
  line: string,
  history: readonly string[],
  projectDir: string
): Promise<void> {
  if (line === '.help' || line === '.h') {
    console.log(REPL_HELP);
    return;
  }
  if (line === '.clear') {
    console.clear();
    return;
  }
  if (line === '.history') {
    history.forEach((entry, index) =>
      console.log(color('dim', `${index + 1}: ${entry}`))
    );
    return;
  }
  if (line.startsWith('.load ')) {
    const error = loadProgram(
      runtime,
      resolve(process.cwd(), line.slice('.load '.length).trim())
    );
    console.log(
      error === null ? color('green', '✓ loaded') : color('red', `✗ ${error}`)
    );
    return;
  }
  if (line.startsWith('.')) {
    console.log(color('red', `Unknown REPL command: ${line}`));
    return;
  }

  if (isCommandLine(line)) {
    const parsed = parseCommand(line);
    if (!parsed.ok) {
      for (const error of parsed.error)
        console.log(color('red', error.message));
      return;
    }
    print(await runtime.execute(parsed.value), false);
    return;
  }

  // PCL source: checked before it is loaded, exactly as a file is.
  const error = loadSource(runtime, line, projectDir);
  console.log(
    error === null ? color('green', '✓ loaded') : color('red', `✗ ${error}`)
  );
}

function loadSource(
  runtime: Runtime,
  source: string,
  projectDir: string
): string | null {
  const parsed = parseFile(source, 'repl.pcl');
  if (!parsed.ok) return parsed.error[0]?.message ?? 'does not parse';
  if (parsed.value.errors.length > 0) return parsed.value.errors[0].message;

  // A line typed at the prompt belongs to the project the session was opened
  // in, which is where its implementations were loaded from.
  const implementations = implementationsFrom(projectDir);
  if (!implementations.ok) return implementations.error;
  const analysis = analyze(parsed.value.program, {
    source: 'repl.pcl',
    capabilityImplementations: implementations.resolver,
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) return errors[0].message;

  try {
    runtime.load(parsed.value.program);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
}

/**
 * Prints a result, marked by what it did: `±` changed something, `=` changed
 * nothing, `✗` was refused. A command that changed nothing must not look like
 * one that did.
 */
function print(
  result: {
    ok: boolean;
    changed: boolean;
    summary: string;
    suggestion?: string;
  },
  quiet: boolean
): void {
  if (quiet && result.ok) return;

  const mark = result.ok ? (result.changed ? '±' : '=') : '✗';
  const tint = result.ok ? (result.changed ? 'green' : 'dim') : 'red';

  console.log(`${color(tint, mark)} ${result.summary}`);
  if (result.suggestion) {
    console.log(color('dim', `  ${result.suggestion}`));
  }
}
