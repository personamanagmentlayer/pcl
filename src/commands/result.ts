/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What a command returns (ADR-007 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every command says **what changed**. A command that changed nothing reports
 * `changed: false` rather than success — silence is how a session drifts from
 * what its operator believes it did.
 *
 * @module @pcl/commands/result
 */

export interface CommandResult {
  readonly ok: boolean;
  /** One line, in the operator's terms, naming what happened. */
  readonly summary: string;
  /** False when the command was valid but the runtime is as it was. */
  readonly changed: boolean;
  readonly data?: Readonly<Record<string, unknown>>;
  /** Present when `ok` is false: why, and what to do instead. */
  readonly suggestion?: string;
}

/** The command changed the runtime. */
export function done(
  summary: string,
  data?: Readonly<Record<string, unknown>>
): CommandResult {
  return { ok: true, summary, changed: true, ...(data ? { data } : {}) };
}

/** The command succeeded and the runtime is as it was (a read, or a no-op). */
export function noop(
  summary: string,
  data?: Readonly<Record<string, unknown>>
): CommandResult {
  return { ok: true, summary, changed: false, ...(data ? { data } : {}) };
}

/** The command was refused. `suggestion` says what to do instead. */
export function failed(summary: string, suggestion?: string): CommandResult {
  return {
    ok: false,
    summary,
    changed: false,
    ...(suggestion ? { suggestion } : {}),
  };
}
