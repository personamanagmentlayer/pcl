-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Audit Trail
-- Migration: 011_audit_trail.sql
-- Schema version: 9 -> 11 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 009_artifact_files.sql. Rolled back by 012_rollback_011.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 10 is the
-- number of the rollback script of 009, never a schema; the schema goes 9 -> 11.
--
-- Audit trail (ADR-075). 001 created `audit_log` and nothing ever wrote to it;
-- its shape does not fit what the registry now records, so it is rebuilt:
--
-- - `user_id UUID REFERENCES users` becomes `principal TEXT`: the acting
--   principal (ADR-059) is a text id such as `local:ada` or an account id,
--   never a row of `users`;
-- - `outcome` says whether the entry opens a change (`authorized`), closes one
--   (`completed`, `failed`) or records a refusal (`denied`);
-- - `artifact_id` loses its foreign key and is TEXT: an entry about an
--   artefact must outlive it — a purge is exactly what the trail is for — and
--   an artefact id holds no personal data;
-- - `created_at` becomes `at`, written by the backend, never defaulted.
--
-- Rows already in the 001 table, if a host wrote some, are carried over.
--
-- Counters: `increment_downloads`, `increment_stars` and `increment_views`
-- (001) are dropped. Nothing calls them — the backend counts with one
-- `UPDATE … RETURNING` — and `increment_stars` would break the invariant of
-- ADR-056, `artifacts.stars` = the rows of `artifact_stars`, for anyone who
-- called it by hand.

CREATE TABLE audit_trail (
    id UUID PRIMARY KEY,
    at TIMESTAMP WITH TIME ZONE NOT NULL,
    principal TEXT NOT NULL,
    action VARCHAR(50) NOT NULL,
    outcome VARCHAR(16) NOT NULL CHECK (outcome IN ('authorized', 'completed', 'failed', 'denied')),
    artifact_id TEXT,
    details JSONB NOT NULL CHECK (jsonb_typeof(details) = 'object'),
    ip_address INET,
    user_agent TEXT
);

INSERT INTO audit_trail (id, at, principal, action, outcome, artifact_id, details, ip_address, user_agent)
SELECT
    id,
    COALESCE(created_at, NOW()),
    COALESCE(user_id::text, 'unknown'),
    action,
    'completed',
    artifact_id::text,
    CASE WHEN jsonb_typeof(details) = 'object' THEN details ELSE '{}'::jsonb END,
    ip_address,
    user_agent
FROM audit_log;

DROP TABLE audit_log;
ALTER TABLE audit_trail RENAME TO audit_log;
ALTER TABLE audit_log RENAME CONSTRAINT audit_trail_pkey TO audit_log_pkey;

CREATE INDEX idx_audit_log_at ON audit_log(at DESC, id DESC);
CREATE INDEX idx_audit_log_artifact ON audit_log(artifact_id, at DESC);
CREATE INDEX idx_audit_log_principal ON audit_log(principal, at DESC);

DROP FUNCTION IF EXISTS increment_downloads(UUID);
DROP FUNCTION IF EXISTS increment_stars(UUID);
DROP FUNCTION IF EXISTS increment_views(UUID);

UPDATE pcl_schema_version SET version = 11 WHERE version = 9;

COMMENT ON TABLE audit_log IS 'Registry audit trail, bounded retention (ADR-075)';
