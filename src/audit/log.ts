/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The audit log a runtime writes (ADR-029)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Append-only, chained, and **written before the effect**: a capability is
 * invoked, a handover installed, a hook or a custom merge run, a model called
 * (under `full`) only once its `intent` entry is on disk. An intent that cannot
 * be written throws {@link AuditUnavailableError} and the effect does not
 * happen (ADR-029 D3). An outcome that cannot be written leaves the log
 * **failed**: every later intent is refused, so nothing more happens unlogged.
 *
 * The runtime holds no key (ADR-012 D8): the chain is SHA-256 only, and
 * sealing is `pcl audit seal`'s, in the CLI that owns the keys.
 *
 * @module @pcl/audit/log
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import {
  AUDIT_SCHEMA,
  GENESIS,
  parseEntry,
  sealEntry,
  serializeEntry,
  type AuditEntry,
  type AuditEntryKind,
} from './entry';
import {
  AUDIT_LEVELS,
  type AuditLevel,
  type AuditPolicy,
  records,
} from './policy';
import type { AuditSink } from './sink';
import { AuditUnavailableError } from '../runtime/workflow/errors';

export { AuditUnavailableError };

/** Entries per segment before a new one opens. */
export const DEFAULT_SEGMENT_ENTRIES = 10_000;

/** Shortest subject salt accepted, in bytes. */
export const MIN_SUBJECT_SALT_BYTES = 16;

/** HKDF purposes of the keyed digests ADR-044 D9 journals, apart from subjects. */
const SLOT_DIGEST_PURPOSE = 'pcl.audit.slot-value';
const AGENT_PROMPT_PURPOSE = 'pcl.audit.agent-prompt';
/** HKDF purpose of a remote caller's input and output (ADR-049 B10). */
const CONTENT_PURPOSE = 'pcl.audit.content';

export interface AuditLogOptions {
  readonly sink: AuditSink;
  /** The host's floor; a persona may only raise it. Default `standard`. */
  readonly level?: AuditLevel;
  /**
   * Days after which `pcl audit purge` may remove a closed segment, with a
   * signed purge record. Absent: PCL never removes anything (ADR-029 D4).
   * Recorded in every segment, so `verify` knows which rule applies.
   */
  readonly retentionDays?: number;
  /**
   * Key of the subject pseudonym (HMAC-SHA-256). The host's: never written to
   * the log, never in code. Required to use {@link AuditLog.runAs}.
   */
  readonly subjectSalt?: string | Buffer;
  readonly segmentEntries?: number;
  /** Clock, for tests. */
  readonly now?: () => Date;
}

/** The entries one append produced, for tests and for the CLI's tail. */
export interface AuditHead {
  readonly log: string;
  readonly seq: number;
  readonly hash: string;
  readonly segment: number;
}

export class AuditLog {
  readonly level: AuditLevel;
  readonly retentionDays: number | null;
  private readonly sink: AuditSink;
  private readonly salt: Buffer | null;
  private readonly segmentEntries: number;
  private readonly now: () => Date;
  private readonly subjects = new AsyncLocalStorage<string>();
  /** Per-purpose subkeys of the salt (ADR-044 D9), derived once. */
  private readonly subkeys = new Map<string, Buffer>();
  private head: AuditHead;
  /** Entries already in the current segment. */
  private inSegment: number;
  private failure: AuditUnavailableError | null = null;

  constructor(options: AuditLogOptions) {
    this.sink = options.sink;
    this.level = options.level ?? 'standard';
    if (!AUDIT_LEVELS.includes(this.level)) {
      throw new Error(
        `Audit level "${String(this.level)}" is not one of ${AUDIT_LEVELS.join(', ')}`
      );
    }
    const retention = options.retentionDays ?? null;
    if (retention !== null && !(Number.isInteger(retention) && retention > 0)) {
      throw new Error(
        `retentionDays must be a positive whole number of days, got ${String(retention)}`
      );
    }
    this.retentionDays = retention;
    this.salt = saltOf(options.subjectSalt);
    this.segmentEntries = options.segmentEntries ?? DEFAULT_SEGMENT_ENTRIES;
    this.now = options.now ?? (() => new Date());

    const resumed = this.resume();
    this.head = resumed.head;
    this.inSegment = resumed.inSegment;
    if (resumed.fresh) this.openSegment(this.head.segment);
  }

  /** The policy a persona that declares nothing runs under: the host's floor. */
  get floor(): AuditPolicy {
    return { level: this.level, recordToolCalls: this.level !== 'none' };
  }

  /** The last entry written. */
  get tail(): AuditHead {
    return this.head;
  }

  /** Why the log stopped accepting entries, or null. */
  get failed(): AuditUnavailableError | null {
    return this.failure;
  }

  /** True when the log holds a subject salt: it can write keyed digests. */
  get keyed(): boolean {
    return this.salt !== null;
  }

  /**
   * The keyed digest of a template slot's value (ADR-044 D9): HMAC-SHA-256
   * of the NFC value under a subkey derived from the subject salt for this
   * purpose alone (HKDF-SHA-256) — a customer named like a user id gives two
   * unrelated digests. What `persona:instantiated` journals in place of the
   * value; the host, which holds the salt, recomputes it to check that a
   * value is an agent's. The log never holds the value, and the digest
   * cannot be recomputed — so not matched against guesses — without the salt.
   */
  slotDigest(value: string): string {
    return createHmac('sha256', this.subkey(SLOT_DIGEST_PURPOSE))
      .update(value.normalize('NFC'))
      .digest('hex');
  }

  /**
   * The keyed digest of an agent's system prompt (ADR-044 D6, D9). A plain
   * SHA-256 of a prompt that is a public template plus a slot value would
   * let anyone holding the `.pcl` recover the value by hashing guesses; this
   * one, under its own subkey of the salt, cannot be recomputed without it.
   */
  agentPromptDigest(prompt: string): string {
    return createHmac('sha256', this.subkey(AGENT_PROMPT_PURPOSE))
      .update(prompt)
      .digest('hex');
  }

  /**
   * The keyed digest of content a remote caller sent or received (ADR-049
   * B10): what `POST /api/v1/execute` journals in place of its input and its
   * output. Keyed, under its own subkey of the salt, for the reason
   * {@link agentPromptDigest} is: a plain SHA-256 of a short message is
   * recovered by hashing guesses, and the journal must hold neither the
   * content nor a way back to it. The host, which holds the salt, recomputes
   * it to check that a given text is the one a request carried.
   */
  contentDigest(value: string): string {
    return createHmac('sha256', this.subkey(CONTENT_PURPOSE))
      .update(value)
      .digest('hex');
  }

  /** A per-purpose key derived from the subject salt, never the salt itself. */
  private subkey(purpose: string): Buffer {
    if (this.salt === null) {
      throw new Error(
        'A slot value is journalled only as a keyed digest: createAuditLog({ subjectSalt }) is required to instantiate an agent'
      );
    }
    let key = this.subkeys.get(purpose);
    if (key === undefined) {
      key = Buffer.from(
        hkdfSync('sha256', this.salt, Buffer.alloc(0), purpose, 32)
      );
      this.subkeys.set(purpose, key);
    }
    return key;
  }

  /**
   * Runs `fn` with every entry it causes attributed to `subject`, as a keyed
   * digest. The id itself is never written.
   */
  runAs<T>(subject: string, fn: () => T): T {
    if (this.salt === null) {
      throw new Error(
        'Attributing audit entries to a subject needs createAuditLog({ subjectSalt }): a user id is written only as a keyed digest, never in clear'
      );
    }
    if (subject.length === 0) {
      throw new Error('An audit subject cannot be empty');
    }
    return this.subjects.run(subject, fn);
  }

  /**
   * Records that `effect` is about to happen, before it does. Throws when the
   * log has failed or this write fails: the caller must not proceed.
   */
  intent(
    effect: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>
  ): void {
    if (this.failure !== null) {
      throw new AuditUnavailableError(effect, { cause: this.failure });
    }
    try {
      this.write('intent', effect, entity, data);
    } catch (cause) {
      this.failure = new AuditUnavailableError(effect, { cause });
      throw this.failure;
    }
  }

  /**
   * Records an event under `policy`. A write that fails marks the log failed
   * and throws: the effect already happened, and nothing more will.
   */
  event(
    type: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>,
    policy: AuditPolicy
  ): void {
    if (!records(policy, type)) return;
    if (this.failure !== null) throw this.failure;
    try {
      this.write('event', type, entity, data);
    } catch (cause) {
      this.failure = new AuditUnavailableError(type, { cause });
      throw this.failure;
    }
  }

  private write(
    kind: AuditEntryKind,
    type: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>
  ): void {
    if (this.inSegment >= this.segmentEntries) {
      this.openSegment(this.head.segment + 1);
    }
    this.append(kind, type, entity, data);
  }

  private openSegment(segment: number): void {
    this.head = { ...this.head, segment };
    this.inSegment = 0;
    this.append('segment:open', 'segment:open', null, {
      segment,
      retentionDays: this.retentionDays,
    });
  }

  private append(
    kind: AuditEntryKind,
    type: string,
    entity: string | null,
    data: Readonly<Record<string, unknown>>
  ): void {
    const subject = this.subjects.getStore();
    const entry = sealEntry({
      schema: AUDIT_SCHEMA,
      log: this.head.log,
      seq: this.head.seq + 1,
      segment: this.head.segment,
      at: this.now().toISOString(),
      kind,
      type,
      entity,
      subject:
        subject === undefined || this.salt === null
          ? null
          : createHmac('sha256', this.salt).update(subject).digest('hex'),
      data,
      prev: this.head.hash,
    });
    // On disk first; the head moves only once the line is there.
    this.sink.append(entry.segment, serializeEntry(entry));
    this.head = {
      log: entry.log,
      seq: entry.seq,
      hash: entry.hash,
      segment: entry.segment,
    };
    this.inSegment++;
  }

  /**
   * Continues an existing log from its last entry, or starts one. Only the
   * last line is read: verifying the whole chain is `pcl audit verify`'s job,
   * but continuing from a torn or foreign line would chain new entries onto
   * nothing, so that is refused.
   */
  private resume(): { head: AuditHead; inSegment: number; fresh: boolean } {
    const segments = this.sink.segments();
    if (segments.length === 0) {
      return {
        head: { log: randomUUID(), seq: -1, hash: GENESIS, segment: 1 },
        inSegment: 0,
        fresh: true,
      };
    }
    const segment = segments[segments.length - 1];
    const lines = this.sink.read(segment);
    const last: AuditEntry | null =
      lines.length === 0 ? null : parseEntry(lines[lines.length - 1]);
    if (last === null || last.segment !== segment) {
      throw new Error(
        `The audit log cannot be continued: the last line of segment ${segment} is not a readable entry. Run pcl audit verify on it before writing more`
      );
    }
    return {
      head: { log: last.log, seq: last.seq, hash: last.hash, segment },
      inSegment: lines.length,
      fresh: false,
    };
  }
}

export function createAuditLog(options: AuditLogOptions): AuditLog {
  return new AuditLog(options);
}

function saltOf(salt: string | Buffer | undefined): Buffer | null {
  if (salt === undefined) return null;
  const bytes = typeof salt === 'string' ? Buffer.from(salt, 'utf8') : salt;
  if (bytes.length < MIN_SUBJECT_SALT_BYTES) {
    throw new Error(
      `subjectSalt must be at least ${MIN_SUBJECT_SALT_BYTES} bytes: a short key makes the pseudonym of a user id guessable`
    );
  }
  return bytes;
}
