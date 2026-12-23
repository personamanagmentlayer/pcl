/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The sealed audit log (ADR-029, ROADMAP phase 17)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `createAuditLog({ sink })` → `createRuntime({ audit })`: the runtime writes
 * a chained, content-minimised entry before every audited effect and refuses
 * the effect when it cannot. `pcl audit seal` signs the chain head,
 * `pcl audit purge` applies a declared retention with a signed record, and
 * `pcl audit verify` says whether anything was altered.
 *
 * @module @pcl/audit
 */

export {
  AUDIT_SCHEMA,
  GENESIS,
  hashEntry,
  parseEntry,
  type AuditEntry,
  type AuditEntryKind,
} from './entry';
export {
  AuditLog,
  AuditUnavailableError,
  createAuditLog,
  DEFAULT_SEGMENT_ENTRIES,
  MIN_SUBJECT_SALT_BYTES,
  type AuditHead,
  type AuditLogOptions,
} from './log';
export {
  AUDIT_LEVELS,
  NO_DECLARED_AUDIT,
  STANDARD_EVENTS,
  atLeast,
  records,
  strictest,
  type AuditLevel,
  type AuditPolicy,
} from './policy';
export {
  ANCHOR_SCHEMA,
  PURGE_SCHEMA,
  purgeLog,
  sealLog,
  type Anchor,
  type PurgeOutcome,
  type PurgeRecord,
  type SigningKeys,
} from './seal';
export {
  DirectoryAuditSink,
  segmentFile,
  type AuditRecordKind,
  type AuditSink,
} from './sink';
export {
  contentsOf,
  describeAuditFault,
  verifyAuditLog,
  type AuditFault,
  type AuditLogContents,
  type AuditVerification,
} from './verify';
