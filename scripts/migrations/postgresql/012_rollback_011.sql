-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 012_rollback_011.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 011_audit_trail.sql: back to schema version 9, with `audit_log`
-- and the three counter functions exactly as 001 defined them.
--
-- It refuses to run while the audit trail holds entries: 001's table has no
-- column for the principal or the outcome, and erasing a trail must be a
-- deliberate act, never a side effect of a rollback. Export it first
-- (`pcl registry audit list -f json --limit 1000`, page by page with
-- `--offset`), then `DELETE FROM audit_log;`, then run this script.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM audit_log) THEN
        RAISE EXCEPTION 'audit_log holds entries: export them and empty the table before rolling back 011 (see 012_rollback_011.sql)';
    END IF;
END
$$;

DROP TABLE audit_log;

-- Audit log table (for tracking changes)
CREATE TABLE IF NOT EXISTS audit_log (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    artifact_id UUID REFERENCES artifacts(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL, -- CREATE, READ, UPDATE, DELETE, PUBLISH
    details JSONB,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Audit log indexes
CREATE INDEX idx_audit_log_user_id ON audit_log(user_id);
CREATE INDEX idx_audit_log_artifact_id ON audit_log(artifact_id);
CREATE INDEX idx_audit_log_action ON audit_log(action);
CREATE INDEX idx_audit_log_created_at ON audit_log(created_at DESC);

-- Increment download counter
CREATE OR REPLACE FUNCTION increment_downloads(artifact_uuid UUID)
RETURNS VOID AS $$
BEGIN
    UPDATE artifacts
    SET downloads = downloads + 1,
        last_accessed = NOW()
    WHERE id = artifact_uuid;
END;
$$ LANGUAGE plpgsql;

-- Increment star counter
CREATE OR REPLACE FUNCTION increment_stars(artifact_uuid UUID)
RETURNS VOID AS $$
BEGIN
    UPDATE artifacts
    SET stars = stars + 1
    WHERE id = artifact_uuid;
END;
$$ LANGUAGE plpgsql;

-- Increment view counter
CREATE OR REPLACE FUNCTION increment_views(artifact_uuid UUID)
RETURNS VOID AS $$
BEGIN
    UPDATE artifacts
    SET views = views + 1,
        last_accessed = NOW()
    WHERE id = artifact_uuid;
END;
$$ LANGUAGE plpgsql;

UPDATE pcl_schema_version SET version = 9 WHERE version = 11;

COMMENT ON TABLE audit_log IS 'Audit trail for security and compliance';
