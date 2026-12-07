/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The audit log entry, and its chain (ADR-029 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One entry per line. Each carries the SHA-256 of the one before it (`prev`)
 * and its own (`hash`), computed over its canonical bytes — the same
 * canonicalisation every PCL signature is taken over (ADR-012). The chain needs
 * no key: it makes a modified, removed, reordered or inserted entry visible to
 * anyone who recomputes it. What it cannot see alone — a chain rewritten from
 * some point on by someone who can write the file — is what a signed anchor
 * closes (`seal.ts`).
 *
 * Content-minimised by construction: `data` is the summary
 * `describeRuntimeEvent` already produces for every logger — identifiers,
 * statuses, counts and digests, never a prompt, a response, an argument or a
 * result (GDPR art. 5(1)(c)). `subject` is a keyed digest of the host's user
 * id, never the id (ADR-029 D5).
 *
 * @module @pcl/audit/entry
 */

import { createHash } from 'node:crypto';
import { canonicalJsonBytes } from '../security/signature';

export const AUDIT_SCHEMA = 'pcl.audit.v1';

/** The `prev` of the very first entry of a log. */
export const GENESIS = '0'.repeat(64);

/**
 * - `segment:open` — the first entry of every segment: the log's identity and
 *   its declared retention, repeated so a segment read alone says how it may
 *   legitimately lose its predecessors (ADR-029 D4);
 * - `intent` — written **before** an effect (ADR-029 D3); its outcome follows
 *   as an `event`;
 * - `event` — a runtime event, as its summary.
 */
export type AuditEntryKind = 'segment:open' | 'intent' | 'event';

export interface AuditEntryBody {
  readonly schema: typeof AUDIT_SCHEMA;
  /** The log this entry belongs to: random, fixed at the log's creation. */
  readonly log: string;
  /** 0-based, contiguous across segments. */
  readonly seq: number;
  /** The segment file the entry lives in. */
  readonly segment: number;
  /** Host clock, ISO-8601. Order is `seq`'s, never `at`'s. */
  readonly at: string;
  readonly kind: AuditEntryKind;
  /** The event type, or the intent's effect (`capability`, `handover`, …). */
  readonly type: string;
  /** The persona (or team) the entry is about, when there is one. */
  readonly entity: string | null;
  /** HMAC-SHA-256 of the user id under the host's salt; never the id. */
  readonly subject: string | null;
  readonly data: Readonly<Record<string, unknown>>;
  /** `hash` of the entry before, or {@link GENESIS}. */
  readonly prev: string;
}

export interface AuditEntry extends AuditEntryBody {
  readonly hash: string;
}

/** SHA-256 of an entry's canonical bytes, `hash` excluded. */
export function hashEntry(body: AuditEntryBody): string {
  return createHash('sha256')
    .update(
      canonicalJsonBytes({
        schema: body.schema,
        log: body.log,
        seq: body.seq,
        segment: body.segment,
        at: body.at,
        kind: body.kind,
        type: body.type,
        entity: body.entity,
        subject: body.subject,
        data: body.data,
        prev: body.prev,
      })
    )
    .digest('hex');
}

export function sealEntry(body: AuditEntryBody): AuditEntry {
  return { ...body, hash: hashEntry(body) };
}

/** One line of a segment file. */
export function serializeEntry(entry: AuditEntry): string {
  return canonicalJsonBytes(entry).toString('utf8');
}

/**
 * Reads one line as an entry, or null when it is not one. Shape only: whether
 * it belongs where it is, is `verify`'s question.
 */
export function parseEntry(line: string): AuditEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  const isString = (key: string) => typeof entry[key] === 'string';
  const isInteger = (key: string) => Number.isInteger(entry[key]);
  if (
    entry.schema !== AUDIT_SCHEMA ||
    !isString('log') ||
    !isInteger('seq') ||
    !isInteger('segment') ||
    !isString('at') ||
    !['segment:open', 'intent', 'event'].includes(entry.kind as string) ||
    !isString('type') ||
    !(entry.entity === null || isString('entity')) ||
    !(entry.subject === null || isString('subject')) ||
    entry.data === null ||
    typeof entry.data !== 'object' ||
    !isString('prev') ||
    !isString('hash')
  ) {
    return null;
  }
  return entry as unknown as AuditEntry;
}
