/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Sealing and purging an audit log (ADR-029 D1, D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Both are acts of the CLI, which holds the private keys; the runtime holds
 * none (ADR-012 D8). Both sign with ADR-012's hybrid signature — `signBytes`
 * over canonical bytes — so the audit log adds no second mechanism.
 *
 * - An **anchor** signs the chain head `(log, seq, hash)`. Everything up to it
 *   is then tamper-evident against anyone without the key, truncation
 *   included. What was written after the last anchor is the unsealed tail.
 * - A **purge record** signs what a retention purge removes: the segments and
 *   the hash of the last entry removed. It is written before anything is
 *   removed, so `verify` tells a purge from a deletion.
 *
 * @module @pcl/audit/seal
 */

import type { KeyObject } from 'node:crypto';
import {
  canonicalJsonBytes,
  signBytes,
  type SignatureAlgorithm,
} from '../security/signature';
import { parseEntry, type AuditEntry } from './entry';
import type { AuditSink } from './sink';

export const ANCHOR_SCHEMA = 'pcl.audit.anchor.v1';
export const PURGE_SCHEMA = 'pcl.audit.purge.v1';

type Signatures = Readonly<Partial<Record<SignatureAlgorithm, string>>>;

export interface AnchorBody {
  readonly schema: typeof ANCHOR_SCHEMA;
  readonly log: string;
  readonly seq: number;
  readonly hash: string;
  readonly at: string;
}

export interface Anchor extends AnchorBody {
  readonly signer: string;
  readonly signatures: Signatures;
}

export interface PurgeBody {
  readonly schema: typeof PURGE_SCHEMA;
  readonly log: string;
  readonly segments: readonly number[];
  /** The last entry removed: the next segment's first entry chains to it. */
  readonly through: { readonly seq: number; readonly hash: string };
  readonly retentionDays: number;
  readonly at: string;
}

export interface PurgeRecord extends PurgeBody {
  readonly signer: string;
  readonly signatures: Signatures;
}

export type SigningKeys = Readonly<
  Partial<Record<SignatureAlgorithm, KeyObject>>
>;

/** The bytes an anchor's signatures are taken over. */
export function anchorBytes(anchor: AnchorBody): Buffer {
  return canonicalJsonBytes({
    schema: anchor.schema,
    log: anchor.log,
    seq: anchor.seq,
    hash: anchor.hash,
    at: anchor.at,
  });
}

/** The bytes a purge record's signatures are taken over. */
export function purgeBytes(purge: PurgeBody): Buffer {
  return canonicalJsonBytes({
    schema: purge.schema,
    log: purge.log,
    segments: purge.segments,
    through: purge.through,
    retentionDays: purge.retentionDays,
    at: purge.at,
  });
}

/** Every entry of the log, in segment order, unreadable lines skipped. */
function entriesOf(sink: AuditSink): AuditEntry[] {
  return sink
    .segments()
    .flatMap((segment) => sink.read(segment))
    .map(parseEntry)
    .filter((entry): entry is AuditEntry => entry !== null);
}

/**
 * Signs the current head of the log and appends the anchor. Refuses an empty
 * log: there is nothing to seal.
 */
export function sealLog(
  sink: AuditSink,
  signer: string,
  keys: SigningKeys,
  now: Date = new Date()
): Anchor {
  const entries = entriesOf(sink);
  const head = entries[entries.length - 1];
  if (head === undefined) {
    throw new Error('The audit log has no entry to seal');
  }
  const body: AnchorBody = {
    schema: ANCHOR_SCHEMA,
    log: head.log,
    seq: head.seq,
    hash: head.hash,
    at: now.toISOString(),
  };
  const anchor: Anchor = {
    ...body,
    signer,
    signatures: signBytes(anchorBytes(body), keys),
  };
  sink.appendRecord('anchor', canonicalJsonBytes(anchor).toString('utf8'));
  return anchor;
}

export interface PurgeOutcome {
  /** The record written, or null when nothing was due. */
  readonly record: PurgeRecord | null;
  readonly removed: readonly number[];
}

/**
 * Applies the retention the log declares: removes, oldest first, every closed
 * segment whose last entry is older than `retentionDays`, after appending a
 * signed record of what goes. The open segment is never removed.
 *
 * Refused when the log declares no retention — PCL then never deletes
 * anything (ADR-029 D4) — or when the declarations disagree.
 */
export function purgeLog(
  sink: AuditSink,
  signer: string,
  keys: SigningKeys,
  now: Date = new Date()
): PurgeOutcome {
  const segments = sink.segments();
  const retention = declaredRetention(sink, segments);

  const cutoff = now.getTime() - retention * 86_400_000;
  const due: number[] = [];
  let through: AuditEntry | null = null;
  for (const segment of segments.slice(0, -1)) {
    const lines = sink.read(segment);
    const last = parseEntry(lines[lines.length - 1] ?? '');
    if (last === null) {
      throw new Error(
        `Segment ${segment} ends in an unreadable line: run pcl audit verify before purging`
      );
    }
    if (Date.parse(last.at) >= cutoff) break;
    due.push(segment);
    through = last;
  }
  if (through === null) return { record: null, removed: [] };

  const body: PurgeBody = {
    schema: PURGE_SCHEMA,
    log: through.log,
    segments: due,
    through: { seq: through.seq, hash: through.hash },
    retentionDays: retention,
    at: now.toISOString(),
  };
  const record: PurgeRecord = {
    ...body,
    signer,
    signatures: signBytes(purgeBytes(body), keys),
  };
  // Signed and on disk before anything goes: a crash in between leaves a
  // record of a purge not yet done, which verifies; the reverse would leave a
  // deletion nobody signed.
  sink.appendRecord('purge', canonicalJsonBytes(record).toString('utf8'));
  for (const segment of due) sink.remove(segment);
  return { record, removed: due };
}

function declaredRetention(
  sink: AuditSink,
  segments: readonly number[]
): number {
  const declared = new Set<number | null>();
  for (const segment of segments) {
    const open = parseEntry(sink.read(segment)[0] ?? '');
    if (open?.kind !== 'segment:open') {
      throw new Error(
        `Segment ${segment} does not start with its segment:open entry: run pcl audit verify before purging`
      );
    }
    declared.add((open.data.retentionDays as number | null) ?? null);
  }
  if (declared.size !== 1) {
    throw new Error(
      'The segments of this log declare different retentions: purging would apply one of them to segments written under another'
    );
  }
  const [retention] = [...declared];
  if (retention === null || retention === undefined) {
    throw new Error(
      'This audit log declares no retention, so PCL never deletes any of it. Set createAuditLog({ retentionDays }) for the log to be purgeable'
    );
  }
  return retention;
}
