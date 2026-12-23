/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The registry's audit trail (ADR-075)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two entries per mutation the registry is asked for, written by
 * `RegistryManager`: `authorized` **before** the effect (write-ahead, the
 * rule of ADR-029 D3), so no change happens unrecorded — an entry that cannot
 * be written refuses the change — then `completed` or `failed` after it. A
 * refused authorization is one `denied` entry.
 *
 * An entry names who, what, on which artefact or account, and from where (the
 * HTTP client's address and user agent); its `details` hold identifiers,
 * versions, counts and reasons only — never artefact source, a description,
 * a password hash, a token or a session digest.
 *
 * Retention is bounded (RGPD art. 5(1)(e)): entries older than the window are
 * removed on every write, a bounded number at a time, and by an explicit purge.
 *
 * @module @pcl/registry/audit
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/** What was asked of the registry. */
export type AuditAction =
  | 'artifact.create'
  | 'artifact.update'
  | 'artifact.publish'
  | 'artifact.delete'
  | 'artifact.restore'
  | 'artifact.purge'
  | 'artifact.share'
  | 'artifact.star'
  | 'artifact.unstar'
  | 'version.yank'
  | 'version.unyank'
  | 'report.file'
  | 'report.resolve'
  | 'report.forget'
  | 'account.create'
  | 'account.update'
  | 'account.delete'
  | 'session.revoke'
  | 'org.claim'
  | 'org.members'
  | 'audit.purge'
  | 'search.index.desync';

export const AUDIT_ACTIONS: readonly AuditAction[] = [
  'artifact.create',
  'artifact.update',
  'artifact.publish',
  'artifact.delete',
  'artifact.restore',
  'artifact.purge',
  'artifact.share',
  'artifact.star',
  'artifact.unstar',
  'version.yank',
  'version.unyank',
  'report.file',
  'report.resolve',
  'report.forget',
  'account.create',
  'account.update',
  'account.delete',
  'session.revoke',
  'org.claim',
  'org.members',
  'audit.purge',
  'search.index.desync',
];

/**
 * `authorized`: written before the effect, the change was allowed and is
 * about to happen. `completed` / `failed`: how it ended. `denied`: the access
 * check refused it, and nothing was attempted.
 */
export type AuditOutcome = 'authorized' | 'completed' | 'failed' | 'denied';

export const AUDIT_OUTCOMES: readonly AuditOutcome[] = [
  'authorized',
  'completed',
  'failed',
  'denied',
];

/** A detail value: identifiers, versions, counts, reasons. Never content. */
export type AuditDetail = string | number | boolean | null | readonly string[];

export interface AuditEntry {
  readonly id: string;
  readonly at: Date;
  /** The principal acting (ADR-059), as the host authenticated it. */
  readonly principal: string;
  readonly action: AuditAction;
  readonly outcome: AuditOutcome;
  /** The artefact acted on; null for an account or audit operation. */
  readonly artifactId: string | null;
  readonly details: Readonly<Record<string, AuditDetail>>;
  /** The HTTP client's address; null outside the HTTP API. */
  readonly ipAddress: string | null;
  /** The HTTP client's user agent, cut to {@link MAX_USER_AGENT}; null outside it. */
  readonly userAgent: string | null;
}

/** How a write bounds the purge it performs (lazy retention). */
export interface AuditRetentionSweep {
  /** Entries strictly older than this are removed. */
  readonly before: Date;
  /** At most this many per write, so a write never pays for a backlog. */
  readonly limit: number;
}

export interface AuditQuery {
  readonly artifactId?: string;
  readonly principal?: string;
  readonly action?: AuditAction;
  /** Inclusive. */
  readonly since?: Date;
  /** Exclusive. */
  readonly until?: Date;
  /** Newest first; ties by id. */
  readonly offset: number;
  readonly limit: number;
}

/** Default retention window, in days. */
export const DEFAULT_AUDIT_RETENTION_DAYS = 90;
/** Longest retention window accepted, in days (ten years). */
export const MAX_AUDIT_RETENTION_DAYS = 3650;
/** Entries a single write purges at most. */
export const AUDIT_SWEEP_LIMIT = 100;
/** Largest page a query answers. */
export const MAX_AUDIT_PAGE = 1000;
/** Characters of a user agent kept. */
export const MAX_USER_AGENT = 256;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why `days` is not a retention window, or null. */
export function auditRetentionProblem(days: unknown): string | null {
  if (
    typeof days !== 'number' ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_AUDIT_RETENTION_DAYS
  ) {
    return `auditRetentionDays must be a whole number of days from 1 to ${MAX_AUDIT_RETENTION_DAYS}, got ${JSON.stringify(days)}`;
  }
  return null;
}

/** The instant before which entries are out of a `days` window at `now`. */
export function auditCutoff(days: number, now: Date): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** Why `query` cannot be answered, or null. */
export function auditQueryProblem(query: AuditQuery): string | null {
  if (!Number.isInteger(query.offset) || query.offset < 0) {
    return `offset must be a whole number from 0, got ${JSON.stringify(query.offset)}`;
  }
  if (
    !Number.isInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > MAX_AUDIT_PAGE
  ) {
    return `limit must be a whole number from 1 to ${MAX_AUDIT_PAGE}, got ${JSON.stringify(query.limit)}`;
  }
  if (query.action !== undefined && !AUDIT_ACTIONS.includes(query.action)) {
    return `Unknown audit action ${JSON.stringify(query.action)}`;
  }
  for (const [name, at] of [
    ['since', query.since],
    ['until', query.until],
  ] as const) {
    if (at !== undefined && Number.isNaN(at.getTime())) {
      return `${name} is not a valid date`;
    }
  }
  return null;
}

/** True when `entry` matches every bound of `query`. */
export function matchesAuditQuery(
  entry: AuditEntry,
  query: AuditQuery
): boolean {
  if (query.artifactId !== undefined && entry.artifactId !== query.artifactId)
    return false;
  if (query.principal !== undefined && entry.principal !== query.principal)
    return false;
  if (query.action !== undefined && entry.action !== query.action) return false;
  if (query.since !== undefined && entry.at < query.since) return false;
  if (query.until !== undefined && entry.at >= query.until) return false;
  return true;
}

/**
 * Newest first, ties by id descending: the order every backend answers in.
 * Ids are time-ordered ({@link nextAuditId}), so two entries of one
 * millisecond still read in the order they were written.
 */
export function compareAuditEntries(a: AuditEntry, b: AuditEntry): number {
  const byTime = b.at.getTime() - a.at.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

let lastMillis = -1;
let sequence = 0;

/**
 * A UUID version 7 (RFC 9562): the millisecond, then a 12-bit sequence that
 * grows within one millisecond in this process, then 62 random bits. Its text
 * sorts in the order the ids were made, which is what orders entries written
 * in the same millisecond.
 */
export function nextAuditId(now: number = Date.now()): string {
  let millis = Math.max(now, lastMillis);
  if (millis === lastMillis) {
    sequence += 1;
    if (sequence > 0xfff) {
      millis += 1;
      sequence = 0;
    }
  } else {
    sequence = 0;
  }
  lastMillis = millis;
  const random = randomBytes(8);
  const hex = (value: number, width: number) =>
    value.toString(16).padStart(width, '0');
  const time = hex(millis, 12);
  return [
    time.slice(0, 8),
    time.slice(8, 12),
    `7${hex(sequence, 3)}`,
    hex((random[0]! & 0x3f) | 0x80, 2) + hex(random[1]!, 2),
    random.subarray(2, 8).toString('hex'),
  ].join('-');
}

// ─────────────────────────────────────────────────────────────────────────────
//  Where a request came from
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditOrigin {
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

const origins = new AsyncLocalStorage<AuditOrigin>();

/**
 * Runs `fn` with `origin` as the origin of every registry entry it causes.
 * The HTTP server wraps each request in it; nothing else does, so the CLI's
 * entries carry no address.
 */
export function withAuditOrigin<T>(origin: AuditOrigin, fn: () => T): T {
  return origins.run(
    {
      ipAddress: origin.ipAddress === '' ? null : origin.ipAddress,
      userAgent:
        origin.userAgent === null || origin.userAgent === ''
          ? null
          : origin.userAgent.slice(0, MAX_USER_AGENT),
    },
    fn
  );
}

/** The origin of the request being served, or none. */
export function currentAuditOrigin(): AuditOrigin {
  return origins.getStore() ?? { ipAddress: null, userAgent: null };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Stored form, shared by the JSON-file, SQL and document stores
// ─────────────────────────────────────────────────────────────────────────────

/** An entry as JSON holds it: the instant as an ISO-8601 UTC string. */
export interface StoredAuditEntry {
  readonly id: string;
  readonly at: string;
  readonly principal: string;
  readonly action: string;
  readonly outcome: string;
  readonly artifactId: string | null;
  readonly details: Record<string, AuditDetail>;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

export function storedAuditEntry(entry: AuditEntry): StoredAuditEntry {
  return {
    id: entry.id,
    at: entry.at.toISOString(),
    principal: entry.principal,
    action: entry.action,
    outcome: entry.outcome,
    artifactId: entry.artifactId,
    details: { ...entry.details },
    ipAddress: entry.ipAddress,
    userAgent: entry.userAgent,
  };
}

/** An entry read back from a store, refused when it is not one. */
export function auditEntryFrom(stored: unknown): AuditEntry {
  const record = stored as Partial<StoredAuditEntry> | null;
  const at =
    typeof record?.at === 'string'
      ? new Date(record.at)
      : (record?.at as unknown) instanceof Date
        ? (record!.at as unknown as Date)
        : null;
  if (
    record === null ||
    typeof record !== 'object' ||
    typeof record.id !== 'string' ||
    at === null ||
    Number.isNaN(at.getTime()) ||
    typeof record.principal !== 'string' ||
    !AUDIT_ACTIONS.includes(record.action as AuditAction) ||
    !AUDIT_OUTCOMES.includes(record.outcome as AuditOutcome) ||
    (record.artifactId !== null && typeof record.artifactId !== 'string') ||
    typeof record.details !== 'object' ||
    record.details === null
  ) {
    throw new Error('A stored audit entry is malformed');
  }
  return {
    id: record.id,
    at,
    principal: record.principal,
    action: record.action as AuditAction,
    outcome: record.outcome as AuditOutcome,
    artifactId: record.artifactId ?? null,
    details: record.details,
    ipAddress: record.ipAddress ?? null,
    userAgent: record.userAgent ?? null,
  };
}
