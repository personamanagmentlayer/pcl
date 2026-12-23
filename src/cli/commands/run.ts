/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl run
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Compiles a PCL file and executes one of its workflows with a real provider.
 *
 * - Provider credentials come from the environment only (ANTHROPIC_API_KEY,
 *   OPENAI_API_KEY, … — see PROVIDER_ENVIRONMENT): never from command-line
 *   arguments, which end up in shell history and process listings.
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
import type * as AST from '../../ast';
import type { WorkflowDeclaration } from '../../ast';
import { workflowInputReader } from '../../compose/capability-desugar';
import { inputTypeSource } from '../../compose/input-type';
import { programAsLoaded } from '../../compose/loaded-program';
import { admitsEveryText } from '../../compose/state-machine';
import { loadProgramFile } from '../../loader/program-loader';
import {
  createRuntime,
  type RuntimeEvent,
  type TierModels,
} from '../../runtime';
import type { AIProvider } from '../../runtime/providers';
import { describeRuntimeEvent } from '../../runtime/events/summary';
import { createRunOutcome, trackOutcome } from '../../runtime/run-outcome';
import { ObservationRecorder } from '../../observability/observation-recorder';
import { recordRuntimeMetrics } from '../../observability/runtime-metrics';
import { traceWorkflows } from '../../observability/workflow-tracing';
import { openObservationsFile } from './observations-file';
import { VerifierRegistry, type Verifier } from '../../runtime/gates';
import { AnthropicProvider } from '../../runtime/providers/anthropic';
import { AzureOpenAIProvider } from '../../runtime/providers/azure';
import { BedrockProvider } from '../../runtime/providers/bedrock';
import { CohereProvider } from '../../runtime/providers/cohere';
import { DeepSeekProvider } from '../../runtime/providers/deepseek';
import { GeminiProvider } from '../../runtime/providers/gemini';
import { GroqProvider } from '../../runtime/providers/groq';
import { MistralProvider } from '../../runtime/providers/mistral';
import { OllamaProvider } from '../../runtime/providers/ollama';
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
import { createNoSecretsVerifier } from '../../verifiers/no-secrets';
import {
  createToolAllowlistVerifier,
  type ToolPolicy,
} from '../../verifiers/tool-allowlist';
import type { CapabilityHandler } from '../../runtime/capabilities';
import { color } from '../utils/colors';
import { openCheckpointStore } from '../utils/checkpoint-store';
import { parseDuration } from '../utils/duration';
import { reportLoadedDiagnostics, strictWarnings } from '../utils/diagnostics';
import { openProjectCapabilities } from '../utils/project-capabilities';
import { openSessionStores } from '../utils/session-stores';
import { openCliAudit, recordApproverDeclaration } from '../utils/cli-audit';
import { openSignatureTrust } from '../utils/signature-trust';
import { ImageFileError, readImageFiles } from '../utils/image-files';
import {
  APPROVAL_SALT_ENV,
  terminalApprover,
} from '../utils/terminal-approver';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import type { Approver } from '../../runtime/approval';
import { userInfo } from 'node:os';
import { readSourceText } from '../../loader/project-file';

export const RUN_EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  CANCELLED: 130,
} as const;

/**
 * Every provider type the command line constructs (ADR-051), in the order
 * help and refusals list them: each one a runtime `AIProvider` from
 * `src/runtime/providers`. `mock` is not one of them — it is a library test
 * double, and a command line answering from canned text would pass for a real
 * run.
 */
export const PROVIDER_TYPES = [
  'anthropic',
  'openai',
  'gemini',
  'mistral',
  'deepseek',
  'groq',
  'cohere',
  'azure',
  'bedrock',
  'ollama',
] as const;

export type ProviderName = (typeof PROVIDER_TYPES)[number];

/** Whether `value` names a provider type the command line constructs. */
export function isProviderName(value: string): value is ProviderName {
  return (PROVIDER_TYPES as readonly string[]).includes(value);
}

/** `anthropic, openai, … or ollama`, for a refusal that lists them. */
export const PROVIDER_TYPE_LIST = `${PROVIDER_TYPES.slice(0, -1).join(', ')} or ${PROVIDER_TYPES.at(-1)}`;

/**
 * What each type reads from the environment — never from arguments, which end
 * up in shell history and process listings. Every `required` variable must be
 * set and not blank; `optional` ones are read when present. Bedrock's
 * credentials are not listed: the AWS SDK's default chain finds them
 * (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, a profile, SSO or an instance
 * role), and only the region is this command's to require.
 */
export const PROVIDER_ENVIRONMENT: Readonly<
  Record<
    ProviderName,
    {
      readonly required: readonly string[];
      readonly optional: readonly string[];
    }
  >
> = {
  anthropic: { required: ['ANTHROPIC_API_KEY'], optional: [] },
  openai: { required: ['OPENAI_API_KEY'], optional: [] },
  gemini: { required: ['GOOGLE_API_KEY'], optional: [] },
  mistral: { required: ['MISTRAL_API_KEY'], optional: [] },
  deepseek: { required: ['DEEPSEEK_API_KEY'], optional: [] },
  groq: { required: ['GROQ_API_KEY'], optional: [] },
  cohere: { required: ['COHERE_API_KEY'], optional: [] },
  azure: {
    required: [
      'AZURE_OPENAI_API_KEY',
      'AZURE_OPENAI_RESOURCE',
      'AZURE_OPENAI_DEPLOYMENT',
    ],
    optional: ['AZURE_OPENAI_API_VERSION'],
  },
  bedrock: { required: ['AWS_REGION'], optional: [] },
  ollama: { required: [], optional: ['OLLAMA_BASE_URL'] },
};

/**
 * The types `--provider` falls back to, in this order, when none is named.
 * Only these two: a `GOOGLE_API_KEY` or `AWS_REGION` set for some other tool
 * must not quietly decide which vendor a run is billed to, and `ollama` needs
 * nothing at all, so it would always be "configured". Every other type is
 * chosen by name.
 */
const DETECTED_PROVIDERS: readonly ProviderName[] = ['anthropic', 'openai'];

/**
 * What a provider is built from: the environment of its type
 * ({@link PROVIDER_ENVIRONMENT}), read by {@link readProviderSettings}, and
 * the default model `--model` names.
 */
export interface ProviderSettings {
  /** The API key, for every type but `bedrock` and `ollama`. */
  readonly apiKey?: string;
  /** The default model; for `azure`, the deployment used by default. */
  readonly model?: string;
  /** `ollama`: the server URL (`OLLAMA_BASE_URL`). */
  readonly host?: string;
  /** `bedrock`: the AWS region (`AWS_REGION`). */
  readonly region?: string;
  /** `azure`: the resource name (`AZURE_OPENAI_RESOURCE`). */
  readonly resourceName?: string;
  /** `azure`: the deployment (`AZURE_OPENAI_DEPLOYMENT`). */
  readonly deployment?: string;
  /** `azure`: the API version (`AZURE_OPENAI_API_VERSION`). */
  readonly apiVersion?: string;
}

/** The required variables of `type` that are unset or blank in `env`. */
export function missingProviderEnvironment(
  type: ProviderName,
  env: NodeJS.ProcessEnv
): string[] {
  return PROVIDER_ENVIRONMENT[type].required.filter(
    (name) => !env[name]?.trim()
  );
}

/** `the X environment variable`, or `the X, Y and Z environment variables`. */
export function describeEnvironment(names: readonly string[]): string {
  if (names.length === 1) return `the ${names[0]} environment variable`;
  return `the ${names.slice(0, -1).join(', ')} and ${names.at(-1)} environment variables`;
}

/**
 * The settings of `type` from `env`, or the required variables that are
 * missing. Values are trimmed; none is ever echoed in a refusal.
 */
export function readProviderSettings(
  type: ProviderName,
  env: NodeJS.ProcessEnv,
  model?: string
):
  | { readonly ok: true; readonly settings: ProviderSettings }
  | { readonly ok: false; readonly missing: readonly string[] } {
  const missing = missingProviderEnvironment(type, env);
  if (missing.length > 0) return { ok: false, missing };

  const read = (name: string): string | undefined =>
    env[name]?.trim() || undefined;
  const withModel = model !== undefined ? { model } : {};

  switch (type) {
    case 'azure':
      return {
        ok: true,
        settings: {
          apiKey: read('AZURE_OPENAI_API_KEY'),
          resourceName: read('AZURE_OPENAI_RESOURCE'),
          deployment: read('AZURE_OPENAI_DEPLOYMENT'),
          ...(read('AZURE_OPENAI_API_VERSION')
            ? { apiVersion: read('AZURE_OPENAI_API_VERSION') }
            : {}),
          ...withModel,
        },
      };
    case 'bedrock':
      return {
        ok: true,
        settings: { region: read('AWS_REGION'), ...withModel },
      };
    case 'ollama':
      return {
        ok: true,
        settings: {
          ...(read('OLLAMA_BASE_URL') ? { host: read('OLLAMA_BASE_URL') } : {}),
          ...withModel,
        },
      };
    default:
      return {
        ok: true,
        settings: {
          apiKey: read(PROVIDER_ENVIRONMENT[type].required[0]!),
          ...withModel,
        },
      };
  }
}

export interface RunOptions {
  /** Workflow to run; optional when the file declares exactly one. */
  readonly workflow?: string;
  /** Workflow input text. */
  readonly input?: string;
  /** File whose content is the workflow input. */
  readonly inputFile?: string;
  /**
   * Image files sent with the input (`--image`, repeatable, ADR-064): to
   * every persona and team the workflow invokes — or only to the steps its
   * `images: [ … ]` names (A1) — each of which must have a provider that
   * declares vision. A resumed run must be given the same ones.
   */
  readonly images?: readonly string[];
  /**
   * A type of {@link PROVIDER_TYPES}; `anthropic` or `openai` is detected
   * from the environment when absent.
   */
  readonly provider?: string;
  /**
   * Named providers, `<name>=<type>` each (`--provider-name`,
   * repeatable): the providers a file names by `provider: "<name>"` or in a
   * `providers { }` block (ADR-011). See {@link parseNamedProviders}.
   */
  readonly namedProviders?: readonly string[];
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
  /**
   * `--caller <id>`: the caller the run is made as (ADR-066 R1) — what a
   * capability handler reads and an `experiment` assigns by (ADR-067 D6).
   * The host's word for who asks: `pcl run` authenticates nobody, so it is
   * an identity the operator asserts, as `SendOptions.caller` is a host's.
   */
  readonly caller?: string;
  /**
   * `--observations <file>`: appends one `pcl.observation.v1` line per
   * verified outcome (ADR-067 D2) — what `pcl fit` and `pcl experiment
   * report` read. A line that cannot be written fails the run.
   */
  readonly observations?: string;
  /**
   * Verifier registrations, repeatable (`--verifiers`): each entry is either
   * `<id>=builtin[:<args>]`, registering one of PCL's reference verifiers
   * (`src/verifiers`) without a configuration file, or a path to a JSON file
   * of `process`/`container` verifiers. See {@link buildVerifierRegistry}.
   */
  readonly verifiers?: readonly string[];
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
  /**
   * Records this run's checkpoint under `<project>/.pcl/checkpoints`
   * (ADR-055, `--checkpoints`), so a crash, a provider outage or Ctrl+C can
   * be carried on later with `--resume <runId>` without running a completed
   * step again. Off by default: a checkpoint holds the run's full input and
   * every step's output, so recording it is the operator's call, never the
   * default merely because a `.pcl/` directory exists (see
   * `src/cli/utils/checkpoint-store.ts`). Implied when `--resume` is given.
   */
  readonly checkpoints?: boolean;
  /**
   * How long a checkpoint is kept after its last write (`--checkpoint-
   * retention`, `<n>ms|s|m|h`), after which it is erased when the store next
   * opens. Defaults to 24 hours. Meaningless without `--checkpoints` or
   * `--resume`.
   */
  readonly checkpointRetention?: string;
  /**
   * Resumes run `<runId>` from its checkpoint (`--resume`, ADR-055) instead
   * of starting a new run: the workflow, input, arguments and request
   * metadata all come from the checkpoint's header, never from `--workflow`,
   * `--input` or `--input-file`, which are refused together with it. Every
   * step the run already completed answers from its recorded output — no
   * model call, no capability, no hook; the first one it did not complete
   * runs live, and so does everything after it. Implies `--checkpoints`: the
   * resumed run keeps recording its own checkpoint, so a resume interrupted
   * in turn is resumed the same way.
   */
  readonly resume?: string;
  /**
   * Detached signatures `pcl sign` wrote (`--signatures`, repeatable), the
   * public keys trusted for them (`--trusted-signer <label>=<pub>`) and
   * `--require-hybrid` (ADR-012). Given, every persona the program loads
   * must verify; a `risk: critical` persona does not load without them
   * (ADR-030 D23). Read by `openSignatureTrust`.
   */
  readonly signatures?: readonly string[];
  readonly trustedSigners?: readonly string[];
  readonly requireHybrid?: boolean;
}

export interface RunDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly createProvider?: (
    name: ProviderName,
    settings: ProviderSettings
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
  /** Ends the metrics and trace subscriptions, releasing their gauges and open spans. */
  const observing: (() => void)[] = [];

  try {
    // Compile ─────────────────────────────────────────────────────────────────
    const path = resolve(cwd, file);
    if (!existsSync(path)) {
      throw new UsageError(`File not found: ${file}`);
    }
    const source = readSourceText(path);

    // `pcl check`'s loader: the format by extension (ADR-006), each import
    // resolved and checked, every file reported against itself (ADR-037).
    const loaded = loadProgramFile(path, source, { display: file });
    const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
    const warnings = loaded.files.flatMap((loadedFile) => loadedFile.warnings);
    if (errors.length > 0 || warnings.length > 0) {
      reportLoadedDiagnostics(loaded.files);
    }
    if (!loaded.ok || (options.strict && strictWarnings(warnings).length > 0)) {
      return RUN_EXIT.FAILED;
    }

    // Configuration ───────────────────────────────────────────────────────────
    // `--resume <runId>` (ADR-055): the workflow, input, arguments and
    // request metadata all come from the run's own checkpoint, never from
    // `--workflow`/`--input`/`--input-file` — naming both is refused rather
    // than silently preferring one, since either reading would be a guess.
    const resumeRunId = options.resume;
    if (resumeRunId !== undefined && resumeRunId.trim() === '') {
      throw new UsageError('--resume needs a run id');
    }
    if (resumeRunId !== undefined) {
      const conflicting = (
        [
          [options.workflow !== undefined, '--workflow'],
          [options.input !== undefined, '--input'],
          [options.inputFile !== undefined, '--input-file'],
        ] as const
      )
        .filter(([given]) => given)
        .map(([, flag]) => flag);
      if (conflicting.length > 0) {
        throw new UsageError(
          `--resume cannot be combined with ${conflicting.join(', ')}: a resumed run's workflow and input come from its own checkpoint, not from the command line`
        );
      }
    }
    // One duration syntax for `--checkpoint-retention`, as `pcl serve http
    // --timeout` already uses for its own durations.
    let checkpointRetainMs: number | undefined;
    if (options.checkpointRetention !== undefined) {
      const parsed = parseDuration(options.checkpointRetention);
      if (parsed === null) {
        throw new UsageError(
          `Invalid --checkpoint-retention "${options.checkpointRetention}": expected <n>ms, <n>s, <n>m or <n>h, e.g. 24h`
        );
      }
      checkpointRetainMs = parsed;
    }
    // `--resume` implies `--checkpoints`: the resumed run keeps recording its
    // own checkpoint, exactly as the run it continues did.
    const checkpointsEnabled =
      options.checkpoints === true || resumeRunId !== undefined;

    // `workflow`/`input` come from `--workflow`/the file's one declared
    // workflow and from `--input`/`--input-file`, exactly as they always
    // did — except when resuming, where both instead come from the run's own
    // checkpoint header once `checkResume` reads it (below), and are left
    // unresolved here so a bad `--workflow` never fails a resume that never
    // reads it.
    let workflow = '';
    let input: unknown = '';
    if (resumeRunId === undefined) {
      workflow = selectWorkflow(
        loaded.entry.program
          ? programAsLoaded(loaded.entry.program).statements
          : [],
        loaded.program.statements,
        options
      );
      input = inputForWorkflow(
        readInput(options, cwd),
        workflow,
        loaded.program.statements
      );
    }
    const request = parseRequestPairs(options.request ?? []);
    let images: ReturnType<typeof readImageFiles> | undefined;
    try {
      images =
        options.images !== undefined && options.images.length > 0
          ? readImageFiles(options.images, cwd)
          : undefined;
    } catch (error) {
      if (error instanceof ImageFileError) throw new UsageError(error.message);
      throw error;
    }
    const tierModels = parseTierModels(options.tiers ?? []);
    const workspace = resolveWorkspace(options.workspace, cwd);
    const verifiers = buildVerifierRegistry(options.verifiers, cwd);
    const providerName = selectProvider(options.provider, env);
    const provider = (deps.createProvider ?? createSdkProvider)(
      providerName,
      providerSettings(providerName, env, options.model)
    );
    const namedProviders = parseNamedProviders(
      options.namedProviders ?? [],
      env,
      deps.createProvider ?? createSdkProvider
    );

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

    // Where this run's checkpoint lives (ADR-055, `--checkpoints`/`--resume`):
    // opened only when asked, never merely because `.pcl/` exists (a
    // checkpoint records the run's full input and every step's output).
    const checkpointsOpened = openCheckpointStore({
      from: dirname(path),
      env,
      enabled: checkpointsEnabled,
      ...(checkpointRetainMs !== undefined
        ? { retainMs: checkpointRetainMs }
        : {}),
      warn: (line) => err(color('yellow', line)),
    });
    if ('error' in checkpointsOpened) {
      err(color('red', `Error: ${checkpointsOpened.error}`));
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
    const observationsOpened =
      options.observations !== undefined
        ? openObservationsFile(options.observations, cwd)
        : null;
    if (observationsOpened !== null && 'error' in observationsOpened) {
      err(color('red', `Error: ${observationsOpened.error}`));
      return RUN_EXIT.USAGE;
    }
    const recorder =
      observationsOpened === null
        ? null
        : new ObservationRecorder(observationsOpened.sink, 'run');
    const signed = openSignatureTrust(options, cwd);
    if ('error' in signed) throw new UsageError(signed.error);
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
      ...(signed.trust ?? {}),
      ...stores,
      ...(opened.capabilities.size > 0
        ? { capabilities: opened.capabilities }
        : {}),
      // The project's resolvers (ADR-015 A17); the shipped ones the runtime
      // registers itself, and a collision is refused at createRuntime.
      ...(opened.resolvers.ids().length > 0
        ? { projectResolvers: opened.resolvers }
        : {}),
      ...(namedProviders.size > 0 ? { providers: namedProviders } : {}),
      ...(checkpointsOpened.store !== undefined
        ? { checkpoints: checkpointsOpened.store }
        : {}),
    });
    runtime.setDefaultProvider(provider);
    // Subscribed before the program loads, as `pcl serve http` does, so the
    // personas the load activates are counted. Without `initTelemetry` the
    // global meter and tracer are no-ops and this records nothing.
    observing.push(recordRuntimeMetrics(runtime), traceWorkflows(runtime));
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
    if (recorder !== null) runtime.on(recorder.record);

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
      if (resumeRunId !== undefined) {
        // Checked before anything runs ({@link Runtime.checkResume}): no
        // checkpoint, already ended, still running, program changed, or a
        // step that may have half-run an effect. Thrown as-is — every
        // refusal is a `WorkflowConfigurationError`, which the catch below
        // already reports as `Error: …` and exits {@link RUN_EXIT.USAGE}.
        const plan = runtime.checkResume(resumeRunId);
        if (!plan.ok) throw plan.error;
        workflow = plan.value.header.workflow;
        result = await runtime.resumeWorkflow(resumeRunId, {
          signal: controller.signal,
          awaitBackground: true,
          ...(images !== undefined && { images }),
          // A resumed run that reaches an experiment needs its caller too
          // (ADR-067 D6): the same caller takes the same arm.
          ...(options.caller !== undefined && { caller: options.caller }),
        });
      } else {
        result = await runtime.runWorkflow(workflow, input, {
          signal: controller.signal,
          workspace,
          // `pcl run` exits when it reports: a background branch (`A ~> B`)
          // is awaited first, or the exit would cut it short with no event —
          // its failure is printed, and its tokens are counted.
          awaitBackground: true,
          // Validated by the runtime, before the first step, with the code
          // that validates a host's call — never by a second validator here.
          ...(request !== undefined && { request: request as never }),
          ...(images !== undefined && { images }),
          // Validated by the runtime (`withCaller`), like a host's caller.
          ...(options.caller !== undefined && { caller: options.caller }),
        });
      }
    } finally {
      if (deps.signal) deps.signal.removeEventListener('abort', onSignal);
      else process.removeListener('SIGINT', onSignal);
      // The `post` hooks the run triggered finish before `pcl run` reports
      // and exits (ADR-027 D5): a process that exited under them would cut
      // a declared effect short, silently.
      await runtime.settleHooks();
    }

    // Observations with a hole in them bias every table fitted from them:
    // a line that could not be written fails the run (ADR-067 D2).
    const unrecorded = recorder?.failed() ?? null;
    if (unrecorded !== null) {
      err(
        color(
          'red',
          `Error: --observations ${options.observations}: a line could not be written (${unrecorded.message}); the observations of this run are incomplete`
        )
      );
      return RUN_EXIT.FAILED;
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
  } finally {
    for (const stop of observing) stop();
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

/**
 * The run's input, as the workflow declares it: the text as given when its
 * `input:` admits every text (`String`, `Any`, a union with one, or no
 * `input:`), else the JSON the text holds — `{ "rigor": "Audit" }` for
 * `input: { rigor: Rigor }`, which a text could never satisfy. Only parsed
 * here: what it may hold is the runtime's to check, by the check every host
 * call goes through (ADR-043 D7).
 */
function inputForWorkflow(
  text: string,
  workflow: string,
  statements: readonly AST.Statement[]
): unknown {
  const declaration = statements.find(
    (statement): statement is WorkflowDeclaration =>
      statement.kind === 'WorkflowDeclaration' &&
      (statement as WorkflowDeclaration).id.name === workflow
  );
  const reading =
    declaration === undefined
      ? null
      : workflowInputReader(statements)(declaration);
  if (reading === null || !reading.ok || admitsEveryText(reading.type)) {
    return text;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UsageError(
      `Workflow "${workflow}" takes input ${inputTypeSource(reading.type)}: --input and --input-file are read as JSON for it, and the text given is not valid JSON`
    );
  }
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

/**
 * The provider type a command runs with. Named (`--provider <type>`), it must
 * be a type of {@link PROVIDER_TYPES} whose environment is complete. Not
 * named, it is the first of {@link DETECTED_PROVIDERS} whose key is set.
 */
export function selectProvider(
  requested: string | undefined,
  env: NodeJS.ProcessEnv
): ProviderName {
  if (requested !== undefined) {
    if (!isProviderName(requested)) {
      throw new UsageError(
        `Unknown provider "${requested}": expected ${PROVIDER_TYPE_LIST}`
      );
    }
    const missing = missingProviderEnvironment(requested, env);
    if (missing.length > 0) {
      throw new UsageError(
        `Provider "${requested}" requires ${describeEnvironment(missing)}`
      );
    }
    return requested;
  }
  const detected = DETECTED_PROVIDERS.find(
    (type) => missingProviderEnvironment(type, env).length === 0
  );
  if (detected) return detected;
  throw new UsageError(
    `No AI provider configured: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one of ${PROVIDER_TYPE_LIST} with --provider (credentials are never read from arguments)`
  );
}

/**
 * The settings of `type` from the environment, refused by name when a
 * required variable is missing. The one reading for `pcl run`, `pcl cmd`,
 * `pcl repl` and both servers, so none can read a provider differently.
 */
export function providerSettings(
  type: ProviderName,
  env: NodeJS.ProcessEnv,
  model?: string
): ProviderSettings {
  const read = readProviderSettings(type, env, model);
  if (!read.ok) {
    throw new UsageError(
      `Provider "${type}" requires ${describeEnvironment(read.missing)}`
    );
  }
  return read.settings;
}

/**
 * Builds the map `createRuntime({ providers })` reads from `<name>=type`
 * specs: the registry a persona's bare `provider: "<name>"` field, or a
 * `providers { chain/route/fuse }` block, resolves against (ADR-011).
 * `--provider`/`setDefaultProvider` never satisfies this — it is a
 * *different* lookup, keyed by the declared name, not by "the" provider —
 * so a file declaring `provider: "claude"` is refused at load until `claude`
 * is registered here, however the default provider is configured.
 *
 * The one reader of a provider registration, whatever wrote it:
 * `--provider-name <name>=<type>` (repeatable) on `pcl run`, `pcl cmd`,
 * `pcl repl`, `pcl serve mcp` and `pcl serve http`, and `pcl repl`'s
 * `.provider <name> <type>` (`./session`). The refusals are the same
 * everywhere: a malformed pair, a type not in {@link PROVIDER_TYPES}, a name
 * given twice, a type whose environment is incomplete. `createRuntime({
 * providers })` is read once, at construction, which is why a registration
 * is a launch option and the REPL's `.provider` reopens its session.
 */
export function parseNamedProviders(
  specs: readonly string[],
  env: NodeJS.ProcessEnv,
  createProvider: (
    name: ProviderName,
    settings: ProviderSettings
  ) => AIProvider = createSdkProvider
): ReadonlyMap<string, AIProvider> {
  const providers = new Map<string, AIProvider>();
  for (const spec of specs) {
    const separator = spec.indexOf('=');
    const name = spec.slice(0, separator).trim();
    const type = spec.slice(separator + 1).trim();
    if (separator < 0 || name === '') {
      throw new UsageError(
        `Invalid provider registration "${spec}": expected <name>=<type>, the type one of ${PROVIDER_TYPE_LIST}`
      );
    }
    if (!isProviderName(type)) {
      throw new UsageError(
        `Invalid provider registration "${spec}": "${type}" is not one of ${PROVIDER_TYPE_LIST}`
      );
    }
    if (providers.has(name)) {
      throw new UsageError(`Provider "${name}" is registered twice`);
    }
    const read = readProviderSettings(type, env);
    if (!read.ok) {
      throw new UsageError(
        `Registering "${name}" as ${type} requires ${describeEnvironment(read.missing)}`
      );
    }
    providers.set(name, createProvider(type, read.settings));
  }
  return providers;
}

/**
 * Builds the runtime provider of a type from its settings. Exported so
 * `pcl repl`, `pcl <command>` and the servers attach a provider exactly as
 * `pcl run` does, rather than growing a second construction that can drift
 * from it.
 *
 * A provider that refuses its configuration (an Azure resource name that is
 * not a host label, an Ollama URL that is not http(s), a malformed AWS
 * region) is a usage error: nothing has run, and the operator fixes the
 * environment. The refusal names the variable, never its value.
 */
export function createSdkProvider(
  name: ProviderName,
  settings: ProviderSettings
): AIProvider {
  const need = (value: string | undefined, variable: string): string => {
    if (value === undefined) {
      throw new UsageError(
        `Provider "${name}" requires ${describeEnvironment([variable])}`
      );
    }
    return value;
  };
  const defaultModel =
    settings.model !== undefined ? { defaultModel: settings.model } : {};
  const key = () =>
    need(settings.apiKey, PROVIDER_ENVIRONMENT[name].required[0]!);

  try {
    switch (name) {
      case 'anthropic':
        return new AnthropicProvider({ apiKey: key(), ...defaultModel });
      case 'openai':
        return new OpenAIProvider({ apiKey: key(), ...defaultModel });
      case 'gemini':
        return new GeminiProvider({ apiKey: key(), ...defaultModel });
      case 'mistral':
        return new MistralProvider({ apiKey: key(), ...defaultModel });
      case 'deepseek':
        return new DeepSeekProvider({ apiKey: key(), ...defaultModel });
      case 'groq':
        return new GroqProvider({ apiKey: key(), ...defaultModel });
      case 'cohere':
        return new CohereProvider({ apiKey: key(), ...defaultModel });
      case 'azure':
        // On Azure a model is a deployment: `--model` names the one used when
        // a persona names none, in place of AZURE_OPENAI_DEPLOYMENT.
        return new AzureOpenAIProvider({
          apiKey: key(),
          resourceName: need(settings.resourceName, 'AZURE_OPENAI_RESOURCE'),
          deployment:
            settings.model ??
            need(settings.deployment, 'AZURE_OPENAI_DEPLOYMENT'),
          ...(settings.apiVersion ? { apiVersion: settings.apiVersion } : {}),
        });
      case 'bedrock':
        return new BedrockProvider({
          region: need(settings.region, 'AWS_REGION'),
          ...defaultModel,
        });
      case 'ollama':
        return new OllamaProvider({
          ...(settings.host ? { host: settings.host } : {}),
          ...defaultModel,
        });
    }
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(
      `Provider "${name}" refused its configuration: ${error instanceof Error ? error.message : String(error)}`
    );
  }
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
 * Loads the `process`/`container` verifiers of a JSON configuration file.
 * Relative `cwd` values of process verifiers are resolved against the
 * configuration file's directory.
 */
function loadVerifierConfigFile(path: string): Verifier[] {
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
    return parsed.data.verifiers.map((entry): Verifier => {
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
    });
  } catch (error) {
    throw new UsageError(
      `Invalid verifier configuration ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Ids `--verifiers <id>=builtin[:<args>]` and the REPL's `.verifier <id>
 * builtin[:<args>]` can name: the reference verifiers PCL ships
 * (`src/verifiers`), registrable without a JSON configuration file.
 */
export const BUILTIN_VERIFIER_IDS = [
  'output.no-secrets',
  'output.tool-allowlist',
] as const;

/** Matches `<id>=builtin` or `<id>=builtin:<args>`, never a file path. */
const BUILTIN_VERIFIER_SPEC = /^([^=]+)=builtin(?::(.*))?$/;

/**
 * `output.tool-allowlist=builtin:<args>`, where `<args>` is a bare
 * comma-separated list (read as the allowlist, matching the persona's own
 * `tools.allowlist` shorthand) or `allow=<ids>` and/or `deny=<ids>` joined by
 * `;` — e.g. `builtin:ReadFile,WriteFile` or
 * `builtin:allow=ReadFile,WriteFile;deny=Deploy,db.migrate`.
 *
 * This verifier decides a *claim* the persona's output makes about itself
 * (ADR-005 D6): the policy named here is the host's own, independent of any
 * `tools { }` block a loaded persona declares, and the two are expected to
 * agree only because the operator configured them to.
 */
function parseToolPolicySpec(id: string, args: string): ToolPolicy {
  if (args === '') {
    throw new UsageError(
      `Invalid verifier "${id}=builtin": output.tool-allowlist needs an allowlist, a denylist, or both — e.g. ${id}=builtin:ReadFile,WriteFile or ${id}=builtin:allow=ReadFile,WriteFile;deny=Deploy`
    );
  }
  let allow: string[] | undefined;
  let deny: string[] | undefined;
  for (const segment of args.split(';')) {
    const separator = segment.indexOf('=');
    const key = separator < 0 ? 'allow' : segment.slice(0, separator).trim();
    const list = (separator < 0 ? segment : segment.slice(separator + 1))
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (key === 'allow') {
      if (allow !== undefined) {
        throw new UsageError(
          `Invalid verifier "${id}=builtin:${args}": "allow" is given twice`
        );
      }
      allow = list;
    } else if (key === 'deny') {
      if (deny !== undefined) {
        throw new UsageError(
          `Invalid verifier "${id}=builtin:${args}": "deny" is given twice`
        );
      }
      deny = list;
    } else {
      throw new UsageError(
        `Invalid verifier "${id}=builtin:${args}": "${key}" is neither "allow" nor "deny"`
      );
    }
  }
  return {
    allowlist: allow ?? null,
    ...(deny !== undefined ? { denylist: deny } : {}),
  };
}

/** Builds the one of {@link BUILTIN_VERIFIER_IDS} named by `id`, from `args`. */
function createBuiltinVerifier(id: string, args: string): Verifier {
  switch (id) {
    case 'output.no-secrets':
      if (args !== '') {
        throw new UsageError(
          `Invalid verifier "${id}=builtin:${args}": output.no-secrets takes no arguments; write ${id}=builtin`
        );
      }
      return createNoSecretsVerifier();
    case 'output.tool-allowlist':
      try {
        return createToolAllowlistVerifier(parseToolPolicySpec(id, args));
      } catch (error) {
        if (error instanceof UsageError) throw error;
        throw new UsageError(
          `Invalid verifier "${id}=builtin:${args}": ${error instanceof Error ? error.message : String(error)}`
        );
      }
    default:
      throw new UsageError(
        `"${id}" is not a builtin verifier: expected one of ${BUILTIN_VERIFIER_IDS.join(', ')}`
      );
  }
}

/**
 * Builds the `VerifierRegistry` `createRuntime({ verifiers })` reads from
 * `--verifiers` (repeatable). Each entry is either:
 *
 * - `<id>=builtin[:<args>]` — one of {@link BUILTIN_VERIFIER_IDS}, registered
 *   without a configuration file (e.g. `output.no-secrets=builtin`,
 *   `output.tool-allowlist=builtin:ReadFile,WriteFile`); or
 * - a path to a JSON file of `process`/`container` verifiers
 *   ({@link loadVerifierConfigFile}).
 *
 * Entries are merged into one registry; `VerifierRegistry.register` refuses a
 * second verifier under the same id, whichever source it came from.
 *
 * The one builder of `--verifiers`, whatever wrote it: `pcl run`, `pcl cmd`,
 * `pcl repl` (and its `.verifier <id> builtin[:<args>]`, `./session`), `pcl
 * serve mcp` and `pcl serve http`.
 */
export function buildVerifierRegistry(
  specs: readonly string[] | undefined,
  cwd: string
): VerifierRegistry {
  const verifiers: Verifier[] = [];
  for (const spec of specs ?? []) {
    const builtin = BUILTIN_VERIFIER_SPEC.exec(spec);
    if (builtin) {
      verifiers.push(createBuiltinVerifier(builtin[1]!, builtin[2] ?? ''));
    } else {
      verifiers.push(...loadVerifierConfigFile(resolve(cwd, spec)));
    }
  }
  try {
    return new VerifierRegistry(verifiers);
  } catch (error) {
    throw new UsageError(
      error instanceof Error ? error.message : String(error)
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              OUTPUT
// ═══════════════════════════════════════════════════════════════════════════════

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
