/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl run
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Compiles a PCL file and executes one of its workflows with a real provider.
 *
 * - Provider credentials come from the environment only (ANTHROPIC_API_KEY,
 *   OPENAI_API_KEY): never from command-line arguments, which end up in shell
 *   history and process listings.
 * - Verifiers for `gate(...)` steps come from a host configuration file
 *   (`--verifiers`), validated strictly. Process verifiers run commands with
 *   the privileges of the user running `pcl run`.
 * - Progress (content-free event summaries) goes to stderr, the workflow
 *   output to stdout, so the output can be piped.
 * - Ctrl+C cancels the run: in-flight model calls are aborted.
 *
 * Exit codes: 0 completed or skipped, 1 compile error or failed run,
 * 2 usage or configuration error, 130 cancelled.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { WorkflowDeclaration } from '../../ast';
import { programAsLoaded } from '../../compose/loaded-program';
import { loadProgramFile } from '../../loader/program-loader';
import {
  createRuntime,
  type RuntimeEvent,
  type TierModels,
  type WorkflowState,
} from '../../runtime';
import type { AIProvider } from '../../runtime/providers';
import { describeRuntimeEvent } from '../../runtime/events/summary';
import { VerifierRegistry, type Verifier } from '../../runtime/gates';
import { AnthropicProvider } from '../../runtime/providers/anthropic';
import { OpenAIProvider } from '../../runtime/providers/openai';
import {
  WorkflowCancelledError,
  WorkflowConfigurationError,
  WorkflowError,
} from '../../runtime/workflow/errors';
import { PERSONA_TIERS, type PersonaTier } from '../../types';
import {
  createContainerVerifier,
  createProcessVerifier,
} from '../../verifiers';
import type { CapabilityHandler } from '../../runtime/capabilities';
import { color } from '../utils/colors';
import { reportLoadedDiagnostics } from '../utils/diagnostics';
import { openProjectCapabilities } from '../utils/project-capabilities';
import { openSessionStores } from '../utils/session-stores';
import { openCliAudit, recordApproverDeclaration } from '../utils/cli-audit';
import {
  APPROVAL_SALT_ENV,
  terminalApprover,
} from '../utils/terminal-approver';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import type { Approver } from '../../runtime/approval';
import { userInfo } from 'node:os';

export const RUN_EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  CANCELLED: 130,
} as const;

export type ProviderName = 'anthropic' | 'openai';

/** Environment variable holding the API key of each provider. */
export const PROVIDER_API_KEY_ENV: Readonly<Record<ProviderName, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
};

export interface RunOptions {
  /** Workflow to run; optional when the file declares exactly one. */
  readonly workflow?: string;
  /** Workflow input text. */
  readonly input?: string;
  /** File whose content is the workflow input. */
  readonly inputFile?: string;
  /** `anthropic` or `openai`; detected from the environment when absent. */
  readonly provider?: string;
  /** Default model of the provider. */
  readonly model?: string;
  /** Tier mappings, e.g. `fast=claude-haiku-4-5`. */
  readonly tiers?: readonly string[];
  /**
   * Request metadata, `key=value` each (ADR-019 D1): `topic=billing`,
   * `priority=high`, `tags=refund` (repeat it for several tags). Overlaid on
   * the workflow's `request { }` defaults by the runtime, which validates it.
   */
  readonly request?: readonly string[];
  /** Verifier configuration file (JSON). */
  readonly verifiers?: string;
  /** Working directory handed to verifiers; defaults to the current directory. */
  readonly workspace?: string;
  /** Print a JSON result on stdout and no progress. */
  readonly json?: boolean;
  /** Print no progress. */
  readonly quiet?: boolean;
  /** Fail on compiler warnings. */
  readonly strict?: boolean;
  /**
   * The host's key of the autonomous mode (ADR-030 D24), and nothing else
   * turns it: a persona declaring `autonomous` is refused at load without it,
   * and it is refused when no persona declares `autonomous`.
   */
  readonly allowAutonomous?: boolean;
  /**
   * The host's opt-in to `agent(P)` deciders (ADR-038 G10): a file naming one
   * is refused at load without it.
   */
  readonly allowAgentApproval?: boolean;
  /**
   * The roles the operator holds for this run (`--approver-role`, ADR-031
   * D30): self-attested, declared before anything runs, never at the prompt.
   * An approval naming `requester` needs none (ADR-038 Q2).
   */
  readonly approverRoles?: readonly string[];
  /**
   * Directory of the sealed audit log this run writes (`--audit`, ADR-029),
   * created or continued. Absent, the run keeps no log.
   */
  readonly audit?: string;
}

export interface RunDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly createProvider?: (
    name: ProviderName,
    config: { readonly apiKey: string; readonly model?: string }
  ) => AIProvider;
  /** Cancels the run; by default SIGINT does. */
  readonly signal?: AbortSignal;
  /**
   * Capability handlers the embedding host supplies (ADR-026 D4).
   *
   * Unioned with what the project implements, never overriding it: a collision
   * between the two is reported, because preferring either silently would run
   * code whichever author was not looking at.
   */
  readonly capabilities?: ReadonlyMap<string, CapabilityHandler>;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  /**
   * Who decides an approval (ADR-031), when a host embeds `pcl run`. Absent,
   * the CLI's terminal approver is used where there is a terminal.
   */
  readonly approver?: Approver;
  /** Whether a human sits at this terminal; by default stdin and stdout are TTYs. */
  readonly interactive?: boolean;
  /** Asks one question on the terminal (injectable for tests). */
  readonly ask?: (question: string, signal: AbortSignal) => Promise<string>;
}

class UsageError extends Error {}

export async function runCommand(
  file: string,
  options: RunOptions = {},
  deps: RunDependencies = {}
): Promise<number> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();

  try {
    // Compile ─────────────────────────────────────────────────────────────────
    const path = resolve(cwd, file);
    if (!existsSync(path)) {
      throw new UsageError(`File not found: ${file}`);
    }
    const source = readFileSync(path, 'utf-8');

    // `pcl check`'s loader: the format by extension (ADR-006), each import
    // resolved and checked, every file reported against itself (ADR-037).
    const loaded = loadProgramFile(path, source, { display: file });
    const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
    const warnings = loaded.files.flatMap((loadedFile) => loadedFile.warnings);
    if (errors.length > 0 || warnings.length > 0) {
      reportLoadedDiagnostics(loaded.files);
    }
    if (!loaded.ok || (options.strict && warnings.length > 0)) {
      return RUN_EXIT.FAILED;
    }

    // Configuration ───────────────────────────────────────────────────────────
    const workflow = selectWorkflow(
      loaded.entry.program
        ? programAsLoaded(loaded.entry.program).statements
        : [],
      loaded.program.statements,
      options
    );
    const input = readInput(options, cwd);
    const request = parseRequestPairs(options.request ?? []);
    const tierModels = parseTierModels(options.tiers ?? []);
    const workspace = resolveWorkspace(options.workspace, cwd);
    const verifiers = options.verifiers
      ? loadVerifierConfig(resolve(cwd, options.verifiers))
      : new VerifierRegistry();
    const providerName = selectProvider(options.provider, env);
    const apiKey = env[PROVIDER_API_KEY_ENV[providerName]]!;
    const provider = (deps.createProvider ?? createSdkProvider)(providerName, {
      apiKey,
      model: options.model,
    });

    // What a declared capability actually runs comes from the project, in union
    // with anything the host wired by hand (ADR-026 D4). A broken
    // implementation stops the run here, rather than becoming a capability
    // refusal the model reads in the middle of a send.
    const opened = await openProjectCapabilities({
      from: dirname(path),
      program: loaded.program,
      ...(deps.capabilities ? { host: deps.capabilities } : {}),
      log: err,
    });
    if ('error' in opened) {
      err(color('red', 'Error: capability implementations'));
      for (const line of opened.error.split('\n')) err(`  ${line}`);
      return RUN_EXIT.USAGE;
    }

    // Where a declared `memory { store }` and `share { }` live (ADR-020 D7,
    // D8): opened only for what the program declares.
    const stores = await openSessionStores({
      from: dirname(path),
      declares: loaded.program,
      env,
    });
    if ('error' in stores) {
      err(color('red', `Error: ${stores.error}`));
      return RUN_EXIT.USAGE;
    }

    // Human approval (ADR-031): the project's timeout, and a human at this
    // terminal — or none, and a program that needs one is refused at load.
    const project = implementationsFrom(dirname(path));
    if (!project.ok) {
      err(color('red', `Error: ${project.error}`));
      return RUN_EXIT.USAGE;
    }
    const auditOpened =
      options.audit !== undefined ? openCliAudit(options.audit, cwd) : null;
    if (auditOpened !== null && 'error' in auditOpened) {
      err(color('red', `Error: ${auditOpened.error}`));
      return RUN_EXIT.USAGE;
    }
    const audit = auditOpened?.audit;
    const approval =
      deps.approver !== undefined
        ? { approver: deps.approver }
        : terminalApprover({
            interactive:
              deps.interactive ??
              (process.stdin.isTTY === true && process.stdout.isTTY === true),
            roles: options.approverRoles ?? [],
            salt: env[APPROVAL_SALT_ENV],
            user: userInfo().username,
            ask: deps.ask ?? askOnTerminal,
            print: err,
          });

    // Run ─────────────────────────────────────────────────────────────────────
    const runtime = createRuntime({
      verifiers,
      tierModels,
      ...('approver' in approval ? { approvals: approval.approver } : {}),
      ...(project.approvalWithinMs != null
        ? { approvalWithinMs: project.approvalWithinMs }
        : {}),
      ...(options.allowAutonomous === true ? { allowAutonomous: true } : {}),
      ...(options.allowAgentApproval === true
        ? { allowAgentApproval: true }
        : {}),
      ...(audit !== undefined ? { audit } : {}),
      ...stores,
      ...(opened.capabilities.size > 0
        ? { capabilities: opened.capabilities }
        : {}),
      // The project's resolvers (ADR-015 A17); the shipped ones the runtime
      // registers itself, and a collision is refused at createRuntime.
      ...(opened.resolvers.ids().length > 0
        ? { projectResolvers: opened.resolvers }
        : {}),
    });
    runtime.setDefaultProvider(provider);
    try {
      runtime.load(loaded.program);
    } catch (error) {
      // Say why there is no approver, beside the refusal that names it.
      if ('unavailable' in approval && String(error).includes('no approver')) {
        err(
          color(
            'yellow',
            `note: no approver in this run — ${approval.unavailable}`
          )
        );
      }
      throw error;
    }
    // Before the first decision, and only once the program is accepted
    // (ADR-031 D30): who answers, under which self-attested roles.
    if (audit !== undefined && 'pseudonym' in approval) {
      try {
        recordApproverDeclaration(audit, approval);
      } catch (error) {
        throw new UsageError(
          `the audit log could not record who answers this run's approvals, so nothing runs: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    const outcome = createRunOutcome();
    runtime.on((event: RuntimeEvent) => {
      trackOutcome(outcome, event);
      if (!options.json && !options.quiet) printProgress(event, err);
    });

    const controller = new AbortController();
    const onSignal = () => controller.abort();
    if (deps.signal) {
      if (deps.signal.aborted) controller.abort();
      else deps.signal.addEventListener('abort', onSignal, { once: true });
    } else {
      process.once('SIGINT', onSignal);
    }

    let result;
    try {
      result = await runtime.runWorkflow(workflow, input, {
        signal: controller.signal,
        workspace,
        // Validated by the runtime, before the first step, with the code
        // that validates a host's call — never by a second validator here.
        ...(request !== undefined && { request: request as never }),
      });
    } finally {
      if (deps.signal) deps.signal.removeEventListener('abort', onSignal);
      else process.removeListener('SIGINT', onSignal);
      // The `post` hooks the run triggered finish before `pcl run` reports
      // and exits (ADR-027 D5): a process that exited under them would cut
      // a declared effect short, silently.
      await runtime.settleHooks();
    }

    const state = outcome.workflow;
    const status = result.ok
      ? (state?.status ?? 'completed')
      : result.error instanceof WorkflowCancelledError
        ? 'cancelled'
        : 'failed';
    const code =
      outcome.errorCode ??
      (!result.ok && result.error instanceof WorkflowError
        ? result.error.code
        : null);

    if (options.json) {
      out(
        JSON.stringify(
          {
            workflow,
            status,
            runId: state?.id ?? null,
            output: result.ok ? result.value : null,
            errorCode: result.ok ? null : code,
            error: result.ok ? null : result.error.message,
            fallbackUsed: state?.fallbackUsed ?? false,
            tokens: outcome.tokens,
          },
          null,
          2
        )
      );
    } else if (result.ok) {
      out(toText(result.value));
    } else {
      err(
        color(
          'red',
          `✗ Workflow "${workflow}" ${status}${code ? ` (${code})` : ''}: ${result.error.message}`
        )
      );
    }

    if (result.ok) return RUN_EXIT.OK;
    if (result.error instanceof WorkflowCancelledError)
      return RUN_EXIT.CANCELLED;
    if (result.error instanceof WorkflowConfigurationError)
      return RUN_EXIT.USAGE;
    return RUN_EXIT.FAILED;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof WorkflowConfigurationError
    ) {
      err(color('red', `Error: ${error.message}`));
      return RUN_EXIT.USAGE;
    }
    err(
      color(
        'red',
        `Runtime error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    return RUN_EXIT.FAILED;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The workflow to run: the one the file declares, or the one `--workflow`
 * names — which may be one the file imports (ADR-037 D8).
 */
function selectWorkflow(
  statements: readonly { kind: string }[],
  loaded: readonly { kind: string }[],
  options: RunOptions
): string {
  const workflowNames = (list: readonly { kind: string }[]) =>
    list
      .filter((s): s is WorkflowDeclaration => s.kind === 'WorkflowDeclaration')
      .map((declaration) => declaration.id.name);
  const names = workflowNames(statements);

  if (options.workflow !== undefined) {
    const available = workflowNames(loaded);
    if (!available.includes(options.workflow)) {
      throw new UsageError(
        `Workflow "${options.workflow}" is not declared${
          available.length > 0 ? `; available: ${available.join(', ')}` : ''
        }`
      );
    }
    return options.workflow;
  }
  if (names.length === 1) return names[0];
  if (names.length === 0) {
    throw new UsageError(
      'The file declares no workflow to run; use "pcl check" to validate personas and teams'
    );
  }
  throw new UsageError(
    `The file declares several workflows: choose one with --workflow (${names.join(', ')})`
  );
}

function readInput(options: RunOptions, cwd: string): string {
  if (options.input !== undefined && options.inputFile !== undefined) {
    throw new UsageError('Use either --input or --input-file, not both');
  }
  if (options.inputFile !== undefined) {
    const path = resolve(cwd, options.inputFile);
    if (!existsSync(path) || !statSync(path).isFile()) {
      throw new UsageError(`Input file not found: ${options.inputFile}`);
    }
    return readFileSync(path, 'utf-8');
  }
  return options.input ?? '';
}

/**
 * `--request key=value`, repeatable, into the object a host would pass to
 * `runWorkflow(…, { request })`.
 *
 * This only **shapes** the pairs; it decides nothing about them. The keys and
 * values go to the runtime as written, and the runtime's request validation —
 * the one a host's call goes through — refuses an unknown key, a priority
 * outside the vocabulary or anything else, before the first step. The only
 * refusals here are about the command line itself: a pair with no `=`, and a
 * single-valued key given twice (the second would silently win). `tags`
 * accumulates, one tag per pair, so a tag may contain any character.
 */
export function parseRequestPairs(
  pairs: readonly string[]
): Record<string, string | string[]> | undefined {
  if (pairs.length === 0) return undefined;
  // No prototype: `--request __proto__=x` must become a key the runtime
  // refuses by name, not a write to Object.prototype.
  const request = Object.create(null) as Record<string, string | string[]>;
  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    const key = pair.slice(0, separator).trim();
    if (separator < 0 || key === '') {
      throw new UsageError(
        `Invalid --request "${pair}": expected key=value, e.g. --request topic=billing`
      );
    }
    const value = pair.slice(separator + 1);
    if (key === 'tags') {
      const tags = request.tags;
      request.tags = [...(Array.isArray(tags) ? tags : []), value];
      continue;
    }
    if (Object.hasOwn(request, key)) {
      throw new UsageError(
        `--request ${key} is given twice; a request has one ${key}`
      );
    }
    request[key] = value;
  }
  return request;
}

export function parseTierModels(mappings: readonly string[]): TierModels {
  const tiers: Partial<Record<PersonaTier, { model: string }>> = {};
  for (const mapping of mappings) {
    const separator = mapping.indexOf('=');
    const tier = mapping.slice(0, separator).trim();
    const model = mapping.slice(separator + 1).trim();
    if (separator < 0 || model === '') {
      throw new UsageError(
        `Invalid --tier "${mapping}": expected <tier>=<model>, e.g. fast=claude-haiku-4-5`
      );
    }
    if (!(PERSONA_TIERS as readonly string[]).includes(tier)) {
      throw new UsageError(
        `Invalid tier "${tier}" in --tier: expected one of ${PERSONA_TIERS.join(', ')}`
      );
    }
    if (tiers[tier as PersonaTier]) {
      throw new UsageError(`Tier "${tier}" is mapped more than once`);
    }
    tiers[tier as PersonaTier] = { model };
  }
  return tiers;
}

function resolveWorkspace(workspace: string | undefined, cwd: string): string {
  const path = resolve(cwd, workspace ?? '.');
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new UsageError(`Workspace is not a directory: ${workspace}`);
  }
  return path;
}

export function selectProvider(
  requested: string | undefined,
  env: NodeJS.ProcessEnv
): ProviderName {
  const has = (name: ProviderName) =>
    Boolean(env[PROVIDER_API_KEY_ENV[name]]?.trim());

  if (requested !== undefined) {
    if (requested !== 'anthropic' && requested !== 'openai') {
      throw new UsageError(
        `Unknown provider "${requested}": expected anthropic or openai`
      );
    }
    if (!has(requested)) {
      throw new UsageError(
        `Provider "${requested}" requires the ${PROVIDER_API_KEY_ENV[requested]} environment variable`
      );
    }
    return requested;
  }
  if (has('anthropic')) return 'anthropic';
  if (has('openai')) return 'openai';
  throw new UsageError(
    'No AI provider configured: set ANTHROPIC_API_KEY or OPENAI_API_KEY (API keys are never read from arguments)'
  );
}

/**
 * Builds the SDK provider for a name and a key. Exported so `pcl repl` and
 * `pcl <command>` attach a provider exactly as `pcl run` does, rather than
 * growing a second construction that can drift from it.
 */
export function createSdkProvider(
  name: ProviderName,
  config: { readonly apiKey: string; readonly model?: string }
): AIProvider {
  return name === 'anthropic'
    ? new AnthropicProvider({
        apiKey: config.apiKey,
        defaultModel: config.model,
      })
    : new OpenAIProvider({ apiKey: config.apiKey, defaultModel: config.model });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              VERIFIER CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const positiveInt = z.number().int().positive();

const processVerifierSchema = z
  .object({
    id: z.string(),
    type: z.literal('process'),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
    env: z.record(z.string()).optional(),
    inheritEnv: z.array(z.string()).optional(),
    passSubjectOnStdin: z.boolean().optional(),
    timeoutMs: positiveInt.optional(),
    maxOutputBytes: positiveInt.optional(),
    passExitCodes: z.array(z.number().int()).min(1).optional(),
  })
  .strict();

const containerVerifierSchema = z
  .object({
    id: z.string(),
    type: z.literal('container'),
    image: z.string().min(1),
    command: z.array(z.string()).min(1),
    engine: z.string().min(1).optional(),
    allowUnpinnedImage: z.boolean().optional(),
    mountPath: z.string().optional(),
    memory: z.string().optional(),
    cpus: z.string().optional(),
    pidsLimit: positiveInt.optional(),
    user: z.string().optional(),
    tmpfsSize: z.string().optional(),
    inheritEnv: z.array(z.string()).optional(),
    timeoutMs: positiveInt.optional(),
    maxOutputBytes: positiveInt.optional(),
    passExitCodes: z.array(z.number().int()).min(1).optional(),
  })
  .strict();

const verifierConfigSchema = z
  .object({
    verifiers: z.array(
      z.discriminatedUnion('type', [
        processVerifierSchema,
        containerVerifierSchema,
      ])
    ),
  })
  .strict();

/**
 * Loads the verifier allowlist from a JSON file. Relative `cwd` values of
 * process verifiers are resolved against the configuration file's directory.
 */
export function loadVerifierConfig(path: string): VerifierRegistry {
  if (!existsSync(path)) {
    throw new UsageError(`Verifier configuration not found: ${path}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new UsageError(
      `Invalid verifier configuration ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const parsed = verifierConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new UsageError(`Invalid verifier configuration ${path}: ${issues}`);
  }

  const baseDir = dirname(path);
  try {
    return new VerifierRegistry(
      parsed.data.verifiers.map((entry): Verifier => {
        if (entry.type === 'process') {
          const { type: _type, cwd, ...rest } = entry;
          return createProcessVerifier({
            ...rest,
            cwd:
              cwd === undefined || cwd === 'workspace'
                ? cwd
                : resolve(baseDir, cwd),
          });
        }
        const { type: _type, ...rest } = entry;
        return createContainerVerifier(rest);
      })
    );
  } catch (error) {
    throw new UsageError(
      `Invalid verifier configuration ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              OUTPUT
// ═══════════════════════════════════════════════════════════════════════════════

interface RunOutcome {
  /** Final workflow state, from the terminal workflow event. */
  workflow: WorkflowState | null;
  errorCode: string | null;
  readonly tokens: {
    prompt: number;
    completion: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

function createRunOutcome(): RunOutcome {
  return {
    workflow: null,
    errorCode: null,
    tokens: { prompt: 0, completion: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function trackOutcome(outcome: RunOutcome, event: RuntimeEvent): void {
  switch (event.type) {
    case 'workflow:completed':
    case 'workflow:skipped':
      outcome.workflow = event.workflow;
      break;
    case 'workflow:failed':
      outcome.workflow = event.workflow;
      outcome.errorCode = event.errorCode ?? null;
      break;
    case 'persona:response': {
      const usage = event.response.metadata.usage;
      if (usage) {
        outcome.tokens.prompt += usage.promptTokens;
        outcome.tokens.completion += usage.completionTokens;
        outcome.tokens.cacheRead += usage.cacheReadTokens ?? 0;
        outcome.tokens.cacheWrite += usage.cacheWriteTokens ?? 0;
        outcome.tokens.total += usage.totalTokens;
      }
      break;
    }
  }
}

function printProgress(event: RuntimeEvent, err: (line: string) => void): void {
  const { level, message } = describeRuntimeEvent(event);
  switch (level) {
    case 'debug':
      return;
    case 'info':
      err(color('dim', `· ${message}`));
      return;
    case 'warn':
      err(color('yellow', `! ${message}`));
      return;
    case 'error':
      err(color('red', `✗ ${message}`));
      return;
  }
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2) ?? '';
}

/** One question on the operator's terminal; abandoned when `signal` aborts. */
export async function askOnTerminal(
  question: string,
  signal: AbortSignal
): Promise<string> {
  const readline = await import('node:readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await new Promise<string>((resolveAnswer, reject) => {
      const onAbort = () => reject(new Error('the wait for a decision ended'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      rl.question(question, (answer) => {
        signal.removeEventListener('abort', onAbort);
        resolveAnswer(answer);
      });
    });
  } finally {
    rl.close();
  }
}
