/**
 * The rules every backend and every caller applies to abuse reports on an
 * artefact, written once so five stores, the manager, the HTTP route and the
 * CLI cannot disagree on them.
 *
 * Decisions (team lead, report specification Q1–Q6, 2026-12-19):
 *
 * - a report is filed by a signed-in principal that may read the artefact and
 *   is neither its owner nor an editor; never by an administrator (who yanks
 *   or deletes instead), never anonymously;
 * - one open report per principal, artefact and version; at most
 *   {@link REPORTS_PER_DAY} per principal in any 24 hours — both decided by
 *   the store itself, so concurrent requests cannot both pass;
 * - the reporter's identity is set to null {@link REPORTER_RETENTION_DAYS}
 *   days after resolution, and when the account is deleted; a report never
 *   goes with its artefact's purge;
 * - a report changes nothing about the artefact.
 *
 * @module @pcl/registry/reports
 */

import { ErrorCode, type PCLError } from '../types';
import { unprintable } from './accounts';
import type {
  ArtifactReport,
  NewReport,
  ReportQuery,
  ReportQuota,
  ReportResolution,
  ReportStatus,
} from './interfaces';

/** The bounds on a report's reason, in characters (UTF-16 code units). */
export const REPORT_REASON = { min: 10, max: 2000 } as const;

/** The longest resolution note an administrator writes. */
export const REPORT_RESOLUTION_MAX = 2000;

/** Reports one principal may file in any 24 hours. */
export const REPORTS_PER_DAY = 20;

/** The window {@link REPORTS_PER_DAY} counts over, in milliseconds. */
export const REPORT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Days after resolution at which a report's reporter is set to null. */
export const REPORTER_RETENTION_DAYS = 180;

/** The largest page `listReports` answers. */
export const MAX_REPORT_PAGE = 100;

/** The page `RegistryManager.listReports` answers when none is asked for. */
export const DEFAULT_REPORT_PAGE = 50;

export const REPORT_STATUSES: readonly ReportStatus[] = ['open', 'resolved'];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether `text` carries a default-ignorable character: one that prints as
 * nothing (a soft hyphen, a zero-width space or joiner, a variation selector,
 * a byte-order mark, a Hangul filler…), so the text read differs from the
 * text stored. Compared by code point, so this file carries none of them.
 */
function invisible(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (
      code === 0x00ad ||
      code === 0x034f ||
      code === 0x061c ||
      code === 0x115f ||
      code === 0x1160 ||
      code === 0x17b4 ||
      code === 0x17b5 ||
      (code >= 0x180b && code <= 0x180f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2060 && code <= 0x206f) ||
      code === 0x3164 ||
      (code >= 0xfe00 && code <= 0xfe0f) ||
      code === 0xfeff ||
      code === 0xffa0 ||
      (code >= 0xfff0 && code <= 0xfff8)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Why `text` cannot be stored as a report reason or a resolution note, or
 * null: the yank reason's rule (no control or bidirectional-override
 * character), plus no character that prints as nothing.
 */
function textProblem(
  what: string,
  text: unknown,
  min: number,
  max: number
): string | null {
  if (typeof text !== 'string' || text.trim() === '') {
    return `a ${what} is required`;
  }
  if (text.length < min || text.length > max) {
    return `a ${what} is ${min} to ${max} characters (this one is ${text.length})`;
  }
  if (unprintable(text)) {
    return `a ${what} cannot carry control or bidirectional-override characters (line breaks included)`;
  }
  if (invisible(text)) {
    return `a ${what} cannot carry invisible characters (zero-width, soft hyphen, byte-order mark…)`;
  }
  return null;
}

/** Why `reason` cannot be filed, or null. */
export function reportReasonProblem(reason: unknown): string | null {
  return textProblem(
    'report reason',
    reason,
    REPORT_REASON.min,
    REPORT_REASON.max
  );
}

/** Why `note` cannot close a report, or null. */
export function reportResolutionProblem(note: unknown): string | null {
  return textProblem('resolution note', note, 1, REPORT_RESOLUTION_MAX);
}

/** Why a report cannot be stored, or null — what every backend checks. */
export function newReportProblem(report: NewReport): string | null {
  if (typeof report.id !== 'string' || report.id.trim() === '') {
    return 'a report needs a non-empty id';
  }
  if (
    typeof report.artifactId !== 'string' ||
    report.artifactId.trim() === ''
  ) {
    return 'a report names its artifact';
  }
  if (
    report.version !== null &&
    (typeof report.version !== 'string' || report.version.trim() === '')
  ) {
    return 'a report names a version, or none (null)';
  }
  if (
    typeof report.reporterPrincipalId !== 'string' ||
    report.reporterPrincipalId.trim() === ''
  ) {
    return 'a report names its reporter';
  }
  if (!(report.filedAt instanceof Date) || isNaN(report.filedAt.getTime())) {
    return 'a report is dated';
  }
  return reportReasonProblem(report.reason);
}

/** Why `query` cannot be answered, or null. */
export function reportQueryProblem(query: ReportQuery): string | null {
  if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
    return 'a report page offset is a non-negative integer';
  }
  if (
    !Number.isSafeInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > MAX_REPORT_PAGE
  ) {
    return `a report page holds 1 to ${MAX_REPORT_PAGE} reports`;
  }
  if (query.status !== undefined && !REPORT_STATUSES.includes(query.status)) {
    return `a report status is one of: ${REPORT_STATUSES.join(', ')}`;
  }
  return null;
}

/** The instant before which a filing no longer counts against the quota. */
export function reportWindowStart(now: Date): Date {
  return new Date(now.getTime() - REPORT_WINDOW_MS);
}

/** Reports resolved before this instant have their reporter set to null. */
export function reporterRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - REPORTER_RETENTION_DAYS * DAY_MS);
}

/** Whether `report` is matched by the filters of `query` (not its page). */
export function matchesReportQuery(
  report: ArtifactReport,
  query: Pick<ReportQuery, 'artifactId' | 'reporterPrincipalId' | 'status'>
): boolean {
  if (query.artifactId !== undefined && report.artifactId !== query.artifactId)
    return false;
  if (
    query.reporterPrincipalId !== undefined &&
    report.reporterPrincipalId !== query.reporterPrincipalId
  )
    return false;
  return query.status === undefined || report.status === query.status;
}

/** Newest first; ties by id, descending — every backend's order. */
export function compareReports(a: ArtifactReport, b: ArtifactReport): number {
  const byTime = b.filedAt.getTime() - a.filedAt.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The report a reporter-less view shows: no reporter, no resolver. What an
 * artefact's owner and editors read (Q2), so a report cannot be answered by
 * retaliation against the account that filed it.
 */
export function redactedReport(report: ArtifactReport): ArtifactReport {
  return { ...report, reporterPrincipalId: null, resolvedBy: null };
}

/** A new report as stored: open, unresolved. */
export function openReport(report: NewReport): ArtifactReport {
  return {
    id: report.id,
    artifactId: report.artifactId,
    version: report.version,
    reporterPrincipalId: report.reporterPrincipalId,
    reason: report.reason,
    filedAt: new Date(report.filedAt),
    status: 'open',
    resolvedBy: null,
    resolvedAt: null,
    resolution: null,
  };
}

/** The refusal of a reporter that already has this report open. */
export function duplicateReport(): PCLError {
  return {
    code: ErrorCode.DUPLICATE,
    message:
      'You already have an open report on this artifact and version; it stays open until an administrator resolves it.',
  };
}

/** The refusal of a reporter past its quota. */
export function reportQuotaExceeded(limit: number): PCLError {
  return {
    code: ErrorCode.QUOTA_EXCEEDED,
    message: `At most ${limit} reports may be filed in 24 hours; this one was not filed.`,
  };
}

/**
 * For the backends that decide in process, under their own write lock: why
 * `report` cannot join `stored`, or null.
 */
export function reportFilingRefusal(
  stored: Iterable<ArtifactReport>,
  report: NewReport,
  quota: ReportQuota
): PCLError | null {
  let recent = 0;
  for (const existing of stored) {
    if (existing.reporterPrincipalId !== report.reporterPrincipalId) continue;
    if (
      existing.status === 'open' &&
      existing.artifactId === report.artifactId &&
      existing.version === report.version
    ) {
      return duplicateReport();
    }
    if (existing.filedAt.getTime() >= quota.since.getTime()) recent += 1;
  }
  return recent >= quota.limit ? reportQuotaExceeded(quota.limit) : null;
}

/** `report` closed by `resolution`. */
export function resolvedReport(
  report: ArtifactReport,
  resolution: ReportResolution
): ArtifactReport {
  return {
    ...report,
    status: 'resolved',
    resolvedBy: resolution.resolvedBy,
    resolvedAt: new Date(resolution.resolvedAt),
    resolution: resolution.resolution,
  };
}

/** The refusal of resolving a report already resolved. */
export function alreadyResolved(id: string): PCLError {
  return {
    code: ErrorCode.VALIDATION_ERROR,
    message: `Report "${id}" is already resolved`,
  };
}

/** The refusal of a report id nothing stores. */
export function reportNotFound(id: string): PCLError {
  return { code: ErrorCode.NOT_FOUND, message: `Report "${id}" not found` };
}

/** Why `resolution` cannot close a report, or null — what every backend checks. */
export function reportResolutionRecordProblem(
  resolution: ReportResolution
): string | null {
  if (
    typeof resolution.resolvedBy !== 'string' ||
    resolution.resolvedBy.trim() === ''
  ) {
    return 'a resolution names who resolved';
  }
  if (
    !(resolution.resolvedAt instanceof Date) ||
    isNaN(resolution.resolvedAt.getTime())
  ) {
    return 'a resolution is dated';
  }
  return reportResolutionProblem(resolution.resolution);
}

/** The report a stored record reads back as, or a thrown error naming why. */
export function reportFrom(record: {
  readonly id: unknown;
  readonly artifactId: unknown;
  readonly version: unknown;
  readonly reporterPrincipalId: unknown;
  readonly reason: unknown;
  readonly filedAt: unknown;
  readonly status: unknown;
  readonly resolvedBy: unknown;
  readonly resolvedAt: unknown;
  readonly resolution: unknown;
}): ArtifactReport {
  const date = (value: unknown, field: string): Date => {
    const at = value instanceof Date ? value : new Date(String(value));
    if (isNaN(at.getTime()))
      throw new Error(`a stored report's ${field} is not a date`);
    return at;
  };
  const text = (value: unknown, field: string): string => {
    if (typeof value !== 'string') {
      throw new Error(`a stored report's ${field} is not text`);
    }
    return value;
  };
  const optional = (value: unknown, field: string): string | null =>
    value === null || value === undefined ? null : text(value, field);
  if (record.status !== 'open' && record.status !== 'resolved') {
    throw new Error('a stored report has no known status');
  }
  const resolved = record.status === 'resolved';
  return {
    id: text(record.id, 'id'),
    artifactId: text(record.artifactId, 'artifact id'),
    version: optional(record.version, 'version'),
    reporterPrincipalId: optional(record.reporterPrincipalId, 'reporter'),
    reason: text(record.reason, 'reason'),
    filedAt: date(record.filedAt, 'filing date'),
    status: record.status,
    resolvedBy: resolved ? optional(record.resolvedBy, 'resolver') : null,
    resolvedAt:
      resolved && record.resolvedAt !== null && record.resolvedAt !== undefined
        ? date(record.resolvedAt, 'resolution date')
        : null,
    resolution: resolved ? optional(record.resolution, 'resolution') : null,
  };
}
