/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl serve
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The launchers ADR-033 decided: `src/mcp` and `src/http` were written and
 * tested, and nothing started them.
 *
 * - `pcl serve mcp <file>` compiles a PCL file exactly as `pcl run` does and
 *   serves its personas, teams and workflows to an MCP client over stdio.
 *   stdout is the protocol channel: everything meant for a human — diagnostics,
 *   warnings, failures — goes to stderr, and `console.log` is redirected there
 *   for the life of the server, so a stray log line elsewhere cannot corrupt a
 *   frame. The server stops when the client closes stdin, or on SIGINT/SIGTERM.
 * - `pcl serve http` starts the registry server (`src/http`) on 127.0.0.1 by
 *   default, with the ADR-014 posture and the preflight that refuses an unsafe
 *   configuration before listening.
 *
 * Secrets come from the environment only: provider keys
 * (ANTHROPIC_API_KEY, OPENAI_API_KEY), JWT_SECRET, the operator account.
 *
 * Exit codes: 0 stopped cleanly, 1 failed (does not compile, cannot listen),
 * 2 usage or configuration error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadProgramFile } from '../../loader/program-loader';
import { createRuntime } from '../../runtime';
import { VerifierRegistry } from '../../runtime/gates';
import { color } from '../utils/colors';
import { reportLoadedDiagnostics } from '../utils/diagnostics';
import { openProjectCapabilities } from '../utils/project-capabilities';
import {
  createSdkProvider,
  loadVerifierConfig,
  parseTierModels,
  PROVIDER_API_KEY_ENV,
  selectProvider,
} from './run';

export const SERVE_EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
} as const;

export interface ServeMcpOptions {
  /** `anthropic` or `openai`; detected from the environment when absent. */
  readonly provider?: string;
  /** Default model of the provider. */
  readonly model?: string;
  /** Tier mappings, e.g. `fast=claude-haiku-4-5`. */
  readonly tiers?: readonly string[];
  /** Verifier configuration file (JSON) for `gate(...)` steps. */
  readonly verifiers?: string;
  /** Directory handed to verifiers; defaults to the PCL file's directory. */
  readonly workspace?: string;
  /** Fail on compiler warnings. */
  readonly strict?: boolean;
}

export interface ServeMcpDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
  /** Where human-readable lines go. Never stdout. Defaults to stderr. */
  readonly stderr?: (line: string) => void;
  /** Stops the server when aborted. By default SIGINT and SIGTERM do. */
  readonly signal?: AbortSignal;
  /** Replaces the SDK provider, for tests. */
  readonly createProvider?: typeof createSdkProvider;
  /** Reported as `serverInfo.version`; the CLI passes the package version. */
  readonly version?: string;
}

/**
 * `pcl serve mcp <file>`
 */
export async function serveMcpCommand(
  file: string,
  options: ServeMcpOptions = {},
  deps: ServeMcpDependencies = {}
): Promise<number> {
  const err =
    deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();

  // Compile ───────────────────────────────────────────────────────────────────
  const path = resolve(cwd, file);
  if (!existsSync(path)) {
    err(color('red', `Error: File not found: ${file}`));
    return SERVE_EXIT.USAGE;
  }
  const source = readFileSync(path, 'utf-8');

  // `reportDiagnostics` prints with console.log; for this command that is the
  // protocol channel, so it is pointed at stderr for the whole command.
  const restoreConsole = redirectConsoleToStderr(err);
  try {
    // `pcl check`'s loader: imports resolved and checked, each file
    // reported against itself (ADR-037 D8).
    const loaded = loadProgramFile(path, source, { display: file });
    const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
    const warnings = loaded.files.flatMap((loadedFile) => loadedFile.warnings);
    if (errors.length > 0 || warnings.length > 0) {
      reportLoadedDiagnostics(loaded.files);
    }
    if (!loaded.ok || (options.strict && warnings.length > 0)) {
      return SERVE_EXIT.FAILED;
    }

    // Configuration ─────────────────────────────────────────────────────────
    let verifiers: VerifierRegistry;
    let tierModels;
    try {
      verifiers = options.verifiers
        ? loadVerifierConfig(resolve(cwd, options.verifiers))
        : new VerifierRegistry();
      tierModels = parseTierModels(options.tiers ?? []);
    } catch (error) {
      err(color('red', `Error: ${message(error)}`));
      return SERVE_EXIT.USAGE;
    }

    // A provider is optional, as for `pcl repl`: listing and describing need
    // none. Without one, the tools that would invoke a model are not offered
    // at all — the runtime would otherwise answer with a placeholder a model
    // reads as the persona's reply. Asked for one by name, its absence is an
    // error.
    let provider;
    try {
      const name = selectProvider(options.provider, env);
      provider = (deps.createProvider ?? createSdkProvider)(name, {
        apiKey: env[PROVIDER_API_KEY_ENV[name]]!.trim(),
        ...(options.model ? { model: options.model } : {}),
      });
    } catch (error) {
      if (options.provider !== undefined) {
        err(color('red', `Error: ${message(error)}`));
        return SERVE_EXIT.USAGE;
      }
      err(
        color(
          'yellow',
          'No provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY to offer persona_execute, team_execute and workflow_run. Serving discovery only.'
        )
      );
    }

    const opened = await openProjectCapabilities({
      from: dirname(path),
      program: loaded.program,
      log: err,
    });
    if ('error' in opened) {
      err(color('red', 'Error: capability implementations'));
      for (const line of opened.error.split('\n')) err(`  ${line}`);
      return SERVE_EXIT.USAGE;
    }

    const runtime = createRuntime({
      verifiers,
      tierModels,
      ...(opened.capabilities.size > 0
        ? { capabilities: opened.capabilities }
        : {}),
      // The project's resolvers (ADR-015 A17); the shipped ones the runtime
      // registers itself, and a collision is refused at createRuntime.
      ...(opened.resolvers.ids().length > 0
        ? { projectResolvers: opened.resolvers }
        : {}),
    });
    if (provider) runtime.setDefaultProvider(provider);
    runtime.load(loaded.program);

    // Serve ─────────────────────────────────────────────────────────────────
    const [{ PclServer }, { StdioTransport }] = await Promise.all([
      import('../../mcp/server/pcl-server.js'),
      import('../../mcp/transports/stdio.js'),
    ]);
    const server = new PclServer({
      name: 'pcl',
      version: deps.version ?? 'unknown',
      runtime,
      execution: provider !== undefined,
      workspace: options.workspace
        ? resolve(cwd, options.workspace)
        : dirname(path),
      log: err,
    });

    const stopped = new Promise<void>((resolveStopped) =>
      server.onStop(resolveStopped)
    );
    await server.start(
      new StdioTransport({
        ...(deps.input ? { input: deps.input } : {}),
        ...(deps.output ? { output: deps.output } : {}),
      })
    );
    err(
      color(
        'gray',
        `pcl serve mcp: serving ${file} over stdio (${runtime.getAllPersonas().length} persona(s), ${runtime.getAllTeams().length} team(s), ${runtime.getWorkflowNames().length} workflow(s))`
      )
    );

    const stopOnSignal = () => void server.stop();
    if (deps.signal) {
      if (deps.signal.aborted) void server.stop();
      else deps.signal.addEventListener('abort', stopOnSignal, { once: true });
    } else {
      process.once('SIGINT', stopOnSignal);
      process.once('SIGTERM', stopOnSignal);
    }

    try {
      await stopped;
    } finally {
      if (deps.signal) deps.signal.removeEventListener('abort', stopOnSignal);
      else {
        process.off('SIGINT', stopOnSignal);
        process.off('SIGTERM', stopOnSignal);
      }
    }
    return SERVE_EXIT.OK;
  } finally {
    restoreConsole();
  }
}

export interface ServeHttpCommandOptions {
  /** Raw `--port` value: validated here, not parsed loosely upstream. */
  readonly port?: string;
  readonly host?: string;
}

/**
 * `pcl serve http`
 */
export async function serveHttpCommand(
  options: ServeHttpCommandOptions = {},
  deps: { readonly signal?: AbortSignal } = {}
): Promise<number> {
  let port: number | undefined;
  if (options.port !== undefined) {
    port = Number(options.port);
    if (
      !/^\d+$/.test(options.port) ||
      !Number.isInteger(port) ||
      port > 65535
    ) {
      console.error(
        color(
          'red',
          `Error: --port must be a whole number from 0 to 65535 (got ${options.port})`
        )
      );
      return SERVE_EXIT.USAGE;
    }
  }
  if (options.host !== undefined && options.host.trim() === '') {
    console.error(color('red', 'Error: --host must name an address'));
    return SERVE_EXIT.USAGE;
  }

  const { serveHttp } = await import('../../http/server.js');
  return serveHttp({
    ...(port !== undefined ? { port } : {}),
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
}

/**
 * Point every `console` writer at the command's stderr sink, and return the
 * function that restores them.
 *
 * `log`, `info` and `debug` would otherwise write to stdout — the protocol
 * channel. `warn` and `error` already reach stderr, and are routed through the
 * same sink so that everything human-readable has one destination.
 */
function redirectConsoleToStderr(err: (line: string) => void): () => void {
  const saved = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };
  const toStderr = (...args: unknown[]) =>
    err(
      args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' ')
    );
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  console.warn = toStderr;
  console.error = toStderr;
  return () => {
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
    console.warn = saved.warn;
    console.error = saved.error;
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
