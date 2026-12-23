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
 *   configuration before listening. With `--program <file>` it also mounts
 *   `POST /api/v1/execute` over that file (ADR-049), for the executor only,
 *   over the targets `--allow` lists, within the budgets and bounds given.
 *
 * Secrets come from the environment only: provider keys
 * (ANTHROPIC_API_KEY, OPENAI_API_KEY), JWT_SECRET, the operator, agent
 * operator and executor accounts, PCL_AUDIT_SALT, the TLS key's path.
 *
 * Exit codes: 0 stopped cleanly, 1 failed (does not compile, cannot listen),
 * 2 usage or configuration error.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ExecuteRouteConfig } from '../../http/routes/execute.js';
import type { IBackend } from '../../registry/interfaces.js';
import type { RegistryManager } from '../../registry/manager.js';
import type { BackendConfig } from '../config/registry.js';
import { loadProgramFile } from '../../loader/program-loader';
import { createRuntime } from '../../runtime';
import { VerifierRegistry } from '../../runtime/gates';
import { WorkflowConfigurationError } from '../../runtime/workflow/errors';
import { CostTrackerRegistry } from '../../runtime/providers/cost-tracker';
import { TaskScheduler } from '../../runtime/scheduler';

/** Provider calls in flight across all executions, without the flag. */
const DEFAULT_PROVIDER_CALLS = 16;
import { TokenBudget } from '../../runtime/token-budget';
import { userInfo } from 'node:os';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import { openCliAudit, recordApproverDeclaration } from '../utils/cli-audit';
import {
  elicitationApprover,
  type ElicitingServer,
} from '../../mcp/server/elicitation-approver';
import { openSignatureTrust } from '../utils/signature-trust';
import { APPROVAL_SALT_ENV } from '../utils/terminal-approver';
import { color } from '../utils/colors';
import { reportLoadedDiagnostics, strictWarnings } from '../utils/diagnostics';
import { openProjectCapabilities } from '../utils/project-capabilities';
import {
  buildVerifierRegistry,
  createSdkProvider,
  parseNamedProviders,
  parseTierModels,
  providerSettings,
  selectProvider,
} from './run';
import { readSourceText } from '../../loader/project-file';

export const SERVE_EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
} as const;

export interface ServeMcpOptions {
  /**
   * A provider type (`PROVIDER_TYPES` in `./run`); `anthropic` or `openai`
   * is detected from the environment when absent.
   */
  readonly provider?: string;
  /**
   * Named providers, `<name>=<type>` each (`--provider-name`,
   * repeatable): see `parseNamedProviders` in `./run`.
   */
  readonly namedProviders?: readonly string[];
  /** Default model of the provider. */
  readonly model?: string;
  /** Tier mappings, e.g. `fast=claude-haiku-4-5`. */
  readonly tiers?: readonly string[];
  /** Verifier registrations, repeatable, as `pcl run` takes them. */
  readonly verifiers?: readonly string[];
  /** Directory handed to verifiers; defaults to the PCL file's directory. */
  readonly workspace?: string;
  /** Fail on compiler warnings. */
  readonly strict?: boolean;
  /** As `pcl run` takes them: see `openSignatureTrust`. */
  readonly signatures?: readonly string[];
  readonly trustedSigners?: readonly string[];
  readonly requireHybrid?: boolean;
  /**
   * Directory of the sealed audit log the served runtime writes (`--audit`,
   * ADR-029), as for `pcl run`. Every level from `high` up needs one at load.
   */
  readonly audit?: string;
  /**
   * Ask the approvals a program declares of the MCP client's user, through
   * `elicitation/create` (`--approve-via-client`): see
   * `mcp/server/elicitation-approver.ts`.
   * Without it, a program that needs a human decision is refused at load.
   */
  readonly approveViaClient?: boolean;
  /** The roles that user holds, self-attested (`--approver-role`). */
  readonly approverRoles?: readonly string[];
  /** The host's opt-in to `agent(P)` deciders (`--allow-agent-approval`). */
  readonly allowAgentApproval?: boolean;
  /**
   * The longest message read from stdin, in bytes (`--max-message-bytes`);
   * 4 MiB by default. A call carrying images (ADR-064) is one message: raise
   * it to send larger ones, up to {@link MAX_MCP_MESSAGE_BYTES}.
   */
  readonly maxMessageBytes?: number;
}

/**
 * The most `--max-message-bytes` may be: twenty images of 5 MiB as base64,
 * with room for the input and the envelope. A line is buffered whole before
 * it is parsed, so this is memory the server may hold for one message.
 */
export const MAX_MCP_MESSAGE_BYTES = 160 * 1024 * 1024;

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
  /** The OS user an approval is pseudonymised from; `userInfo()` by default. */
  readonly user?: string;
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
  const source = readSourceText(path);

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
    if (!loaded.ok || (options.strict && strictWarnings(warnings).length > 0)) {
      return SERVE_EXIT.FAILED;
    }

    // Configuration ─────────────────────────────────────────────────────────
    if (
      options.maxMessageBytes !== undefined &&
      (!Number.isSafeInteger(options.maxMessageBytes) ||
        options.maxMessageBytes < 1 ||
        options.maxMessageBytes > MAX_MCP_MESSAGE_BYTES)
    ) {
      err(
        color(
          'red',
          `Error: --max-message-bytes must be a whole number of bytes from 1 to ${MAX_MCP_MESSAGE_BYTES}`
        )
      );
      return SERVE_EXIT.USAGE;
    }
    let verifiers: VerifierRegistry;
    let tierModels;
    let namedProviders;
    try {
      verifiers = buildVerifierRegistry(options.verifiers, cwd);
      tierModels = parseTierModels(options.tiers ?? []);
      namedProviders = parseNamedProviders(
        options.namedProviders ?? [],
        env,
        deps.createProvider ?? createSdkProvider
      );
    } catch (error) {
      err(color('red', `Error: ${message(error)}`));
      return SERVE_EXIT.USAGE;
    }

    // A provider is optional, as for `pcl repl`: listing and describing need
    // none. Without one, the tools that would invoke a model are not offered
    // at all — every call would be refused for want of one. Asked for one by
    // name, its absence is an error.
    let provider;
    try {
      const name = selectProvider(options.provider, env);
      provider = (deps.createProvider ?? createSdkProvider)(
        name,
        providerSettings(name, env, options.model || undefined)
      );
    } catch (error) {
      if (options.provider !== undefined) {
        err(color('red', `Error: ${message(error)}`));
        return SERVE_EXIT.USAGE;
      }
      err(
        color(
          'yellow',
          'No provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one with --provider, to offer persona_execute, team_execute and workflow_run. Serving discovery only.'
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

    const signed = openSignatureTrust(options, cwd);
    if ('error' in signed) {
      err(color('red', `Error: ${signed.error}`));
      return SERVE_EXIT.USAGE;
    }

    // The audit log and the approvals (ADR-029, ADR-031), as `pcl run` has
    // them — except that stdio is the protocol, so a human is asked through
    // the client, and only when the operator says so.
    const project = implementationsFrom(dirname(path));
    if (!project.ok) {
      err(color('red', `Error: ${project.error}`));
      return SERVE_EXIT.USAGE;
    }
    const auditOpened =
      options.audit !== undefined ? openCliAudit(options.audit, cwd) : null;
    if (auditOpened !== null && 'error' in auditOpened) {
      err(color('red', `Error: ${auditOpened.error}`));
      return SERVE_EXIT.USAGE;
    }
    const audit = auditOpened?.audit;
    if (
      options.approveViaClient !== true &&
      (options.approverRoles ?? []).length > 0
    ) {
      err(
        color(
          'red',
          'Error: --approver-role declares the roles of the user --approve-via-client asks, and it is not given'
        )
      );
      return SERVE_EXIT.USAGE;
    }
    let served: ElicitingServer | null = null;
    const approval =
      options.approveViaClient === true
        ? elicitationApprover({
            roles: options.approverRoles ?? [],
            salt: env[APPROVAL_SALT_ENV],
            user: deps.user ?? userInfo().username,
            server: () => served,
            saltName: APPROVAL_SALT_ENV,
            roleOption: '--approver-role',
          })
        : null;
    if (approval !== null && 'unavailable' in approval) {
      err(color('red', `Error: --approve-via-client: ${approval.unavailable}`));
      return SERVE_EXIT.USAGE;
    }

    const runtime = createRuntime({
      verifiers,
      tierModels,
      ...(signed.trust ?? {}),
      ...(audit !== undefined ? { audit } : {}),
      ...(approval !== null ? { approvals: approval.approver } : {}),
      ...(project.approvalWithinMs != null
        ? { approvalWithinMs: project.approvalWithinMs }
        : {}),
      ...(options.allowAgentApproval === true
        ? { allowAgentApproval: true }
        : {}),
      ...(opened.capabilities.size > 0
        ? { capabilities: opened.capabilities }
        : {}),
      // The project's resolvers (ADR-015 A17); the shipped ones the runtime
      // registers itself, and a collision is refused at createRuntime.
      ...(opened.resolvers.ids().length > 0
        ? { projectResolvers: opened.resolvers }
        : {}),
      ...(namedProviders.size > 0 ? { providers: namedProviders } : {}),
    });
    if (provider) runtime.setDefaultProvider(provider);
    // A program the runtime refuses — an unsigned critical persona, a missing
    // decider — is a configuration error, reported as `pcl run` reports it.
    try {
      runtime.load(loaded.program);
    } catch (error) {
      if (!(error instanceof WorkflowConfigurationError)) throw error;
      err(color('red', `Error: ${error.message}`));
      if (approval === null && error.message.includes('no approver')) {
        err(
          color(
            'yellow',
            'note: pcl serve mcp asks a human only through the client, with --approve-via-client (MCP elicitation)'
          )
        );
      }
      return SERVE_EXIT.USAGE;
    }
    // Before the first decision (ADR-031 D30): who answers, under which
    // self-attested roles.
    if (audit !== undefined && approval !== null) {
      try {
        recordApproverDeclaration(audit, approval);
      } catch (error) {
        err(
          color(
            'red',
            `Error: the audit log could not record who answers the approvals, so nothing is served: ${message(error)}`
          )
        );
        return SERVE_EXIT.USAGE;
      }
    }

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
    served = server;

    const stopped = new Promise<void>((resolveStopped) =>
      server.onStop(resolveStopped)
    );
    await server.start(
      new StdioTransport({
        ...(deps.input ? { input: deps.input } : {}),
        ...(deps.output ? { output: deps.output } : {}),
        ...(options.maxMessageBytes !== undefined
          ? { maxMessageBytes: options.maxMessageBytes }
          : {}),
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
  /**
   * The configured registry backend the artifact routes serve (ADR-056), by
   * the name `pcl registry init` gave it; the default backend without it.
   */
  readonly backend?: string;
  /**
   * The program `POST /api/v1/execute` runs (ADR-049). Absent, the route is
   * not mounted and every option below is refused.
   */
  readonly program?: string;
  /** `<persona|team|workflow>:<name>`, repeatable: the targets a caller may run. */
  readonly allow?: readonly string[];
  /** The server's token budget, every caller together (B5). */
  readonly serverTokenBudget?: number;
  /** The most one invocation may cost (B5). */
  readonly invocationTokenBudget?: number;
  /** The most one caller may spend per window (B5 f). */
  readonly callerTokenBudget?: number;
  /** That window, `<n>ms|s|m|h`; one hour by default. */
  readonly callerBudgetWindow?: string;
  /** Executions one caller may start per minute (B6). */
  readonly callerRate?: number;
  /** Deadline of one execution, `<n>ms|s|m|h` (B6). */
  readonly timeout?: string;
  /** Executions in flight, every caller together (B6). */
  readonly maxConcurrent?: number;
  /** Executions in flight for one caller (B6). */
  readonly maxConcurrentPerCaller?: number;
  /**
   * Provider calls in flight, every execution together: the bulkhead every
   * request's runtime shares (`RuntimeConfig.scheduler`). 16 by default.
   */
  readonly maxConcurrentProviderCalls?: number;
  /**
   * Opens images on the route (ADR-064): the decoded bytes every image of
   * one request may take together. Absent, a body carrying images is refused.
   */
  readonly maxImageBytes?: number;
  /** Images in one request, with `--max-image-bytes`; 20 by default. */
  readonly maxImages?: number;
  /** Directory of the sealed audit log, keyed by PCL_AUDIT_SALT (B10). */
  readonly audit?: string;
  readonly provider?: string;
  readonly namedProviders?: readonly string[];
  readonly model?: string;
  readonly tiers?: readonly string[];
  readonly verifiers?: readonly string[];
  readonly workspace?: string;
  readonly strict?: boolean;
  /**
   * As `pcl run` takes them (`openSignatureTrust`): every request's runtime
   * verifies the program's personas against them.
   */
  readonly signatures?: readonly string[];
  readonly trustedSigners?: readonly string[];
  readonly requireHybrid?: boolean;
}

export interface ServeHttpCommandDependencies {
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  /** Replaces the SDK provider, for tests. */
  readonly createProvider?: typeof createSdkProvider;
  /** Resolves a named registry backend; the CLI configuration by default. */
  readonly getBackendConfig?: (name?: string) => BackendConfig | null;
  /** Builds a backend from its configuration; for tests. */
  readonly createBackend?: (config: BackendConfig) => Promise<IBackend>;
  /** Where refusals go; stderr by default. */
  readonly stderr?: (line: string) => void;
}

/** The options that configure the execution route, by their spelling. */
const EXECUTE_OPTIONS: readonly (readonly [
  keyof ServeHttpCommandOptions,
  string,
])[] = [
  ['allow', '--allow'],
  ['serverTokenBudget', '--server-token-budget'],
  ['invocationTokenBudget', '--invocation-token-budget'],
  ['callerTokenBudget', '--caller-token-budget'],
  ['callerBudgetWindow', '--caller-budget-window'],
  ['callerRate', '--caller-rate'],
  ['timeout', '--timeout'],
  ['maxConcurrent', '--max-concurrent'],
  ['maxConcurrentPerCaller', '--max-concurrent-per-caller'],
  ['maxConcurrentProviderCalls', '--max-concurrent-provider-calls'],
  ['maxImageBytes', '--max-image-bytes'],
  ['maxImages', '--max-images'],
  ['audit', '--audit'],
  ['provider', '--provider'],
  ['namedProviders', '--provider-name'],
  ['model', '--model'],
  ['tiers', '--tier'],
  ['verifiers', '--verifiers'],
  ['workspace', '--workspace'],
  ['strict', '--strict'],
  ['signatures', '--signatures'],
  ['trustedSigners', '--trusted-signer'],
  ['requireHybrid', '--require-hybrid'],
];

const ALLOW_KINDS = ['persona', 'team', 'workflow'] as const;

/** `<n>ms`, `<n>s`, `<n>m` or `<n>h`, in milliseconds; null otherwise. */
export function parseDuration(text: string): number | null {
  const match = /^([1-9]\d{0,8})(ms|s|m|h)$/.exec(text);
  if (match === null) return null;
  const factor = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[
    match[2] as 'ms' | 's' | 'm' | 'h'
  ];
  return Number(match[1]) * factor;
}

/**
 * `pcl serve http`
 *
 * Without `--program`, the registry server as it always was. With it, the
 * server also mounts `POST /api/v1/execute` over that file (ADR-049) — and
 * refuses to start (exit 2) until everything the route requires is given:
 * at least one `--allow`, both budgets, `--audit` with `PCL_AUDIT_SALT`, a
 * provider key, and the executor's three variables (the server's preflight
 * names those). Every refusal of this command is printed in one block.
 */
export async function serveHttpCommand(
  options: ServeHttpCommandOptions = {},
  deps: ServeHttpCommandDependencies = {}
): Promise<number> {
  const err = deps.stderr ?? ((line: string) => console.error(line));
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();

  let port: number | undefined;
  if (options.port !== undefined) {
    port = Number(options.port);
    if (
      !/^\d+$/.test(options.port) ||
      !Number.isInteger(port) ||
      port > 65535
    ) {
      err(
        color(
          'red',
          `Error: --port must be a whole number from 0 to 65535 (got ${options.port})`
        )
      );
      return SERVE_EXIT.USAGE;
    }
  }
  if (options.host !== undefined && options.host.trim() === '') {
    err(color('red', 'Error: --host must name an address'));
    return SERVE_EXIT.USAGE;
  }

  if (options.program === undefined) {
    const given = EXECUTE_OPTIONS.filter(
      ([key]) => options[key] !== undefined
    ).map(([, spelling]) => spelling);
    if (given.length > 0) {
      err(
        color(
          'red',
          `Error: ${given.join(', ')} configure${given.length === 1 ? 's' : ''} the execution route, which --program <file> mounts. Give --program, or drop ${given.length === 1 ? 'it' : 'them'}.`
        )
      );
      return SERVE_EXIT.USAGE;
    }
  }

  // One registry: every request's runtime records on it, and the operator's
  // `GET /api/v1/costs` reads it. A cumulative total of counters and names —
  // never a prompt or an output — so sharing it across callers carries no
  // caller's content to another (ADR-049 B12).
  let route:
    | {
        readonly execute: ExecuteRouteConfig;
        readonly costRegistry: CostTrackerRegistry;
      }
    | undefined;
  if (options.program !== undefined) {
    const costRegistry = new CostTrackerRegistry();
    // One bulkhead for every request's provider calls: concurrent executions
    // share the provider's capacity rather than each assuming all of it.
    const scheduler = new TaskScheduler({
      maxConcurrent:
        options.maxConcurrentProviderCalls ?? DEFAULT_PROVIDER_CALLS,
    });
    const execute = await executeConfiguration(options, {
      env,
      cwd,
      err,
      deps,
      costRegistry,
      scheduler,
    });
    if (typeof execute === 'number') return execute;
    route = { execute, costRegistry };
  }

  const served = await openServedRegistry(options.backend, err, deps);
  if (typeof served === 'number') return served;

  try {
    const { serveHttp } = await import('../../http/server.js');
    return await serveHttp({
      ...(port !== undefined ? { port } : {}),
      ...(options.host !== undefined ? { host: options.host } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
      registry: served.registry,
      ...(route ?? {}),
    });
  } finally {
    await served.close();
  }
}

/**
 * Why a configured backend cannot be shared by a running server and the CLI
 * (ADR-056 D3), or null when it can.
 *
 * - `memory` lives in one process: the server would serve a registry no CLI
 *   command reaches.
 * - `json-file` with `autoSave: false` holds the file lock for its whole
 *   connection (ADR-057): while the server runs, every CLI write would time
 *   out. With saving on, each write takes the lock, re-reads the file and
 *   replaces it atomically, so the server and the CLI do not erase each
 *   other's changes (measured with two processes, ADR-056).
 */
function unshareable(config: BackendConfig): string | null {
  if (config.type === 'memory') {
    return 'A memory backend lives in one process: the server would serve a registry no CLI command can reach.';
  }
  if (config.type === 'json-file' && config.autoSave === false) {
    return 'This JSON-file backend has "autoSave": false, so it holds the file lock for as long as it is open: while the server runs, every pcl registry command writing it would time out. Set "autoSave": true for it.';
  }
  return null;
}

/**
 * The CLI's configured registry, opened for the server, or the exit code of a
 * refusal already printed.
 */
async function openServedRegistry(
  backendName: string | undefined,
  err: (line: string) => void,
  deps: ServeHttpCommandDependencies
): Promise<
  | {
      readonly registry: RegistryManager;
      readonly close: () => Promise<void>;
    }
  | number
> {
  const config = await import('../config/registry.js');
  const named =
    backendName === undefined
      ? 'the default registry backend'
      : `registry backend "${backendName}"`;
  const backendConfig = (deps.getBackendConfig ?? config.getBackendConfig)(
    backendName
  );
  const createBackend = deps.createBackend ?? config.createBackendFromConfig;
  if (backendConfig === null) {
    err(color('red', `Error: ${named} is not configured.`));
    err(
      'Run pcl registry init: the backend it configures becomes the default one pcl serve http serves.'
    );
    return SERVE_EXIT.USAGE;
  }
  const why = unshareable(backendConfig);
  if (why !== null) {
    err(
      color(
        'red',
        `Error: ${named} is a ${backendConfig.type} backend a running server cannot share with the CLI.`
      )
    );
    err(why);
    err(
      'Name a shareable configured backend with --backend <name>, or run pcl registry init to configure one (json-file, sqlite, postgres or mongodb).'
    );
    return SERVE_EXIT.USAGE;
  }

  try {
    const backend = await createBackend(backendConfig);
    // Not the CLI's administrator: the server acts only through per-request
    // views for the authenticated caller (ADR-056 D4). This principal never
    // acts, holds no role and is not admin, so no handle in the server process
    // can bypass an access list.
    const { registry } = await config.openRegistry(
      backend,
      { id: `http-server:${randomUUID()}` },
      backendConfig.auditRetentionDays === undefined
        ? {}
        : { auditRetentionDays: backendConfig.auditRetentionDays }
    );
    return {
      registry,
      close: async () => {
        await backend.disconnect();
      },
    };
  } catch (error) {
    err(
      color(
        'red',
        `Error: ${named} could not be opened: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    return SERVE_EXIT.FAILED;
  }
}

/**
 * The route's configuration from the command line, or the exit code of a
 * refusal already printed — every missing or malformed flag in one block.
 */
async function executeConfiguration(
  options: ServeHttpCommandOptions,
  context: {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly err: (line: string) => void;
    readonly deps: ServeHttpCommandDependencies;
    /** Where every request's runtime records its provider calls. */
    readonly costRegistry: CostTrackerRegistry;
    /** The slots every request's provider calls wait for. */
    readonly scheduler: TaskScheduler;
  }
): Promise<ExecuteRouteConfig | number> {
  const { env, cwd, err, deps, costRegistry, scheduler } = context;
  const refusals: string[] = [];

  // ── The flags ─────────────────────────────────────────────────────────────
  const allow: { personas: string[]; teams: string[]; workflows: string[] } = {
    personas: [],
    teams: [],
    workflows: [],
  };
  for (const entry of options.allow ?? []) {
    const separator = entry.indexOf(':');
    const kind = entry.slice(0, separator);
    const name = entry.slice(separator + 1);
    if (
      separator < 0 ||
      name === '' ||
      !(ALLOW_KINDS as readonly string[]).includes(kind)
    ) {
      refusals.push(
        `--allow ${JSON.stringify(entry).slice(0, 80)}: expected <persona|team|workflow>:<name>, e.g. --allow persona:Reviewer`
      );
      continue;
    }
    allow[`${kind as (typeof ALLOW_KINDS)[number]}s`].push(name);
  }
  if ((options.allow ?? []).length === 0) {
    refusals.push(
      '--allow is required: name each target a caller may run, e.g. --allow persona:Reviewer (repeatable)'
    );
  }
  for (const [value, spelling] of [
    [options.serverTokenBudget, '--server-token-budget'],
    [options.invocationTokenBudget, '--invocation-token-budget'],
  ] as const) {
    if (value === undefined) {
      refusals.push(
        `${spelling} <tokens> is required: the route never spends without an envelope`
      );
    }
  }
  for (const [value, spelling] of [
    [options.serverTokenBudget, '--server-token-budget'],
    [options.invocationTokenBudget, '--invocation-token-budget'],
    [options.callerTokenBudget, '--caller-token-budget'],
    [options.callerRate, '--caller-rate'],
    [options.maxConcurrent, '--max-concurrent'],
    [options.maxConcurrentPerCaller, '--max-concurrent-per-caller'],
    [options.maxConcurrentProviderCalls, '--max-concurrent-provider-calls'],
    [options.maxImageBytes, '--max-image-bytes'],
    [options.maxImages, '--max-images'],
  ] as const) {
    if (value !== undefined && !Number.isSafeInteger(value)) {
      refusals.push(
        `${spelling} is beyond the largest whole number this server counts exactly`
      );
    }
  }
  if (options.maxImages !== undefined && options.maxImageBytes === undefined) {
    refusals.push(
      '--max-images needs --max-image-bytes: images are opened by the decoded bytes a request may carry, stated by the host'
    );
  }
  const durations: Record<
    'timeout' | 'callerBudgetWindow',
    number | undefined
  > = {
    timeout: undefined,
    callerBudgetWindow: undefined,
  };
  for (const [key, spelling] of [
    ['timeout', '--timeout'],
    ['callerBudgetWindow', '--caller-budget-window'],
  ] as const) {
    const text = options[key];
    if (text === undefined) continue;
    const parsed = parseDuration(text);
    if (parsed === null) {
      refusals.push(
        `${spelling} ${JSON.stringify(text).slice(0, 40)}: expected <n>ms, <n>s, <n>m or <n>h, e.g. 30s`
      );
    } else {
      durations[key] = parsed;
    }
  }
  const salt = env[APPROVAL_SALT_ENV];
  if (options.audit === undefined) {
    refusals.push(
      '--audit <dir> is required: every execution is journalled before it runs (ADR-049 B10)'
    );
  } else if (salt === undefined || salt === '') {
    refusals.push(
      `${APPROVAL_SALT_ENV} must be set (16 bytes at least): each caller is journalled as a keyed pseudonym, never in clear`
    );
  }

  // ── The program ───────────────────────────────────────────────────────────
  const path = resolve(cwd, options.program!);
  if (!existsSync(path)) {
    refusals.push(`--program ${options.program}: file not found`);
  }
  if (refusals.length > 0) return refuse(err, refusals);

  const loaded = loadProgramFile(path, readSourceText(path), {
    display: options.program!,
  });
  const errors = loaded.files.flatMap((file) => file.errors);
  const warnings = loaded.files.flatMap((file) => file.warnings);
  if (errors.length > 0 || warnings.length > 0) {
    reportLoadedDiagnostics(loaded.files);
  }
  if (!loaded.ok || (options.strict && strictWarnings(warnings).length > 0)) {
    return SERVE_EXIT.FAILED;
  }

  // ── What the runtime is built with ───────────────────────────────────────
  let provider;
  let verifiers: VerifierRegistry;
  let tierModels;
  let namedProviders;
  try {
    const name = selectProvider(options.provider, env);
    provider = (deps.createProvider ?? createSdkProvider)(
      name,
      providerSettings(name, env, options.model || undefined)
    );
    verifiers = buildVerifierRegistry(options.verifiers, cwd);
    tierModels = parseTierModels(options.tiers ?? []);
    namedProviders = parseNamedProviders(
      options.namedProviders ?? [],
      env,
      deps.createProvider ?? createSdkProvider
    );
  } catch (error) {
    return refuse(err, [message(error)]);
  }

  const opened = await openProjectCapabilities({
    from: dirname(path),
    program: loaded.program,
    log: err,
  });
  if ('error' in opened) return refuse(err, opened.error.split('\n'));

  const audit = openCliAudit(options.audit!, cwd, { subjectSalt: salt! });
  if ('error' in audit) return refuse(err, [audit.error]);

  const signed = openSignatureTrust(options, cwd);
  if ('error' in signed) return refuse(err, [signed.error]);

  let budget: TokenBudget;
  try {
    budget = new TokenBudget({
      total: options.serverTokenBudget!,
      perInvocation: options.invocationTokenBudget!,
    });
  } catch (error) {
    return refuse(err, [message(error)]);
  }

  return {
    program: loaded.program,
    provider,
    runtime: {
      verifiers,
      tierModels,
      ...(signed.trust ?? {}),
      ...(opened.capabilities.size > 0
        ? { capabilities: opened.capabilities }
        : {}),
      ...(opened.resolvers.ids().length > 0
        ? { projectResolvers: opened.resolvers }
        : {}),
      ...(namedProviders.size > 0 ? { providers: namedProviders } : {}),
      costRegistry,
      scheduler,
    },
    allow,
    budget,
    audit: audit.audit,
    workspace: options.workspace
      ? resolve(cwd, options.workspace)
      : dirname(path),
    ...(options.callerTokenBudget !== undefined
      ? {
          callerBudget: {
            total: options.callerTokenBudget,
            windowMs: durations.callerBudgetWindow ?? 60 * 60 * 1000,
          },
        }
      : durations.callerBudgetWindow !== undefined
        ? {
            callerBudget: {
              total: options.serverTokenBudget!,
              windowMs: durations.callerBudgetWindow,
            },
          }
        : {}),
    ...(durations.timeout !== undefined
      ? { timeoutMs: durations.timeout }
      : {}),
    ...(options.callerRate !== undefined
      ? { rate: { windowMs: 60_000, max: options.callerRate } }
      : {}),
    ...(options.maxConcurrent !== undefined
      ? { maxConcurrent: options.maxConcurrent }
      : {}),
    ...(options.maxConcurrentPerCaller !== undefined
      ? { maxConcurrentPerCaller: options.maxConcurrentPerCaller }
      : {}),
    // Bounds outside what a request's images can be are refused by the
    // route's own preparation, with the rest of its problems.
    ...(options.maxImageBytes !== undefined
      ? {
          images: {
            maxTotalBytes: options.maxImageBytes,
            ...(options.maxImages !== undefined
              ? { maxImages: options.maxImages }
              : {}),
          },
        }
      : {}),
    log: err,
  };
}

/** Prints every refusal at once, and answers the usage exit code. */
function refuse(
  err: (line: string) => void,
  refusals: readonly string[]
): number {
  err(
    color(
      'red',
      'Error: pcl serve http --program cannot start the execution route:'
    )
  );
  for (const refusal of refusals) err(`  - ${refusal}`);
  return SERVE_EXIT.USAGE;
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
