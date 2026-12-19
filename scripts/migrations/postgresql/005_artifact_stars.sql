-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Stars and Counters
-- Migration: 005_artifact_stars.sql
-- Schema version: 3 -> 5 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 003_object_access.sql. Rolled back by 006_rollback_005.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 4 is the
-- number of the rollback script of 003, never a schema; the schema goes 3 -> 5.
--
-- Stars (ADR-056): one row per (artefact, principal) — starring twice is one
-- star, and `artifacts.stars` is kept equal to the number of rows by the
-- backend, in the same transaction. A purge removes the rows (ON DELETE
-- CASCADE).
--
-- Counters: `trigger_artifacts_updated_at` (001) rewrote `updated_at` on every
-- UPDATE, so counting a view looked like changing the artefact. Every write
-- path of the backend sets `updated_at` itself, so the trigger is dropped and a
-- counter increment leaves `updated_at` alone, as on every other backend.

CREATE TABLE artifact_stars (
    artifact_id UUID NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    principal TEXT NOT NULL,

    PRIMARY KEY (artifact_id, principal)
);

DROP TRIGGER IF EXISTS trigger_artifacts_updated_at ON artifacts;

UPDATE pcl_schema_version SET version = 5 WHERE version = 3;

COMMENT ON TABLE artifact_stars IS 'One star per principal per artefact (ADR-056)';
