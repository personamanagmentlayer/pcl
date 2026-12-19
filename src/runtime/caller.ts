/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Who asked: the authenticated caller of a call, for a capability
 * handler and nothing else (ADR-066 R1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A program served over HTTP is frozen at start-up: its agents and its
 * parameters are the same for every caller, so nothing in the program can
 * tell two callers apart. A handler that serves a corpus per customer needs
 * the authenticated subject, and the route knows it (`req.user.sub`).
 *
 * The caller is set once, where a call enters the runtime (`send`,
 * `sendToTeam`, `sendVia`, `runWorkflow` — `SendOptions.caller`,
 * `WorkflowRunOptions.caller`), and read where a handler is invoked. Carried
 * by the async context rather than threaded through every option bag, so a
 * team member, a workflow step, a delegation or a background branch reached
 * from that call sees it by construction — a path that forgot to pass it on
 * cannot exist.
 *
 * Personal data: it reaches the handler's context and nothing else — never an
 * event, an audit record, an error message or a prompt.
 *
 * @module @pcl/runtime/caller
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { WorkflowConfigurationError } from './workflow/errors';

const CALLER = new AsyncLocalStorage<string>();

/** Longest caller identity accepted: a subject, not a payload. */
export const MAX_CALLER_LENGTH = 1024;

/**
 * Runs `run` with `caller` as the authenticated caller of everything it
 * reaches. Undefined leaves the surrounding caller (or none) in place.
 */
export function withCaller<T>(caller: string | undefined, run: () => T): T {
  if (caller === undefined) return run();
  if (
    typeof caller !== 'string' ||
    caller.length === 0 ||
    caller.length > MAX_CALLER_LENGTH
  ) {
    // The value is not echoed: it is an identity.
    throw new WorkflowConfigurationError(
      `A call's caller is a non-empty string of at most ${MAX_CALLER_LENGTH} characters`
    );
  }
  return CALLER.run(caller, run);
}

/** The authenticated caller of the current call, or null (CLI, REPL, a host). */
export function currentCaller(): string | null {
  return CALLER.getStore() ?? null;
}
