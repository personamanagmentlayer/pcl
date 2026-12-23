/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Audit Commands (ADR-075)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The registry records every change it is asked for. The CLI holds the store
 * and acts as its administrator (ADR-059 D7), so it is where the trail is
 * read and purged; no HTTP route exposes it.
 *
 * `pcl registry audit list [--artifact <id>] [--principal <id>]
 *   [--action <action>] [--since <date>] [--until <date>] [--limit <n>]
 *   [--offset <n>] [-f <format>]` prints one page, newest first.
 * `pcl registry audit purge [--force]` removes every entry older than the
 * backend's retention window (`auditRetentionDays`, default 90 days).
 */

import {
  AUDIT_ACTIONS,
  type AuditAction,
  type AuditQuery,
} from '../../../registry/audit';
import { createRegistry } from '../../config/registry';
import {
  formatError,
  formatOutput,
  formatSuccess,
  formatWarning,
  type CliOutputFormat,
} from '../../utils/output';
import { confirm } from './delete';

export interface AuditListOptions {
  backend?: string;
  artifact?: string;
  principal?: string;
  action?: string;
  /** ISO-8601; inclusive. */
  since?: string;
  /** ISO-8601; exclusive. */
  until?: string;
  limit?: number;
  offset?: number;
  format?: CliOutputFormat;
}

export interface AuditPurgeOptions {
  backend?: string;
  /** Skip the confirmation. */
  force?: boolean;
}

/** A page this command prints when none is asked for. */
const DEFAULT_LIMIT = 50;

function fail(message: string, detail?: string): never {
  console.error(formatError(message));
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

function dateOf(name: string, text: string | undefined): Date | undefined {
  if (text === undefined) return undefined;
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) {
    fail(
      `--${name} is not a date: ${JSON.stringify(text)}`,
      'Write an ISO-8601 date, such as 2026-12-01 or 2026-12-01T10:00:00Z.'
    );
  }
  return at;
}

/** The query `options` ask for, or the process exits naming what is wrong. */
export function auditQueryOf(options: AuditListOptions): AuditQuery {
  if (
    options.action !== undefined &&
    !AUDIT_ACTIONS.includes(options.action as AuditAction)
  ) {
    fail(
      `Unknown audit action "${options.action}"`,
      `It is one of: ${AUDIT_ACTIONS.join(', ')}.`
    );
  }
  const since = dateOf('since', options.since);
  const until = dateOf('until', options.until);
  return {
    offset: options.offset ?? 0,
    limit: options.limit ?? DEFAULT_LIMIT,
    ...(options.artifact !== undefined && { artifactId: options.artifact }),
    ...(options.principal !== undefined && { principal: options.principal }),
    ...(options.action !== undefined && {
      action: options.action as AuditAction,
    }),
    ...(since !== undefined && { since }),
    ...(until !== undefined && { until }),
  };
}

export async function auditListCommand(
  options: AuditListOptions = {}
): Promise<void> {
  const format = options.format ?? 'table';
  const query = auditQueryOf(options);
  try {
    const registry = await createRegistry(options.backend);
    const page = await registry.queryAudit(query);
    if (!page.ok) fail('Failed to read the audit trail', page.error.message);

    const structured = format === 'json' || format === 'yaml';
    if (page.value.length === 0 && !structured) {
      console.error('No audit entries');
      return;
    }
    if (!structured) {
      console.error(
        `${page.value.length} entr${page.value.length === 1 ? 'y' : 'ies'}, newest first` +
          ` (retention ${registry.auditRetentionDays} days):`
      );
    }
    console.log(
      formatOutput(
        page.value.map((entry) => ({
          at: entry.at.toISOString(),
          principal: entry.principal,
          action: entry.action,
          outcome: entry.outcome,
          artifact: entry.artifactId,
          details: structured ? entry.details : JSON.stringify(entry.details),
          ip: entry.ipAddress,
          userAgent: entry.userAgent,
        })),
        format
      )
    );
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function auditPurgeCommand(
  options: AuditPurgeOptions = {}
): Promise<void> {
  try {
    const registry = await createRegistry(options.backend);
    if (!options.force) {
      console.error(
        formatWarning(
          `You are about to remove every audit entry older than ${registry.auditRetentionDays} days.`
        )
      );
      if (!(await confirm('\nAre you sure?'))) {
        console.error('Cancelled');
        return;
      }
    }
    const purged = await registry.purgeAudit();
    if (!purged.ok)
      fail('Failed to purge the audit trail', purged.error.message);
    console.log(
      formatSuccess(
        `Removed ${purged.value} audit entr${purged.value === 1 ? 'y' : 'ies'}`
      )
    );
  } catch (error) {
    fail(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
