/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Deterministic Gates
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A PCL workflow names verifiers (`gates { tests: "typescript.test" }`); the
 * host application registers the implementations. A PCL file never contains a
 * command (ADR-001, ADR-003 D1).
 *
 * Every verifier outcome other than an explicit, well-formed `pass` is a
 * failure: thrown exceptions, malformed results, `error`, timeouts and
 * cancellation all fail closed.
 *
 * @module @pcl/runtime/gates
 */

import { createHash } from 'node:crypto';
import { VERIFIER_ID_PATTERN } from '../../types';
import { WorkflowCancelledError } from '../workflow/errors';
import { removeInvisible } from '../../compose/invisible-text';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CONTRACT
// ═══════════════════════════════════════════════════════════════════════════════

export type VerifierStatus = 'pass' | 'fail' | 'error';

/**
 * What this verification belongs to. A verifier that behaves the same either
 * way can ignore it; one that reports or logs should not have to guess, and
 * must not read `workflow` as though it were always a workflow name.
 */
export type VerifierOrigin =
  | { readonly kind: 'workflow-gate' }
  | { readonly kind: 'persona-contract'; readonly persona: string }
  /**
   * A `subject:` verifier of a persona's `access { }` block, run on the
   * **incoming request** before any provider call (ADR-015 D7). `subject` is
   * then the request, and `vocabulary` the scope the file declares — the
   * labels the verifier decides membership against.
   */
  | {
      readonly kind: 'persona-request';
      readonly persona: string;
      readonly vocabulary: readonly string[];
    };

export interface VerifierContext {
  /**
   * Name of the workflow being executed — or, when `origin.kind` is
   * `persona-contract` or `persona-request`, the name of the persona whose
   * output or request is under verification (ADR-005 D2, ADR-015 D7).
   * Correlation label, never a path or a command.
   */
  readonly workflow: string;
  /** Identifier of the workflow run. */
  readonly runId: string;
  /** Identifier of the gate step within the run. */
  readonly stepId: string;
  /** Local gate name, as declared in the workflow's `gates` block. */
  readonly gate: string;
  /** Verifier identifier the gate is bound to. */
  readonly verifier: string;
  /**
   * The data under verification: the gate step's input. Produced by a model,
   * therefore untrusted. Verifiers must treat it as data, never as a command.
   */
  readonly subject: string;
  /** Host-provided working directory (e.g. a transaction worktree). */
  readonly workspace?: string;
  /** Defaults to a workflow gate, which is what every caller was before. */
  readonly origin?: VerifierOrigin;
  /** Aborted on timeout or when the run is cancelled. */
  readonly signal: AbortSignal;
}

export interface VerifierResult {
  readonly status: VerifierStatus;
  /** Human-readable outcome (compiler output, failing tests). Untrusted. */
  readonly summary?: string;
  /** Structured evidence; only its SHA-256 digest is placed in events. */
  readonly evidence?: unknown;
}

/**
 * Whether a verifier can decide on a prefix of the output (ADR-005 D3).
 *
 * `'whole'` — the verdict does not exist before the output is complete: schema
 * conformance, required structure, citation completeness, a token budget.
 *
 * `{ holdBackChars }` — the verifier is decidable over a prefix *and monotone
 * in violations*: once a violation appears in a prefix it never disappears,
 * and any detectable span is at most `holdBackChars` characters long. The host
 * makes that claim and owns it, exactly as it owns the verifier's correctness;
 * no test here can check it.
 */
export type VerifierStreaming = 'whole' | { readonly holdBackChars: number };

export interface Verifier {
  /** Identifier referenced by PCL files, e.g. `typescript.typecheck`. */
  readonly id: string;
  /** Per-verifier timeout; defaults to {@link DEFAULT_VERIFIER_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Streaming capability; defaults to `'whole'` (ADR-005 D3). */
  readonly streaming?: VerifierStreaming;
  run(context: VerifierContext): Promise<VerifierResult>;
}

export const DEFAULT_VERIFIER_TIMEOUT_MS = 120_000;

/** Upper bound of a verifier summary kept after sanitization. */
export const MAX_GATE_SUMMARY_CHARS = 4_000;

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY (ALLOWLIST)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Host-side allowlist of verifiers. Only registered identifiers can run; a
 * workflow referencing anything else is refused before its first step.
 */
export class VerifierRegistry {
  private readonly verifiers = new Map<string, Verifier>();

  constructor(verifiers: Iterable<Verifier> = []) {
    for (const verifier of verifiers) this.register(verifier);
  }

  register(verifier: Verifier): this {
    if (!isValidVerifierId(verifier.id)) {
      throw new Error(
        `Invalid verifier id "${verifier.id}": expected lowercase segments separated by "." or "-", e.g. "typescript.typecheck"`
      );
    }
    if (this.verifiers.has(verifier.id)) {
      throw new Error(`Verifier "${verifier.id}" is already registered`);
    }
    if (
      verifier.timeoutMs !== undefined &&
      (!Number.isInteger(verifier.timeoutMs) || verifier.timeoutMs <= 0)
    ) {
      throw new Error(
        `Invalid timeout for verifier "${verifier.id}": expected a positive integer number of milliseconds`
      );
    }
    const streaming = verifier.streaming;
    if (streaming !== undefined && streaming !== 'whole') {
      const holdBack = streaming.holdBackChars;
      if (!Number.isInteger(holdBack) || holdBack <= 0) {
        throw new Error(
          `Invalid streaming capability for verifier "${verifier.id}": holdBackChars must be a positive integer, or declare "whole"`
        );
      }
    }
    this.verifiers.set(verifier.id, verifier);
    return this;
  }

  get(id: string): Verifier | undefined {
    return this.verifiers.get(id);
  }

  has(id: string): boolean {
    return this.verifiers.has(id);
  }

  ids(): string[] {
    return [...this.verifiers.keys()].sort();
  }
}

export function isValidVerifierId(id: string): boolean {
  return (
    typeof id === 'string' && id.length <= 128 && VERIFIER_ID_PATTERN.test(id)
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXECUTION
// ═══════════════════════════════════════════════════════════════════════════════

export interface GateOutcome {
  readonly gate: string;
  readonly verifier: string;
  readonly status: VerifierStatus;
  /** Sanitized and truncated. Untrusted content. */
  readonly summary: string;
  /** SHA-256 (hex) of the canonical JSON evidence, or null without evidence. */
  readonly evidenceDigest: string | null;
  readonly durationMs: number;
}

/**
 * Runs one verifier with a timeout and returns its normalized outcome.
 *
 * Throws {@link WorkflowCancelledError} (or the parent signal's reason) only
 * when the *run* is aborted; every verifier-side problem becomes an `error`
 * outcome instead.
 */
export async function runVerifier(
  verifier: Verifier,
  context: Omit<VerifierContext, 'signal'>,
  parentSignal: AbortSignal,
  now: () => number = Date.now
): Promise<GateOutcome> {
  throwIfAborted(parentSignal);

  const timeoutMs = verifier.timeoutMs ?? DEFAULT_VERIFIER_TIMEOUT_MS;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`Verifier timed out after ${timeoutMs}ms`));
      resolve('timeout');
    }, timeoutMs);
  });
  const aborted = new Promise<'aborted'>((resolve) => {
    if (parentSignal.aborted) resolve('aborted');
    parentSignal.addEventListener('abort', () => resolve('aborted'), {
      once: true,
    });
  });

  const started = now();
  const outcome = (
    status: VerifierStatus,
    summary: string,
    evidenceDigest: string | null = null
  ): GateOutcome => ({
    gate: context.gate,
    verifier: context.verifier,
    status,
    summary: sanitizeUntrustedText(summary, MAX_GATE_SUMMARY_CHARS),
    evidenceDigest,
    durationMs: Math.max(0, now() - started),
  });

  try {
    const settled = await Promise.race([
      Promise.resolve()
        .then(() => verifier.run({ ...context, signal: controller.signal }))
        .then(
          (result) => ({ kind: 'result' as const, result }),
          (error: unknown) => ({ kind: 'thrown' as const, error })
        ),
      timedOut,
      aborted,
    ]);

    if (settled === 'aborted') {
      throwIfAborted(parentSignal);
      throw new WorkflowCancelledError();
    }
    if (settled === 'timeout') {
      return outcome('error', `Verifier timed out after ${timeoutMs}ms`);
    }
    if (settled.kind === 'thrown') {
      return outcome('error', `Verifier threw: ${errorMessage(settled.error)}`);
    }

    const validation = validateVerifierResult(settled.result);
    if (!validation.ok) {
      return outcome(
        'error',
        `Malformed verifier result: ${validation.reason}`
      );
    }

    const { status, summary, evidence } = validation.result;
    let digest: string | null = null;
    if (evidence !== undefined) {
      try {
        digest = digestEvidence(evidence);
      } catch (error) {
        return outcome(
          'error',
          `Verifier evidence is not serializable: ${errorMessage(error)}`
        );
      }
    }
    return outcome(status, summary ?? '', digest);
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

function validateVerifierResult(
  value: unknown
): { ok: true; result: VerifierResult } | { ok: false; reason: string } {
  if (value === null || typeof value !== 'object') {
    return { ok: false, reason: 'expected an object' };
  }
  const { status, summary } = value as Record<string, unknown>;
  if (status !== 'pass' && status !== 'fail' && status !== 'error') {
    return { ok: false, reason: 'status must be "pass", "fail" or "error"' };
  }
  if (summary !== undefined && typeof summary !== 'string') {
    return { ok: false, reason: 'summary must be a string' };
  }
  return { ok: true, result: value as VerifierResult };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVIDENCE & SANITIZATION
// ═══════════════════════════════════════════════════════════════════════════════

/** SHA-256 of the canonical JSON encoding (sorted keys) of `evidence`. */
export function digestEvidence(evidence: unknown): string {
  return createHash('sha256').update(canonicalJson(evidence)).digest('hex');
}

/** JSON with object keys sorted recursively; rejects cycles and non-JSON values. */
export function canonicalJson(value: unknown): string {
  const seen = new Set<object>();

  const encode = (current: unknown): string => {
    if (current === null) return 'null';
    switch (typeof current) {
      case 'string':
      case 'boolean':
        return JSON.stringify(current);
      case 'number':
        if (!Number.isFinite(current)) {
          throw new TypeError('non-finite number');
        }
        return JSON.stringify(current);
      case 'object': {
        if (seen.has(current)) throw new TypeError('circular structure');
        seen.add(current);
        try {
          if (Array.isArray(current)) {
            return `[${current.map(encode).join(',')}]`;
          }
          const entries = Object.keys(current)
            .sort()
            .filter(
              (key) => (current as Record<string, unknown>)[key] !== undefined
            )
            .map(
              (key) =>
                `${JSON.stringify(key)}:${encode((current as Record<string, unknown>)[key])}`
            );
          return `{${entries.join(',')}}`;
        } finally {
          seen.delete(current);
        }
      }
      default:
        throw new TypeError(`unsupported value of type ${typeof current}`);
    }
  };

  return encode(value);
}

/**
 * Normalizes untrusted text before it is logged or handed to a persona:
 * removes every character a reader cannot see — C0 and C1 controls but tab
 * and newline (terminal escapes, NUL), bidirectional controls, the Tags
 * block and default-ignorable characters, outside the three sequences
 * `invisibleCharacters` admits (ADR-066 N4) — and truncates with an
 * explicit marker.
 */
export function sanitizeUntrustedText(text: string, maxChars: number): string {
  const cleaned = removeInvisible(String(text));
  if (cleaned.length <= maxChars) return cleaned;
  const omitted = cleaned.length - maxChars;
  return `${cleaned.slice(0, maxChars)}\n[… ${omitted} characters truncated]`;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new WorkflowCancelledError();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
