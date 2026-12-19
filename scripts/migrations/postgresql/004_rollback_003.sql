-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 004_rollback_003.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 003_object_access.sql, as 002_rollback.sql rolls back 001. Every
-- access list is lost: after it, every artefact is unowned, and a
-- `PostgreSQLBackend` refuses to connect (no `pcl_schema_version`).
--
-- The version-snapshot trigger 003 dropped is restored, as 001 defined it.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS pcl_schema_version;

DROP INDEX IF EXISTS idx_artifacts_access_owner;
DROP INDEX IF EXISTS idx_access_grants_principal;
DROP TABLE IF EXISTS access_grants;
ALTER TABLE artifacts DROP COLUMN IF EXISTS access_owner;

CREATE OR REPLACE FUNCTION manage_artifact_versions()
RETURNS TRIGGER AS $$
BEGIN
    IF (TG_OP = 'UPDATE' AND OLD.version != NEW.version) THEN
        INSERT INTO versions (artifact_id, version, source, published)
        VALUES (OLD.id, OLD.version, OLD.source, OLD.published)
        ON CONFLICT (artifact_id, version) DO NOTHING;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_artifacts_version_snapshot
    BEFORE UPDATE ON artifacts
    FOR EACH ROW
    EXECUTE FUNCTION manage_artifact_versions();
