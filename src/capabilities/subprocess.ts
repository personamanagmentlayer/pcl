/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One protocol for every language that is not JavaScript
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D6. Go, Python, Rust and any executable implement a capability the
 * same way: **one JSON request on stdin, one JSON response on stdout.**
 *
 * ```json
 * { "capability": "analyze", "arguments": { "target": "…" }, "persona": "SEC" }
 * { "ok": true, "result": { "threats": ["…"], "riskScore": 7 } }
 * ```
 *
 * This is an execution surface, so every property it rests on is enforced here
 * and not described somewhere:
 *
 *   - **`argv` is an array, `shell: false`.** No string is ever handed to a
 *     shell, so there is nothing to quote and no argument to re-interpret.
 *     This is the difference from `gate: "npm test"`, which ADR-003 rejected.
 *   - **The environment is minimal and explicit.** Never `process.env`: the
 *     host's API keys, tokens and cloud credentials are not part of a
 *     capability's input. What a process gets is the short platform list a
 *     process needs merely to start, plus whatever the descriptor names.
 *   - **Bounded twice**: by time (default 30 s) and by output size. A bound
 *     reached kills the process and fails closed.
 *   - **Every failure is classified** (`CapabilityImplementationError.reason`),
 *     names the capability, and is never a repaired value. A timeout, a
 *     non-zero exit, unparsable stdout and `{"ok": false}` are four different
 *     answers to "what went wrong", and a caller that cannot tell them apart
 *     cannot act on any of them.
 *   - **`stderr` is logged, never interpreted.** It is the process's diagnostic
 *     channel; reading a result from it would mean a process that printed a
 *     warning changed what a persona read.
 *   - **The context's `AbortSignal` kills the process**, and every settle path
 *     goes through one `cleanup`, so an abandoned call leaves no process and no
 *     timer behind.
 *
 * The returned value still crosses `validateShape` in the runtime: the host is
 * trusted to run, not to return the declared shape.
 *
 * @module @pcl/capabilities/subprocess
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { CapabilityHandler } from '../runtime/capabilities';
import { sanitizeUntrustedText } from '../runtime/gates';
import {
  CapabilityImplementationError,
  type CapabilityImplementationFailure,
} from './errors';

/** Time bound applied when a descriptor declares none (ADR-026 D6). */
export const DEFAULT_SUBPROCESS_TIMEOUT_MS = 30_000;

/** Longest a declared time bound may be: ten minutes. */
const MAX_SUBPROCESS_TIMEOUT_MS = 600_000;

/** Output bound applied when a descriptor declares none. */
export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;

/** Largest declarable output bound: past this, a result is not a tool answer. */
const MAX_OUTPUT_BYTES_CEILING = 16_777_216;

/** How much of a process's stderr is kept for the log, per invocation. */
const MAX_STDERR_CHARS = 4_000;

/** How much of a process's own error message may reach a refusal. */
const MAX_REPORTED_ERROR_CHARS = 500;

/** Grace between SIGTERM and SIGKILL when a bound was reached. */
const KILL_GRACE_MS = 2_000;

/**
 * Environment variables a process is given beyond what the descriptor names.
 *
 * Deliberately short, and deliberately **not** `process.env`. `PATH` is in the
 * list because ADR-026's own example is `["python3", "analyze.py"]`, which
 * cannot resolve without it; a project that wants no path lookup names an
 * absolute executable, and gets one anyway. Nothing here carries a credential.
 *
 * On Windows, libuv adds `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `USERDOMAIN`,
 * `USERNAME` and `USERPROFILE` to every child it starts, even one given an
 * empty environment (probed 2026-10-17, Node 26.8.1). They identify the user,
 * they carry no credential, and `spawn` offers no way to withhold them — so
 * the child sees them, and this note says so rather than the list pretending
 * otherwise.
 */
const PLATFORM_ENV_ALLOWLIST: readonly string[] =
  process.platform === 'win32'
    ? [
        'PATH',
        'PATHEXT',
        'SystemRoot',
        'SystemDrive',
        'windir',
        'COMSPEC',
        'TEMP',
        'TMP',
      ]
    : ['PATH'];

/** A validated `<Name>.cap.json`: what to run, and the bounds it runs under. */
export interface SubprocessDescriptor {
  /** `argv`, never a shell string. First element is the executable. */
  readonly run: readonly string[];
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  /** Variables the descriptor adds to the minimal environment. */
  readonly env: Readonly<Record<string, string>>;
}

/** Keys a descriptor may carry. Anything else is refused, never ignored. */
const DESCRIPTOR_KEYS = ['run', 'timeoutMs', 'maxOutputBytes', 'env'] as const;

/**
 * Reads and validates `<Name>.cap.json`.
 *
 * Every defect is a load-time refusal naming the file: a descriptor that was
 * accepted and failed at the first invocation would report a project defect to
 * a model as a capability failure. Nothing is coerced — `"30000"` is not
 * `30000` — for the same reason argument validation coerces nothing.
 */
export function readSubprocessDescriptor(
  name: string,
  file: string
): SubprocessDescriptor {
  const refuse = (detail: string): never => {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      name,
      `"${name}": ${file} ${detail}`,
      { file }
    );
  };

  if (!existsSync(file)) refuse('does not exist');

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new CapabilityImplementationError(
      'invalid-descriptor',
      name,
      `"${name}": ${file} is not valid JSON — ${error instanceof Error ? error.message : String(error)}`,
      { file, cause: error }
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    refuse(
      'must hold a JSON object, e.g. { "run": ["python3", "analyze.py"] }'
    );
  }
  const descriptor = parsed as Record<string, unknown>;

  const unknown = Object.keys(descriptor).filter(
    (key) => !(DESCRIPTOR_KEYS as readonly string[]).includes(key)
  );
  if (unknown.length > 0) {
    refuse(
      `declares ${unknown.map((key) => `"${key}"`).join(', ')}, which this protocol does not read. ` +
        `Known keys: ${DESCRIPTOR_KEYS.join(', ')}`
    );
  }

  const run = descriptor.run;
  if (
    !Array.isArray(run) ||
    run.length === 0 ||
    !run.every((part) => typeof part === 'string' && part.length > 0)
  ) {
    refuse(
      'must declare "run" as a non-empty array of non-empty strings — argv, never a shell command line, ' +
        'so that no argument is re-interpreted by a shell'
    );
  }

  return {
    run: run as readonly string[],
    timeoutMs: readBound(
      descriptor.timeoutMs,
      'timeoutMs',
      DEFAULT_SUBPROCESS_TIMEOUT_MS,
      MAX_SUBPROCESS_TIMEOUT_MS,
      refuse
    ),
    maxOutputBytes: readBound(
      descriptor.maxOutputBytes,
      'maxOutputBytes',
      DEFAULT_MAX_OUTPUT_BYTES,
      MAX_OUTPUT_BYTES_CEILING,
      refuse
    ),
    env: readEnv(descriptor.env, refuse),
  };
}

function readBound(
  value: unknown,
  key: string,
  fallback: number,
  ceiling: number,
  refuse: (detail: string) => never
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    refuse(
      `declares "${key}" as ${JSON.stringify(value)}; expected a positive integer`
    );
  }
  if ((value as number) > ceiling) {
    refuse(
      `declares "${key}" as ${value as number}, above the ceiling of ${ceiling}`
    );
  }
  return value as number;
}

function readEnv(
  value: unknown,
  refuse: (detail: string) => never
): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse('declares "env" as something other than an object of string values');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [key, item] of entries) {
    if (typeof item !== 'string') {
      refuse(
        `declares env."${key}" as ${JSON.stringify(item)}; an environment variable is a string`
      );
    }
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

/** The request written to a process's stdin (ADR-026 D6). */
interface SubprocessRequest {
  readonly capability: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly persona: string;
}

/** What a process may write on stdout, before it is checked. */
interface SubprocessResponse {
  readonly ok?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

/**
 * Builds the handler that runs `descriptor` once per invocation.
 *
 * @param cwd       the implementation folder: a process's working directory is
 *                  where its own files are, not wherever the shell happened to
 *                  be when `pcl run` started.
 * @param onStderr  called once per invocation that produced stderr. Required,
 *                  with no default: a channel discarded by default is a channel
 *                  nobody reads, and a log that triggers nothing protects
 *                  nothing.
 */
export function createSubprocessCapability(
  name: string,
  descriptor: SubprocessDescriptor,
  options: {
    readonly cwd: string;
    readonly onStderr: (event: {
      readonly capability: string;
      readonly persona: string;
      readonly text: string;
    }) => void;
  }
): CapabilityHandler {
  const [executable, ...argv] = descriptor.run as [string, ...string[]];

  const env: Record<string, string> = {};
  for (const key of PLATFORM_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, descriptor.env);

  return (args, context) =>
    new Promise<unknown>((settleWith, failWith) => {
      let settled = false;
      let child: ChildProcess | null = null;
      let timer: NodeJS.Timeout | null = null;
      let graceTimer: NodeJS.Timeout | null = null;
      let stderrText = '';
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;

      const fail = (
        reason: CapabilityImplementationFailure,
        detail: string,
        cause?: unknown
      ): void => {
        if (settled) return;
        settled = true;
        cleanup();
        failWith(
          new CapabilityImplementationError(
            reason,
            name,
            `"${name}" ${detail}`,
            cause === undefined ? {} : { cause }
          )
        );
      };

      const flushStderr = (): void => {
        if (stderrText === '') return;
        const text = sanitizeUntrustedText(stderrText, MAX_STDERR_CHARS);
        stderrText = '';
        onStderrSafely(options.onStderr, {
          capability: name,
          persona: context.persona,
          text,
        });
      };

      /** Kills the process: SIGTERM, then SIGKILL if it is still there. */
      const kill = (): void => {
        if (child === null || child.exitCode !== null || child.killed) return;
        child.kill('SIGTERM');
        graceTimer = setTimeout(() => {
          if (
            child !== null &&
            child.exitCode === null &&
            child.signalCode === null
          ) {
            child.kill('SIGKILL');
          }
        }, KILL_GRACE_MS);
        // Unref'd: a grace period must not be a reason for the process to stay
        // alive after the caller has moved on.
        graceTimer.unref();
      };

      const onAbort = (): void => {
        kill();
        fail(
          'cancelled',
          'was cancelled by the caller; its process was killed'
        );
      };

      // The grace timer is deliberately **not** cleared here. Every kill path
      // is `kill()` then `fail()`, and `fail()` cleans up: clearing it here
      // disarmed the SIGKILL the instant it was armed, so a process that
      // ignores SIGTERM outlived its bound. Only the process's own exit
      // (`close`, below) makes the escalation unnecessary.
      const cleanup = (): void => {
        if (timer !== null) clearTimeout(timer);
        context.signal?.removeEventListener('abort', onAbort);
        flushStderr();
      };

      if (context.signal?.aborted === true) {
        // Nothing is spawned for a call that is already abandoned.
        settled = true;
        failWith(
          new CapabilityImplementationError(
            'cancelled',
            name,
            `"${name}" was cancelled before its process was started`
          )
        );
        return;
      }

      try {
        child = spawn(executable, argv, {
          cwd: options.cwd,
          env,
          // The two properties this protocol rests on: an argv array, and no
          // shell to re-interpret it.
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        fail(
          'spawn-failed',
          `could not start ${executable} — ${messageOf(error)}`,
          error
        );
        return;
      }

      context.signal?.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        kill();
        fail(
          'timeout',
          `exceeded its bound of ${descriptor.timeoutMs}ms; its process was killed`
        );
      }, descriptor.timeoutMs);

      child.on('error', (error) => {
        fail(
          'spawn-failed',
          `could not start ${executable} — ${messageOf(error)}`,
          error
        );
      });

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > descriptor.maxOutputBytes) {
          kill();
          fail(
            'output-too-large',
            `wrote more than its bound of ${descriptor.maxOutputBytes} bytes on stdout; its process was killed`
          );
          return;
        }
        stdout.push(chunk);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        // Bounded like stdout, but never a failure: a process that logs a lot
        // is noisy, not broken. Kept to the cap and logged, never interpreted.
        if (stderrText.length < MAX_STDERR_CHARS * 2) {
          stderrText += chunk.toString('utf8');
        }
      });

      // A process that never reads its request exits and closes stdin; writing
      // then raises EPIPE. The exit path reports what happened, so the write
      // error is not a second, racing failure.
      child.stdin?.on('error', () => undefined);
      const request: SubprocessRequest = {
        capability: name,
        arguments: args,
        persona: context.persona,
      };
      child.stdin?.end(`${JSON.stringify(request)}\n`, 'utf8');

      child.on('close', (code, signal) => {
        if (graceTimer !== null) clearTimeout(graceTimer);
        if (settled) return;

        if (code !== 0) {
          fail(
            'exit-code',
            signal === null
              ? `exited with code ${code ?? 'unknown'}`
              : `was terminated by ${signal}`
          );
          return;
        }

        const text = Buffer.concat(stdout).toString('utf8').trim();
        let response: unknown;
        try {
          response = JSON.parse(text);
        } catch {
          fail(
            'unparsable-output',
            text === ''
              ? 'exited successfully without writing a JSON response on stdout'
              : 'wrote something other than JSON on stdout'
          );
          return;
        }

        if (
          typeof response !== 'object' ||
          response === null ||
          Array.isArray(response)
        ) {
          fail(
            'unparsable-output',
            'wrote JSON that is not a response object — expected { "ok": true, "result": … }'
          );
          return;
        }

        const envelope = response as SubprocessResponse;
        if (typeof envelope.ok !== 'boolean') {
          fail(
            'unparsable-output',
            'wrote a response without a boolean "ok" — expected { "ok": true, "result": … } or { "ok": false, "error": "…" }'
          );
          return;
        }

        if (envelope.ok === false) {
          fail(
            'reported-failure',
            `reported a failure: ${
              typeof envelope.error === 'string' && envelope.error !== ''
                ? sanitizeUntrustedText(
                    envelope.error,
                    MAX_REPORTED_ERROR_CHARS
                  )
                : 'no reason given'
            }`
          );
          return;
        }

        settled = true;
        cleanup();
        // `result` may be absent; it is passed through as-is and refused by
        // `validateShape` against the declared output. Nothing is repaired
        // here, which is the whole point of validating after invocation.
        settleWith(envelope.result);
      });
    });
}

/**
 * A logger that throws must not become a capability failure.
 *
 * The process already ran; losing the diagnostic line is bad, and turning a
 * host's broken logger into "the capability failed" is worse, because it
 * misattributes the defect.
 */
function onStderrSafely(
  log: (event: {
    readonly capability: string;
    readonly persona: string;
    readonly text: string;
  }) => void,
  event: {
    readonly capability: string;
    readonly persona: string;
    readonly text: string;
  }
): void {
  try {
    log(event);
  } catch {
    /* intentionally swallowed: see the note above */
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
