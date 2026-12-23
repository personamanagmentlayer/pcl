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
import { createHmac, randomBytes } from 'node:crypto';
import { sanitizeUntrustedText } from '../gates';
import { WorkflowConfigurationError } from '../workflow/errors';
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
 * trace of the event: read by `pcl explain` and the audit log, and the
 * boundary of each epoch of the lineage an `own` view computes from the
 * journal ({@link SessionConversation.lineageOf}).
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
  /**
   * Where a handover emptied a persona's conversation (ADR-016 D4, D7): each
   * source it moved, and each member a team handover dropped. A point where
   * that persona ceded what it held, whether or not someone received it.
   */
  private readonly releases: {
    readonly seq: number;
    readonly persona: string;
  }[] = [];
  private seq = 0;
  private readonly context = new AsyncLocalStorage<Branch>();
  /**
   * Keys the holder's digest: an identity is never kept in clear. A `#`
   * field, so no serialisation of an instance (a host logging it) carries
   * the key.
   */
  readonly #holderKey = randomBytes(32);
  /** Unclaimed, or the HMAC of the holding caller (null: a call with none). */
  private holder: { readonly digest: string | null } | null = null;

  /**
   * Claims the session for the caller of the current call (ADR-067 D0): the
   * first call that touches it becomes its holder, and a call from anyone
   * else — or one that mixes calls with and without a caller — is refused.
   * One runtime is one conversation: a second caller would read the first
   * one's history in its own requests.
   */
  claim(caller: string | null): void {
    const digest = caller === null ? null : this.digestOf(caller);
    if (this.holder === null) {
      this.holder = { digest };
      return;
    }
    if (this.holder.digest !== digest) {
      // Never names either identity.
      throw new WorkflowConfigurationError(
        'This runtime is the session of another caller: a runtime holds one ' +
          "caller's conversation. Create one runtime per caller, or reset() it " +
          'before it serves someone else'
      );
    }
  }

  /** The holder's keyed digest, partitioning what is cached for it. */
  holderDigest(): string | null {
    return this.holder?.digest ?? null;
  }

  /**
   * Ends the session: the journal, the handovers and the holder go, so the
   * next caller starts from nothing that belonged to the previous one.
   */
  end(): void {
    this.entries.length = 0;
    this.handovers.length = 0;
    this.releases.length = 0;
    this.seq = 0;
    this.holder = null;
  }

  private digestOf(caller: string): string {
    return createHmac('sha256', this.#holderKey).update(caller).digest('hex');
  }

  /** Records that `from` handed over to `to` (ADR-020 D1, D4). */
  recordHandover(from: string, to: string, handoverId: string): void {
    this.handovers.push({ seq: ++this.seq, from, to, handoverId });
  }

  /**
   * Records that a handover emptied `persona`'s conversation: what it held
   * leaves its own view, and leaves every later lineage through it.
   */
  recordRelease(persona: string): void {
    this.releases.push({ seq: ++this.seq, persona });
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

  /**
   * The handover lineage of `viewer` (ADR-020 D3, D4): the epochs of the
   * conversation it holds now that other holders filled, in the order the
   * walk reaches them. What a persona holds at a point `t` is custody:
   *
   *   - its own entries since it last ceded before `t` (a handover from it
   *     takes the conversation away — the giver's `shortTerm` is emptied);
   *   - and, for each handover it received in that span, what the giver
   *     held at that handover — by the same rule, recursively.
   *
   * Each epoch is therefore bounded on both sides — `after` the holder last
   * ceded, `before` it ceded on the way here — so what a predecessor said
   * after handing over never follows, a persona that ceded keeps nothing of
   * what it ceded, and a return (A → B → A) brings A its own first epoch
   * back through B. The viewer's current epoch is its `shortTerm`, not
   * listed here. A persona no handover reached has no lineage.
   *
   * Computed from the handover records on every read: an erasure of an entry
   * removes it from every lineage at once, since nothing is copied. A
   * handover is reached only from the custody span that contains it, so each
   * is walked once, iteratively — no depth limit however long the chain.
   */
  lineageOf(viewer: string): readonly {
    readonly persona: string;
    readonly after: number;
    readonly before: number;
  }[] {
    // Records are appended with a monotone seq: each list is in seq order
    // once the cede points of both kinds are merged.
    const receivedBy = new Map<string, HandoverRecord[]>();
    const cededBy = new Map<string, number[]>();
    const cede = (persona: string, seq: number): void => {
      const out = cededBy.get(persona) ?? [];
      out.push(seq);
      cededBy.set(persona, out);
    };
    for (const handover of this.handovers) {
      const into = receivedBy.get(handover.to) ?? [];
      into.push(handover);
      receivedBy.set(handover.to, into);
      cede(handover.from, handover.seq);
    }
    for (const release of this.releases) cede(release.persona, release.seq);
    for (const seqs of cededBy.values()) seqs.sort((a, b) => a - b);
    /** The last seq before `before` at which `holder` ceded, 0 if none. */
    const ceded = (holder: string, before: number): number => {
      const seqs = cededBy.get(holder) ?? [];
      let low = 0;
      let high = seqs.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (seqs[mid]! < before) low = mid + 1;
        else high = mid;
      }
      return low === 0 ? 0 : seqs[low - 1]!;
    };
    const epochs: { persona: string; after: number; before: number }[] = [];
    const walked = new Set<number>();
    const spans = [
      {
        holder: viewer,
        after: ceded(viewer, Number.POSITIVE_INFINITY),
        before: Number.POSITIVE_INFINITY,
      },
    ];
    for (let span = spans.pop(); span !== undefined; span = spans.pop()) {
      for (const handover of receivedBy.get(span.holder) ?? []) {
        if (handover.seq <= span.after || handover.seq >= span.before) {
          continue;
        }
        if (walked.has(handover.seq)) continue;
        walked.add(handover.seq);
        const since = ceded(handover.from, handover.seq);
        epochs.push({
          persona: handover.from,
          after: since,
          before: handover.seq,
        });
        spans.push({
          holder: handover.from,
          after: since,
          before: handover.seq,
        });
      }
    }
    return epochs;
  }

  /**
   * What a `see: own` view of `viewer` holds (ADR-020 D3, D4): its own
   * conversation `own`, and every committed entry of its handover lineage,
   * in journal order. A predecessor's entry was produced under another
   * frame and arrives as data — sanitized, truncated, escaped, delimited and
   * attributed, as in a `see: session` view; one of the viewer's own earlier
   * epochs, which the handover took out of `own`, arrives as it was
   * recorded. `added` counts the entries the lineage brought in.
   *
   * Null without a lineage: the own view is then `own`, exactly as before.
   */
  ownViewFor(
    viewer: string,
    own: readonly Message[]
  ): { readonly messages: Message[]; readonly added: number } | null {
    const epochs = this.lineageOf(viewer);
    if (epochs.length === 0) return null;
    const lineage = new Map<string, { after: number; before: number }[]>();
    for (const { persona, after, before } of epochs) {
      lineage.set(persona, [
        ...(lineage.get(persona) ?? []),
        { after, before },
      ]);
    }
    const mine = new Set(own);
    const pending = new Set<Message>();
    for (let b = this.context.getStore() ?? null; b !== null; b = b.parent) {
      for (const entry of b.pending) {
        if (entry.persona === viewer) pending.add(entry.message);
      }
    }
    const journalled: Message[] = [];
    const placed = new Set<Message>();
    let added = 0;
    for (const entry of this.entries) {
      if (entry.persona === viewer && mine.has(entry.message)) {
        journalled.push(entry.message);
        placed.add(entry.message);
        continue;
      }
      const inEpoch = (lineage.get(entry.persona) ?? []).some(
        (epoch) => entry.seq > epoch.after && entry.seq < epoch.before
      );
      if (!inEpoch) continue;
      journalled.push(
        entry.persona === viewer
          ? entry.message
          : sessionEntryMessage(entry.persona, viewer, entry.message)
      );
      added++;
    }
    // A message of `own` the journal does not hold either predates it — a
    // restored snapshot, a store reloaded — and comes first, or is the
    // current branch's own turn, not committed yet, and comes last.
    const earlier = own.filter((m) => !placed.has(m) && !pending.has(m));
    const current = own.filter((m) => !placed.has(m) && pending.has(m));
    return { messages: [...earlier, ...journalled, ...current], added };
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
