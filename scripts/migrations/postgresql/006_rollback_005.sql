-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 006_rollback_005.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 005_artifact_stars.sql: back to schema version 3. Every star is
-- lost (`artifacts.stars` keeps the last count), and `updated_at` moves again
-- on every UPDATE, counters included.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS artifact_stars;

CREATE TRIGGER trigger_artifacts_updated_at
    BEFORE UPDATE ON artifacts
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

UPDATE pcl_schema_version SET version = 3 WHERE version = 5;
