/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the errors of the engine bridge, and the one mapping to a reply
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two rules (ADR-073 P2, D4 amendé H):
 *
 * - A failed host callback becomes a {@link BridgeCallbackError} whose message
 *   the engine writes from closed parts — the method and a bridge code. The
 *   text of a host exception never crosses the protocol (its reply is exactly
 *   `{code, type}`), so it can never be copied into a gate summary, a provider
 *   failure's cause, an event or a log: there is nothing to copy.
 * - An engine reply's error carries a code from the closed vocabulary — the
 *   runtime's `WorkflowErrorCode` or the bridge's own — and an engine-written
 *   message. The runtime still returns a few failures without a code (an
 *   unknown or inactive persona, an unknown team, a team with no active
 *   member); they are reported here as `WORKFLOW_CONFIGURATION` — a
 *   deterministic refusal of the call as made — until the runtime classifies
 *   them itself (task F0). Nothing leaves without a code.
 *
 * @module @pcl/engine/errors
 */

import { WorkflowConfigurationError, WorkflowError } from '../runtime';

/** The bridge's own codes (`BridgeErrorCode` of the schema). */
export type BridgeErrorCode =
  | 'CALLBACK_TIMEOUT'
  | 'CALLBACK_REFUSED_SHAPE'
  | 'CALLBACK_FAILED'
  | 'ENGINE_EXITED'
  | 'BULKHEAD_FULL'
  | 'PROTOCOL_VIOLATION'
  | 'METHOD_NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'PROTOCOL_VERSION_UNSUPPORTED'
  | 'ALREADY_INITIALIZED'
  | 'NOT_INITIALIZED'
  | 'REENTRANCE_DEPTH';

/** A code an engine reply may carry. */
export type ReplyCode = WorkflowError['code'] | BridgeErrorCode;

/**
 * A host callback that did not produce a usable result: it timed out, the
 * host reported its extension point failed, its reply was refused by the
 * schema, the bulkhead was full, or the engine is exiting.
 *
 * Deliberately not a `WorkflowError`: the runtime classifies it by the
 * extension point it came from (a provider failure, a capability refusal
 * relayed to the model, a gate that errors), exactly as it classifies a
 * TypeScript host's exception.
 */
export class BridgeCallbackError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    readonly method: string,
    /**
     * The identifier of the host exception's type, when the host reported
     * one — an identifier by the schema's pattern, never its text. Kept on the
     * object for the host's own diagnosis; never written into the message.
     */
    readonly hostType: string | null = null
  ) {
    super(`host callback ${method} failed: ${code}`);
    this.name = 'BridgeCallbackError';
  }
}

/**
 * A refusal of a host request by the bridge itself, before or instead of
 * running it. Its code is a bridge code only: a refusal the runtime's
 * taxonomy names is thrown as the runtime's own error class (for instance
 * `WorkflowConfigurationError`), so the code a frame carries is the one the
 * runtime classifies — never a taxonomy code spelled again here.
 */
export class EngineRequestError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'EngineRequestError';
  }
}

/** The `{code, message}` of an engine reply, from whatever a method threw or returned. */
export function engineError(error: unknown): {
  readonly code: ReplyCode;
  readonly message: string;
} {
  if (error instanceof EngineRequestError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof WorkflowError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof BridgeCallbackError) {
    return { code: error.code, message: error.message };
  }
  // Uncoded runtime failure (see the module comment): classified as the
  // runtime's own configuration error, its code read from that class.
  const classified = new WorkflowConfigurationError(
    error instanceof Error
      ? error.message
      : 'the engine could not complete the request'
  );
  return { code: classified.code, message: classified.message };
}
