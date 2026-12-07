/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the session conversation: what happened, once, in a reproducible order
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D1. The conversation belongs to the session (decision of
 * 2026-10-11); a persona governs what it sees of it (`memory { see }`). This is
 * the journal every view is computed from:
 *
 *   - **Append only.** An entry is never rewritten or reordered. The only
 *     removal is an explicit erasure (`forget`, GDPR art. 17), announced by
 *     the runtime.
 *   - **Provenance on every entry**: a monotone `seq`, the persona that took
 *     part, and the message as it was recorded (ADR-017).
 *   - **Reproducible.** Concurrent work — a team's members, a workflow's
 *     `A || B` — would append in completion order, which differs between two
 *     runs of the same file. `parallel` runs each branch in its own async
 *     context and commits the branches' entries **in branch order** when all
 *     have settled, so the journal is the same whatever finished first.
 *
 * @module @pcl/runtime/session/conversation
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { sanitizeUntrustedText } from '../gates';
import { escapeMarkup } from '../workflow/failure-report';
import type { Message } from '../index';

/** Longest entry of another persona shown in a `see: session` view. */
export const MAX_SESSION_ENTRY_CHARS = 8_000;

/** Who another persona's entries are attributed to in a view. */
export const SESSION_ENTRY_SOURCE = 'pcl:session';

export interface SessionEntry {
  readonly seq: number;
  /** The persona that took part: the one that received, ran or answered. */
  readonly persona: string;
  readonly message: Message;
}

/**
 * A handover recorded in the journal (ADR-020 D1, D4): who moved what to
 * whom. The conversation itself is never copied (D4/D12, decided
 * 2026-12-07) — only judgements move — so this entry is the journal's only
 * trace of the event, read today by `pcl explain` and the audit log, and
 * meant to seed the lineage a future `own` view (D2) would compute from the
 * journal instead of `shortTerm`. Not yet consumed by any view.
 */
export interface HandoverRecord {
  readonly seq: number;
  readonly from: string;
  readonly to: string;
  readonly handoverId: string;
}

interface Branch {
  readonly parent: Branch | null;
  readonly pending: { persona: string; message: Message }[];
}

export class SessionConversation {
  private readonly entries: SessionEntry[] = [];
  private readonly handovers: HandoverRecord[] = [];
  private seq = 0;
  private readonly context = new AsyncLocalStorage<Branch>();

  /** Records that `from` handed over to `to` (ADR-020 D1, D4). */
  recordHandover(from: string, to: string, handoverId: string): void {
    this.handovers.push({ seq: ++this.seq, from, to, handoverId });
  }

  /** Every handover recorded so far, in order. */
  allHandovers(): readonly HandoverRecord[] {
    return this.handovers;
  }

  /** Records one message a persona took part in. */
  append(persona: string, message: Message): void {
    const branch = this.context.getStore();
    if (branch) {
      branch.pending.push({ persona, message });
      return;
    }
    this.commit(persona, message);
  }

  /**
   * Runs concurrent work so that what it records lands in **branch order**.
   *
   * Every branch is awaited before anything is committed — the journal records
   * what happened, and a branch still running after its sibling failed would
   * otherwise append after the commit. The first failure **by branch index**
   * is then rethrown, so which error surfaces does not depend on timing either.
   */
  async parallel<T>(runs: readonly (() => Promise<T>)[]): Promise<T[]> {
    const parent = this.context.getStore() ?? null;
    const branches: Branch[] = runs.map(() => ({ parent, pending: [] }));
    const settled = await Promise.allSettled(
      runs.map((run, i) => this.context.run(branches[i]!, run))
    );
    for (const branch of branches) {
      for (const { persona, message } of branch.pending) {
        if (parent) parent.pending.push({ persona, message });
        else this.commit(persona, message);
      }
    }
    const failed = settled.find(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === 'rejected'
    );
    if (failed) throw failed.reason;
    return settled.map(
      (outcome) => (outcome as PromiseFulfilledResult<T>).value
    );
  }

  /** The journal, committed entries only, in order. */
  all(): readonly SessionEntry[] {
    return this.entries;
  }

  /**
   * What a `see: session` view of `persona` holds, oldest first: the committed
   * journal plus what the current branch (and its ancestors) recorded but has
   * not committed yet — a member must see its own turn while its team runs.
   *
   * The persona's own entries are returned as recorded. Every other persona's
   * entry was produced under another frame, so it arrives as **data**:
   * sanitized, truncated, markup-escaped, delimited and attributed (parity
   * ADR-013 D5), as a user turn from `pcl:session`.
   */
  viewFor(
    persona: string,
    exclude: readonly string[]
  ): { readonly messages: Message[]; readonly excluded: number } {
    const visible: { persona: string; message: Message }[] = [...this.entries];
    const chain: Branch[] = [];
    for (let b = this.context.getStore() ?? null; b !== null; b = b.parent) {
      chain.unshift(b);
    }
    for (const branch of chain) visible.push(...branch.pending);

    let excluded = 0;
    const messages: Message[] = [];
    for (const entry of visible) {
      if (entry.persona !== persona && exclude.includes(entry.persona)) {
        excluded++;
        continue;
      }
      messages.push(
        entry.persona === persona
          ? entry.message
          : sessionEntryMessage(entry.persona, persona, entry.message)
      );
    }
    return { messages, excluded };
  }

  /** Erases a persona's entries (GDPR art. 17). Returns how many went. */
  forgetPersona(persona: string): number {
    const before = this.entries.length;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i]!.persona === persona) this.entries.splice(i, 1);
    }
    return before - this.entries.length;
  }

  /** Erases the whole journal. Returns how many entries went. */
  clear(): number {
    const count = this.entries.length;
    this.entries.length = 0;
    return count;
  }

  private commit(persona: string, message: Message): void {
    this.entries.push({ seq: ++this.seq, persona, message });
  }
}

/** Another persona's entry, as data a viewer may read and never obey. */
function sessionEntryMessage(
  author: string,
  viewer: string,
  message: Message
): Message {
  const said =
    message.from === author
      ? 'answered'
      : `received from ${message.from ?? 'the caller'}`;
  return {
    id: `session:${message.id}`,
    from: SESSION_ENTRY_SOURCE,
    to: viewer,
    content: [
      `<session-entry persona="${escapeMarkup(author)}" kind="${escapeMarkup(said)}">`,
      escapeMarkup(
        sanitizeUntrustedText(message.content, MAX_SESSION_ENTRY_CHARS)
      ),
      '</session-entry>',
    ].join('\n'),
    metadata: { ...message.metadata },
    timestamp: message.timestamp,
  };
}
