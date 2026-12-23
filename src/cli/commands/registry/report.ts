/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Report Commands
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Abuse reports are filed by accounts through the HTTP API
 * (`POST /api/v1/artifacts/:id/reports`). The CLI holds the store and acts as
 * its administrator (ADR-059 D7), so it is where reports are read in full and
 * resolved; no HTTP route resolves one.
 *
 * `pcl registry report list [--artifact <id>] [--status open|resolved]
 *   [--limit <n>] [--offset <n>] [-f <format>]` prints one page, newest
 * first, with the number of open reports.
 * `pcl registry report resolve <id> --note "…"` closes a report. It changes
 * nothing about the artefact: withdraw a version with `pcl registry yank`.
 * `pcl registry report forget` sets to null now the reporter of every report
 * resolved more than 180 days ago — what every report operation also does.
 */

import type { ReportStatus } from '../../../registry/interfaces';
import { REPORTER_RETENTION_DAYS } from '../../../registry/reports';
import { createRegistry } from '../../config/registry';
import {
  formatError,
  formatOutput,
  formatSuccess,
  type CliOutputFormat,
} from '../../utils/output';

export interface ReportListOptions {
  backend?: string;
  artifact?: string;
  status?: string;
  limit?: number;
  offset?: number;
  format?: CliOutputFormat;
}

export interface ReportResolveOptions {
  backend?: string;
  note?: string;
}

export interface ReportForgetOptions {
  backend?: string;
}

function fail(message: string, detail?: string): never {
  console.error(formatError(message));
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

function unexpected(error: unknown): never {
  fail(
    `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
  );
}

export async function reportListCommand(
  options: ReportListOptions = {}
): Promise<void> {
  const format = options.format ?? 'table';
  try {
    const registry = await createRegistry(options.backend);
    const page = await registry.listReports({
      ...(options.artifact !== undefined && { artifactId: options.artifact }),
      ...(options.status !== undefined && {
        status: options.status as ReportStatus,
      }),
      ...(options.limit !== undefined && { limit: options.limit }),
      ...(options.offset !== undefined && { offset: options.offset }),
    });
    if (!page.ok) fail('Failed to list reports', page.error.message);
    const open = await registry.countOpenReports();
    if (!open.ok) fail('Failed to count open reports', open.error.message);

    const structured = format === 'json' || format === 'yaml';
    if (!structured) {
      console.error(
        `${open.value} open report${open.value === 1 ? '' : 's'} in the registry` +
          (page.value.length === 0
            ? '; none on this page'
            : `; ${page.value.length} on this page, newest first:`)
      );
      if (page.value.length === 0) return;
    }
    console.log(
      formatOutput(
        page.value.map((report) => ({
          id: report.id,
          artifact: report.artifactId,
          version: report.version,
          status: report.status,
          filedAt: report.filedAt.toISOString(),
          reporter: report.reporterPrincipalId,
          reason: report.reason,
          resolvedBy: report.resolvedBy,
          resolvedAt: report.resolvedAt?.toISOString() ?? null,
          resolution: report.resolution,
        })),
        format
      )
    );
  } catch (error) {
    unexpected(error);
  }
}

export async function reportResolveCommand(
  id: string,
  options: ReportResolveOptions = {}
): Promise<void> {
  if (options.note === undefined) {
    fail(
      `Cannot resolve report ${id}: no --note`,
      'Write --note "…": what was found, and what was done.'
    );
  }
  try {
    const registry = await createRegistry(options.backend);
    const resolved = await registry.resolveReport(id, options.note);
    if (!resolved.ok)
      fail('Failed to resolve the report', resolved.error.message);
    console.log(
      formatSuccess(
        `Resolved report ${resolved.value.id} on artifact ${resolved.value.artifactId}`
      )
    );
    console.log(
      'Nothing about the artifact changed. To withdraw a version: pcl registry yank <id>@<version> --reason "…".'
    );
  } catch (error) {
    unexpected(error);
  }
}

export async function reportForgetCommand(
  options: ReportForgetOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);
    const forgotten = await registry.forgetReporters();
    if (!forgotten.ok) {
      fail('Failed to forget reporters', forgotten.error.message);
    }
    console.log(
      formatSuccess(
        `Set to null the reporter of ${forgotten.value} report${forgotten.value === 1 ? '' : 's'} resolved more than ${REPORTER_RETENTION_DAYS} days ago`
      )
    );
  } catch (error) {
    unexpected(error);
  }
}
