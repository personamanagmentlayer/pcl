-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 018_rollback_017.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 017_package_manifest.sql: back to schema version 15. Every
-- manifest an artefact or a version carries is lost: each published version
-- then reads as recorded before ADR-077 — its dependencies unknown — and
-- `pcl install` resolves it without its transitive dependencies, saying so,
-- until it is published again under a new number.
--
-- ═══════════════════════════════════════════════════════════════════════════════

ALTER TABLE versions
    DROP CONSTRAINT IF EXISTS versions_manifest_object,
    DROP COLUMN IF EXISTS manifest;

ALTER TABLE artifacts
    DROP CONSTRAINT IF EXISTS artifacts_manifest_object,
    DROP COLUMN IF EXISTS manifest;

UPDATE pcl_schema_version SET version = 15 WHERE version = 17;
