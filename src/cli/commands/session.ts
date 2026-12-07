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
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import { parseCommand } from '../../commands';
import { formatOf, SOURCE_EXTENSIONS } from '../../loader';
import {
  loadProgramFile,
  type LoadedProgram,
} from '../../loader/program-loader';
import { createRuntime, type Runtime } from '../../runtime';
import type { AIProvider } from '../../runtime/providers';
import { openCliAudit, recordApproverDeclaration } from '../utils/cli-audit';
import { color } from '../utils/colors';
import {
  loadDeclaredCapabilities,
  openProjectCapabilities,
} from '../utils/project-capabilities';
import type { CapabilityHandler } from '../../runtime/capabilities';
import { openSessionStores } from '../utils/session-stores';
import {
  APPROVAL_SALT_ENV,
  terminalApprover,
} from '../utils/terminal-approver';
import {
  askOnTerminal,
  createSdkProvider,
  loadVerifierConfig,
  parseTierModels,
  PROVIDER_API_KEY_ENV,
  selectProvider,
  type ProviderName,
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
  /**
   * The roles the operator holds for this session (`--approver-role`,
   * ADR-031 D30): self-attested, declared before anything runs.
   */
  readonly approverRoles?: readonly string[];
  /** Directory of the sealed audit log the session writes (`--audit`, ADR-029). */
  readonly audit?: string;
  /**
   * The host's opt-in to `agent(P)` deciders (ADR-038 G10), as `pcl run
   * --allow-agent-approval` is: a file naming one is refused at load without
   * it.
   */
  readonly allowAgentApproval?: boolean;
}

/** What a session reads from its host — injectable, as `pcl run`'s are. */
export interface SessionDependencies {
  readonly env?: NodeJS.ProcessEnv;
  /** Whether a human sits at this terminal; by default stdin and stdout are TTYs. */
  readonly interactive?: boolean;
  /** Asks one approval question on the terminal (D28). */
  readonly ask?: (question: string, signal: AbortSignal) => Promise<string>;
  readonly createProvider?: (
    name: ProviderName,
    config: { readonly apiKey: string; readonly model?: string }
  ) => AIProvider;
  /**
   * The REPL's own input stream and output stream; by default
   * `process.stdin` and `process.stdout`. Injectable so a test can drive the
   * REPL's blocking prompt without a real terminal.
   */
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
}

interface OpenedSession {
  readonly runtime: Runtime;
  readonly projectDir: string;
  /**
   * The handler map the runtime reads, live: a file loaded later may declare
   * an interface's `fn` or an override, implemented in
   * `capabilities/<Owner>/` (ADR-040), loaded here before the file is.
   */
  readonly capabilities: Map<string, CapabilityHandler>;
  /** Why the session has no approver, said beside a refusal that needs one. */
  readonly noApprover: string | null;
}

/**
 * Builds the runtime both surfaces drive.
 *
 * A provider is attached only when one is configured: most commands never
 * reach a model, and refusing to start a REPL because no API key is set would
 * make the whole command language unavailable for want of something it mostly
 * does not need. The commands that do need one fail with the provider's own
 * message.
 *
 * The approver is the CLI's terminal one (ADR-031 D28), as `pcl run`'s is:
 * without a TTY or `PCL_AUDIT_SALT` there is none, and a program declaring an
 * approval is refused when it is loaded.
 */
async function openSession(
  options: SessionOptions,
  deps: SessionDependencies
): Promise<OpenedSession | { error: string }> {
  const cwd = process.cwd();
  const env = deps.env ?? process.env;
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
  const capabilities = new Map(opened.capabilities);

  // ADR-020 D7, D8: a session's files come later, so the stores are offered
  // and write nothing until a declaring persona acts.
  const stores = await openSessionStores({
    from: projectDir,
    declares: 'any',
    env,
  });
  if ('error' in stores) return { error: stores.error };

  const project = implementationsFrom(projectDir);
  if (!project.ok) return { error: project.error };
  const auditOpened =
    options.audit !== undefined ? openCliAudit(options.audit, cwd) : null;
  if (auditOpened !== null && 'error' in auditOpened) {
    return { error: auditOpened.error };
  }
  const audit = auditOpened?.audit;
  const approval = terminalApprover({
    interactive:
      deps.interactive ??
      (process.stdin.isTTY === true && process.stdout.isTTY === true),
    roles: options.approverRoles ?? [],
    salt: env[APPROVAL_SALT_ENV],
    user: userInfo().username,
    ask: deps.ask ?? askOnTerminal,
    print: (line) => console.error(line),
  });

  const runtime = createRuntime({
    ...stores,
    ...('approver' in approval ? { approvals: approval.approver } : {}),
    ...(project.approvalWithinMs != null
      ? { approvalWithinMs: project.approvalWithinMs }
      : {}),
    ...(options.allowAgentApproval === true
      ? { allowAgentApproval: true }
      : {}),
    ...(audit !== undefined ? { audit } : {}),
    ...(verifiers ? { verifiers } : {}),
    ...(tierModels ? { tierModels } : {}),
    // Always the session's own map, even empty: a file loaded later adds the
    // owner-keyed implementations it declares (ADR-040).
    capabilities,
    // The project's resolvers (ADR-015 A17); the shipped ones the runtime
    // registers itself, and a collision is refused at createRuntime.
    ...(opened.resolvers.ids().length > 0
      ? { projectResolvers: opened.resolvers }
      : {}),
  });

  const provider = await attachProvider(runtime, options, env, deps);
  if (provider !== null) return { error: provider };

  const noApprover = 'unavailable' in approval ? approval.unavailable : null;
  if (options.file !== undefined) {
    const loaded = await loadProgram(
      runtime,
      resolve(cwd, options.file),
      noApprover,
      capabilities
    );
    if (loaded !== null) return { error: loaded };
  }

  // Before the first decision (ADR-031 D30): who answers this session's
  // approvals, under which self-attested roles.
  if (audit !== undefined && 'pseudonym' in approval) {
    try {
      recordApproverDeclaration(audit, approval);
    } catch (error) {
      return {
        error: `the audit log could not record who answers this session's approvals, so the session does not start: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  return { runtime, projectDir, noApprover, capabilities };
}

/** Attaches a provider when one is configured. Returns an error message, or null. */
async function attachProvider(
  runtime: Runtime,
  options: SessionOptions,
  env: NodeJS.ProcessEnv,
  deps: SessionDependencies
): Promise<string | null> {
  const explicit = options.provider !== undefined;
  let name: ProviderName;
  try {
    name = selectProvider(options.provider, env);
  } catch (error) {
    // Without a key, a session still starts: it simply cannot invoke a model.
    // Asked for one explicitly, the refusal is the caller's to see.
    return explicit
      ? error instanceof Error
        ? error.message
        : String(error)
      : null;
  }

  const apiKey = env[PROVIDER_API_KEY_ENV[name]]?.trim();
  if (!apiKey) return null;

  runtime.setDefaultProvider(
    (deps.createProvider ?? createSdkProvider)(name, {
      apiKey,
      ...(options.model ? { model: options.model } : {}),
    })
  );
  return null;
}

/** The reason a load was refused, with why there is no approver when it needed one. */
function explainRefusal(message: string, noApprover: string | null): string {
  return noApprover !== null && message.includes('no approver')
    ? `${message}\nnote: no approver in this session — ${noApprover}`
    : message;
}

/** Parses, checks and loads a program. Returns an error message, or null. */
async function loadProgram(
  runtime: Runtime,
  path: string,
  noApprover: string | null,
  capabilities: Map<string, CapabilityHandler>
): Promise<string | null> {
  if (!existsSync(path)) return `File not found: ${path}`;

  // A path whose extension PCL does not read is refused before anything is
  // opened, as it always was.
  if (formatOf(path) === null) {
    return `"${path}" is not a persona source.\nPCL reads ${SOURCE_EXTENSIONS.join(', ')}`;
  }

  // `pcl check`'s loader: imports resolved and checked (ADR-037 D8).
  const loaded = loadProgramFile(path, readFileSync(path, 'utf8'));
  const first = firstError(loaded);
  if (first !== null) return first;

  const implementations = await loadDeclaredCapabilities({
    from: dirname(path),
    program: loaded.program,
    into: capabilities,
    log: (line) => console.error(color('gray', line)),
  });
  if (implementations !== null) return implementations;

  try {
    runtime.load(loaded.program);
  } catch (error) {
    return explainRefusal(
      error instanceof Error ? error.message : String(error),
      noApprover
    );
  }
  return null;
}

/** The first error of a loaded program, named by its file when not the entry. */
function firstError(loaded: LoadedProgram): string | null {
  for (const loadedFile of loaded.files) {
    const error = loadedFile.errors[0];
    if (!error) continue;
    return loadedFile === loaded.entry
      ? error.message
      : `${loadedFile.display}: ${error.message}`;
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
  options: SessionOptions = {},
  deps: SessionDependencies = {}
): Promise<number> {
  const parsed = parseCommand(line);
  if (!parsed.ok) {
    for (const error of parsed.error) {
      console.error(color('red', error.message));
    }
    return SESSION_EXIT.USAGE;
  }

  const session = await openSession(options, deps);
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
 * What a refused hot reload prints (`pcl repl --watch`).
 *
 * The old persona is still in place, and saying so is the point: a refused
 * reload that looked like a reload would leave an operator debugging the wrong
 * version of their file. A sealed persona refuses every save by design
 * (ADR-016 A7), so that refusal also says how to get the edited file running.
 */
export function printRefusedReload(reason: {
  readonly stage: string;
  readonly message: string;
}): void {
  console.log(
    color('red', `✗ not reloaded (${reason.stage}): ${reason.message}`)
  );
  if (reason.message.includes('is locked')) {
    console.log(
      color(
        'yellow',
        '  The session keeps the sealed version. Leave it (.exit) and start a new one to load the edited file.'
      )
    );
  }
}

/**
 * Said once when a watch starts (ADR-016 D2): a sealed persona refuses every
 * reload, which is the lock working — an author should not discover it on
 * save.
 */
export function printLockedWatchWarning(runtime: Runtime): void {
  const locked = runtime
    .getAllPersonas()
    .filter((persona) => persona.getLock() !== null)
    .map((persona) => persona.getState().name);
  if (locked.length === 0) return;
  console.log(
    color(
      'yellow',
      `⚠ ${locked.join(', ')} ${locked.length > 1 ? 'are' : 'is'} locked: a locked persona is never re-declared, so every save of a file that declares ${locked.length > 1 ? 'them' : 'it'} is refused. Start a new session to load the edited file.`
    )
  );
}

/**
 * The interactive surface. Everything it does with a command is
 * `Runtime.execute`; everything it does with PCL source is parse, check and
 * load — the same two operations `pcl check` performs, in the same order.
 */
export async function replCommand(
  options: SessionOptions = {},
  deps: SessionDependencies = {}
): Promise<number> {
  // The approval question is asked on the session's own prompt once it
  // exists: a second reader on stdin would race it for the answer, and the
  // answer would also arrive as the next line typed at `pcl>`.
  let ask: (question: string, signal: AbortSignal) => Promise<string> =
    deps.ask ?? askOnTerminal;
  const session = await openSession(options, {
    ...deps,
    ask: (question, signal) => ask(question, signal),
  });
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
      onRefused: printRefusedReload,
    });
    if (!options.quiet) {
      console.log(
        color('dim', `Watching ${options.file}; a save reloads what changed.`)
      );
    }
    printLockedWatchWarning(runtime);
  }

  const readline = await import('node:readline');
  const rl = readline.createInterface({
    input: deps.stdin ?? process.stdin,
    output: deps.stdout ?? process.stdout,
    prompt: color('cyan', 'pcl> '),
  });
  // A pending `question` takes the next line instead of the iterator below.
  ask = (question, signal) =>
    new Promise<string>((resolveAnswer, reject) => {
      if (signal.aborted) {
        reject(new Error('the wait for a decision ended'));
        return;
      }
      rl.question(question, { signal }, resolveAnswer);
      signal.addEventListener(
        'abort',
        () => reject(new Error('the wait for a decision ended')),
        { once: true }
      );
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
      await handle(runtime, line, history, session);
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
  session: OpenedSession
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
    const error = await loadProgram(
      runtime,
      resolve(process.cwd(), line.slice('.load '.length).trim()),
      session.noApprover,
      session.capabilities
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
  const error = await loadSource(
    runtime,
    line,
    session.projectDir,
    session.noApprover,
    session.capabilities
  );
  console.log(
    error === null ? color('green', '✓ loaded') : color('red', `✗ ${error}`)
  );
}

async function loadSource(
  runtime: Runtime,
  source: string,
  projectDir: string,
  noApprover: string | null,
  capabilities: Map<string, CapabilityHandler>
): Promise<string | null> {
  // A line typed at the prompt belongs to the project the session was opened
  // in: its implementations are that project's, and an `import` it types
  // resolves from there (ADR-037).
  const loaded = loadProgramFile(join(projectDir, 'repl.pcl'), source, {
    display: 'repl.pcl',
  });
  const first = firstError(loaded);
  if (first !== null) return first;

  const implementations = await loadDeclaredCapabilities({
    from: projectDir,
    program: loaded.program,
    into: capabilities,
    log: (text) => console.error(color('gray', text)),
  });
  if (implementations !== null) return implementations;

  try {
    runtime.load(loaded.program);
  } catch (error) {
    return explainRefusal(
      error instanceof Error ? error.message : String(error),
      noApprover
    );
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
