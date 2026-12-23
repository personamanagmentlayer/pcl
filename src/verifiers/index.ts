/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Reference Verifiers
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Host-side verifier implementations for `gate(...)` steps. Hosts register
 * them explicitly; PCL files only name them.
 *
 * - {@link createProcessVerifier} runs a fixed command without a shell, with an
 *   environment allowlist, a timeout that kills the process tree, and an
 *   output cap. It removes injection vectors but is NOT a sandbox: the command
 *   runs with the host's privileges.
 * - {@link createContainerVerifier} runs the check in a container without
 *   network, with a read-only root filesystem, no capabilities, no privilege
 *   escalation and resource limits. Isolation strength depends on the
 *   container engine (rootless mode recommended). Images must be pinned by
 *   digest unless explicitly allowed otherwise (supply chain, OWASP A03).
 *
 * Model output (the gate subject) is never interpolated into a command line.
 *
 * This module uses `child_process` and is deliberately kept out of the
 * compiler and runtime entry points.
 *
 * @module @pcl/verifiers
 */

import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  isValidVerifierId,
  type Verifier,
  type VerifierContext,
  type VerifierResult,
} from '../runtime/gates';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROCESS RUNNER
// ═══════════════════════════════════════════════════════════════════════════════

export interface ProcessRunRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly signal: AbortSignal;
  /** Extra cleanup when the process is stopped (e.g. `docker kill`). */
  readonly onStop?: () => Promise<void>;
}

export interface ProcessRunResult {
  readonly exitCode: number | null;
  readonly output: string;
  readonly outputBytes: number;
  readonly outputSha256: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly outputLimitExceeded: boolean;
  readonly spawnError: string | null;
  readonly durationMs: number;
}

export type ProcessRunner = (
  request: ProcessRunRequest
) => Promise<ProcessRunResult>;

/** Runs a process without a shell and collects stdout and stderr together. */
export const runProcess: ProcessRunner = (request) =>
  new Promise((resolvePromise) => {
    const started = Date.now();
    const chunks: Buffer[] = [];
    const hash = createHash('sha256');
    let bytes = 0;
    let timedOut = false;
    let aborted = false;
    let outputLimitExceeded = false;
    let spawnError: string | null = null;
    let stopping = false;

    const child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: { ...request.env },
      shell: false,
      windowsHide: true,
      // A process group lets a timeout stop the whole tree on POSIX.
      detached: process.platform !== 'win32',
      stdio: [request.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });

    const stop = () => {
      if (stopping) return;
      stopping = true;
      killTree(child.pid);
      void request.onStop?.().catch(() => undefined);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, request.timeoutMs);

    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (request.signal.aborted) onAbort();
    else request.signal.addEventListener('abort', onAbort, { once: true });

    const collect = (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.length;
      if (bytes > request.maxOutputBytes) {
        outputLimitExceeded = true;
        stop();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    if (request.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(request.stdin);
    }

    child.on('error', (error) => {
      spawnError = error.message;
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', onAbort);
      resolvePromise({
        exitCode: code,
        output: Buffer.concat(chunks).toString('utf8'),
        outputBytes: bytes,
        outputSha256: hash.digest('hex'),
        timedOut,
        aborted,
        outputLimitExceeded,
        spawnError,
        durationMs: Date.now() - started,
      });
    });
  });

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    execFile(
      'taskkill',
      ['/pid', String(pid), '/T', '/F'],
      { windowsHide: true },
      () => undefined
    );
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PROCESS VERIFIER
// ═══════════════════════════════════════════════════════════════════════════════

export interface ProcessVerifierOptions {
  readonly id: string;
  /** Executable (absolute path recommended). Never run through a shell. */
  readonly command: string;
  readonly args?: readonly string[];
  /** `workspace` runs in `VerifierContext.workspace`, which is then required. */
  readonly cwd?: 'workspace' | string;
  /** Environment variables set explicitly. */
  readonly env?: Readonly<Record<string, string>>;
  /** Names copied from the host environment. Default: PATH, SystemRoot. */
  readonly inheritEnv?: readonly string[];
  /** Write the gate subject to stdin. Default: false. */
  readonly passSubjectOnStdin?: boolean;
  /** Default: 120 000 ms. */
  readonly timeoutMs?: number;
  /** Default: 1 MiB. */
  readonly maxOutputBytes?: number;
  /** Exit codes meaning "pass". Default: [0]. */
  readonly passExitCodes?: readonly number[];
  /** Injectable for tests. */
  readonly runner?: ProcessRunner;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const SUMMARY_TAIL_CHARS = 4_000;
/** Lets the process-level timeout report first, before the gate timeout. */
const GATE_TIMEOUT_GRACE_MS = 5_000;

export function createProcessVerifier(
  options: ProcessVerifierOptions
): Verifier {
  validateCommon(options.id, options.timeoutMs, options.maxOutputBytes);
  validateCommand(options.command);
  for (const arg of options.args ?? []) {
    if (typeof arg !== 'string') {
      throw new TypeError(
        `Verifier "${options.id}": arguments must be strings`
      );
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const runner = options.runner ?? runProcess;
  const passExitCodes = options.passExitCodes ?? [0];

  return {
    id: options.id,
    timeoutMs: timeoutMs + GATE_TIMEOUT_GRACE_MS,
    async run(context: VerifierContext): Promise<VerifierResult> {
      let cwd: string | undefined;
      if (options.cwd === 'workspace') {
        if (!context.workspace) {
          return {
            status: 'error',
            summary: `Verifier "${options.id}" requires a workspace, but none was provided`,
          };
        }
        cwd = context.workspace;
      } else {
        cwd = options.cwd;
      }

      const result = await runner({
        command: options.command,
        args: options.args ?? [],
        cwd,
        env: buildEnv(
          options.inheritEnv ?? ['PATH', 'SystemRoot'],
          options.env ?? {}
        ),
        stdin: options.passSubjectOnStdin ? context.subject : undefined,
        timeoutMs,
        maxOutputBytes,
        signal: context.signal,
      });

      return toVerifierResult(result, {
        passExitCodes,
        timeoutMs,
        maxOutputBytes,
        evidence: { command: options.command, args: options.args ?? [] },
      });
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONTAINER VERIFIER
// ═══════════════════════════════════════════════════════════════════════════════

export interface ContainerVerifierOptions {
  readonly id: string;
  /** Image reference; must be pinned by digest unless allowUnpinnedImage. */
  readonly image: string;
  /** Command run inside the container. */
  readonly command: readonly string[];
  /** Container engine executable. Default: docker. */
  readonly engine?: string;
  readonly allowUnpinnedImage?: boolean;
  /** Where the workspace is mounted, read-only. Default: /workspace. */
  readonly mountPath?: string;
  /** Default: 1g. */
  readonly memory?: string;
  /** Default: 1. */
  readonly cpus?: string;
  /** Default: 256. */
  readonly pidsLimit?: number;
  /** Default: 65534:65534 (nobody). */
  readonly user?: string;
  /** Size of the writable /tmp tmpfs. Default: 256m. */
  readonly tmpfsSize?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly passExitCodes?: readonly number[];
  /** Host variables the engine CLI needs. */
  readonly inheritEnv?: readonly string[];
  /** Injectable for tests. */
  readonly runner?: ProcessRunner;
}

const PINNED_IMAGE = /^[a-z0-9][a-z0-9._\-/:]*@sha256:[a-f0-9]{64}$/;
const IMAGE_REFERENCE = /^[a-z0-9][a-z0-9._\-/:@]*$/;
const RESOURCE_VALUE = /^[0-9]+(?:\.[0-9]+)?[a-z]?$/i;
const USER_VALUE = /^[0-9]+(?::[0-9]+)?$/;

export function createContainerVerifier(
  options: ContainerVerifierOptions
): Verifier {
  validateCommon(options.id, options.timeoutMs, options.maxOutputBytes);
  const engine = options.engine ?? 'docker';
  validateCommand(engine);

  if (
    options.allowUnpinnedImage
      ? !IMAGE_REFERENCE.test(options.image)
      : !PINNED_IMAGE.test(options.image)
  ) {
    throw new Error(
      options.allowUnpinnedImage
        ? `Verifier "${options.id}": invalid image reference "${options.image}"`
        : `Verifier "${options.id}": image must be pinned by digest (name@sha256:<64 hex>), got "${options.image}"`
    );
  }
  if (
    options.command.length === 0 ||
    options.command.some((part) => typeof part !== 'string')
  ) {
    throw new Error(
      `Verifier "${options.id}": command must be a non-empty list of strings`
    );
  }

  const settings = {
    mountPath: options.mountPath ?? '/workspace',
    memory: options.memory ?? '1g',
    cpus: options.cpus ?? '1',
    pidsLimit: options.pidsLimit ?? 256,
    user: options.user ?? '65534:65534',
    tmpfsSize: options.tmpfsSize ?? '256m',
  };
  if (!/^\/[A-Za-z0-9._\-/]*$/.test(settings.mountPath)) {
    throw new Error(
      `Verifier "${options.id}": mountPath must be an absolute POSIX path`
    );
  }
  for (const [label, value] of [
    ['memory', settings.memory],
    ['cpus', settings.cpus],
    ['tmpfsSize', settings.tmpfsSize],
  ] as const) {
    if (!RESOURCE_VALUE.test(value)) {
      throw new Error(`Verifier "${options.id}": invalid ${label} "${value}"`);
    }
  }
  if (!Number.isInteger(settings.pidsLimit) || settings.pidsLimit < 1) {
    throw new Error(
      `Verifier "${options.id}": pidsLimit must be a positive integer`
    );
  }
  if (!USER_VALUE.test(settings.user)) {
    throw new Error(
      `Verifier "${options.id}": user must be numeric (uid or uid:gid)`
    );
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const runner = options.runner ?? runProcess;
  const env = () =>
    buildEnv(
      options.inheritEnv ?? [
        'PATH',
        'SystemRoot',
        'HOME',
        'USERPROFILE',
        'DOCKER_HOST',
        'DOCKER_CONFIG',
        'DOCKER_CONTEXT',
        'XDG_RUNTIME_DIR',
      ],
      {}
    );

  return {
    id: options.id,
    timeoutMs: timeoutMs + GATE_TIMEOUT_GRACE_MS,
    async run(context: VerifierContext): Promise<VerifierResult> {
      if (!context.workspace) {
        return {
          status: 'error',
          summary: `Verifier "${options.id}" requires a workspace, but none was provided`,
        };
      }
      if (context.workspace.includes(',')) {
        return {
          status: 'error',
          summary: `Verifier "${options.id}": workspace paths containing "," cannot be mounted safely`,
        };
      }

      const name = `pcl-verify-${randomUUID()}`;
      const args = buildContainerRunArgs({
        name,
        image: options.image,
        command: options.command,
        workspace: context.workspace,
        ...settings,
      });

      const result = await runner({
        command: engine,
        args,
        env: env(),
        timeoutMs,
        maxOutputBytes,
        signal: context.signal,
        // Killing the engine client does not stop the container.
        onStop: () =>
          new Promise((resolveStop) => {
            execFile(
              engine,
              ['kill', name],
              { windowsHide: true, env: env() },
              () => resolveStop()
            );
          }),
      });

      return toVerifierResult(result, {
        passExitCodes: options.passExitCodes ?? [0],
        timeoutMs,
        maxOutputBytes,
        evidence: { engine, image: options.image, command: options.command },
      });
    },
  };
}

export interface ContainerRunSpec {
  readonly name: string;
  readonly image: string;
  readonly command: readonly string[];
  readonly workspace: string;
  readonly mountPath: string;
  readonly memory: string;
  readonly cpus: string;
  readonly pidsLimit: number;
  readonly user: string;
  readonly tmpfsSize: string;
}

/** Arguments of `<engine> run` for an isolated, network-less verification. */
export function buildContainerRunArgs(spec: ContainerRunSpec): string[] {
  return [
    'run',
    '--rm',
    '--name',
    spec.name,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit',
    String(spec.pidsLimit),
    '--memory',
    spec.memory,
    '--cpus',
    spec.cpus,
    '--user',
    spec.user,
    '--tmpfs',
    `/tmp:rw,noexec,nosuid,size=${spec.tmpfsSize}`,
    '--mount',
    `type=bind,source=${spec.workspace},target=${spec.mountPath},readonly`,
    '--workdir',
    spec.mountPath,
    spec.image,
    ...spec.command,
  ];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function toVerifierResult(
  result: ProcessRunResult,
  context: {
    passExitCodes: readonly number[];
    timeoutMs: number;
    maxOutputBytes: number;
    evidence: Record<string, unknown>;
  }
): VerifierResult {
  const evidence = {
    ...context.evidence,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    outputBytes: result.outputBytes,
    outputSha256: result.outputSha256,
  };
  const tail =
    result.output.length > SUMMARY_TAIL_CHARS
      ? `[… earlier output omitted]\n${result.output.slice(-SUMMARY_TAIL_CHARS)}`
      : result.output;

  if (result.spawnError !== null) {
    return {
      status: 'error',
      summary: `Cannot start the verifier: ${result.spawnError}`,
      evidence,
    };
  }
  if (result.timedOut) {
    return {
      status: 'error',
      summary: `Verifier timed out after ${context.timeoutMs}ms\n${tail}`,
      evidence,
    };
  }
  if (result.aborted) {
    return { status: 'error', summary: 'Verification cancelled', evidence };
  }
  if (result.outputLimitExceeded) {
    return {
      status: 'error',
      summary: `Verifier output exceeded ${context.maxOutputBytes} bytes\n${tail}`,
      evidence,
    };
  }
  if (
    result.exitCode !== null &&
    context.passExitCodes.includes(result.exitCode)
  ) {
    return { status: 'pass', summary: tail, evidence };
  }
  return {
    status: 'fail',
    summary: `Exit code ${result.exitCode ?? 'none'}\n${tail}`,
    evidence,
  };
}

function buildEnv(
  inherit: readonly string[],
  explicit: Readonly<Record<string, string>>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of inherit) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...explicit };
}

function validateCommon(
  id: string,
  timeoutMs?: number,
  maxOutputBytes?: number
): void {
  if (!isValidVerifierId(id)) {
    throw new Error(`Invalid verifier id "${id}"`);
  }
  for (const [label, value] of [
    ['timeoutMs', timeoutMs],
    ['maxOutputBytes', maxOutputBytes],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      throw new Error(`Verifier "${id}": ${label} must be a positive integer`);
    }
  }
}

function validateCommand(command: string): void {
  if (
    typeof command !== 'string' ||
    command.trim() === '' ||
    command.startsWith('-')
  ) {
    throw new Error(`Invalid verifier command "${command}"`);
  }
  // Batch files cannot run without a shell on Windows; running them through
  // one would reintroduce command injection.
  if (/\.(?:cmd|bat)$/i.test(command)) {
    throw new Error(
      `Verifier command "${command}" is a batch file: invoke the underlying executable instead (e.g. node with a script path)`
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PURE VERIFIERS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * `output.no-secrets` and `output.tool-allowlist` inspect text in-process: no
 * child process, no container. They are re-exported here so hosts have one
 * place to look for reference verifiers, but each can be imported directly
 * from its own module by a host that does not want this module's
 * `child_process` dependency.
 */
export {
  assertEnforceablePolicy,
  buildToolPolicyPrompt,
  createToolAllowlistVerifier,
  findForbiddenToolCalls,
  MAX_TOOL_ID_LENGTH,
  TOOL_ANNOUNCEMENT_MAX_CHARS,
  TOOL_ANNOUNCEMENT_PATTERN,
  type ToolFinding,
  type ToolPolicy,
} from './tool-allowlist';

export {
  assertBoundedRules,
  createNoSecretsVerifier,
  findSecrets,
  MAX_MATCH_LENGTH,
  SECRET_RULES,
  type SecretFinding,
  type SecretRule,
} from './no-secrets';
