/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Session state of the command language (ADR-007 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A command is an operation on a live runtime, and some of what it operates on
 * belongs to the **session** rather than to the program: snapshots taken,
 * events watched, queries saved, aliases declared, the trace an operator turned
 * on, and the history of what was typed.
 *
 * All of it is bounded. A session that an operator leaves open for a week must
 * not be how this process runs out of memory, so every buffer here has a
 * ceiling and drops its oldest entry, and the ceiling is stated rather than
 * assumed (ADR-002).
 *
 * Nothing here holds prompt or response text. The trace stores the same
 * content-free summaries the loggers use (`describeRuntimeEvent`), so turning
 * tracing on in a session never starts retaining personal data.
 *
 * @module @pcl/commands/session
 */

import type * as AST from '../ast';
import type { RuntimeEvent } from '../runtime';
// The leaf module, not the `events` barrel: that one re-exports loggers and
// integration adapters, and a session must not drag a file logger into memory
// to describe an event.
import {
  describeRuntimeEvent,
  type EventLevel,
} from '../runtime/events/summary';
import { SnapshotManager } from '../runtime/snapshot';

/** Entries kept per buffer before the oldest is dropped. */
export const SESSION_LIMITS = {
  trace: 500,
  history: 200,
  audit: 500,
  watches: 50,
  aliases: 100,
  queries: 100,
} as const;

export interface TraceEntry {
  readonly at: string;
  readonly type: string;
  readonly level: EventLevel;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface HistoryEntry {
  readonly command: string;
  readonly at: string;
  readonly ok: boolean;
  readonly changed: boolean;
  readonly summary: string;
}

/** A ring buffer that drops its oldest entry rather than growing. */
class Bounded<T> {
  private readonly items: T[] = [];

  constructor(private readonly limit: number) {}

  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.limit) this.items.shift();
  }

  get all(): readonly T[] {
    return this.items;
  }

  get size(): number {
    return this.items.length;
  }

  clear(): void {
    this.items.length = 0;
  }
}

/**
 * State the command language keeps for one runtime.
 *
 * Deliberately not part of `Runtime`: none of it survives the process, none of
 * it changes what a program means, and a host that never runs a command never
 * allocates it.
 */
export class CommandSession {
  readonly snapshots = new SnapshotManager();
  /** Named sessions: a snapshot plus the moment it was taken. */
  readonly sessions = new Map<string, { at: string; id: string }>();

  private readonly trace = new Bounded<TraceEntry>(SESSION_LIMITS.trace);
  private readonly history = new Bounded<HistoryEntry>(SESSION_LIMITS.history);
  private readonly audit = new Bounded<TraceEntry>(SESSION_LIMITS.audit);

  /** Event types being counted, and how many of each were seen. */
  readonly watchedEvents = new Map<string, number>();
  /** Emitted by `event emit`, counted so `event list` can show them. */
  readonly emittedEvents = new Map<string, number>();
  readonly aliases = new Map<string, string>();
  readonly savedQueries = new Map<string, AST.PQLStatement>();
  /** `debug watch EXPR` — named by the text the operator typed. */
  readonly debugWatches = new Map<string, AST.Expression>();
  /**
   * Step names armed as breakpoints, mirrored here so the session knows what it
   * asked for. The runtime holds the authoritative set — it is the runtime that
   * stops a run — and `debug disable` clears both.
   */
  readonly breakpoints = new Set<string>();

  namespace: string | null = null;
  tracing = false;
  auditing = false;
  debugging = false;

  /** Stops the file watcher of `test watch`, when one is running. */
  testWatcher: { readonly suite: string; readonly stop: () => void } | null =
    null;

  private unsubscribe: (() => void) | null = null;

  /**
   * Starts recording events. Idempotent: subscribing twice would double every
   * trace entry and every watch count.
   */
  attach(
    subscribe: (handler: (event: RuntimeEvent) => void) => () => void
  ): void {
    if (this.unsubscribe !== null) return;
    this.unsubscribe = subscribe((event) => this.record(event));
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private record(event: RuntimeEvent): void {
    const counted = this.watchedEvents.get(event.type);
    if (counted !== undefined) this.watchedEvents.set(event.type, counted + 1);

    if (!this.tracing && !this.auditing) return;

    const described = describeRuntimeEvent(event);
    const entry: TraceEntry = {
      at: new Date().toISOString(),
      type: event.type,
      level: described.level,
      message: described.message,
      data: described.data ?? {},
    };

    if (this.tracing) this.trace.push(entry);
    // The audit keeps only what a reviewer needs: decisions and failures. A
    // debug-level event is noise in a record meant to answer "what happened".
    if (this.auditing && entry.level !== 'debug') this.audit.push(entry);
  }

  remember(entry: HistoryEntry): void {
    this.history.push(entry);
  }

  get traceEntries(): readonly TraceEntry[] {
    return this.trace.all;
  }

  get auditEntries(): readonly TraceEntry[] {
    return this.audit.all;
  }

  get historyEntries(): readonly HistoryEntry[] {
    return this.history.all;
  }

  clearTrace(): void {
    this.trace.clear();
  }
}
