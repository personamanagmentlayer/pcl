/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Why a project implementation was refused, or failed
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One class, one closed set of reasons. The reason is the point: ADR-026 D6
 * requires that a timeout, an oversized output, a non-zero exit code, an
 * unparsable stdout and an `{ "ok": false }` are each a **classified** failure
 * naming the capability and the cause — never a repaired value, and never the
 * same opaque "capability failed" for five different situations.
 *
 * Two phases, deliberately in one taxonomy:
 *
 *   - **load** reasons are refusals before anything ran: the name is not an
 *     identifier, no file implements it, two files do, the resolved real path
 *     left the folder (D7), a module has no usable default export, a
 *     `.cap.json` is not a valid descriptor. A `CapabilityHandler` that only
 *     revealed these at the first invocation would surface them in the middle
 *     of a model send, which is precisely the failure mode ADR-013 refuses.
 *   - **invocation** reasons are bounded runtime failures of a subprocess.
 *     These reach `PersonaInstance.invokeCapability`, which turns a thrown
 *     handler error into a refusal message handed back to the model — so the
 *     message must name the capability and say what went wrong without
 *     carrying the process's own output, which is untrusted text.
 *
 * This taxonomy is deliberately **not** part of the workflow error taxonomy
 * (`src/runtime/workflow/errors.ts`): that one is closed, and its eight classes
 * carry a retry/escalate/fallback matrix that does not apply here. A load
 * failure is reported by the CLI before a run starts; an invocation failure is
 * already classified by the runtime as a capability refusal.
 *
 * @module @pcl/capabilities/errors
 */

/** Why an implementation was refused at load, or failed at invocation. */
export type CapabilityImplementationFailure =
  // ── Load ──────────────────────────────────────────────────────────────────
  /** The declared name is not a simple identifier, so it never touches a path. */
  | 'invalid-name'
  /** Two or more files implement one name. ADR-026 D4 refuses to pick. */
  | 'ambiguous'
  /** The real path left the implementation folder (ADR-026 D7). */
  | 'outside-folder'
  /** The module could not be imported at all. */
  | 'not-a-module'
  /** The module imported, but exports no default. */
  | 'no-default-export'
  /** The default export is not callable. */
  | 'default-export-not-a-function'
  /** A `.cap.json` is not a valid subprocess descriptor. */
  | 'invalid-descriptor'
  // ── Invocation ────────────────────────────────────────────────────────────
  /** The process could not be started (missing executable, no permission). */
  | 'spawn-failed'
  /** The declared time bound was reached; the process was killed. */
  | 'timeout'
  /** The output size bound was reached; the process was killed. */
  | 'output-too-large'
  /** The process exited non-zero. */
  | 'exit-code'
  /** stdout was not a single JSON object of the declared protocol. */
  | 'unparsable-output'
  /** The process answered `{ "ok": false }`. */
  | 'reported-failure'
  /** The caller's `AbortSignal` fired; the process was killed. */
  | 'cancelled';

/**
 * A refusal or a bounded failure of a project capability implementation.
 *
 * `capability` is always present because a message that does not name the
 * capability sends its reader hunting through a folder, and `file` whenever a
 * file is known — the two facts an author needs to act.
 */
export class CapabilityImplementationError extends Error {
  readonly reason: CapabilityImplementationFailure;
  readonly capability: string;
  readonly file: string | undefined;

  constructor(
    reason: CapabilityImplementationFailure,
    capability: string,
    message: string,
    options?: { readonly file?: string; readonly cause?: unknown }
  ) {
    super(
      message,
      options?.cause === undefined ? {} : { cause: options.cause }
    );
    this.name = 'CapabilityImplementationError';
    this.reason = reason;
    this.capability = capability;
    this.file = options?.file;
  }
}
