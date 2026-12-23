-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Artifact Files
-- Migration: 009_artifact_files.sql
-- Schema version: 7 -> 9 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 007_accounts_and_yank.sql. Rolled back by 010_rollback_009.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 8 is the
-- number of the rollback script of 007, never a schema; the schema goes 7 -> 9.
--
-- Artifact files (ADR-067 D12): an artefact, and each version recorded of it,
-- may carry the pinned tables its source names, as a JSON array of
-- `{ "path", "text" }` objects in the order written. The backend validates
-- the list on every write and every read (`src/registry/files.ts`); the CHECK
-- below only keeps the column an array. NULL is no files: every artefact and
-- version written before this migration reads without them.
--
-- Stored, not searched: no index.

ALTER TABLE artifacts
    ADD COLUMN files JSONB,
    ADD CONSTRAINT artifacts_files_array CHECK (files IS NULL OR jsonb_typeof(files) = 'array');

ALTER TABLE versions
    ADD COLUMN files JSONB,
    ADD CONSTRAINT versions_files_array CHECK (files IS NULL OR jsonb_typeof(files) = 'array');

UPDATE pcl_schema_version SET version = 9 WHERE version = 7;

COMMENT ON COLUMN artifacts.files IS 'Pinned tables the head source names: [{path, text}] (ADR-067 D12)';
COMMENT ON COLUMN versions.files IS 'Pinned tables the recorded source names: [{path, text}] (ADR-067 D12)';
