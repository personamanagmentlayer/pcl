/**
 * Abuse report schemas (`src/registry/reports.ts`).
 *
 * The body's shape is checked here; what a reason may say is the registry's
 * rule (`reportReasonProblem`), applied once, by the registry — the same
 * function the CLI applies before telling a user where to file. A reason is
 * stored as sent, never trimmed or rewritten.
 */

import { z } from 'zod';
import { MAX_REPORT_PAGE, REPORT_REASON } from '../../registry/reports.js';

/** `POST /artifacts/:id/reports`. Strict: an unknown field is refused. */
export const FileReportSchema = z
  .object({
    reason: z
      .string()
      .min(
        REPORT_REASON.min,
        `A report reason is ${REPORT_REASON.min} to ${REPORT_REASON.max} characters`
      )
      .max(
        REPORT_REASON.max,
        `A report reason is ${REPORT_REASON.min} to ${REPORT_REASON.max} characters`
      ),
    /** The version reported; absent, the artifact as a whole. */
    version: z.string().min(1).max(64).optional(),
  })
  .strict();

export type FileReportInput = z.infer<typeof FileReportSchema>;

const COUNT = /^(0|[1-9][0-9]{0,8})$/;

/** `GET /reports`. Strict: an unknown parameter is refused, not ignored. */
export const ListReportsQuerySchema = z
  .object({
    artifactId: z.string().min(1).max(200).optional(),
    status: z.enum(['open', 'resolved']).optional(),
    offset: z
      .string()
      .regex(COUNT, 'offset is a whole number')
      .transform(Number)
      .optional(),
    limit: z
      .string()
      .regex(COUNT, 'limit is a whole number')
      .transform(Number)
      .refine(
        (limit) => limit >= 1 && limit <= MAX_REPORT_PAGE,
        `limit is 1 to ${MAX_REPORT_PAGE}`
      )
      .optional(),
  })
  .strict();

export type ListReportsQuery = z.infer<typeof ListReportsQuerySchema>;

/**
 * A report as the API answers it. `reporterId` is the caller's own id on a
 * report it filed, and null on one an owner or editor reads (Q2). The
 * administrator who resolved a report is never named over HTTP.
 */
export interface ReportResponse {
  readonly id: string;
  readonly artifactId: string;
  readonly version: string | null;
  readonly reporterId: string | null;
  readonly reason: string;
  readonly filedAt: string;
  readonly status: 'open' | 'resolved';
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

export interface ListReportsResponse {
  readonly reports: readonly ReportResponse[];
  readonly offset: number;
  readonly limit: number;
}
