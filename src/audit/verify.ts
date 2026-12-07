/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Verifying an audit log (ADR-029 D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pure: the lines of the log and the public keys in, a verdict out. It
 * recomputes the chain and checks every anchor and purge record, and reports
 * the first thing wrong at each place rather than "invalid":
 *
 * | fault | means |
 * | --- | --- |
 * | `unreadable` | a line is not an entry (a torn write, or an edit) |
 * | `foreign` | an entry of another log, or filed in the wrong segment |
 * | `modified` | an entry's content no longer matches its own hash |
 * | `chain-broken` | an entry does not chain to the one before it: one was rewritten, inserted or removed |
 * | `missing` | sequence numbers jump: entries were removed |
 * | `reordered` | sequence numbers go backwards or repeat |
 * | `truncated-head` | the log starts mid-segment: its beginning was cut |
 * | `unsigned-purge` | segments are gone from a log that declares a retention, and no signed purge record covers them |
 * | `anchor-mismatch` | a signed anchor names an entry whose hash is now different |
 * | `truncated-after-seal` | a signed anchor names an entry that is no longer there |
 * | `bad-signature` | an anchor or purge record does not verify |
 * | `unverified-signatures` | records are present and no public key was given to check them |
 *
 * Not a fault, reported: entries after the last anchor (`unsealedTail` — the
 * window ADR-029 D1 accepts), a purge a signed record covers (`purged`), and
 * a log with no declared retention whose earliest segments are gone
 * (`gapBefore` — the host's storage policy, which PCL does not judge).
 *
 * @module @pcl/audit/verify
 */

import { verifyBytes, type TrustedSigner } from '../security/signature';
import { GENESIS, hashEntry, parseEntry, type AuditEntry } from './entry';
import {
  ANCHOR_SCHEMA,
  anchorBytes,
  PURGE_SCHEMA,
  purgeBytes,
  type Anchor,
  type PurgeRecord,
} from './seal';
import type { AuditSink } from './sink';

export type AuditFault =
  | {
      readonly kind: 'unreadable';
      readonly segment: number;
      readonly line: number;
    }
  | {
      readonly kind: 'foreign';
      readonly segment: number;
      readonly seq: number;
      readonly detail: string;
    }
  | { readonly kind: 'modified'; readonly seq: number }
  | { readonly kind: 'chain-broken'; readonly seq: number }
  | { readonly kind: 'missing'; readonly after: number; readonly next: number }
  | {
      readonly kind: 'reordered';
      readonly seq: number;
      readonly expected: number;
    }
  | { readonly kind: 'truncated-head'; readonly seq: number }
  | { readonly kind: 'unsigned-purge'; readonly before: number }
  | { readonly kind: 'anchor-mismatch'; readonly seq: number }
  | {
      readonly kind: 'truncated-after-seal';
      readonly seq: number;
      readonly last: number;
    }
  | {
      readonly kind: 'bad-signature';
      readonly record: 'anchor' | 'purge';
      readonly index: number;
      readonly detail: string;
    }
  | { readonly kind: 'unverified-signatures'; readonly records: number };

export interface AuditVerification {
  readonly ok: boolean;
  readonly faults: readonly AuditFault[];
  readonly log: string | null;
  readonly entries: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  /** Highest sequence number a verified anchor covers, or null. */
  readonly sealedThrough: number | null;
  /** Entries after the last verified anchor. */
  readonly unsealedTail: number;
  /** The last entry a verified purge record removed, when one explains the start. */
  readonly purgedThrough: number | null;
  /** The log starts after segments removed by the host (no declared retention). */
  readonly gapBefore: number | null;
}

export interface AuditLogContents {
  readonly segments: readonly {
    readonly segment: number;
    readonly lines: readonly string[];
  }[];
  readonly anchors: readonly string[];
  readonly purges: readonly string[];
}

/** Reads what `verifyAuditLog` needs from a sink. */
export function contentsOf(sink: AuditSink): AuditLogContents {
  return {
    segments: sink.segments().map((segment) => ({
      segment,
      lines: sink.read(segment),
    })),
    anchors: sink.records('anchor'),
    purges: sink.records('purge'),
  };
}

/**
 * Verifies a log. `trusted` are the public keys anchors and purge records must
 * verify against; without them, a log carrying any record fails
 * (`unverified-signatures`) rather than being reported sealed on trust.
 */
export function verifyAuditLog(
  contents: AuditLogContents,
  trusted: readonly TrustedSigner[] | null
): AuditVerification {
  const faults: AuditFault[] = [];
  const entries = readEntries(contents, faults);
  const log = entries[0]?.entry.log ?? null;

  checkChain(entries, log, faults);

  const anchors = verifiedRecords<Anchor>(
    contents.anchors,
    'anchor',
    ANCHOR_SCHEMA,
    (record) => anchorBytes(record),
    log,
    trusted,
    faults
  );
  const purges = verifiedRecords<PurgeRecord>(
    contents.purges,
    'purge',
    PURGE_SCHEMA,
    (record) => purgeBytes(record),
    log,
    trusted,
    faults
  );

  const start = checkStart(entries, purges, faults);
  const sealedThrough = checkAnchors(entries, anchors, faults);

  const firstSeq = entries[0]?.entry.seq ?? null;
  const lastSeq = entries[entries.length - 1]?.entry.seq ?? null;
  return {
    ok: faults.length === 0,
    faults,
    log,
    entries: entries.length,
    firstSeq,
    lastSeq,
    sealedThrough,
    unsealedTail:
      lastSeq === null
        ? 0
        : sealedThrough === null
          ? entries.length
          : Math.max(0, lastSeq - sealedThrough),
    purgedThrough: start.purgedThrough,
    gapBefore: start.gapBefore,
  };
}

interface Located {
  readonly entry: AuditEntry;
  readonly segment: number;
  /** First line of its segment file. */
  readonly opensFile: boolean;
}

function readEntries(
  contents: AuditLogContents,
  faults: AuditFault[]
): Located[] {
  const located: Located[] = [];
  for (const { segment, lines } of contents.segments) {
    lines.forEach((line, index) => {
      const entry = parseEntry(line);
      if (entry === null) {
        faults.push({ kind: 'unreadable', segment, line: index + 1 });
        return;
      }
      located.push({ entry, segment, opensFile: index === 0 });
    });
  }
  return located;
}

function checkChain(
  entries: readonly Located[],
  log: string | null,
  faults: AuditFault[]
): void {
  let previous: AuditEntry | null = null;
  for (const { entry, segment, opensFile } of entries) {
    if (entry.log !== log || entry.segment !== segment) {
      faults.push({
        kind: 'foreign',
        segment,
        seq: entry.seq,
        detail:
          entry.log !== log
            ? `belongs to log ${entry.log}, not ${String(log)}`
            : `says segment ${entry.segment}, filed in segment ${segment}`,
      });
    }
    if (hashEntry(entry) !== entry.hash) {
      faults.push({ kind: 'modified', seq: entry.seq });
    }
    // A segment file that does not start with its own opening entry lost its
    // beginning — the first present one is judged by `checkStart`.
    if (opensFile && previous !== null && entry.kind !== 'segment:open') {
      faults.push({ kind: 'missing', after: previous.seq, next: entry.seq });
    }

    if (previous !== null) {
      const expected = previous.seq + 1;
      if (entry.seq < expected) {
        faults.push({ kind: 'reordered', seq: entry.seq, expected });
      } else if (entry.seq > expected) {
        faults.push({ kind: 'missing', after: previous.seq, next: entry.seq });
      } else if (entry.prev !== previous.hash) {
        faults.push({ kind: 'chain-broken', seq: entry.seq });
      }
    }
    previous = entry;
  }
}

/** How the log begins: complete, after a signed purge, after a host gap, or cut. */
function checkStart(
  entries: readonly Located[],
  purges: readonly PurgeRecord[],
  faults: AuditFault[]
): { purgedThrough: number | null; gapBefore: number | null } {
  const first = entries[0];
  if (first === undefined) return { purgedThrough: null, gapBefore: null };
  const { entry } = first;

  if (
    entry.seq === 0 &&
    entry.prev === GENESIS &&
    entry.kind === 'segment:open'
  ) {
    return { purgedThrough: null, gapBefore: null };
  }
  if (entry.kind !== 'segment:open' || !first.opensFile) {
    faults.push({ kind: 'truncated-head', seq: entry.seq });
    return { purgedThrough: null, gapBefore: null };
  }

  const purge = purges.find(
    (record) =>
      record.through.hash === entry.prev && record.through.seq === entry.seq - 1
  );
  if (purge !== undefined) {
    return { purgedThrough: purge.through.seq, gapBefore: null };
  }
  // No declared retention: PCL never deletes, so missing segments are the
  // host's storage policy, reported and not judged (ADR-029 D4).
  if ((entry.data.retentionDays ?? null) === null) {
    return { purgedThrough: null, gapBefore: entry.seq };
  }
  faults.push({ kind: 'unsigned-purge', before: entry.seq });
  return { purgedThrough: null, gapBefore: null };
}

function checkAnchors(
  entries: readonly Located[],
  anchors: readonly Anchor[],
  faults: AuditFault[]
): number | null {
  const bySeq = new Map(entries.map(({ entry }) => [entry.seq, entry]));
  const firstSeq = entries[0]?.entry.seq ?? 0;
  const lastSeq = entries[entries.length - 1]?.entry.seq ?? -1;
  let sealedThrough: number | null = null;

  for (const anchor of anchors) {
    if (anchor.seq > lastSeq) {
      faults.push({
        kind: 'truncated-after-seal',
        seq: anchor.seq,
        last: lastSeq,
      });
      continue;
    }
    // Before the first entry: purged or removed by the host, judged by
    // `checkStart`, and no longer something an anchor can vouch for.
    if (anchor.seq < firstSeq) continue;
    const entry = bySeq.get(anchor.seq);
    if (entry === undefined || entry.hash !== anchor.hash) {
      faults.push({ kind: 'anchor-mismatch', seq: anchor.seq });
      continue;
    }
    sealedThrough = Math.max(sealedThrough ?? -1, anchor.seq);
  }
  return sealedThrough;
}

/** Parses and verifies anchor or purge records; returns the ones that verify. */
function verifiedRecords<
  T extends { log: string; signer: string; signatures: Anchor['signatures'] },
>(
  lines: readonly string[],
  record: 'anchor' | 'purge',
  schema: string,
  bytes: (value: T) => Buffer,
  log: string | null,
  trusted: readonly TrustedSigner[] | null,
  faults: AuditFault[]
): T[] {
  if (lines.length > 0 && trusted === null) {
    faults.push({ kind: 'unverified-signatures', records: lines.length });
    return [];
  }
  const valid: T[] = [];
  lines.forEach((line, index) => {
    let value: T;
    try {
      value = JSON.parse(line) as T;
    } catch {
      faults.push({
        kind: 'bad-signature',
        record,
        index,
        detail: 'not a record',
      });
      return;
    }
    if (
      (value as { schema?: unknown }).schema !== schema ||
      value.log !== log
    ) {
      faults.push({
        kind: 'bad-signature',
        record,
        index,
        detail: value.log !== log ? 'belongs to another log' : 'not a record',
      });
      return;
    }
    const verdict = verifyBytes(
      bytes(value),
      value.signer,
      value.signatures ?? {},
      trusted!
    );
    if (!verdict.ok) {
      faults.push({
        kind: 'bad-signature',
        record,
        index,
        detail: verdict.failures.map((failure) => failure.kind).join(', '),
      });
      return;
    }
    valid.push(value);
  });
  return valid;
}

/** One line per fault, for a message a reader can act on. */
export function describeAuditFault(fault: AuditFault): string {
  switch (fault.kind) {
    case 'unreadable':
      return `segment ${fault.segment}, line ${fault.line}: not an audit entry (a torn write or an edit)`;
    case 'foreign':
      return `entry ${fault.seq} (segment ${fault.segment}) ${fault.detail}`;
    case 'modified':
      return `entry ${fault.seq} was modified: its content no longer matches its hash`;
    case 'chain-broken':
      return `entry ${fault.seq} does not chain to the entry before it: an entry was rewritten, inserted or removed`;
    case 'missing':
      return `entries are missing between ${fault.after} and ${fault.next}`;
    case 'reordered':
      return `entry ${fault.seq} is out of order (expected ${fault.expected})`;
    case 'truncated-head':
      return `the log starts at entry ${fault.seq}, mid-segment: its beginning was cut`;
    case 'unsigned-purge':
      return `entries before ${fault.before} are gone and the log declares a retention, but no signed purge record covers them`;
    case 'anchor-mismatch':
      return `a signed anchor covers entry ${fault.seq}, which has changed since it was sealed`;
    case 'truncated-after-seal':
      return `a signed anchor covers entry ${fault.seq}, but the log ends at ${fault.last}: sealed entries were removed`;
    case 'bad-signature':
      return `${fault.record} record ${fault.index + 1} does not verify (${fault.detail})`;
    case 'unverified-signatures':
      return `${fault.records} signed record(s) present and no public key given to check them`;
  }
}
