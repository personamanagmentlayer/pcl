/**
 * The registry as the package root carries it (`@pcl/sdk`): everything but
 * the network backends that need an optional package of their own — the
 * Redis cache and the Elasticsearch, OpenSearch and Meilisearch searches,
 * published by `@pcl/sdk/registry` (`./index.ts`). Nothing here loads
 * `redis`, `@elastic/elasticsearch`, `@opensearch-project/opensearch` or
 * `meilisearch`, and
 * the SQL and MongoDB backends load their drivers only when a host connects one
 * (`./optional-dependency.ts`).
 */

// Core interfaces
export * from './interfaces';

// Audit trail (ADR-075): what an `IBackend` stores, and the origin a host
// server gives each request
export {
  AUDIT_ACTIONS,
  AUDIT_OUTCOMES,
  DEFAULT_AUDIT_RETENTION_DAYS,
  MAX_AUDIT_RETENTION_DAYS,
  compareAuditEntries,
  matchesAuditQuery,
  withAuditOrigin,
} from './audit';
// Prefixed: the package root already exports the sealed audit log's
// `AuditEntry` (ADR-029), which an `export *` would silently shadow.
export type {
  AuditAction as RegistryAuditAction,
  AuditDetail as RegistryAuditDetail,
  AuditEntry as RegistryAuditEntry,
  AuditOrigin as RegistryAuditOrigin,
  AuditOutcome as RegistryAuditOutcome,
  AuditQuery as RegistryAuditQuery,
  AuditRetentionSweep as RegistryAuditRetentionSweep,
} from './audit';

// Object authorization (ADR-059)
export { allows, isReadableBy, roleOf, accessListProblem } from './access';
export { OptionalDependencyError } from './optional-dependency';

// Whole-registry export and import, over any backend
export {
  exportRegistry,
  exportRegistryToFile,
  importRegistry,
  importRegistryFromFile,
} from './transfer';
export type {
  RegistryExportOptions,
  RegistryImportOptions,
  RegistryImportReport,
} from './transfer';

// Registry Manager (High-level API)
export { RegistryManager } from './manager';
export type { RegistryManagerConfig } from './manager';

// Backends
export { MemoryBackend } from './backends/memory';
export { JSONFileBackend } from './backends/json-file';
export type { JSONFileConfig } from './backends/json-file';
export { PostgreSQLBackend } from './backends/postgresql';
export type { PostgreSQLConfig } from './backends/postgresql';
export { SQLiteBackend } from './backends/sqlite';
export type { SQLiteConfig } from './backends/sqlite';
export { MongoDBBackend } from './backends/mongodb';
export type { MongoDBConfig } from './backends/mongodb';

// Caching layer
export { MemoryCache } from './cache/memory-cache';
export type { MemoryCacheConfig } from './cache/memory-cache';
export { MultiLayerCache } from './cache/multi-layer-cache';
export type { MultiLayerCacheConfig } from './cache/multi-layer-cache';

// Phase 1.2C: Versioning
export { SemverManager } from './version/semver-manager';
export type {
  VersionInfo,
  VersionHistory,
  VersionRollback,
  VersionConstraint,
} from './version/semver-manager';
