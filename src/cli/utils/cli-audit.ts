/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the audit log a CLI session writes (ADR-029, ADR-031)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `--audit <dir>` opens the sealed log on a {@link DirectoryAuditSink}, the
 * layout `pcl audit verify | seal | purge` reads. Without the flag a session
 * keeps no log: its approvals reach the event stream only, and a persona whose
 * file asks for an audit (`audit_level`, risk `high` or above, `autonomous`)
 * is refused at load.
 *
 * With the terminal approver, the session's self-attested declaration — the
 * approver's pseudonym and the roles given with `--approver-role` — is written
 * once, before anything runs (ADR-031 D30). A declaration that cannot be
 * written stops the session: approvals answered under roles the log never
 * recorded would be attributable to nothing.
 *
 * @module @pcl/cli/utils/cli-audit
 */

import { resolve } from 'node:path';
import { createAuditLog, type AuditLog } from '../../audit/log';
import { DirectoryAuditSink } from '../../audit/sink';
import type { ApprovalAudit } from '../../runtime/approval';

/** The entry type of a terminal approver's declaration. */
export const APPROVER_DECLARED = 'approval:approver-declared';

/**
 * The log under `directory`, created or continued, or why it cannot be.
 *
 * `subjectSalt` keys the pseudonyms of the subjects the log attributes
 * entries to — required by `pcl serve http --program`, whose every entry is
 * attributed to a remote caller (ADR-049 B10); the error never echoes it.
 */
export function openCliAudit(
  directory: string,
  cwd: string,
  options: { readonly subjectSalt?: string } = {}
): { readonly audit: AuditLog } | { readonly error: string } {
  try {
    return {
      audit: createAuditLog({
        sink: new DirectoryAuditSink(resolve(cwd, directory)),
        ...(options.subjectSalt !== undefined
          ? { subjectSalt: options.subjectSalt }
          : {}),
      }),
    };
  } catch (error) {
    return {
      error: `--audit ${directory}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Writes who answers this session's approvals, as they declared it. Throws
 * when the entry cannot be written; the caller must not run.
 */
export function recordApproverDeclaration(
  audit: ApprovalAudit,
  declared: { readonly pseudonym: string; readonly roles: readonly string[] }
): void {
  audit.intent(APPROVER_DECLARED, null, {
    decider: 'human',
    approver: declared.pseudonym,
    roles: [...declared.roles],
    attestation: 'self',
  });
}
