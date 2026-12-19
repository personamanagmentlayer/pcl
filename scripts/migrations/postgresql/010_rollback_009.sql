-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 010_rollback_009.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 009_artifact_files.sql: back to schema version 7. Every file an
-- artefact or a version carries is lost: an artefact whose source pins a
-- table then installs nowhere — `pcl install` refuses it (E_SEMANTIC_191) —
-- until it is published again from its project.
--
-- ═══════════════════════════════════════════════════════════════════════════════

ALTER TABLE versions
    DROP CONSTRAINT IF EXISTS versions_files_array,
    DROP COLUMN IF EXISTS files;

ALTER TABLE artifacts
    DROP CONSTRAINT IF EXISTS artifacts_files_array,
    DROP COLUMN IF EXISTS files;

UPDATE pcl_schema_version SET version = 7 WHERE version = 9;
