/**
 * Abuse reports over HTTP (`src/registry/reports.ts`, decisions Q1–Q6).
 *
 * Every operation runs on a view of the server's `RegistryManager` acting for
 * the caller (`withPrincipal`): the registry decides who may file and what
 * each caller may read, exactly as it does for the CLI. HTTP principals are
 * never administrators, so no route here resolves a report or reads one in
 * full — that is the CLI's (`pcl registry report`).
 *
 * Status codes:
 *
 * - an artefact the caller may not read, or a deleted one, is 404
 *   `ARTIFACT_NOT_FOUND`, as a missing one is (Q1); a version the caller
 *   cannot see is 404 `VERSION_NOT_FOUND`;
 * - the owner and the editors of an artefact are 403 `FORBIDDEN`: they yank
 *   or update it instead;
 * - an open report by the caller on the same artefact and version is 409
 *   `REPORT_ALREADY_OPEN`; the 24-hour quota spent is 429
 *   `REPORT_QUOTA_EXCEEDED` — both decided by the store (Q3).
 */

import { metrics, type Meter } from '@opentelemetry/api';
import type { ArtifactReport } from '../../registry/interfaces.js';
import type { RegistryManager } from '../../registry/manager.js';
import { reportReasonProblem } from '../../registry/reports.js';
import { APIException } from '../middleware/error-handler.js';
import type {
  FileReportInput,
  ListReportsQuery,
  ListReportsResponse,
  ReportResponse,
} from '../schemas/report.schema.js';
import {
  artifactNotFound,
  registryFailure,
  type ArtifactService,
} from './artifact.service.js';

/** The page `GET /reports` answers when none is asked for. */
export const DEFAULT_REPORT_LIMIT = 20;

/** What a filing ended as, the label of `pcl_registry_reports_total`. */
export type ReportOutcome =
  | 'filed'
  | 'already_open'
  | 'quota_exceeded'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'error';

export interface ReportService {
  fileReport(
    artifactId: string,
    userId: string,
    input: FileReportInput
  ): Promise<ReportResponse>;
  listReports(
    userId: string,
    query: ListReportsQuery
  ): Promise<ListReportsResponse>;
}

export function toReportResponse(report: ArtifactReport): ReportResponse {
  return {
    id: report.id,
    artifactId: report.artifactId,
    version: report.version,
    reporterId: report.reporterPrincipalId,
    reason: report.reason,
    filedAt: report.filedAt.toISOString(),
    status: report.status,
    resolvedAt: report.resolvedAt?.toISOString() ?? null,
    resolution: report.resolution,
  };
}

/**
 * The report service of one server, over `registry` and the artifact
 * service that decides readability with the same rule.
 *
 * Metrics (Q5, a signal for the operator, not an alert): filings by outcome,
 * never labelled by identity or artefact; and the number of open reports,
 * read at each collection through a view of the registry that only counts.
 */
export function createReportService(
  registry: RegistryManager,
  artifacts: ArtifactService,
  meter: Meter = metrics.getMeter('pcl-http-reports')
): ReportService {
  const filings = meter.createCounter('pcl_registry_reports_total', {
    description:
      'Abuse reports asked for over HTTP, by outcome. Never labelled by identity or artifact.',
  });
  // The count is an administrator's read; this view does nothing else, and
  // no request input reaches it.
  const counting = registry.withPrincipal({
    id: 'pcl-http:report-metrics',
    admin: true,
  });
  meter
    .createObservableGauge('pcl_registry_reports_open', {
      description:
        'Abuse reports not yet resolved by an administrator (pcl registry report list).',
    })
    .addCallback(async (observation) => {
      const open = await counting.countOpenReports();
      if (open.ok) {
        observation.observe(open.value);
        return;
      }
      // No value rather than a false zero; the cause goes to the log.
      console.error(
        `[registry] pcl_registry_reports_open not observed: ${String(open.error.code)}: ${open.error.message.slice(0, 500)}`
      );
    });

  const counted = (outcome: ReportOutcome): void => {
    filings.add(1, { outcome });
  };

  return {
    async fileReport(artifactId, userId, input) {
      const problem = reportReasonProblem(input.reason);
      if (problem !== null) {
        counted('invalid');
        throw new APIException(400, 'VALIDATION_ERROR', problem);
      }
      // 404 before anything else, with the artifact surface's own rule.
      const readable = await artifacts.readableArtifact(artifactId, userId);
      if (readable === null) {
        counted('not_found');
        throw artifactNotFound();
      }
      const filed = await registry
        .withPrincipal({ id: userId })
        .report(artifactId, {
          reason: input.reason,
          ...(input.version !== undefined && { version: input.version }),
        });
      if (filed.ok) {
        counted('filed');
        return toReportResponse(filed.value);
      }
      switch (filed.error.code) {
        case 'DUPLICATE':
          counted('already_open');
          throw new APIException(
            409,
            'REPORT_ALREADY_OPEN',
            'You already have an open report on this artifact and version; it stays open until an administrator resolves it'
          );
        case 'QUOTA_EXCEEDED':
          counted('quota_exceeded');
          throw new APIException(
            429,
            'REPORT_QUOTA_EXCEEDED',
            filed.error.message
          );
        case 'FORBIDDEN':
          counted('forbidden');
          throw new APIException(
            403,
            'FORBIDDEN',
            'The owner and the editors of an artifact do not report it: yank a version or update it instead'
          );
        case 'NOT_FOUND':
          counted('not_found');
          // The artifact was readable a moment ago: what is missing is the
          // version, unless the artifact went in between.
          throw input.version !== undefined
            ? new APIException(404, 'VERSION_NOT_FOUND', 'Version not found')
            : artifactNotFound();
        case 'VALIDATION_ERROR':
          counted('invalid');
          throw registryFailure(filed.error);
        default:
          counted('error');
          throw registryFailure(filed.error);
      }
    },

    async listReports(userId, query) {
      const offset = query.offset ?? 0;
      const limit = query.limit ?? DEFAULT_REPORT_LIMIT;
      const listed = await registry.withPrincipal({ id: userId }).listReports({
        offset,
        limit,
        ...(query.artifactId !== undefined && {
          artifactId: query.artifactId,
        }),
        ...(query.status !== undefined && { status: query.status }),
      });
      if (!listed.ok) throw registryFailure(listed.error);
      return { reports: listed.value.map(toReportResponse), offset, limit };
    },
  };
}
